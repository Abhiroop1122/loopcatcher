// Loopcatcher content script.
// Listens to the page's main <video>/<audio> element (YouTube etc.) through
// HTMLMediaElement.captureStream() — the page keeps playing normally — and keeps
// a rolling buffer of the last N seconds so the side panel can "grab" a loop.
(() => {
  if (window.__loopcatcherCS) return;
  window.__loopcatcherCS = true;

  const MIN_HISTORY = 10;
  const MAX_HISTORY = 120;
  let historySec = 45;

  const ports = new Set();

  // Audio graph (lives in this page's document)
  let ctx = null;
  let sink = null;
  let capNode = null;
  let srcNode = null;
  let stream = null;
  let usingWorklet = false;
  let mediaEl = null;
  let wanted = false;
  let listening = false;
  let starting = false;
  let errorMsg = '';

  // Rolling buffer
  let ringL = null;
  let ringR = null;
  let ringCap = 0;
  let ringPos = 0;
  let ringFill = 0;
  let totalFrames = 0;
  let breaks = [];
  let lastChunkMediaTime = 0;
  let lastChunkTotal = 0;
  let lastRate = 1;
  let graceUntil = 0;
  let levelPeak = 0;
  let silentSince = 0;

  let watchTimer = null;
  let statusTimer = null;
  let statusTick = 0;
  let lastSourceKey = '';

  // ---------- helpers ----------
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  function safePost(port, msg) {
    try { port.postMessage(msg); } catch (e) { /* port closed */ }
  }

  function broadcast() {
    if (!ports.size) return;
    const msg = status();
    for (const p of ports) safePost(p, msg);
    levelPeak = 0;
  }

  function f32ToB64(f32) {
    const u8 = new Uint8Array(f32.buffer, f32.byteOffset, f32.byteLength);
    const CH = 0x8000;
    const parts = [];
    for (let i = 0; i < u8.length; i += CH) {
      parts.push(String.fromCharCode.apply(null, u8.subarray(i, i + CH)));
    }
    return btoa(parts.join(''));
  }

  // ---------- media element selection ----------
  function mediaScore(el) {
    let s = 0;
    if (!el.paused && !el.ended) s += 1e9;
    if (el.readyState >= 2) s += 1e8;
    if (el.classList && el.classList.contains('html5-main-video')) s += 5e8;
    if (el.tagName === 'AUDIO') s += 5e6;
    try {
      const r = el.getBoundingClientRect();
      s += Math.min(r.width * r.height, 1e7);
    } catch (e) { /* ignore */ }
    return s;
  }

  function pickMedia() {
    const list = document.querySelectorAll('video, audio');
    let best = null;
    let bestScore = -1;
    for (const el of list) {
      const sc = mediaScore(el);
      if (sc > bestScore) { bestScore = sc; best = el; }
    }
    return best;
  }

  function sourceInfo() {
    const url = location.href;
    let videoId = '';
    try {
      const u = new URL(url);
      if (/(^|\.)youtube\.com$/.test(u.hostname)) {
        videoId = u.searchParams.get('v') || (u.pathname.match(/\/(?:shorts|live|embed)\/([\w-]{6,})/) || [])[1] || '';
      } else if (u.hostname === 'youtu.be') {
        videoId = u.pathname.slice(1);
      }
    } catch (e) { /* ignore */ }

    let title = '';
    let artist = '';
    try {
      const md = navigator.mediaSession && navigator.mediaSession.metadata;
      if (md) { title = md.title || ''; artist = md.artist || ''; }
    } catch (e) { /* ignore */ }
    if (!title) {
      const h = document.querySelector('h1.ytd-watch-metadata, ytd-watch-metadata h1, #title h1');
      const og = document.querySelector('meta[property="og:title"]');
      title = (h && h.textContent.trim()) || (og && og.content) || document.title || '';
      title = title.replace(/\s+-\s+YouTube$/, '');
    }
    if (!artist) {
      const ch = document.querySelector('ytd-watch-metadata ytd-channel-name a, #owner #channel-name a, #upload-info #channel-name a');
      artist = (ch && ch.textContent.trim()) || '';
    }
    const site = location.hostname.replace(/^www\./, '');
    let key = videoId ? 'yt:' + videoId : '';
    if (!key) {
      const src = mediaEl && mediaEl.currentSrc;
      key = src && !src.startsWith('blob:') ? src : location.origin + location.pathname;
    }
    return {
      title: String(title).slice(0, 200),
      artist: String(artist).slice(0, 120),
      url,
      site,
      videoId,
      key
    };
  }

  // ---------- ring buffer ----------
  function allocRing(frames) {
    const oldL = ringL;
    const oldR = ringR;
    const oldFill = ringFill;
    const oldPos = ringPos;
    const oldCap = ringCap;
    ringCap = Math.max(1, frames);
    ringL = new Float32Array(ringCap);
    ringR = new Float32Array(ringCap);
    ringPos = 0;
    ringFill = 0;
    if (oldL && oldFill) {
      // keep the most recent audio
      const keep = Math.min(oldFill, ringCap);
      for (let i = 0; i < keep; i++) {
        const idx = (oldPos - keep + i + oldCap) % oldCap;
        ringL[i] = oldL[idx];
        ringR[i] = oldR[idx];
      }
      ringPos = keep % ringCap;
      ringFill = keep;
    }
  }

  function writeRing(l, r) {
    const n = l.length;
    let i = 0;
    while (i < n) {
      const take = Math.min(n - i, ringCap - ringPos);
      ringL.set(l.subarray(i, i + take), ringPos);
      ringR.set(r.subarray(i, i + take), ringPos);
      ringPos = (ringPos + take) % ringCap;
      i += take;
    }
    ringFill = Math.min(ringCap, ringFill + n);
    totalFrames += n;
  }

  function markBreak() {
    if (!listening) return;
    breaks.push(totalFrames);
    const oldest = totalFrames - ringCap;
    breaks = breaks.filter((b) => b > oldest);
  }

  function onChunk(l, r) {
    if (!ringL) return;
    let pk = 0;
    for (let i = 0; i < l.length; i += 4) {
      const a = Math.abs(l[i]);
      const b = Math.abs(r[i]);
      if (a > pk) pk = a;
      if (b > pk) pk = b;
    }
    if (pk > levelPeak) levelPeak = pk;

    const el = mediaEl;
    const now = performance.now();
    const active = !!(el && !el.paused && !el.ended && el.readyState >= 2);
    if (active) {
      graceUntil = now + 250;
      if (pk < 1e-5) { if (!silentSince) silentSince = now; } else silentSince = 0;
    } else {
      silentSince = 0;
      if (now > graceUntil) return;
    }
    writeRing(l, r);
    if (el) {
      lastChunkMediaTime = el.currentTime;
      lastRate = el.playbackRate || 1;
      lastChunkTotal = totalFrames;
    }
  }

  // ---------- capture ----------
  function onMediaBreak() { markBreak(); }
  function onMediaSourceChange() {
    markBreak();
    setTimeout(() => attachMedia(true), 400);
  }

  function bindMedia(el) {
    el.addEventListener('seeking', onMediaBreak);
    el.addEventListener('play', onMediaBreak);
    el.addEventListener('emptied', onMediaSourceChange);
    el.addEventListener('loadeddata', onMediaSourceChange);
  }

  function unbindMedia(el) {
    if (!el) return;
    el.removeEventListener('seeking', onMediaBreak);
    el.removeEventListener('play', onMediaBreak);
    el.removeEventListener('emptied', onMediaSourceChange);
    el.removeEventListener('loadeddata', onMediaSourceChange);
  }

  function streamLive() {
    return !!(srcNode && stream && stream.getAudioTracks().some((t) => t.readyState === 'live'));
  }

  function onAddTrack() { plugTrack(); }

  function detachStream() {
    if (srcNode) { try { srcNode.disconnect(); } catch (e) { /* ignore */ } }
    srcNode = null;
    if (stream) {
      stream.removeEventListener('addtrack', onAddTrack);
      try { stream.getTracks().forEach((t) => t.stop()); } catch (e) { /* ignore */ }
    }
    stream = null;
  }

  function plugTrack() {
    if (srcNode) { try { srcNode.disconnect(); } catch (e) { /* ignore */ } srcNode = null; }
    if (!stream || !ctx || !capNode) return;
    const tracks = stream.getAudioTracks().filter((t) => t.readyState === 'live');
    if (!tracks.length) return;
    try {
      srcNode = ctx.createMediaStreamSource(new MediaStream([tracks[tracks.length - 1]]));
      srcNode.connect(capNode);
      errorMsg = '';
    } catch (e) {
      srcNode = null;
      errorMsg = 'Could not read audio from this player (' + (e && e.message ? e.message : e) + ').';
    }
  }

  function connectStream() {
    detachStream();
    const el = mediaEl;
    if (!el) return;
    try {
      if (el.captureStream) stream = el.captureStream();
      else if (el.mozCaptureStream) stream = el.mozCaptureStream();
      else stream = null;
    } catch (e) {
      stream = null;
      errorMsg = 'This player blocks audio capture (protected or cross-origin media).';
      return;
    }
    if (!stream) { errorMsg = 'This browser cannot capture media elements.'; return; }
    stream.addEventListener('addtrack', onAddTrack);
    plugTrack();
  }

  function attachMedia(force) {
    if (!listening || !ctx) return;
    const el = pickMedia();
    if (!el) {
      if (mediaEl) { unbindMedia(mediaEl); mediaEl = null; detachStream(); }
      return;
    }
    if (el !== mediaEl) {
      unbindMedia(mediaEl);
      mediaEl = el;
      bindMedia(el);
      markBreak();
      force = true;
    }
    if (force || !streamLive()) connectStream();
  }

  function watch() {
    if (!listening) return;
    const cur = pickMedia();
    if (cur !== mediaEl) attachMedia(true);
    else if (mediaEl && !mediaEl.paused && !streamLive()) attachMedia(true);
    const key = sourceInfo().key;
    if (lastSourceKey && key !== lastSourceKey) markBreak();
    lastSourceKey = key;
  }

  function armGestureResume() {
    const h = () => {
      window.removeEventListener('pointerdown', h, true);
      window.removeEventListener('keydown', h, true);
      if (ctx) ctx.resume().then(broadcast).catch(() => {});
    };
    window.addEventListener('pointerdown', h, true);
    window.addEventListener('keydown', h, true);
  }

  async function startListening() {
    wanted = true;
    if (listening || starting) return;
    starting = true;
    errorMsg = '';
    broadcast();
    try {
      ctx = new AudioContext({ latencyHint: 'playback' });
      allocRing(Math.round(ctx.sampleRate * historySec));
      totalFrames = 0;
      breaks = [];
      sink = ctx.createGain();
      sink.gain.value = 0;
      sink.connect(ctx.destination);
      try {
        await ctx.audioWorklet.addModule(chrome.runtime.getURL('content/capture-worklet.js'));
        capNode = new AudioWorkletNode(ctx, 'loopcatcher-capture', {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [1],
          channelCount: 2,
          channelCountMode: 'explicit',
          channelInterpretation: 'speakers'
        });
        capNode.port.onmessage = (e) => onChunk(e.data.l, e.data.r);
        usingWorklet = true;
      } catch (err) {
        // Fallback for pages whose CSP blocks the worklet module.
        capNode = ctx.createScriptProcessor(4096, 2, 1);
        capNode.onaudioprocess = (e) => {
          const b = e.inputBuffer;
          const l = new Float32Array(b.getChannelData(0));
          const r = new Float32Array(b.numberOfChannels > 1 ? b.getChannelData(1) : b.getChannelData(0));
          onChunk(l, r);
        };
        usingWorklet = false;
      }
      if (!wanted) { teardown(); return; }
      capNode.connect(sink);
      listening = true;
      lastSourceKey = sourceInfo().key;
      attachMedia(true);
      if (ctx.state !== 'running') {
        try { await ctx.resume(); } catch (e) { /* needs gesture */ }
      }
      if (ctx && ctx.state !== 'running') armGestureResume();
      if (!wanted) { teardown(); return; }
      watchTimer = setInterval(watch, 1000);
    } catch (e) {
      errorMsg = 'Could not start audio capture: ' + (e && e.message ? e.message : e);
      teardown();
    } finally {
      starting = false;
      broadcast();
    }
  }

  function teardown() {
    if (watchTimer) { clearInterval(watchTimer); watchTimer = null; }
    detachStream();
    unbindMedia(mediaEl);
    mediaEl = null;
    if (capNode) {
      try { capNode.disconnect(); } catch (e) { /* ignore */ }
      if (capNode.port) capNode.port.onmessage = null;
      if (capNode.onaudioprocess) capNode.onaudioprocess = null;
    }
    capNode = null;
    sink = null;
    if (ctx) { try { ctx.close(); } catch (e) { /* ignore */ } }
    ctx = null;
    ringL = ringR = null;
    ringCap = ringPos = ringFill = 0;
    breaks = [];
    listening = false;
  }

  function stopListening() {
    wanted = false;
    if (starting) return; // startListening() will tear down when it resumes
    if (listening) teardown();
    broadcast();
  }

  // ---------- grab ----------
  function grab(msg) {
    const id = msg.id;
    if (!listening || !ctx || !ringFill) {
      return {
        type: 'grab-result',
        id,
        error: listening ? 'Nothing captured yet — let the video play for a few seconds.' : 'Listening is off for this tab.'
      };
    }
    const sr = ctx.sampleRate;
    let n = Math.min(ringFill, Math.round(clamp(msg.seconds || historySec, 1, MAX_HISTORY) * sr));
    const endIdx = ringPos;
    // Trim digital silence recorded right after a pause.
    let trim = 0;
    const maxTrim = Math.min(n - 1, Math.round(sr * 1.0));
    while (trim < maxTrim) {
      const idx = (endIdx - 1 - trim + ringCap) % ringCap;
      if (Math.abs(ringL[idx]) >= 1e-4 || Math.abs(ringR[idx]) >= 1e-4) break;
      trim++;
    }
    if (trim < 64) trim = 0;
    n -= trim;
    if (n < sr * 0.25) {
      return { type: 'grab-result', id, error: 'Only silence captured so far — press play on the video.' };
    }
    const L = new Float32Array(n);
    const R = new Float32Array(n);
    const start = ((endIdx - trim - n) % ringCap + ringCap) % ringCap;
    const first = Math.min(n, ringCap - start);
    L.set(ringL.subarray(start, start + first), 0);
    R.set(ringR.subarray(start, start + first), 0);
    if (first < n) {
      L.set(ringL.subarray(0, n - first), first);
      R.set(ringR.subarray(0, n - first), first);
    }
    const endTotal = totalFrames - trim;
    const startTotal = endTotal - n;
    const br = breaks.filter((b) => b > startTotal && b < endTotal).map((b) => b - startTotal);
    const endMediaTime = lastChunkMediaTime - ((lastChunkTotal - endTotal) / sr) * lastRate;
    return {
      type: 'grab-result',
      id,
      sr,
      length: n,
      l: f32ToB64(L),
      r: f32ToB64(R),
      breaks: br,
      source: sourceInfo(),
      endMediaTime,
      rate: lastRate,
      duration: mediaEl && isFinite(mediaEl.duration) ? mediaEl.duration : 0
    };
  }

  function mediaControl(msg) {
    const el = mediaEl || pickMedia();
    if (!el) return;
    try {
      if (msg.action === 'pause') el.pause();
      else if (msg.action === 'play') { const p = el.play(); if (p && p.catch) p.catch(() => {}); }
      else if (msg.action === 'toggle') {
        if (el.paused) { const p = el.play(); if (p && p.catch) p.catch(() => {}); } else el.pause();
      } else if (msg.action === 'seek' && isFinite(msg.time)) {
        el.currentTime = Math.max(0, msg.time);
      }
    } catch (e) { /* ignore */ }
  }

  // ---------- status ----------
  function status() {
    const el = mediaEl || pickMedia();
    const now = performance.now();
    return {
      type: 'status',
      listening,
      starting,
      ctxState: ctx ? ctx.state : 'none',
      worklet: usingWorklet,
      error: errorMsg,
      hasMedia: !!el,
      playing: !!(el && !el.paused && !el.ended),
      mediaTime: el ? el.currentTime : 0,
      duration: el && isFinite(el.duration) ? el.duration : 0,
      buffered: ctx && ringFill ? ringFill / ctx.sampleRate : 0,
      capacity: historySec,
      level: levelPeak,
      silent: !!(silentSince && now - silentSince > 3000),
      capturing: !!srcNode,
      source: sourceInfo()
    };
  }

  function ensureStatusTimer() {
    if (statusTimer) return;
    statusTimer = setInterval(() => {
      if (!ports.size) { clearInterval(statusTimer); statusTimer = null; return; }
      statusTick++;
      if (!listening && statusTick % 6) return;
      broadcast();
    }, 150);
  }

  function handle(msg, port) {
    if (!msg || typeof msg !== 'object') return;
    switch (msg.type) {
      case 'listen': {
        if (msg.historySec) {
          const h = clamp(Number(msg.historySec) || 45, MIN_HISTORY, MAX_HISTORY);
          if (h !== historySec) {
            historySec = h;
            if (listening && ctx) allocRing(Math.round(ctx.sampleRate * historySec));
          }
        }
        if (msg.on) startListening(); else stopListening();
        break;
      }
      case 'grab':
        safePost(port, grab(msg));
        break;
      case 'media':
        mediaControl(msg);
        break;
      case 'resume':
        if (ctx) ctx.resume().then(broadcast).catch(() => {});
        break;
      case 'status':
        safePost(port, status());
        break;
      default:
        break;
    }
  }

  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== 'loopcatcher') return;
    ports.add(port);
    port.onMessage.addListener((msg) => {
      try { handle(msg, port); } catch (e) { safePost(port, { type: 'error', message: String(e && e.message ? e.message : e) }); }
    });
    port.onDisconnect.addListener(() => {
      ports.delete(port);
      if (!ports.size) stopListening();
    });
    safePost(port, status());
    ensureStatusTimer();
  });

  // YouTube is a single-page app: re-check the player after in-app navigation.
  document.addEventListener('yt-navigate-finish', () => {
    setTimeout(() => { attachMedia(false); broadcast(); }, 400);
  });
})();
