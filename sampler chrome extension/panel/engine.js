// Audio engine: loop/stem playback, sequencer voices, effects chain, filter automation,
// and offline rendering for export. The same graph builders are used live and offline.
import { pcmLen } from './dsp.js';
import { mulberry32, notesByStep } from './sequencer.js';

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

export const STEM_NAMES = ['drums', 'bass', 'vocals', 'melody'];

export const DELAY_DIVS = [
  { id: '1/16', beats: 0.25 },
  { id: '1/8', beats: 0.5 },
  { id: '1/8d', beats: 0.75 },
  { id: '1/4', beats: 1 },
  { id: '1/4d', beats: 1.5 },
  { id: '1/2', beats: 2 }
];

export const AUTO_PRESETS = [
  { id: 'off', name: 'No sweep' },
  { id: 'acid', name: 'Acid Swirl' },
  { id: 'dub', name: 'Dub Sweep' },
  { id: 'rise', name: 'Slow Rise' },
  { id: 'fall', name: 'Drop Fall' },
  { id: 'wobble', name: 'Wobble 1/8' },
  { id: 'triplet', name: 'Triplet Wobble' },
  { id: 'gate', name: 'Gate Chop' },
  { id: 'breathe', name: 'Breathe' }
];

export function defaultFx() {
  return {
    enabled: true,
    sat: { on: false, drive: 4 },
    delay: { on: false, wet: 0.23, fb: 0.38, div: '1/8d' },
    reverb: { on: false, wet: 0.27, size: 2.2 },
    filter: { on: false, type: 'lowpass', freq: 1800, q: 3, auto: { preset: 'off', bars: 4, range: 1 } }
  };
}

export function cloneFx(fx) {
  return JSON.parse(JSON.stringify(fx));
}

function autoShape(id, u, beats) {
  const TAU = Math.PI * 2;
  switch (id) {
    case 'acid': return 0.5 + 0.5 * Math.sin(TAU * u * 2 - Math.PI / 2);
    case 'dub': return 0.5 - 0.5 * Math.cos(TAU * u);
    case 'rise': return u;
    case 'fall': return 1 - u;
    case 'wobble': return 0.5 + 0.5 * Math.sin(TAU * u * beats * 2);
    case 'triplet': return 0.5 + 0.5 * Math.sin(TAU * u * beats * 3);
    case 'gate': return Math.floor(u * beats * 4 + 1e-6) % 2 === 0 ? 1 : 0;
    case 'breathe': return 0.5 - 0.5 * Math.cos(TAU * u * (beats / 4));
    default: return 0.5;
  }
}

/** Filter cutoff for automation phase u (0..1) of a cycle of `beats` beats. */
export function autoFreq(filter, u, beats) {
  const v = autoShape(filter.auto.preset, u, beats);
  const oct = (v - 0.5) * 5 * (filter.auto.range || 1);
  return clamp(filter.freq * Math.pow(2, oct), 25, 19000);
}

const curveCache = new Map();
function satCurve(drive) {
  const k = Math.round(drive * 10) / 10;
  if (curveCache.has(k)) return curveCache.get(k);
  const n = 2048;
  const c = new Float32Array(n);
  const t = Math.tanh(k);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    c[i] = Math.tanh(k * x) / t;
  }
  curveCache.set(k, c);
  return c;
}

function makeIR(ctx, seconds) {
  const sr = ctx.sampleRate;
  const len = Math.max(64, Math.floor(sr * seconds));
  const pre = Math.floor(sr * 0.012);
  const ab = ctx.createBuffer(2, len + pre, sr);
  const rng = mulberry32(1234567);
  for (let c = 0; c < 2; c++) {
    const d = ab.getChannelData(c);
    let lp = 0;
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      const env = Math.exp((-6.9 * t) / seconds);
      const k = Math.max(0.08, 0.85 - 0.7 * (t / seconds));
      lp += (rng() * 2 - 1 - lp) * k;
      d[pre + i] = lp * env;
    }
    for (let e = 0; e < 6; e++) {
      const idx = pre + Math.floor(sr * (0.005 + rng() * 0.045));
      if (idx < d.length) d[idx] += (rng() * 0.6 + 0.2) * (rng() < 0.5 ? -1 : 1);
    }
  }
  return ab;
}

export function buildFxChain(ctx) {
  const n = {};
  n.input = ctx.createGain();
  // saturation
  n.satDry = ctx.createGain();
  n.satWet = ctx.createGain();
  n.shaper = ctx.createWaveShaper();
  n.shaper.oversample = '4x';
  n.satOut = ctx.createGain();
  n.input.connect(n.satDry); n.satDry.connect(n.satOut);
  n.input.connect(n.shaper); n.shaper.connect(n.satWet); n.satWet.connect(n.satOut);
  // filter
  n.filter = ctx.createBiquadFilter();
  n.fDry = ctx.createGain();
  n.fWet = ctx.createGain();
  n.fOut = ctx.createGain();
  n.satOut.connect(n.fDry); n.fDry.connect(n.fOut);
  n.satOut.connect(n.filter); n.filter.connect(n.fWet); n.fWet.connect(n.fOut);
  // delay (send)
  n.dSend = ctx.createGain();
  n.delay = ctx.createDelay(4);
  n.dTone = ctx.createBiquadFilter();
  n.dTone.type = 'lowpass';
  n.dTone.frequency.value = 5000;
  n.dFb = ctx.createGain();
  n.dOut = ctx.createGain();
  n.fOut.connect(n.dSend); n.dSend.connect(n.delay); n.delay.connect(n.dTone);
  n.dTone.connect(n.dFb); n.dFb.connect(n.delay); n.dTone.connect(n.dOut);
  // reverb (send)
  n.rSend = ctx.createGain();
  n.conv = ctx.createConvolver();
  n.rOut = ctx.createGain();
  n.fOut.connect(n.rSend); n.rSend.connect(n.conv); n.conv.connect(n.rOut);
  // sum + global bypass
  n.sum = ctx.createGain();
  n.fOut.connect(n.sum); n.dOut.connect(n.sum); n.rOut.connect(n.sum);
  n.bypass = ctx.createGain();
  n.chainGain = ctx.createGain();
  n.output = ctx.createGain();
  n.input.connect(n.bypass); n.bypass.connect(n.output);
  n.sum.connect(n.chainGain); n.chainGain.connect(n.output);
  n.irSize = 0;
  n.curveDrive = 0;
  return n;
}

export function applyFx(n, ctx, fx, bpm, immediate = false, skipFreq = false) {
  const now = ctx.currentTime;
  const set = (param, v) => {
    if (!isFinite(v)) return;
    if (immediate) { param.cancelScheduledValues(0); param.value = v; }
    else param.setTargetAtTime(v, now, 0.015);
  };
  const on = !!fx.enabled;
  set(n.bypass.gain, on ? 0 : 1);
  set(n.chainGain.gain, on ? 1 : 0);

  const s = fx.sat;
  if (n.curveDrive !== s.drive) { n.shaper.curve = satCurve(s.drive); n.curveDrive = s.drive; }
  set(n.satWet.gain, s.on ? 1 / (1 + (s.drive - 1) * 0.1) : 0);
  set(n.satDry.gain, s.on ? 0 : 1);

  const f = fx.filter;
  if (n.filter.type !== f.type) n.filter.type = f.type;
  set(n.filter.Q, f.q);
  if (!skipFreq) set(n.filter.frequency, f.freq);
  set(n.fWet.gain, f.on ? 1 : 0);
  set(n.fDry.gain, f.on ? 0 : 1);

  const d = fx.delay;
  const div = DELAY_DIVS.find((x) => x.id === d.div) || DELAY_DIVS[2];
  set(n.delay.delayTime, Math.min(3.9, (div.beats * 60) / (bpm || 120)));
  set(n.dFb.gain, clamp(d.fb, 0, 0.9));
  set(n.dSend.gain, d.on ? d.wet : 0);

  const r = fx.reverb;
  if (Math.abs(n.irSize - r.size) > 0.01) { n.conv.buffer = makeIR(ctx, r.size); n.irSize = r.size; }
  set(n.rSend.gain, r.on ? r.wet * 1.5 : 0);
}

// ---------------------------------------------------------------- voices
let gritCurve = null;
function getGrit() {
  if (!gritCurve) {
    gritCurve = new Float32Array(1024);
    for (let i = 0; i < 1024; i++) { const x = (i / 1023) * 2 - 1; gritCurve[i] = Math.tanh(2.2 * x) / Math.tanh(2.2); }
  }
  return gritCurve;
}

const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);

let safetyCurve = null;
// Input is pre-scaled by 0.5, so the curve spans -2..+2 full scale: linear up to 0.9,
// then a smooth knee that never exceeds 1.0.
function getSafetyCurve() {
  if (!safetyCurve) {
    const n = 4096;
    safetyCurve = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const x = ((i / (n - 1)) * 2 - 1) * 2;
      const a = Math.abs(x);
      const y = a <= 0.9 ? a : 0.9 + 0.1 * Math.tanh((a - 0.9) / 0.1);
      safetyCurve[i] = Math.sign(x) * Math.min(1, y);
    }
  }
  return safetyCurve;
}

export function playVoice(ctx, dest, inst, midi, vel, t, dur, shot) {
  dur = Math.max(0.03, dur);
  if (inst === 'oneshot' && shot && shot.ab) {
    const s = ctx.createBufferSource();
    s.buffer = shot.ab;
    s.playbackRate.value = clamp(Math.pow(2, (midi - shot.root) / 12), 0.0625, 16);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vel, t + 0.003);
    g.gain.setValueAtTime(vel, t + dur);
    g.gain.linearRampToValueAtTime(0, t + dur + 0.04);
    s.connect(g); g.connect(dest);
    s.start(t);
    s.stop(t + dur + 0.06);
    return;
  }
  const f = mtof(midi);
  if (inst === '808') {
    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(f * 2.2, t);
    o.frequency.exponentialRampToValueAtTime(f, t + 0.045);
    const sh = ctx.createWaveShaper();
    sh.curve = getGrit();
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vel * 0.85, t + 0.004);
    g.gain.setTargetAtTime(0, t + Math.max(0.05, dur * 0.6), Math.max(0.05, dur * 0.35));
    o.connect(sh); sh.connect(g); g.connect(dest);
    o.start(t);
    o.stop(t + dur * 0.6 + Math.max(0.05, dur * 0.35) * 6 + 0.05);
    return;
  }
  if (inst === 'pad') {
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = Math.min(9000, f * 6 + 800);
    lp.Q.value = 0.7;
    const g = ctx.createGain();
    const end = t + dur;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vel * 0.16, t + 0.06);
    g.gain.setValueAtTime(vel * 0.16, end);
    g.gain.linearRampToValueAtTime(0, end + 0.35);
    lp.connect(g); g.connect(dest);
    for (const det of [-9, 0, 9]) {
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.value = f;
      o.detune.value = det;
      o.connect(lp);
      o.start(t);
      o.stop(end + 0.4);
    }
    return;
  }
  // pluck (default synth)
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.Q.value = 2.5;
  lp.frequency.setValueAtTime(Math.min(14000, f * 16), t);
  lp.frequency.exponentialRampToValueAtTime(Math.max(180, f * 1.5), t + 0.28);
  const g = ctx.createGain();
  const rel = Math.max(0.18, dur);
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(vel * 0.32, t + 0.003);
  g.gain.setTargetAtTime(0, t + 0.01, rel * 0.35);
  lp.connect(g); g.connect(dest);
  for (const [type, det] of [['sawtooth', 0], ['square', 7]]) {
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.value = f;
    o.detune.value = det;
    o.connect(lp);
    o.start(t);
    o.stop(t + rel * 2.2 + 0.05);
  }
}

// ---------------------------------------------------------------- pads (slices of the loop)
export const PAD_DEFAULT = { pitch: 0, gain: 1, rev: false, atk: 0, rel: 1000, choke: 0, mode: 'oneshot' };
const revCache = new WeakMap();
function reversedAB(ab) {
  let r = revCache.get(ab);
  if (!r) {
    r = new AudioBuffer({ numberOfChannels: ab.numberOfChannels, length: ab.length, sampleRate: ab.sampleRate });
    for (let c = 0; c < ab.numberOfChannels; c++) {
      const d = ab.getChannelData(c).slice().reverse();
      r.copyToChannel(d, c);
    }
    revCache.set(ab, r);
  }
  return r;
}

/**
 * Plays one pad (a slice of the loop) at time t.
 * items: [[AudioBuffer, gain]] (the loop, or its stems). slice: { a, b } in seconds.
 * gateDur: note length in seconds (gate mode stops there). chokes: Map group -> voice.
 * Returns a voice { env, end, srcs } so a held pad can be released.
 */
export function playPadVoice(ctx, dest, items, slice, params, t, vel = 1, gateDur = null, chokes = null) {
  if (!slice || !items.length) return null;
  const p = { ...PAD_DEFAULT, ...(params || {}) };
  const rate = Math.pow(2, clamp(p.pitch, -24, 24) / 12);
  const srcDur = Math.max(0.005, slice.b - slice.a);
  let dur = srcDur / rate;
  if (p.mode === 'gate' && gateDur != null) dur = Math.min(dur, Math.max(0.02, gateDur));
  const atk = Math.min(Math.max(0.002, p.atk / 1000), dur * 0.5);
  const amp = clamp(vel * p.gain, 0, 2);
  const shape = ctx.createGain();
  shape.gain.setValueAtTime(0, t);
  shape.gain.linearRampToValueAtTime(amp, t + atk);
  if (p.rel < 1000) shape.gain.setTargetAtTime(0, t + atk, Math.max(0.001, p.rel / 1000 / 6.9));
  const env = ctx.createGain(); // end fade, choke and release live here
  const fade = Math.min(0.006, dur * 0.3);
  env.gain.setValueAtTime(1, t);
  env.gain.setValueAtTime(1, t + dur - fade);
  env.gain.linearRampToValueAtTime(0, t + dur);
  shape.connect(env);
  env.connect(dest);
  if (chokes && p.choke) {
    const prev = chokes.get(p.choke);
    if (prev && prev.end > t) {
      prev.env.gain.cancelScheduledValues(t);
      prev.env.gain.setTargetAtTime(0, t, 0.004);
    }
  }
  const srcs = [];
  for (const [ab, gain] of items) {
    if (!gain) continue;
    const buf = p.rev ? reversedAB(ab) : ab;
    const off = p.rev ? ab.duration - slice.b : slice.a;
    const s = ctx.createBufferSource();
    s.buffer = buf;
    s.playbackRate.value = rate;
    const sg = ctx.createGain();
    sg.gain.value = gain;
    s.connect(sg); sg.connect(shape);
    s.start(t, clamp(off, 0, Math.max(0, ab.duration - 0.001)));
    s.stop(t + dur + 0.02);
    srcs.push(s);
  }
  const voice = { env, end: t + dur, srcs, ctx };
  if (chokes && p.choke) chokes.set(p.choke, voice);
  return voice;
}

export function releasePadVoice(v, at = null) {
  if (!v) return;
  const t = Math.max(at ?? v.ctx.currentTime, v.ctx.currentTime);
  if (t >= v.end) return;
  v.env.gain.cancelScheduledValues(t);
  v.env.gain.setTargetAtTime(0, t, 0.012);
  for (const s of v.srcs) { try { s.stop(t + 0.1); } catch (e) { /* ignore */ } }
  v.end = t;
}

/** One cycle of the pattern timeline: the current pattern, or A→B→C→D when chained. */
export function seqTimeline(seq) {
  const pats = seq.chain && seq.chain.length ? seq.chain : [{ notes: seq.notes, kit: seq.kit, bars: seq.bars }];
  let start = 0;
  const out = pats.map((p, i) => {
    const steps = (p.bars || 2) * 16;
    const r = { i, start, steps, notes: notesByStep(p.notes || [], steps), kit: notesByStep(p.kit || [], steps), count: (p.notes || []).length + (p.kit || []).length };
    start += steps;
    return r;
  });
  return { pats: out, total: Math.max(1, start), count: out.reduce((a, p) => a + p.count, 0) };
}

function locate(tl, n) {
  const g = ((n % tl.total) + tl.total) % tl.total;
  for (const p of tl.pats) if (g < p.start + p.steps) return { p, s: g - p.start };
  return { p: tl.pats[0], s: 0 };
}

/** Timing offset (in steps) and velocity factor for step s, from swing or the loop's groove. */
function feel(seq, s) {
  const g = seq.groove;
  if (g && seq.grooveAmt > 0) {
    const k = s % 16;
    return { off: (g.off[k] || 0) * seq.grooveAmt, vel: 1 + ((g.vel[k] ?? 1) - 1) * seq.grooveAmt };
  }
  return { off: s % 2 === 1 ? seq.swing * 0.5 : 0, vel: 1 };
}

// ---------------------------------------------------------------- engine
export class Engine {
  constructor() {
    this.ctx = null;
    this.fx = defaultFx();
    this.loop = null;         // { pcm, beats, bpm }
    this.loopAB = null;
    this.stemABs = null;      // { drums: AudioBuffer, ... }
    this.stemGain = { drums: 1, bass: 1, vocals: 1, melody: 1 };
    this.loopLevel = 1;
    this.masterLevel = 0.85;
    this.seq = {
      notes: [], kit: [], bars: 2, enabled: false, inst: 'oneshot', swing: 0.1, humanize: 0.15,
      level: 0.8, octave: 0, tone: { cutoff: 16000, q: 0.7 }, chain: null, groove: null, grooveAmt: 0
    };
    this.tl = seqTimeline(this.seq);
    this.pads = { slices: [], params: [] };
    this.chokes = new Map();
    this.held = new Map();
    this.recSkip = new Set();
    this.shot = null;         // { ab, root }
    this.fallbackBpm = 120;
    this.playing = false;
    this.t0 = 0;
    this.loopNodes = [];
    this.timer = null;
    this.seqNext = 0;
    this.autoIdx = 0;
    this.seqGate = null;
    this.loopGate = null;
    this.handGates = {};      // pads and previews played by hand: { pad, seq } — Stop fades them out
    this.shotVoice = null;    // the one-shot preview (one at a time)
    this.onSound = null;      // called whenever this engine starts making sound
    this.listeners = new Set();
  }

  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit() { for (const fn of this.listeners) { try { fn(this); } catch (e) { console.error(e); } } }

  ensure() {
    if (this.ctx) return this.ctx;
    let ctx = new AudioContext({ latencyHint: 'interactive' });
    if (ctx.sampleRate > 48000) {
      // 96/192 kHz interfaces: run (and decode files) at 48 kHz — the same sound for a fraction of the work
      try { const c48 = new AudioContext({ latencyHint: 'interactive', sampleRate: 48000 }); ctx.close(); ctx = c48; } catch (e) { /* keep the device rate */ }
    }
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.gain.value = this.masterLevel;
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 4096;
    this.analyser.smoothingTimeConstant = 0.8;
    this.chain = buildFxChain(ctx);
    applyFx(this.chain, ctx, this.fx, this.bpm(), true);
    this.loopBus = ctx.createGain();
    this.loopBus.gain.value = this.loopLevel;
    this.padBus = ctx.createGain();
    this.padBus.gain.value = this.loopLevel;
    this.seqBus = ctx.createGain();
    this.seqBus.gain.value = this.seq.level;
    this.kitBus = ctx.createGain();
    this.kitBus.gain.value = this.seq.level;
    this.kitBus.connect(this.chain.input);
    this.seqTone = ctx.createBiquadFilter();
    this.seqTone.type = 'lowpass';
    this.seqTone.frequency.value = this.seq.tone.cutoff;
    this.seqTone.Q.value = this.seq.tone.q;
    this.loopBus.connect(this.chain.input);
    this.padBus.connect(this.chain.input);
    this.seqBus.connect(this.seqTone);
    this.seqTone.connect(this.chain.input);
    this.chain.output.connect(this.master);
    this.safetyIn = ctx.createGain();
    this.safetyIn.gain.value = 0.5;
    this.safety = ctx.createWaveShaper();
    this.safety.curve = getSafetyCurve();
    this.master.connect(this.safetyIn);
    this.safetyIn.connect(this.safety);
    this.safety.connect(this.analyser);
    this.analyser.connect(ctx.destination);
    return ctx;
  }

  resume() {
    const ctx = this.ensure();
    this.lastSoundAt = performance.now();
    if (!this.idleTimer) this.idleTimer = setInterval(() => this.idleCheck(), 4000);
    if (ctx.state !== 'running') ctx.resume().then(() => { this.idleSuspended = false; }, () => {});
    return ctx;
  }

  toAB(pcm) {
    const len = Math.max(1, pcmLen(pcm));
    const ab = new AudioBuffer({ numberOfChannels: pcm.ch.length, length: len, sampleRate: pcm.sr });
    pcm.ch.forEach((c, i) => ab.copyToChannel(c, i));
    return ab;
  }

  bpm() { return this.loop ? this.loop.bpm : this.fallbackBpm; }
  beatSec() { return 60 / this.bpm(); }
  barSec() { return 240 / this.bpm(); }
  loopDur() { return this.loopAB ? this.loopAB.duration : 0; }

  // ---- loop / stems
  setLoop(pcm, beats) {
    if (!pcm) {
      this.loop = null;
      this.loopAB = null;
      this.stemABs = null;
      if (this.playing) { if (this.hasSeq()) this.play(); else this.stop(); }
      this.applyFx();
      return;
    }
    const dur = pcmLen(pcm) / pcm.sr;
    this.loop = { pcm, beats, bpm: (beats * 60) / dur };
    this.loopAB = this.toAB(pcm);
    this.stemABs = null;
    this.applyFx();
    if (this.playing) this.play();
    this.emit();
  }

  setBeats(beats) {
    if (!this.loop) return;
    const dur = pcmLen(this.loop.pcm) / this.loop.pcm.sr;
    this.loop.beats = beats;
    this.loop.bpm = (beats * 60) / dur;
    this.applyFx();
    if (this.playing) this.play();
    this.emit();
  }

  setStems(stems) {
    if (!stems) this.stemABs = null;
    else {
      this.stemABs = {};
      for (const k of STEM_NAMES) if (stems[k]) this.stemABs[k] = this.toAB(stems[k]);
    }
    if (this.playing) this.play();
  }

  setStemGains(g) {
    Object.assign(this.stemGain, g);
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    for (const node of this.loopNodes) {
      if (node.name && node.g) node.g.gain.setTargetAtTime(this.stemGain[node.name] ?? 1, now, 0.01);
    }
  }

  setLoopLevel(v) {
    this.loopLevel = v;
    if (this.ctx) {
      this.loopBus.gain.setTargetAtTime(v, this.ctx.currentTime, 0.02);
      this.padBus.gain.setTargetAtTime(v, this.ctx.currentTime, 0.02);
    }
  }

  setMaster(v) {
    this.masterLevel = v;
    if (this.ctx) this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.02);
  }

  // ---- effects
  setFx(fx) {
    this.fx = fx;
    this.applyFx();
  }

  applyFx() {
    if (!this.ctx) return;
    applyFx(this.chain, this.ctx, this.fx, this.bpm(), false, this.playing && this.autoActive());
    this.resetAutomation();
  }

  autoActive() {
    const f = this.fx.filter;
    return !!(this.fx.enabled && f.on && f.auto && f.auto.preset !== 'off');
  }

  autoDt() { return this.barSec() / 32; }

  autoFreqAt(tRel) {
    const a = this.fx.filter.auto;
    const cyc = a.bars * this.barSec();
    const u = (((tRel % cyc) + cyc) % cyc) / cyc;
    return autoFreq(this.fx.filter, u, a.bars * 4);
  }

  resetAutomation() {
    if (!this.ctx) return;
    const p = this.chain.filter.frequency;
    const now = this.ctx.currentTime;
    p.cancelScheduledValues(now);
    if (this.playing && this.autoActive()) {
      p.setValueAtTime(this.autoFreqAt(now - this.t0), now);
      this.autoIdx = Math.max(0, Math.ceil((now - this.t0) / this.autoDt()));
    } else {
      p.setValueAtTime(p.value, now);
      p.setTargetAtTime(this.fx.filter.freq, now, 0.02);
    }
  }

  // ---- pads
  padItems() {
    if (!this.loopAB) return [];
    return this.stemABs ? STEM_NAMES.filter((k) => this.stemABs[k]).map((k) => [this.stemABs[k], this.stemGain[k]]) : [[this.loopAB, 1]];
  }

  setPads(patch) { Object.assign(this.pads, patch); }

  /** Plays pad i now (from a click or key). Returns the voice so gate pads can be released. */
  hitPad(i, vel = 1) {
    const sl = this.pads.slices[i];
    if (!sl || !this.loopAB) return null;
    const ctx = this.resume();
    this.sound();
    const v = playPadVoice(ctx, this.handGate('pad'), this.padItems(), sl, this.pads.params[i], ctx.currentTime + 0.005, vel, null, this.chokes);
    const p = { ...PAD_DEFAULT, ...(this.pads.params[i] || {}) };
    if (v && p.mode === 'gate') this.held.set(i, v);
    return v;
  }

  releasePad(i) {
    const v = this.held.get(i);
    if (v) { releasePadVoice(v); this.held.delete(i); }
  }

  /**
   * Records a pad hit into the playing pattern's kit track, quantized to the nearest 16th.
   * Returns { pat, step } (pattern index in the chain, step inside it) or null when stopped.
   */
  recordPos() {
    if (!this.playing || !this.ctx) return null;
    const stepDur = this.barSec() / 16;
    const n = Math.max(0, Math.round((this.ctx.currentTime + 0.005 - this.t0) / stepDur));
    const { p, s } = locate(this.tl, n);
    return { pat: p.i, step: s, n };
  }

  /** The step the recorded note lands on may still be ahead: don't play it twice. */
  skipOnce(n, pad) { this.recSkip.add(n + ':' + pad); }

  // ---- sequencer
  hasSeq() { return this.seq.enabled && this.tl.count > 0; }

  setSeq(patch) {
    const wasEnabled = this.seq.enabled;
    Object.assign(this.seq, patch);
    this.tl = seqTimeline(this.seq);
    if (this.ctx) {
      const now = this.ctx.currentTime;
      this.seqBus.gain.setTargetAtTime(this.seq.level, now, 0.02);
      this.kitBus.gain.setTargetAtTime(this.seq.level, now, 0.02);
      this.seqTone.frequency.setTargetAtTime(this.seq.tone.cutoff, now, 0.02);
      this.seqTone.Q.setTargetAtTime(this.seq.tone.q, now, 0.02);
      if (this.playing && this.seq.enabled && !wasEnabled) {
        const stepDur = this.barSec() / 16;
        this.seqNext = Math.max(this.seqNext, Math.ceil((now - this.t0) / stepDur));
      }
    }
  }

  setShot(pcm, root) {
    if (!pcm) { this.shot = null; return; }
    this.shot = { ab: this.toAB(pcm), root };
  }

  setShotRoot(root) { if (this.shot) this.shot.root = root; }

  // ---- hand-played sounds (pads, previews, note auditions)
  sound() { if (this.onSound) { try { this.onSound(); } catch (e) { /* ignore */ } } }

  /** Gate for sounds started by hand; a fresh one is made after each Stop. */
  handGate(kind) {
    const ctx = this.ensure();
    let g = this.handGates[kind];
    if (!g) {
      g = ctx.createGain();
      g.connect(kind === 'seq' ? this.seqBus : this.padBus);
      this.handGates[kind] = g;
    }
    return g;
  }

  /** Fades out every pad, preview and audition that is still ringing. */
  silenceHand() {
    const ctx = this.ctx;
    if (!ctx) return;
    const now = ctx.currentTime;
    for (const k of Object.keys(this.handGates)) {
      const g = this.handGates[k];
      g.gain.cancelScheduledValues(now);
      g.gain.setValueAtTime(g.gain.value, now);
      g.gain.linearRampToValueAtTime(0, now + 0.012);
      setTimeout(() => { try { g.disconnect(); } catch (e) { /* ignore */ } }, 250);
    }
    this.handGates = {};
    this.held.clear();
    if (this.shotVoice) { try { this.shotVoice.stop(now + 0.02); } catch (e) { /* ignore */ } }
    this.shotVoice = null;
  }

  /** The main Stop: transport, pattern, pads and previews — everything this engine plays. */
  stopAll() {
    if (this.playing) this.stop();
    this.silenceHand();
    this.emit();
  }

  /** Plays one note of the pattern instrument (piano-roll clicks). */
  audition(midi, vel = 0.8, dur = 0.22) {
    const ctx = this.resume();
    this.sound();
    playVoice(ctx, this.handGate('seq'), this.seq.inst, midi + 12 * this.seq.octave, vel, ctx.currentTime + 0.01, dur, this.shot);
  }

  // ---- transport
  play() {
    if (!this.loopAB && !this.hasSeq()) return false;
    const ctx = this.resume();
    this.sound();
    this.stopNodes();
    this.fadeGates(); // a restart (new tempo, stems…) must not leave notes of the old run sounding
    this.t0 = ctx.currentTime + 0.05;
    this.playing = true;
    this.startNodes(this.t0);
    this.seqGate = ctx.createGain();
    this.seqGate.connect(this.seqBus);
    this.kitGate = ctx.createGain();
    this.kitGate.connect(this.kitBus);
    this.chokes = new Map();
    this.recSkip.clear();
    this.seqNext = 0;
    this.autoIdx = 0;
    applyFx(this.chain, ctx, this.fx, this.bpm(), false, this.autoActive());
    this.resetAutomation();
    clearInterval(this.timer);
    this.timer = setInterval(() => this.tick(), 25);
    this.tick();
    this.emit();
    return true;
  }

  stop() {
    this.playing = false;
    clearInterval(this.timer);
    this.timer = null;
    this.stopNodes();
    this.fadeGates();
    this.resetAutomation();
    this.lastSoundAt = performance.now();
    this.emit();
  }

  /** Fades out and drops the pattern and kit gates (and every note already scheduled on them). */
  fadeGates() {
    for (const k of ['seqGate', 'kitGate']) {
      const g = this[k];
      this[k] = null;
      if (!g || !this.ctx) continue;
      const now = this.ctx.currentTime;
      g.gain.cancelScheduledValues(now);
      g.gain.setValueAtTime(g.gain.value, now);
      g.gain.linearRampToValueAtTime(0, now + 0.012);
      setTimeout(() => { try { g.disconnect(); } catch (e) { /* ignore */ } }, 300);
    }
  }

  /** After a while of silence the audio thread is put to sleep (it wakes on the next sound). */
  idleCheck() {
    const ctx = this.ctx;
    if (!ctx || this.playing || ctx.state !== 'running') return;
    if (performance.now() - (this.lastSoundAt || 0) < 12000) return;
    this.idleSuspended = true;
    ctx.suspend().catch(() => {});
  }

  /** True when Chrome is holding audio back (not when Loopcatcher put it to sleep itself). */
  blocked() { return !!this.ctx && this.ctx.state !== 'running' && !this.idleSuspended; }

  toggle() { if (this.playing) this.stop(); else this.play(); return this.playing; }

  startNodes(when) {
    if (!this.loopAB) return;
    const ctx = this.ctx;
    const gate = ctx.createGain();
    gate.gain.setValueAtTime(0, when);
    gate.gain.linearRampToValueAtTime(1, when + 0.004);
    gate.connect(this.loopBus);
    this.loopGate = gate;
    if (this.stemABs) {
      for (const name of STEM_NAMES) {
        const ab = this.stemABs[name];
        if (!ab) continue;
        const s = ctx.createBufferSource();
        s.buffer = ab;
        s.loop = true;
        const g = ctx.createGain();
        g.gain.value = this.stemGain[name] ?? 1;
        s.connect(g); g.connect(gate);
        s.start(when);
        this.loopNodes.push({ s, g, name });
      }
    } else {
      const s = ctx.createBufferSource();
      s.buffer = this.loopAB;
      s.loop = true;
      s.connect(gate);
      s.start(when);
      this.loopNodes.push({ s });
    }
  }

  stopNodes() {
    const nodes = this.loopNodes;
    const gate = this.loopGate;
    this.loopNodes = [];
    this.loopGate = null;
    if (!nodes.length) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const end = now + 0.012;
    if (gate) {
      gate.gain.cancelScheduledValues(now);
      gate.gain.setValueAtTime(gate.gain.value, now);
      gate.gain.linearRampToValueAtTime(0, end);
    }
    for (const n of nodes) {
      try { n.s.stop(end + 0.005); } catch (e) { /* ignore */ }
    }
    setTimeout(() => {
      for (const n of nodes) {
        try { n.s.disconnect(); } catch (e) { /* ignore */ }
        if (n.g) { try { n.g.disconnect(); } catch (e) { /* ignore */ } }
      }
      if (gate) { try { gate.disconnect(); } catch (e) { /* ignore */ } }
    }, 80);
  }

  shotRef() { return this.shot; }

  tick() {
    if (!this.playing || !this.ctx) return;
    if (!this.loopAB && !this.hasSeq()) { this.stop(); return; } // the last note was deleted
    this.lastSoundAt = performance.now();
    const now = this.ctx.currentTime;
    const horizon = now + 0.15;
    const seq = this.seq;
    if (this.hasSeq() && this.seqGate) {
      const stepDur = this.barSec() / 16;
      const items = this.padItems();
      let guard = 0;
      while (this.t0 + (this.seqNext - 0.5) * stepDur < horizon && guard++ < 512) {
        const n = this.seqNext;
        const { p, s } = locate(this.tl, n);
        const f = feel(seq, s);
        const base = this.t0 + (n + f.off) * stepDur;
        const h = seq.humanize;
        const one = (note, out) => {
          if ((note.prob ?? 1) < 1 && Math.random() >= note.prob) return null;
          const t = base + (h ? (Math.random() * 2 - 1) * h * 0.012 : 0);
          if (t < now - 0.005) return null;
          const vel = clamp(note.vel * f.vel * (1 + (h ? (Math.random() * 2 - 1) * h * 0.25 : 0)), 0.05, 1);
          return { t: Math.max(t, now), vel };
        };
        for (const note of p.notes[s] || []) {
          const o = one(note);
          if (o) playVoice(this.ctx, this.seqGate, seq.inst, note.pitch + 12 * seq.octave, o.vel, o.t, note.len * stepDur, this.shot);
        }
        for (const note of p.kit[s] || []) {
          if (this.recSkip.delete(n + ':' + note.pitch)) continue;
          const o = one(note);
          const sl = this.pads.slices[note.pitch];
          if (o && sl && items.length) playPadVoice(this.ctx, this.kitGate, items, sl, this.pads.params[note.pitch], o.t, o.vel, note.len * stepDur, this.chokes);
        }
        this.seqNext++;
      }
    }
    if (this.autoActive()) {
      const dt = this.autoDt();
      const p = this.chain.filter.frequency;
      const stepped = this.fx.filter.auto.preset === 'gate';
      let guard = 0;
      while (this.t0 + this.autoIdx * dt < horizon && guard++ < 256) {
        const t = this.t0 + this.autoIdx * dt;
        if (t >= now) {
          const v = this.autoFreqAt(this.autoIdx * dt);
          if (stepped) p.setValueAtTime(v, t); else p.linearRampToValueAtTime(v, t);
        }
        this.autoIdx++;
      }
    }
  }

  /** 0..1 position inside the loop (or null when stopped). */
  loopPhase() {
    if (!this.playing || !this.ctx || !this.loopAB) return null;
    const t = this.ctx.currentTime - this.t0;
    if (t < 0) return 0;
    const d = this.loopAB.duration;
    return (t % d) / d;
  }

  seqStep() {
    const q = this.seqPos();
    return q ? q.step : null;
  }

  /** { pat, step } — which pattern of the chain is playing and where inside it. */
  seqPos() {
    if (!this.playing || !this.ctx) return null;
    const t = Math.max(0, this.ctx.currentTime - this.t0);
    const x = t / (this.barSec() / 16);
    const { p, s } = locate(this.tl, Math.floor(x));
    return { pat: p.i, step: s + (x - Math.floor(x)) };
  }

  /** Plays the one-shot once; a new preview replaces the one still ringing. */
  previewShot() {
    if (!this.shot) return;
    const ctx = this.resume();
    this.sound();
    const t = ctx.currentTime + 0.005;
    const prev = this.shotVoice;
    if (prev) { try { prev.fade.gain.setTargetAtTime(0, t, 0.004); prev.stop(t + 0.03); } catch (e) { /* ignore */ } }
    const s = ctx.createBufferSource();
    s.buffer = this.shot.ab;
    const fade = ctx.createGain();
    s.connect(fade);
    fade.connect(this.handGate('pad'));
    s.fade = fade;
    s.onended = () => { if (this.shotVoice === s) this.shotVoice = null; try { fade.disconnect(); } catch (e) { /* ignore */ } };
    s.start(t);
    this.shotVoice = s;
  }

  /**
   * Offline render. frames = length of the result; warmFrames = extra audio rendered before it
   * (must be a whole number of cycles) so effect tails wrap around into the loop start.
   */
  /**
   * once = play the material for `playFrames` only (no repeat), then let effects ring out until
   * `frames` — used for the "Loop with FX + tail" export.
   */
  async renderOffline({ sampleRate, frames, warmFrames = 0, loop = true, seq = false, fx = true, once = false, playFrames = null }) {
    const total = Math.max(1, frames + warmFrames);
    const playSec = once ? Math.min(total, playFrames != null ? playFrames : frames) / sampleRate : Infinity;
    const octx = new OfflineAudioContext(2, total, sampleRate);
    let dest = octx.destination;
    let chain = null;
    const useFx = fx && this.fx.enabled;
    if (useFx) {
      chain = buildFxChain(octx);
      applyFx(chain, octx, this.fx, this.bpm(), true);
      chain.output.connect(octx.destination);
      dest = chain.input;
    }
    if (loop && this.loopAB) {
      const lb = octx.createGain();
      lb.gain.value = this.loopLevel;
      if (once) {
        // a few ms fade so the dry sound doesn't click when the single pass ends
        lb.gain.setValueAtTime(this.loopLevel, Math.max(0, playSec - 0.006));
        lb.gain.linearRampToValueAtTime(0, playSec);
      }
      lb.connect(dest);
      const items = this.stemABs ? STEM_NAMES.filter((k) => this.stemABs[k]).map((k) => [this.stemABs[k], this.stemGain[k]]) : [[this.loopAB, 1]];
      for (const [ab, g] of items) {
        if (!g) continue;
        const s = octx.createBufferSource();
        s.buffer = ab;
        s.loop = true;
        const gg = octx.createGain();
        gg.gain.value = g;
        s.connect(gg); gg.connect(lb);
        s.start(0);
        if (once) s.stop(playSec + 0.001);
      }
    }
    const sq = this.seq;
    const tl = this.tl;
    if (seq && tl.count > 0) {
      const sb = octx.createGain();
      sb.gain.value = sq.level;
      const tone = octx.createBiquadFilter();
      tone.type = 'lowpass';
      tone.frequency.value = sq.tone.cutoff;
      tone.Q.value = sq.tone.q;
      sb.connect(tone); tone.connect(dest);
      const kb = octx.createGain();
      kb.gain.value = sq.level;
      kb.connect(dest);
      const chokes = new Map();
      const items = this.padItems();
      const stepDur = this.barSec() / 16;
      const totalSec = total / sampleRate;
      const steps = Math.ceil(totalSec / stepDur) + 1;
      // Humanize and chance must repeat identically every cycle, otherwise the warm-up cycle
      // and the exported cycle differ and the file would not loop seamlessly.
      const hr = (g, j, salt) => mulberry32((g + 1) * 7919 + (j + 1) * 104729 + salt)() * 2 - 1;
      for (let n = 0; n < steps; n++) {
        const { p, s } = locate(tl, n);
        const g = p.start + s; // position in the cycle: the same every time round
        const f = feel(sq, s);
        const base = (n + f.off) * stepDur;
        const h = sq.humanize;
        const one = (note, j, salt) => {
          if ((note.prob ?? 1) < 1 && hr(g, j, salt + 3) * 0.5 + 0.5 >= note.prob) return null;
          const t = Math.max(0, base + (h ? hr(g, j, salt + 1) * h * 0.012 : 0));
          if (t >= totalSec || t >= playSec) return null;
          return { t, vel: clamp(note.vel * f.vel * (1 + (h ? hr(g, j, salt + 2) * h * 0.25 : 0)), 0.05, 1) };
        };
        (p.notes[s] || []).forEach((note, j) => {
          const o = one(note, j, 0);
          if (o) playVoice(octx, sb, sq.inst, note.pitch + 12 * sq.octave, o.vel, o.t, note.len * stepDur, this.shot);
        });
        (p.kit[s] || []).forEach((note, j) => {
          const o = one(note, j, 10);
          const sl = this.pads.slices[note.pitch];
          if (o && sl && items.length) playPadVoice(octx, kb, items, sl, this.pads.params[note.pitch], o.t, o.vel, note.len * stepDur, chokes);
        });
      }
    }
    if (chain && this.autoActive()) {
      const p = chain.filter.frequency;
      const dt = this.autoDt();
      const totalSec = total / sampleRate;
      const stepped = this.fx.filter.auto.preset === 'gate';
      p.setValueAtTime(this.autoFreqAt(0), 0);
      for (let i = 1; i * dt <= totalSec + dt; i++) {
        const v = this.autoFreqAt(i * dt);
        if (stepped) p.setValueAtTime(v, i * dt); else p.linearRampToValueAtTime(v, i * dt);
      }
    }
    const rb = await octx.startRendering();
    return {
      sr: sampleRate,
      ch: [rb.getChannelData(0).slice(warmFrames), rb.getChannelData(1).slice(warmFrames)]
    };
  }
}
