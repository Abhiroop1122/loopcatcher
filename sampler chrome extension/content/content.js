// Loopcatcher content script.
// Listens to the page's main <video>/<audio> element (YouTube etc.) through
// HTMLMediaElement.captureStream() — the page keeps playing normally — and keeps
// a rolling buffer of the last N seconds so the side panel can "grab" a loop.
(() => {
  // One live copy per frame. A copy left in the page by an older or reloaded Loopcatcher has lost
  // its connection to the extension (chrome.runtime.id is gone), so a fresh copy takes over.
  // Older versions used a different flag and port name, so the panel never talks to them.
  const PORT = 'loopcatcher:2';
  const live = window.__loopcatcherCS2;
  if (typeof live === 'function' && live()) return;
  window.__loopcatcherCS2 = () => { try { return !!chrome.runtime.id; } catch (e) { return false; } };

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
  let stalled = false;
  let adShowing = false;
  let sourceStartTotal = 0; // totalFrames when the current track (video) began
  let dropFilter = null; // removes capture dropouts (see dropouts.js)
  let livePeaks = []; // ~100 peaks per second for the panel's live waveform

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
    msg.peaks = livePeaks;
    for (const p of ports) safePost(p, msg);
    levelPeak = 0;
    livePeaks = [];
  }

  function bytesToB64(arr) {
    const u8 = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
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
    if (dropFilter) dropFilter.reset();
    breaks.push(totalFrames);
    const oldest = totalFrames - ringCap;
    breaks = breaks.filter((b) => b > oldest);
  }

  // YouTube plays ads in the same <video> element; never record them.
  function isAd() {
    const p = document.querySelector('.html5-video-player');
    return !!(p && (p.classList.contains('ad-showing') || p.classList.contains('ad-interrupting')));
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
    if (livePeaks.length < 120) {
      const blk = Math.max(64, Math.round((ctx ? ctx.sampleRate : 44100) / 100));
      for (let o = 0; o < l.length; o += blk) {
        let p = 0;
        const e = Math.min(l.length, o + blk);
        for (let i = o; i < e; i += 2) {
          const a = Math.abs(l[i]);
          const b = Math.abs(r[i]);
          if (a > p) p = a;
          if (b > p) p = b;
        }
        livePeaks.push(Math.round(p * 1000) / 1000);
      }
    }

    const ad = isAd();
    if (ad !== adShowing) { adShowing = ad; markBreak(); }
    if (ad) return;
    const el = mediaEl;
    const now = performance.now();
    if (stalled) return; // buffering: the player is outputting silence/glitches
    const active = !!(el && !el.paused && !el.ended && el.readyState >= 2);
    if (active) {
      graceUntil = now + 250;
      if (pk < 1e-5) { if (!silentSince) silentSince = now; } else silentSince = 0;
    } else {
      silentSince = 0;
      if (now > graceUntil) return;
    }
    dropFilter.push(l, r);
    if (el) {
      lastChunkMediaTime = el.currentTime;
      lastRate = el.playbackRate || 1;
      lastChunkTotal = totalFrames;
    }
  }

  // ---------- capture ----------
  function onMediaBreak() { markBreak(); }
  function onWaiting() { if (!stalled) { stalled = true; markBreak(); } }
  function onPlaying() { if (stalled) { stalled = false; markBreak(); } }
  function onMediaSourceChange() {
    markBreak();
    setTimeout(() => attachMedia(true), 400);
  }

  function bindMedia(el) {
    el.addEventListener('seeking', onMediaBreak);
    el.addEventListener('play', onMediaBreak);
    el.addEventListener('waiting', onWaiting);
    el.addEventListener('playing', onPlaying);
    el.addEventListener('emptied', onMediaSourceChange);
    el.addEventListener('loadeddata', onMediaSourceChange);
  }

  function unbindMedia(el) {
    if (!el) return;
    el.removeEventListener('seeking', onMediaBreak);
    el.removeEventListener('play', onMediaBreak);
    el.removeEventListener('waiting', onWaiting);
    el.removeEventListener('playing', onPlaying);
    stalled = false;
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
    if (lastSourceKey && key !== lastSourceKey) { markBreak(); sourceStartTotal = totalFrames; }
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
      if (ctx.sampleRate > 48000) {
        // 96/192 kHz interfaces (common on Windows): 48 kHz is plenty and 2–4× lighter
        try { const c48 = new AudioContext({ latencyHint: 'playback', sampleRate: 48000 }); ctx.close(); ctx = c48; } catch (e) { /* keep the device rate */ }
      }
      allocRing(Math.round(ctx.sampleRate * historySec));
      totalFrames = 0;
      breaks = [];
      sourceStartTotal = 0;
      dropFilter = createDropoutFilter(ctx.sampleRate, writeRing);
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
        // without a click on the page resume() may never settle: don't wait on it
        await Promise.race([ctx.resume().catch(() => {}), new Promise((r) => setTimeout(r, 300))]);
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
      pcm: [L, R],
      breaks: br,
      sourceStart: Math.max(0, sourceStartTotal - startTotal),
      source: sourceInfo(),
      endMediaTime,
      rate: lastRate,
      duration: mediaEl && isFinite(mediaEl.duration) ? mediaEl.duration : 0
    };
  }

  // Sends a grab as 16-bit audio in ~6 s chunks: half the size of float32 and no single
  // giant message (45 s of stereo was one ~21 MB string before).
  const CHUNK_FRAMES = 1 << 18;
  function encodeI16(f32, scale) {
    const o = new Int16Array(f32.length);
    for (let i = 0; i < f32.length; i++) {
      const v = Math.round(f32[i] * scale);
      o[i] = v > 32767 ? 32767 : v < -32768 ? -32768 : v;
    }
    return o;
  }
  function sendGrab(msg, port) {
    const r = grab(msg);
    if (r.error) { safePost(port, r); return; }
    const [L, R] = r.pcm;
    delete r.pcm;
    let peak = 0;
    for (let i = 0; i < L.length; i++) {
      const a = Math.abs(L[i]);
      const b = Math.abs(R[i]);
      if (a > peak) peak = a;
      if (b > peak) peak = b;
    }
    const scale = peak > 1 ? 32767 / peak : 32767; // never clip a hot capture
    const parts = Math.ceil(L.length / CHUNK_FRAMES);
    for (let p = 0; p < parts; p++) {
      const a = p * CHUNK_FRAMES;
      const b = Math.min(L.length, a + CHUNK_FRAMES);
      safePost(port, { type: 'grab-chunk', id: r.id, part: p, l: bytesToB64(encodeI16(L.subarray(a, b), scale)), r: bytesToB64(encodeI16(R.subarray(a, b), scale)) });
    }
    safePost(port, { ...r, format: 'i16', scale, parts });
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
  // Players embedded from another site (Vimeo, Bandcamp, SoundCloud…) live in frames.
  // Report their origins so the panel can ask for them and connect to that frame.
  let embedCache = null;
  let embedAt = 0;
  function embedOrigins() {
    const now = performance.now();
    if (embedCache && now - embedAt < 2000) return embedCache;
    const out = new Set();
    try {
      for (const f of document.querySelectorAll('iframe[src]')) {
        try {
          const u = new URL(f.getAttribute('src'), location.href);
          if (!/^https?:$/.test(u.protocol) || u.origin === location.origin) continue;
          const r = f.getBoundingClientRect();
          if (r.width < 120 || r.height < 40) continue; // skip trackers and tiny widgets
          out.add(u.origin);
        } catch (e) { /* ignore */ }
      }
    } catch (e) { /* ignore */ }
    embedCache = [...out].slice(0, 6);
    embedAt = now;
    return embedCache;
  }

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
      ad: adShowing,
      stalled,
      rate: el ? el.playbackRate || 1 : 1,
      capturing: !!srcNode,
      dropouts: dropFilter ? dropFilter.stats.count : 0,
      embeds: el ? [] : embedOrigins(),
      top: window === window.top,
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
        sendGrab(msg, port);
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
    if (port.name !== PORT) return;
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
