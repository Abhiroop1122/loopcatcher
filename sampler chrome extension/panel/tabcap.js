// Fallback capture: the whole tab's audio through chrome.tabCapture, recorded in the panel.
// Used only when the page's player can't be read directly (cross-origin or protected media,
// players inside frames Loopcatcher may not enter). It needs the optional "tabCapture"
// permission, and Chrome only hands out a tab's audio after the user has invoked the
// extension on that tab (toolbar icon or shortcut).
// While it runs, Chrome mutes the tab's own output, so the captured audio is played back here.

export class TabCapture {
  constructor({ historySec = 45, onStatus = () => {} } = {}) {
    this.historySec = historySec;
    this.onStatus = onStatus;
    this.ctx = null;
    this.stream = null;
    this.tabId = null;
    this.title = '';
    this.listening = false;
    this.error = '';
    this.ringL = this.ringR = null;
    this.cap = 0;
    this.pos = 0;
    this.fill = 0;
    this.total = 0;
    this.level = 0;
    this.peaks = [];
    this.silentSince = 0;
    this.timer = null;
    this.dropFilter = null;
  }

  /** Asks for the permission (needs a click) and starts capturing tab `tabId`. */
  async start(tab, { createFilter } = {}) {
    this.stop();
    this.error = '';
    if (!chrome.tabCapture) {
      const ok = await chrome.permissions.request({ permissions: ['tabCapture'] }).catch(() => false);
      if (!ok) throw new Error('Tab audio needs your OK — Chrome asks once.');
    }
    if (!chrome.tabCapture || !chrome.tabCapture.getMediaStreamId) throw new Error('Reload the panel after allowing tab audio, then try again.');
    let id;
    try {
      id = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
    } catch (e) {
      const msg = String(e && e.message ? e.message : e);
      if (/invoked|activeTab/i.test(msg)) throw new Error('Chrome needs one click on the Loopcatcher toolbar icon while on this tab first — then press Tab audio again.');
      throw new Error('Chrome would not share this tab’s audio: ' + msg);
    }
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: id } },
      video: false
    });
    await this.attach(stream, tab, createFilter);
  }

  /** Records from any audio MediaStream (also used by the tests). */
  async attach(stream, tab = { id: null, title: '' }, createFilter = null) {
    this.stream = stream;
    this.tabId = tab.id;
    this.title = tab.title || '';
    let ctx = new AudioContext({ latencyHint: 'playback' });
    if (ctx.sampleRate > 48000) {
      try { const c48 = new AudioContext({ latencyHint: 'playback', sampleRate: 48000 }); ctx.close(); ctx = c48; } catch (e) { /* keep the device rate */ }
    }
    this.ctx = ctx;
    this.cap = Math.round(ctx.sampleRate * this.historySec);
    this.ringL = new Float32Array(this.cap);
    this.ringR = new Float32Array(this.cap);
    this.pos = this.fill = this.total = 0;
    const write = (l, r) => this.write(l, r);
    this.dropFilter = createFilter ? createFilter(ctx.sampleRate, write) : { push: write, reset() {}, stats: { count: 0 } };
    const src = ctx.createMediaStreamSource(stream);
    // Chrome mutes a captured tab: play it back so the user still hears the page
    this.monitor = ctx.createGain();
    src.connect(this.monitor);
    this.monitor.connect(ctx.destination);
    await ctx.audioWorklet.addModule(chrome.runtime.getURL('content/capture-worklet.js'));
    const node = new AudioWorkletNode(ctx, 'loopcatcher-capture', {
      numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 2,
      channelCountMode: 'explicit', channelInterpretation: 'speakers'
    });
    node.port.onmessage = (e) => this.chunk(e.data.l, e.data.r);
    const sink = ctx.createGain();
    sink.gain.value = 0;
    src.connect(node);
    node.connect(sink);
    sink.connect(ctx.destination);
    this.node = node;
    if (ctx.state !== 'running') await ctx.resume().catch(() => {});
    for (const t of stream.getAudioTracks()) t.addEventListener('ended', () => { this.error = 'Tab audio stopped.'; this.stop(); this.onStatus(this.status()); });
    this.listening = true;
    this.timer = setInterval(() => { this.onStatus(this.status()); }, 150);
  }

  /** Hear the tab (true) or not (false, e.g. while the loop plays); capture goes on either way. */
  setMonitor(on) {
    if (!this.monitor || !this.ctx) return;
    this.monitor.gain.setTargetAtTime(on ? 1 : 0, this.ctx.currentTime, 0.03);
  }

  chunk(l, r) {
    let pk = 0;
    for (let i = 0; i < l.length; i += 4) {
      const a = Math.abs(l[i]);
      const b = Math.abs(r[i]);
      if (a > pk) pk = a;
      if (b > pk) pk = b;
    }
    if (pk > this.level) this.level = pk;
    const now = performance.now();
    if (pk < 1e-5) { if (!this.silentSince) this.silentSince = now; } else this.silentSince = 0;
    if (this.peaks.length < 120) {
      const blk = Math.round(this.ctx.sampleRate / 100);
      for (let o = 0; o < l.length; o += blk) {
        let p = 0;
        for (let i = o, e = Math.min(l.length, o + blk); i < e; i += 2) p = Math.max(p, Math.abs(l[i]), Math.abs(r[i]));
        this.peaks.push(Math.round(p * 1000) / 1000);
      }
    }
    // the tab plays silence while paused: don't fill the buffer with it
    if (this.silentSince && now - this.silentSince > 300) return;
    this.dropFilter.push(l, r);
  }

  write(l, r) {
    const n = l.length;
    let i = 0;
    while (i < n) {
      const take = Math.min(n - i, this.cap - this.pos);
      this.ringL.set(l.subarray(i, i + take), this.pos);
      this.ringR.set(r.subarray(i, i + take), this.pos);
      this.pos = (this.pos + take) % this.cap;
      i += take;
    }
    this.fill = Math.min(this.cap, this.fill + n);
    this.total += n;
  }

  status() {
    const playing = !!(this.listening && !this.silentSince);
    const st = {
      type: 'status', listening: this.listening, starting: false, ctxState: this.ctx ? this.ctx.state : 'none',
      worklet: true, error: this.error, hasMedia: true, playing, mediaTime: 0, duration: 0,
      buffered: this.ctx && this.fill ? this.fill / this.ctx.sampleRate : 0, capacity: this.historySec,
      level: this.level, silent: false, ad: false, stalled: false, rate: 1, capturing: this.listening,
      dropouts: this.dropFilter ? this.dropFilter.stats.count : 0, tabAudio: true,
      source: { title: this.title || 'Tab audio', artist: '', site: '', url: '', key: 'tab:' + this.tabId },
      peaks: this.peaks
    };
    this.peaks = [];
    this.level = 0;
    return st;
  }

  /** Same shape as the content script's grab result (pcm as Float32 channels). */
  grab(seconds) {
    if (!this.listening || !this.fill) throw new Error('Nothing captured yet — let it play for a few seconds.');
    const sr = this.ctx.sampleRate;
    const n = Math.min(this.fill, Math.round(seconds * sr));
    if (n < sr * 0.25) throw new Error('Only silence captured so far — press play.');
    const L = new Float32Array(n);
    const R = new Float32Array(n);
    const start = (((this.pos - n) % this.cap) + this.cap) % this.cap;
    const first = Math.min(n, this.cap - start);
    L.set(this.ringL.subarray(start, start + first), 0);
    R.set(this.ringR.subarray(start, start + first), 0);
    if (first < n) {
      L.set(this.ringL.subarray(0, n - first), first);
      R.set(this.ringR.subarray(0, n - first), first);
    }
    return { sr, length: n, L, R, breaks: [], sourceStart: 0, source: this.status().source, endMediaTime: null, rate: 1, duration: 0 };
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
    if (this.stream) for (const t of this.stream.getTracks()) { try { t.stop(); } catch (e) { /* ignore */ } }
    this.stream = null;
    if (this.node) { try { this.node.port.onmessage = null; this.node.disconnect(); } catch (e) { /* ignore */ } }
    this.node = null;
    this.monitor = null;
    if (this.ctx) { try { this.ctx.close(); } catch (e) { /* ignore */ } }
    this.ctx = null;
    this.listening = false;
    this.ringL = this.ringR = null;
    this.fill = 0;
  }
}
