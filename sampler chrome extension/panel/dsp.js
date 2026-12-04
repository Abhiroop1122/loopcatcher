// Analysis + editing DSP: tempo, key, onsets, pitch, seamless loop cutting, time-stretch.
// Audio is passed around as PCM objects: { sr: number, ch: Float32Array[] }.
import { FFT, hann } from './fft.js';

export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

export function midiName(m) {
  const r = Math.round(m);
  return NOTE_NAMES[((r % 12) + 12) % 12] + (Math.floor(r / 12) - 1);
}

// ---------------------------------------------------------------- PCM helpers
export function makePcm(sr, nch, len) {
  const ch = [];
  for (let c = 0; c < nch; c++) ch.push(new Float32Array(len));
  return { sr, ch };
}

export function pcmLen(p) {
  return p && p.ch && p.ch[0] ? p.ch[0].length : 0;
}

export function clonePcm(p) {
  return { sr: p.sr, ch: p.ch.map((a) => new Float32Array(a)) };
}

export function slicePcm(p, a, b) {
  const n = pcmLen(p);
  const s = clamp(Math.round(a), 0, n);
  const e = clamp(Math.round(b), s, n);
  return { sr: p.sr, ch: p.ch.map((c) => c.slice(s, e)) };
}

export function ensureStereo(p) {
  if (p.ch.length >= 2) return p;
  return { sr: p.sr, ch: [p.ch[0], new Float32Array(p.ch[0])] };
}

export function toMono(p) {
  const n = pcmLen(p);
  const out = new Float32Array(n);
  const k = 1 / p.ch.length;
  for (const c of p.ch) for (let i = 0; i < n; i++) out[i] += c[i] * k;
  return out;
}

export function peakOf(p) {
  let m = 0;
  for (const c of p.ch) for (let i = 0; i < c.length; i++) { const v = Math.abs(c[i]); if (v > m) m = v; }
  return m;
}

export function reversePcm(p) {
  return { sr: p.sr, ch: p.ch.map((c) => { const r = new Float32Array(c); r.reverse(); return r; }) };
}

export function mixPcms(items, sr, nch, len) {
  const out = makePcm(sr, nch, len);
  for (const { pcm, gain } of items) {
    if (!pcm || !gain) continue;
    for (let c = 0; c < nch; c++) {
      const s = pcm.ch[Math.min(c, pcm.ch.length - 1)];
      const d = out.ch[c];
      const n = Math.min(len, s.length);
      for (let i = 0; i < n; i++) d[i] += s[i] * gain;
    }
  }
  return out;
}

export function fadeEdges(p, inS, outS) {
  for (const c of p.ch) {
    const n = c.length;
    const fi = Math.min(inS, n >> 1);
    const fo = Math.min(outS, n >> 1);
    for (let i = 0; i < fi; i++) c[i] *= i / fi;
    for (let i = 0; i < fo; i++) c[n - 1 - i] *= i / fo;
  }
  return p;
}

export function pcmFromAudioBuffer(ab) {
  const ch = [];
  for (let c = 0; c < Math.min(2, ab.numberOfChannels); c++) ch.push(new Float32Array(ab.getChannelData(c)));
  return ensureStereo({ sr: ab.sampleRate, ch });
}

// ---------------------------------------------------------------- envelopes
function movingAverage(x, half) {
  const n = x.length;
  const ps = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) ps[i + 1] = ps[i] + x[i];
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - half);
    const b = Math.min(n, i + half + 1);
    out[i] = (ps[b] - ps[a]) / (b - a);
  }
  return out;
}

function rectNovelty(env, half) {
  const avg = movingAverage(env, half);
  const out = new Float32Array(env.length);
  for (let i = 0; i < env.length; i++) out[i] = Math.max(0, env[i] - avg[i]);
  return out;
}

function smoothGauss(x, sigma) {
  const r = Math.ceil(sigma * 3);
  const k = [];
  let ks = 0;
  for (let i = -r; i <= r; i++) { const v = Math.exp(-0.5 * (i / sigma) * (i / sigma)); k.push(v); ks += v; }
  const out = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) {
    let s = 0;
    for (let j = -r; j <= r; j++) {
      const idx = i + j;
      if (idx >= 0 && idx < x.length) s += x[idx] * k[j + r];
    }
    out[i] = s / ks;
  }
  return out;
}

function interp(e, pos) {
  if (pos < 0 || pos >= e.length - 1) return 0;
  const i = Math.floor(pos);
  const f = pos - i;
  return e[i] * (1 - f) + e[i + 1] * f;
}

// Spectral-flux onset strength. Frame f is centred at (f*hop + n/2) samples.
export function onsetEnvelope(x, sr, n = 1024, hop = 256) {
  const fft = new FFT(n);
  const win = hann(n);
  const bins = n / 2 + 1;
  const frames = x.length >= n ? Math.floor((x.length - n) / hop) + 1 : 0;
  const maxBin = Math.min(bins - 1, Math.round((11000 / sr) * n));
  const lowBin = Math.max(2, Math.round((150 / sr) * n));
  const subBin = Math.max(1, Math.floor((110 / sr) * n));
  const midLo = Math.max(lowBin + 1, Math.round((180 / sr) * n));
  const midHi = Math.min(bins - 1, Math.round((2500 / sr) * n));
  const env = new Float32Array(frames);
  const low = new Float32Array(frames);
  const sub = new Float32Array(frames);
  const mid = new Float32Array(frames);
  let prev = new Float32Array(bins);
  let cur = new Float32Array(bins);
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  for (let f = 0; f < frames; f++) {
    const o = f * hop;
    for (let i = 0; i < n; i++) { re[i] = x[o + i] * win[i]; im[i] = 0; }
    fft.forward(re, im);
    let s = 0;
    let sl = 0;
    let sm = 0;
    let se = 0;
    for (let k = 1; k <= subBin; k++) se += re[k] * re[k] + im[k] * im[k];
    sub[f] = se;
    for (let k = 1; k <= maxBin; k++) {
      const m = Math.log1p(100 * Math.sqrt(re[k] * re[k] + im[k] * im[k]));
      cur[k] = m;
      if (f > 0) {
        const d = m - prev[k];
        if (d > 0) { s += d; if (k <= lowBin) sl += d; else if (k >= midLo && k <= midHi) sm += d; }
      }
    }
    env[f] = s;
    low[f] = sl;
    mid[f] = sm;
    const t = prev; prev = cur; cur = t;
  }
  return { env, low, mid, sub, rate: sr / hop, hop, n, sr };
}

// ---------------------------------------------------------------- chroma / key
/**
 * Pitch-class profile per frame, built from spectral peaks only (so drum noise and the
 * noise floor don't smear it). `bass` holds the same for fundamentals below 220 Hz.
 */
export function chromagram(x, sr, n = 8192, hop = 4096) {
  const fft = new FFT(n);
  const win = hann(n);
  const bins = n / 2 + 1;
  const kMin = Math.max(2, Math.floor((55 / sr) * n));
  const kMax = Math.min(bins - 2, Math.ceil((2600 / sr) * n));
  const count = x.length >= n ? Math.floor((x.length - n) / hop) + 1 : (x.length > n / 4 ? 1 : 0);
  const frames = new Float32Array(count * 12);
  const bass = new Float32Array(count * 12);
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  const mag = new Float64Array(bins);
  const wF = (f) => (f < 80 ? 0.6 : f <= 1200 ? 1 : Math.max(0.25, 1 - (f - 1200) / 2600));
  for (let f = 0; f < count; f++) {
    const o = f * hop;
    for (let i = 0; i < n; i++) { re[i] = (o + i < x.length ? x[o + i] : 0) * win[i]; im[i] = 0; }
    fft.forward(re, im);
    let mx = 0;
    for (let k = kMin - 1; k <= kMax + 1; k++) {
      mag[k] = Math.sqrt(re[k] * re[k] + im[k] * im[k]);
      if (mag[k] > mx) mx = mag[k];
    }
    if (mx <= 1e-9) continue;
    const thr = mx * 0.04;
    for (let k = kMin; k <= kMax; k++) {
      const m = mag[k];
      if (m < thr || m <= mag[k - 1] || m < mag[k + 1]) continue;
      const a = Math.log(mag[k - 1] + 1e-12);
      const b = Math.log(m + 1e-12);
      const c = Math.log(mag[k + 1] + 1e-12);
      const den = a - 2 * b + c;
      const kk = k + (den !== 0 ? clamp((0.5 * (a - c)) / den, -0.5, 0.5) : 0);
      const fr = (kk * sr) / n;
      const midi = 69 + 12 * Math.log2(fr / 440);
      const near = Math.round(midi);
      const dev = midi - near;
      const pc = ((near % 12) + 12) % 12;
      const wt = Math.cos(Math.PI * dev) ** 2;
      const val = Math.sqrt(m) * wF(fr) * wt;
      frames[f * 12 + pc] += val;
      if (fr < 220) bass[f * 12 + pc] += val;
    }
  }
  return { frames, bass, count, hop, n, sr };
}

const KS_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const KS_MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

function pearson(a, b) {
  const n = a.length;
  let ma = 0, mb = 0;
  for (let i = 0; i < n; i++) { ma += a[i]; mb += b[i]; }
  ma /= n; mb /= n;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < n; i++) {
    const x = a[i] - ma;
    const y = b[i] - mb;
    num += x * y; da += x * x; db += y * y;
  }
  return da > 0 && db > 0 ? num / Math.sqrt(da * db) : 0;
}

export function keyName(tonic, mode) {
  return NOTE_NAMES[tonic] + (mode === 'minor' ? ' minor' : ' major');
}

export function keyShort(tonic, mode) {
  return NOTE_NAMES[tonic] + (mode === 'minor' ? 'm' : '');
}

// Calibrated on test songs with known keys and real captures (see tests/calibrate.mjs).
export const KEY_MIN_R = 0.75;
export const KEY_MIN_MARGIN = 0.04;
export const KEY_MIN_FRAMES = 40;

export function detectKey(mono, sr, chroma) {
  const c = chroma || chromagram(mono, sr);
  const sum = new Float64Array(12);
  const bassSum = new Float64Array(12);
  for (let f = 0; f < c.count; f++) {
    let mx = 0;
    for (let p = 0; p < 12; p++) mx = Math.max(mx, c.frames[f * 12 + p]);
    if (mx > 1e-9) for (let p = 0; p < 12; p++) sum[p] += c.frames[f * 12 + p] / mx;
    if (c.bass) {
      let bm = 0;
      for (let p = 0; p < 12; p++) bm = Math.max(bm, c.bass[f * 12 + p]);
      if (bm > 1e-9) for (let p = 0; p < 12; p++) bassSum[p] += c.bass[f * 12 + p] / bm;
    }
  }
  const bassMax = Math.max(...bassSum);
  let frames = 0;
  for (let f = 0; f < c.count; f++) { let mx = 0; for (let p = 0; p < 12; p++) mx = Math.max(mx, c.frames[f * 12 + p]); if (mx > 1e-9) frames++; }
  const all = [];
  const rot = new Float64Array(12);
  for (const mode of ['minor', 'major']) {
    const prof = mode === 'major' ? KS_MAJOR : KS_MINOR;
    for (let t = 0; t < 12; t++) {
      for (let p = 0; p < 12; p++) rot[p] = prof[(p - t + 12) % 12];
      const r = pearson(sum, rot);
      // the most common bass note is a strong hint for the tonic
      const score = r + (bassMax > 0 ? 0.15 * (bassSum[t] / bassMax) : 0);
      all.push({ tonic: t, mode, r, score });
    }
  }
  all.sort((x, y) => y.score - x.score);
  const best = all[0];
  const second = all[1];
  const margin = best.score - second.score;
  // A clear key correlates well with its profile AND beats the runner-up by a margin.
  const certain = best.r >= KEY_MIN_R && margin >= KEY_MIN_MARGIN && frames >= KEY_MIN_FRAMES;
  return {
    tonic: best.tonic,
    mode: best.mode,
    name: keyName(best.tonic, best.mode),
    short: keyShort(best.tonic, best.mode),
    confidence: Math.max(0, best.r),
    margin,
    certain,
    alt: { tonic: second.tonic, mode: second.mode, name: keyName(second.tonic, second.mode), short: keyShort(second.tonic, second.mode) }
  };
}

// ---------------------------------------------------------------- tempo / beats
function combPhase(e, P) {
  const F = e.length;
  let best = -Infinity;
  let bestPhi = 0;
  const steps = Math.max(1, Math.ceil(P / 0.5));
  for (let s = 0; s < steps; s++) {
    const phi = s * 0.5;
    let sum = 0;
    let cnt = 0;
    for (let t = phi; t < F - 1; t += P) { sum += interp(e, t); cnt++; }
    const sc = cnt ? sum / cnt : 0;
    if (sc > best) { best = sc; bestPhi = phi; }
  }
  return { score: best, phase: bestPhi };
}

/**
 * Detects tempo, beat grid and downbeat.
 * Returns { bpm, beatSec, beats: number[] (seconds), downbeat: 0..3 (index offset of bar starts), confidence }
 */
// Below this comb-filter confidence the tempo is shown as unsure (calibrated: steady music 7-16).
export const TEMPO_MIN_CONF = 3;

export function detectTempo(mono, sr, opts = {}) {
  const oe = onsetEnvelope(mono, sr, 1024, 256);
  const rate = oe.rate;
  const F = oe.env.length;
  if (F < rate * 2.5) return null;
  const e = rectNovelty(oe.env, Math.round(rate * 0.1));
  const es = smoothGauss(e, 1.2);

  let mean = 0;
  for (let i = 0; i < F; i++) mean += es[i];
  mean /= F;
  const lm = new Float32Array(F);
  for (let i = 0; i < F; i++) lm[i] = oe.low[i] + oe.mid[i];
  const lms = smoothGauss(rectNovelty(lm, Math.round(rate * 0.1)), 1.2);
  let lmMean = 0;
  for (let i = 0; i < F; i++) lmMean += lms[i];
  lmMean = lmMean / F || 1;
  const z = new Float32Array(F);
  for (let i = 0; i < F; i++) z[i] = 0.25 * (es[i] / (mean || 1)) + lms[i] / lmMean;
  let zm = 0;
  for (let i = 0; i < F; i++) zm += z[i];
  zm /= F;
  for (let i = 0; i < F; i++) z[i] -= zm;
  const maxLag = Math.min(F - 2, Math.ceil(rate * 4.05));
  const ac = new Float64Array(maxLag + 2);
  for (let lag = 0; lag <= maxLag + 1 && lag < F; lag++) {
    let s = 0;
    for (let i = lag; i < F; i++) s += z[i] * z[i - lag];
    ac[lag] = s / (F - lag);
  }
  const ac0 = ac[0] > 0 ? ac[0] : 1;
  const acAt = (l) => {
    if (l < 0 || l >= maxLag) return 0;
    const i = Math.floor(l);
    const f = l - i;
    return (ac[i] * (1 - f) + ac[i + 1] * f) / ac0;
  };

  if (opts.debug) opts.debug.scoreAt = (bpm) => { const L = (60 / bpm) * rate; return [acAt(L), acAt(2 * L), acAt(4 * L)].map((v) => +v.toFixed(3)); };
  const minB = opts.min || 60;
  const maxB = opts.max || 200;
  let coarse = 120;
  let coarseS = -Infinity;
  for (let bpm = minB; bpm <= maxB; bpm += 0.25) {
    const L = (60 / bpm) * rate;
    let s = acAt(L) + 0.6 * acAt(2 * L) + 0.5 * acAt(4 * L);
    s = Math.max(0, s) * Math.exp(-0.5 * Math.pow(Math.log2(bpm / 120) / 1.1, 2));
    if (s > coarseS) { coarseS = s; coarse = bpm; }
  }

  let best = coarse;
  let bestS = -Infinity;
  let bestPhase = 0;
  const span = Math.max(1, coarse * 0.015);
  for (let bpm = coarse - span; bpm <= coarse + span + 1e-4; bpm += 0.02) {
    const r = combPhase(es, (60 / bpm) * rate);
    if (r.score > bestS) { bestS = r.score; best = bpm; bestPhase = r.phase; }
  }
  const rounded = Math.round(best);
  if (Math.abs(best - rounded) < 0.12) {
    best = rounded;
    const r = combPhase(es, (60 / best) * rate);
    bestPhase = r.phase;
    bestS = r.score;
  } else {
    best = Math.round(best * 100) / 100;
  }

  const beatSec = 60 / best;
  const P = beatSec * rate;
  const dur = mono.length / sr;
  const frameTime = (f) => (f * oe.hop + oe.n / 2) / sr;

  // Beat tracking (dynamic programming): beats follow the actual hits while keeping their
  // spacing close to the detected tempo, so slow tempo drift in live/older recordings is followed.
  let sd = 0;
  for (let i = 0; i < F; i++) sd += (es[i] - mean) * (es[i] - mean);
  sd = Math.sqrt(sd / F) || 1;
  const dMin = Math.max(1, Math.round(P / 2));
  const dMax = Math.max(dMin + 1, Math.round(P * 2));
  const pen = new Float64Array(dMax + 1);
  for (let d = dMin; d <= dMax; d++) pen[d] = -2000 * Math.pow(Math.log(d / P), 2);
  const C = new Float64Array(F);
  const B = new Int32Array(F).fill(-1);
  for (let t = 0; t < F; t++) {
    let bestV = -Infinity;
    let arg = -1;
    for (let u = Math.max(0, t - dMax); u <= t - dMin; u++) {
      const v = C[u] + pen[t - u];
      if (v > bestV) { bestV = v; arg = u; }
    }
    C[t] = es[t] / sd + (arg >= 0 ? bestV : 0);
    B[t] = arg;
  }
  let last = Math.max(0, F - Math.round(P));
  for (let t = last; t < F; t++) if (C[t] > C[last]) last = t;
  let beats = [];
  for (let t = last; t >= 0; t = B[t]) beats.push(frameTime(t));
  beats.reverse();
  while (beats.length && beats[0] - beatSec >= 0) beats.unshift(beats[0] - beatSec);
  while (beats.length && beats[beats.length - 1] + beatSec < dur) beats.push(beats[beats.length - 1] + beatSec);
  if (!beats.length) for (let t = 0; t < dur; t += beatSec) beats.push(t);

  // On-beat vs off-beat: offbeat hi-hats and offbeat basslines can out-score the kick in
  // broadband onsets. The kick is the sub-bass punch, so compare the punch on each beat with
  // the punch halfway between beats, and move the grid by half a beat if the off-beats win.
  const sub = oe.sub;
  const postN = Math.max(2, Math.round(0.05 * rate));
  const preN = Math.max(2, Math.round(0.035 * rate));
  const punch = (t) => {
    const c = Math.round((t * sr - oe.n / 2) / oe.hop);
    let post = 0;
    for (let i = c; i < c + postN; i++) if (i >= 0 && i < F && sub[i] > post) post = sub[i];
    let pre = 0;
    let nq = 0;
    for (let i = c - preN; i < c - 1; i++) if (i >= 0 && i < F) { pre += sub[i]; nq++; }
    return Math.max(0, Math.sqrt(post) - Math.sqrt(nq ? pre / nq : 0));
  };
  const midN = smoothGauss(rectNovelty(oe.mid, Math.round(rate * 0.1)), 1);
  const midAt = (t) => {
    const c = Math.round((t * sr - oe.n / 2) / oe.hop);
    let m = 0;
    for (let d = -2; d <= 2; d++) { const v = midN[c + d]; if (v > m) m = v; }
    return m;
  };
  const kOn = [];
  const kOff = [];
  const mOn = [];
  const mOff = [];
  for (let i = 0; i + 1 < beats.length; i++) {
    const half = (beats[i] + beats[i + 1]) / 2;
    kOn.push(punch(beats[i]));
    kOff.push(punch(half));
    mOn.push(midAt(beats[i]));
    mOff.push(midAt(half));
  }
  // mean of the strongest half: backbeats hit only 2 of 4 beats, so plain averages dilute them
  const topMean = (arr) => {
    if (!arr.length) return 0;
    const s2 = [...arr].sort((a, b) => b - a).slice(0, Math.max(1, Math.ceil(arr.length / 2)));
    return s2.reduce((a, b) => a + b, 0) / s2.length;
  };
  const onK = topMean(kOn);
  const offK = topMean(kOff);
  const onM = topMean(mOn);
  const offM = topMean(mOff);
  const share = (a, b) => (a + b > 1e-9 ? a / (a + b) : 0.5);
  // kicks can sit on off-beats (hip-hop), the backbeat snare/clap almost never does
  const onScore = 0.4 * share(onK, offK) + 0.6 * share(onM, offM);
  if (opts.debug) Object.assign(opts.debug, { coarse, kickShare: share(onK, offK), midShare: share(onM, offM), onScore, firstBeat: beats[0] });
  if (onScore < 0.42) {
    const shifted = [];
    if (beats[0] - beatSec / 2 >= 0) shifted.push(beats[0] - beatSec / 2);
    for (let i = 0; i + 1 < beats.length; i++) shifted.push((beats[i] + beats[i + 1]) / 2);
    if (beats[beats.length - 1] + beatSec / 2 < dur) shifted.push(beats[beats.length - 1] + beatSec / 2);
    beats = shifted;
  }

  // Downbeat: low-frequency hits + harmonic change at bar starts.
  const lowN = rectNovelty(oe.low, Math.round(rate * 0.1));
  const lowAt = (t) => {
    const f = Math.round((t * sr - oe.n / 2) / oe.hop);
    let m = 0;
    for (let d = -2; d <= 2; d++) { const v = lowN[f + d]; if (v > m) m = v; }
    return m;
  };
  const chroma = opts.chroma || chromagram(mono, sr);
  const beatChroma = beats.map((bt, bi) => {
    const v = new Float64Array(12);
    let cnt = 0;
    const bEnd = bi + 1 < beats.length ? beats[bi + 1] : bt + beatSec;
    for (let f = 0; f < chroma.count; f++) {
      const ct = (f * chroma.hop + chroma.n / 2) / sr;
      if (ct >= bt && ct < bEnd) {
        for (let p = 0; p < 12; p++) v[p] += chroma.frames[f * 12 + p];
        cnt++;
      }
    }
    return cnt ? v : null;
  });
  const nov = beats.map((_, b) => {
    if (b === 0 || !beatChroma[b] || !beatChroma[b - 1]) return 0;
    const a = beatChroma[b - 1];
    const c = beatChroma[b];
    let dot = 0, na = 0, nc = 0;
    for (let p = 0; p < 12; p++) { dot += a[p] * c[p]; na += a[p] * a[p]; nc += c[p] * c[p]; }
    return na > 0 && nc > 0 ? 1 - dot / Math.sqrt(na * nc) : 0;
  });
  const lows = beats.map(lowAt);
  const maxLow = Math.max(1e-9, ...lows);
  const maxNov = Math.max(1e-9, ...nov);
  let downbeat = 0;
  let dbScore = -Infinity;
  for (let j = 0; j < 4; j++) {
    let s = 0;
    let cnt = 0;
    for (let b = j; b < beats.length; b += 4) { s += (lows[b] / maxLow) * 0.6 + nov[b] / maxNov; cnt++; }
    const sc = cnt ? s / cnt : 0;
    if (sc > dbScore) { dbScore = sc; downbeat = j; }
  }

  const confidence = bestS / (mean + 1e-9);
  return { bpm: best, beatSec, beats, downbeat, confidence, certain: confidence >= TEMPO_MIN_CONF };
}

// ---------------------------------------------------------------- onsets / transients
export function zeroCrossNear(x, pos, radius, preferBefore = false) {
  const p = clamp(Math.round(pos), 1, Math.max(1, x.length - 1));
  for (let d = 0; d <= radius; d++) {
    const a = preferBefore ? p - d : p + d;
    const b = preferBefore ? p + d : p - d;
    for (const i of [a, b]) {
      if (i >= 1 && i < x.length) {
        const s0 = x[i - 1];
        const s1 = x[i];
        if ((s0 <= 0 && s1 > 0) || (s0 >= 0 && s1 < 0)) return i;
      }
    }
  }
  return p;
}

export function refineTransient(mono, sr, pos, beforeMs = 25, afterMs = 15) {
  return refineTransientInfo(mono, sr, pos, beforeMs, afterMs).pos;
}

/** Like refineTransient, but also reports whether a clear hit was found ({ pos, found }). */
export function refineTransientInfo(mono, sr, pos, beforeMs = 25, afterMs = 15) {
  const blk = 32;
  // Each block is compared with the LOUDEST block of the previous ~12 ms (not a short average),
  // so the ripple of a deep bass note (a 60-100 Hz wave passing through zero) can never look
  // like an attack — only a real hit jumps above everything just before it.
  const histN = Math.max(4, Math.round((0.012 * sr) / blk));
  const a = Math.max(0, Math.round(pos - (beforeMs / 1000) * sr));
  const b = Math.min(mono.length - blk, Math.round(pos + (afterMs / 1000) * sr));
  if (b - a < blk * 6) return { pos: clamp(Math.round(pos), 0, Math.max(0, mono.length - 1)), found: false };
  const a0 = Math.max(0, a - histN * blk);
  const nb = Math.floor((b - a0) / blk);
  const c0 = Math.max(1, Math.round((a - a0) / blk));
  const E = new Float64Array(nb);
  let maxE = 0;
  for (let i = 0; i < nb; i++) {
    let s = 0;
    const o = a0 + i * blk;
    for (let j = 0; j < blk; j++) { const v = mono[o + j]; s += v * v; }
    E[i] = s;
    if (i >= c0 && s > maxE) maxE = s;
  }
  if (maxE <= 1e-12) return { pos: Math.round(pos), found: false };
  let best = -1;
  let bestD = -Infinity;
  for (let i = c0; i < nb; i++) {
    if (E[i] < maxE * 0.05) continue;
    let prevMax = 0;
    for (let j = Math.max(0, i - histN); j < i; j++) if (E[j] > prevMax) prevMax = E[j];
    const d = Math.log((E[i] + 1e-12) / (prevMax + 1e-12));
    if (d > bestD) { bestD = d; best = i; }
  }
  if (best < 0 || bestD < Math.log(2)) return { pos: Math.round(pos), found: false };
  const p = a0 + best * blk - blk;
  return { pos: zeroCrossNear(mono, Math.max(0, p), Math.round(sr * 0.001), true), found: true };
}

/**
 * Real hits only, in a looping buffer: frames where a large share of the spectrum is new energy
 * (log-spectral flux ≥ 0.2, scale-free). A steady chord or pad gives none; drums give one per hit.
 */
export function strongHits(mono, sr) {
  const L = mono.length;
  const N = 1024;
  const hop = 256;
  if (L < N * 2) return [];
  const F = Math.floor(L / hop);
  const fft = new FFT(N);
  const win = hann(N);
  const half = N / 2;
  const mags = new Float32Array(F * (half + 1));
  let max = 0;
  const re = new Float64Array(N), im = new Float64Array(N);
  for (let f = 0; f < F; f++) {
    const st = f * hop - half;
    for (let i = 0; i < N; i++) { re[i] = mono[(((st + i) % L) + L) % L] * win[i]; im[i] = 0; }
    fft.forward(re, im);
    for (let k = 0; k <= half; k++) { const m = Math.hypot(re[k], im[k]); mags[f * (half + 1) + k] = m; if (m > max) max = m; }
  }
  const c = 1000 / (max + 1e-12);
  const flux = new Float64Array(F);
  for (let f = 0; f < F; f++) {
    const p = ((f - 1 + F) % F) * (half + 1), q = f * (half + 1);
    let up = 0, all = 0;
    for (let k = 1; k <= half; k++) {
      const a = Math.log1p(c * mags[q + k]), b = Math.log1p(c * mags[p + k]);
      if (a > b) up += a - b;
      all += a;
    }
    flux[f] = up / (all + 1e-12);
  }
  const out = [];
  for (let f = 0; f < F; f++) {
    const v = flux[f];
    if (v < 0.2 || v < flux[(f - 1 + F) % F] || v < flux[(f + 1) % F]) continue;
    const pos = refineTransient(mono, sr, f * hop, 25, 15);
    if (!out.length || pos - out[out.length - 1] > 0.05 * sr) out.push(pos);
  }
  return out;
}

export function findOnsets(mono, sr, { minGapSec = 0.07, max = 64, sensitivity = 1 } = {}) {
  const oe = onsetEnvelope(mono, sr, 512, 128);
  const F = oe.env.length;
  if (F < 3) return [];
  const e = smoothGauss(rectNovelty(oe.env, Math.round(oe.rate * 0.05)), 1);
  let mx = 0;
  for (let i = 0; i < F; i++) if (e[i] > mx) mx = e[i];
  if (mx <= 0) return [];
  const avg = movingAverage(e, Math.round(oe.rate * 0.15));
  const gap = Math.max(1, Math.round(minGapSec * oe.rate));
  const peaks = [];
  for (let f = 1; f < F - 1; f++) {
    const v = e[f];
    if (v <= e[f - 1] || v < e[f + 1]) continue;
    if (v < (avg[f] * 1.3 + mx * 0.06) * sensitivity) continue;
    const last = peaks[peaks.length - 1];
    if (last && f - last.f < gap) {
      if (v > last.v) { last.f = f; last.v = v; }
      continue;
    }
    peaks.push({ f, v });
  }
  let out = peaks.map((p) => ({
    pos: refineTransient(mono, sr, p.f * oe.hop + oe.n / 2),
    strength: p.v / mx
  }));
  if (out.length > max) {
    out = out.sort((a, b) => b.strength - a.strength).slice(0, max).sort((a, b) => a.pos - b.pos);
  }
  return out;
}

// ---------------------------------------------------------------- loop cutting
/**
 * Cuts `len` samples starting at `start` and makes the wrap-around seamless by
 * crossfading with the audio that naturally follows the loop end (or precedes the start).
 */
export function cutLoop(src, start, len, xf) {
  const n = pcmLen(src);
  const s0 = clamp(Math.round(start), 0, Math.max(0, n - 1));
  const L = clamp(Math.round(len), 1, n - s0);
  const out = makePcm(src.sr, src.ch.length, L);
  const fade = Math.max(0, Math.min(Math.round(xf), Math.floor(L / 3)));
  // Preferred: blend the loop's last few ms with the audio that leads into the start.
  // The downbeat at sample 0 stays untouched, so the loop lines up with a DAW grid.
  const canPre = fade > 0 && s0 >= fade;
  const canPost = fade > 0 && !canPre && s0 + L + fade <= n;
  for (let c = 0; c < src.ch.length; c++) {
    const s = src.ch[c];
    const d = out.ch[c];
    d.set(s.subarray(s0, s0 + L));
    if (canPre) {
      for (let j = 0; j < fade; j++) {
        const w = 0.5 - 0.5 * Math.cos((Math.PI * (j + 0.5)) / fade);
        const idx = L - fade + j;
        d[idx] = s[s0 + idx] * (1 - w) + s[s0 - fade + j] * w;
      }
    } else if (canPost) {
      for (let i = 0; i < fade; i++) {
        const w = 0.5 - 0.5 * Math.cos((Math.PI * (i + 0.5)) / fade);
        d[i] = s[s0 + i] * w + s[s0 + L + i] * (1 - w);
      }
    } else {
      const f = Math.min(64, Math.floor(L / 8));
      for (let i = 0; i < f; i++) { const w = i / f; d[i] *= w; d[L - 1 - i] *= w; }
    }
  }
  return out;
}

/**
 * Loop length for a loop that starts at tracked beat `i` and spans `nBeats` beats.
 * Steady music keeps the exact grid length (exact BPM). For recordings that drift (live drummers,
 * old records) it fits a straight line through the hit on every beat of the loop and uses that
 * tempo — but only when the change is clearly bigger than the hits' own timing scatter (and at
 * least 6 ms), so a steady track is never stretched by detection noise.
 */
export function loopLengthFromBeats(mono, sr, tempo, i, nBeats, startInfo) {
  const nominal = Math.round(nBeats * tempo.beatSec * sr);
  const bt = tempo.beats;
  if (!startInfo || !startInfo.found || nBeats < 4 || i + nBeats >= bt.length) return nominal;
  if (Math.round(bt[i + nBeats] * sr) + Math.round(0.03 * sr) >= mono.length) return nominal;
  const xs = [];
  const ys = [];
  for (let k = 0; k <= nBeats; k++) {
    const h = k === 0 ? startInfo : refineTransientInfo(mono, sr, Math.round(bt[i + k] * sr), 30, 20);
    if (h.found) { xs.push(k); ys.push(h.pos); }
  }
  const n = xs.length;
  if (n < Math.max(4, Math.ceil((nBeats + 1) * 0.6))) return nominal;
  let mx = 0;
  let my = 0;
  for (let k = 0; k < n; k++) { mx += xs[k]; my += ys[k]; }
  mx /= n;
  my /= n;
  let sxx = 0;
  let sxy = 0;
  for (let k = 0; k < n; k++) { sxx += (xs[k] - mx) * (xs[k] - mx); sxy += (xs[k] - mx) * (ys[k] - my); }
  if (sxx <= 0) return nominal;
  const slope = sxy / sxx;
  let rss = 0;
  for (let k = 0; k < n; k++) { const r = ys[k] - (my + slope * (xs[k] - mx)); rss += r * r; }
  const sigma = Math.sqrt(rss / Math.max(1, n - 2));
  const lenFit = slope * nBeats;
  const dev = lenFit - nominal;
  const se = (sigma * nBeats) / Math.sqrt(sxx);
  const need = Math.max(Math.round(0.006 * sr), 3 * se);
  if (Math.abs(dev) <= need || Math.abs(dev) > nominal * 0.03) return nominal;
  return Math.round(lenFit);
}

// ---------------------------------------------------------------- time / pitch
/** WSOLA time-stretch of a looping buffer to exactly outLen samples (pitch preserved, wrap stays seamless). */
export function stretchCircular(pcm, outLen) {
  const sr = pcm.sr;
  const L = pcmLen(pcm);
  outLen = Math.max(16, Math.round(outLen));
  if (outLen === L) return clonePcm(pcm);
  const N = sr > 60000 ? 4096 : 2048;
  if (L < N * 2 || outLen < N * 2) return resampleCircular(pcm, outLen);
  const Hs = N / 2;
  const tol = Math.round(0.012 * sr);
  const win = hann(N);
  const mono = toMono(pcm);
  const ext = new Float32Array(L * 2 + N);
  for (let i = 0; i < ext.length; i++) ext[i] = mono[i % L];
  const ratio = L / outLen;
  const nch = pcm.ch.length;
  const out = makePcm(sr, nch, outLen);
  const norm = new Float64Array(outLen);
  const frames = Math.ceil(outLen / Hs) + 1;
  const mod = (i, m) => ((i % m) + m) % m;
  // Hits are anchored: the frame whose (non-overlapped) second half holds a hit is placed so the
  // hit lands exactly where it belongs on the new grid (instead of drifting by up to the ±12 ms
  // search range), and the frame before it is faded out just before the hit so it can't play an
  // early copy (no flams). The stretched loop still lines up with a DAW grid.
  const hits = strongHits(mono, sr);
  const nominalOf = (k) => Math.round(k * Hs * ratio - N / 2); // frame centres line up: input t·ratio → output t
  const anchors = [];
  for (let k = 0; k < frames; k++) {
    const a0 = nominalOf(k) + N / 2;
    let best = null;
    for (const h of hits) { const off = mod(h - a0, L); if (off < N / 2 && (best == null || off < best)) best = off; }
    if (best != null) { const hu = a0 + best; anchors.push({ k, hu, t: hu / ratio }); }
  }
  const anchorOf = new Map(anchors.map((x) => [x.k, x]));
  const ext3 = [];
  for (const x of anchors) for (const sh of [-1, 0, 1]) ext3.push({ k: x.k, hu: x.hu + sh * L, t: x.t + sh * outLen });
  const fadeN = Math.max(8, Math.round(0.001 * sr));
  const guard = Math.round(0.0005 * sr);
  const w2 = new Float64Array(N);
  let prevIn = null;
  for (let k = 0; k < frames; k++) {
    const outPos = k * Hs - N / 2;
    const nominal = nominalOf(k);
    let chosen = nominal;
    const anc = anchorOf.get(k);
    if (anc) chosen = Math.round(anc.hu - (anc.t - outPos));
    else if (prevIn !== null) {
      const nat = mod(prevIn + Hs, L);
      let bestC = -Infinity;
      let bestD = 0;
      for (let d = -tol; d <= tol; d += 2) {
        const cand = mod(nominal + d, L);
        let c = 0;
        for (let j = 0; j < N; j += 8) c += ext[nat + j] * ext[cand + j];
        if (c > bestC) { bestC = c; bestD = d; }
      }
      chosen = nominal + bestD;
    }
    // fade out before any later anchored hit this frame would otherwise copy early
    let cut = N;
    for (const x of ext3) {
      if (x.k === k || x.t <= k * Hs) continue;
      const j = x.hu - chosen;
      if (j >= 0 && j < N) cut = Math.min(cut, j);
    }
    for (let j = 0; j < N; j++) {
      const g = j < cut - guard - fadeN ? 1 : j >= cut - guard ? 0 : (cut - guard - j) / fadeN;
      w2[j] = win[j] * g;
    }
    const inBase = mod(chosen, L);
    const outBase = mod(outPos, outLen);
    for (let c = 0; c < nch; c++) {
      const s = pcm.ch[c];
      const d = out.ch[c];
      for (let j = 0; j < N; j++) d[(outBase + j) % outLen] += s[(inBase + j) % L] * w2[j];
    }
    for (let j = 0; j < N; j++) norm[(outBase + j) % outLen] += w2[j];
    prevIn = chosen;
  }
  for (let c = 0; c < nch; c++) {
    const d = out.ch[c];
    for (let i = 0; i < outLen; i++) if (norm[i] > 1e-6) d[i] /= norm[i];
  }
  return out;
}

export function resampleCircular(pcm, outLen) {
  const L = pcmLen(pcm);
  outLen = Math.max(1, Math.round(outLen));
  const out = makePcm(pcm.sr, pcm.ch.length, outLen);
  const step = L / outLen;
  for (let c = 0; c < pcm.ch.length; c++) {
    const s = pcm.ch[c];
    const d = out.ch[c];
    for (let i = 0; i < outLen; i++) {
      const x = i * step;
      const i1 = Math.floor(x);
      const t = x - i1;
      const y0 = s[(i1 - 1 + L) % L];
      const y1 = s[i1 % L];
      const y2 = s[(i1 + 1) % L];
      const y3 = s[(i1 + 2) % L];
      const c1 = 0.5 * (y2 - y0);
      const c2 = y0 - 2.5 * y1 + 2 * y2 - 0.5 * y3;
      const c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2);
      d[i] = ((c3 * t + c2) * t + c1) * t + y1;
    }
  }
  return out;
}

const princarg = (x) => x - 2 * Math.PI * Math.round(x / (2 * Math.PI));

/**
 * Phase-vocoder time-stretch of a looping buffer to exactly outLen samples.
 * - identity phase locking (Laroche & Dolson): bins follow their spectral peak, so tones stay
 *   clean instead of going "phasey";
 * - one phase rotation for all channels, so the stereo image stays put;
 * - phase reset at every hit, so drums stay punchy instead of smeared;
 * - rendered over three cycles and joined with a short crossfade, so the loop still wraps
 *   seamlessly.
 */
export function pvStretchCircular(pcm, outLen, opts = {}) {
  const sr = pcm.sr;
  const L = pcmLen(pcm);
  outLen = Math.max(16, Math.round(outLen));
  if (outLen === L) return clonePcm(pcm);
  const N = opts.N || (sr > 60000 ? 8192 : 4096);
  if (L < N * 2 || outLen < N * 2) return resampleCircular(pcm, outLen);
  const Hs = N / 4;
  const Ha = (Hs * L) / outLen;
  const nch = pcm.ch.length;
  const half = N / 2;
  const fft = new FFT(N);
  const win = hann(N);
  const mod = (i, m) => ((i % m) + m) % m;
  const frames = Math.ceil((3 * outLen) / Hs) + 2;
  const tIn = (j) => j * Ha - N / 2; // frame start in the (circular) input
  // a hit = lots of new energy compared with the previous frame (log-spectral flux, 0..1)
  const prevLog = new Float64Array(half + 1);
  let lastReset = -99;
  const fluxes = opts.debug ? [] : null;
  const outTot = 3 * outLen;
  const out = [];
  for (let c = 0; c < nch; c++) out.push(new Float64Array(outTot + N));
  const norm = new Float64Array(outTot + N);
  const re = [], im = [];
  for (let c = 0; c < nch; c++) { re.push(new Float64Array(N)); im.push(new Float64Array(N)); }
  const mRe = new Float64Array(N), mIm = new Float64Array(N);
  const mag = new Float64Array(half + 1), phIn = new Float64Array(half + 1);
  const prevPhIn = new Float64Array(half + 1), prevPhOut = new Float64Array(half + 1);
  const rot = new Float64Array(half + 1);
  const peakOf = new Int32Array(half + 1);
  let prevStart = 0;
  for (let j = 0; j < frames; j++) {
    const start = Math.round(tIn(j));
    for (let c = 0; c < nch; c++) {
      const s = pcm.ch[c];
      const r = re[c], m = im[c];
      for (let i = 0; i < N; i++) { r[i] = s[mod(start + i, L)] * win[i]; m[i] = 0; }
      fft.forward(r, m);
    }
    for (let k = 0; k <= half; k++) {
      let a = 0, b = 0;
      for (let c = 0; c < nch; c++) { a += re[c][k]; b += im[c][k]; }
      mRe[k] = a; mIm[k] = b;
      mag[k] = Math.hypot(a, b);
      phIn[k] = Math.atan2(b, a);
    }
    let maxM0 = 0;
    for (let k = 0; k <= half; k++) if (mag[k] > maxM0) maxM0 = mag[k];
    const cmp = 1000 / (maxM0 + 1e-12);
    let up = 0, all = 0;
    for (let k = 1; k <= half; k++) {
      const lg = Math.log1p(cmp * mag[k]);
      if (j > 0 && lg > prevLog[k]) up += lg - prevLog[k];
      all += lg;
      prevLog[k] = lg;
    }
    const flux = j > 0 ? up / (all + 1e-12) : 0;
    if (fluxes) fluxes.push(flux);
    const hit = flux > 0.25 && j - lastReset >= 4;
    if (hit) lastReset = j;
    if (j === 0 || hit) {
      for (let k = 0; k <= half; k++) { rot[k] = 0; prevPhOut[k] = phIn[k]; }
    } else {
      const ha = start - prevStart; // real analysis hop for this frame
      // peaks and their regions of influence
      let maxM = 0;
      for (let k = 0; k <= half; k++) if (mag[k] > maxM) maxM = mag[k];
      const floor = maxM * 1e-5;
      const peaks = [];
      for (let k = 2; k < half - 1; k++) {
        const v = mag[k];
        if (v > floor && v > mag[k - 1] && v >= mag[k + 1] && v > mag[k - 2] && v >= mag[k + 2]) peaks.push(k);
      }
      if (!peaks.length) peaks.push(1);
      let pi = 0;
      for (let k = 0; k <= half; k++) {
        while (pi < peaks.length - 1) {
          const p0 = peaks[pi], p1 = peaks[pi + 1];
          let lo = p0;
          for (let q = p0; q <= p1; q++) if (mag[q] < mag[lo]) lo = q;
          if (k > lo) pi++; else break;
        }
        peakOf[k] = peaks[pi];
      }
      for (const p of peaks) {
        const omega = (2 * Math.PI * p) / N;
        const dev = princarg(phIn[p] - prevPhIn[p] - omega * ha);
        const inst = omega + dev / ha;
        const phOut = prevPhOut[p] + inst * Hs;
        rot[p] = phOut - phIn[p];
      }
      for (let k = 0; k <= half; k++) rot[k] = rot[peakOf[k]];
      for (let k = 0; k <= half; k++) prevPhOut[k] = phIn[k] + rot[k];
    }
    for (let k = 0; k <= half; k++) prevPhIn[k] = phIn[k];
    prevStart = start;
    // rotate every channel by the same amount, rebuild, overlap-add
    const o0 = j * Hs - N / 2;
    for (let c = 0; c < nch; c++) {
      const r = re[c], m = im[c];
      for (let k = 0; k <= half; k++) {
        const cr = Math.cos(rot[k]), ci = Math.sin(rot[k]);
        const a = r[k], b = m[k];
        r[k] = a * cr - b * ci;
        m[k] = a * ci + b * cr;
        if (k > 0 && k < half) { r[N - k] = r[k]; m[N - k] = -m[k]; }
      }
      m[0] = 0; m[half] = 0;
      fft.inverse(r, m);
      const d = out[c];
      for (let i = 0; i < N; i++) {
        const t = o0 + i;
        if (t >= 0 && t < outTot) d[t] += r[i] * win[i];
      }
    }
    for (let i = 0; i < N; i++) { const t = o0 + i; if (t >= 0 && t < outTot) norm[t] += win[i] * win[i]; }
  }
  if (fluxes) opts.debug.fluxes = fluxes;
  // middle cycle, joined to the continuation of its own end so the wrap is seamless
  const res = makePcm(sr, nch, outLen);
  const X = Math.min(Math.round(0.01 * sr), outLen >> 2);
  for (let c = 0; c < nch; c++) {
    const d = out[c];
    const o = res.ch[c];
    const at = (t) => (norm[t] > 1e-6 ? d[t] / norm[t] : 0);
    for (let i = 0; i < outLen; i++) o[i] = at(outLen + i);
    for (let i = 0; i < X; i++) {
      const w = (i + 0.5) / X; // equal-gain: both sides are the same music, nearly in phase
      o[i] = at(2 * outLen + i) * (1 - w) + at(outLen + i) * w;
    }
  }
  return res;
}

// Spectral envelope (cepstral smoothing) of a magnitude spectrum, for formant keeping.
function cepstralEnvelope(mag, N, fft, lifter, re, im) {
  const half = N / 2;
  for (let k = 0; k <= half; k++) { re[k] = Math.log(mag[k] + 1e-9); im[k] = 0; }
  for (let k = 1; k < half; k++) { re[N - k] = re[k]; im[N - k] = 0; }
  fft.inverse(re, im);
  for (let n = 0; n < N; n++) {
    const q = Math.min(n, N - n);
    if (q > lifter) re[n] = 0;
    else if (q === lifter) re[n] *= 0.5;
    im[n] = 0;
  }
  fft.forward(re, im);
  const env = new Float64Array(half + 1);
  for (let k = 0; k <= half; k++) env[k] = Math.exp(re[k]);
  return env;
}

/**
 * Puts the spectral envelope (formants, tonal balance) of `ref` back onto `shifted` (same length,
 * both loops). Used after a pitch shift so voices don't go "chipmunk" and the mix keeps its EQ.
 */
export function keepFormants(shifted, ref, ratio = 1) {
  const sr = shifted.sr;
  const L = pcmLen(shifted);
  const N = sr > 60000 ? 4096 : 2048;
  if (L < N * 2 || pcmLen(ref) !== L) return shifted;
  const H = N / 4;
  const half = N / 2;
  const fft = new FFT(N);
  const win = hann(N);
  // Envelope detail: for a single voice/instrument, as fine as its harmonics allow (below both
  // the old and the new pitch period); for a full mix, ~1 kHz.
  const refMono0 = toMono(ref);
  const f0m = detectPitch(refMono0.subarray(Math.max(0, (L >> 1) - 4096), (L >> 1) + 4096), sr);
  const f0 = f0m == null ? 0 : 440 * Math.pow(2, (f0m - 69) / 12);
  const lifter = f0 > 0 ? Math.round(clamp((0.75 * sr) / (f0 * Math.max(1, ratio)), 20, 300)) : Math.max(8, Math.round(sr / 1000));
  const nch = shifted.ch.length;
  const frames = Math.ceil(L / H);
  const out = makePcm(sr, nch, L);
  const acc = out.ch.map(() => new Float64Array(L));
  const norm = new Float64Array(L);
  const sRe = [], sIm = [];
  for (let c = 0; c < nch; c++) { sRe.push(new Float64Array(N)); sIm.push(new Float64Array(N)); }
  const rRe = new Float64Array(N), rIm = new Float64Array(N);
  const tRe = new Float64Array(N), tIm = new Float64Array(N);
  const magS = new Float64Array(half + 1), magR = new Float64Array(half + 1);
  const refMono = refMono0;
  for (let j = 0; j < frames; j++) {
    const st = j * H - N / 2;
    magS.fill(0);
    for (let c = 0; c < nch; c++) {
      const x = shifted.ch[c];
      for (let i = 0; i < N; i++) { sRe[c][i] = x[(((st + i) % L) + L) % L] * win[i]; sIm[c][i] = 0; }
      fft.forward(sRe[c], sIm[c]);
      for (let k = 0; k <= half; k++) magS[k] += Math.hypot(sRe[c][k], sIm[c][k]) / nch;
    }
    for (let i = 0; i < N; i++) { rRe[i] = refMono[(((st + i) % L) + L) % L] * win[i]; rIm[i] = 0; }
    fft.forward(rRe, rIm);
    for (let k = 0; k <= half; k++) magR[k] = Math.hypot(rRe[k], rIm[k]);
    const eS = cepstralEnvelope(magS, N, fft, lifter, tRe, tIm);
    const eR = cepstralEnvelope(magR, N, fft, lifter, tRe, tIm);
    for (let c = 0; c < nch; c++) {
      const r = sRe[c], m = sIm[c];
      for (let k = 0; k <= half; k++) {
        const g = Math.min(8, Math.max(0.125, eR[k] / eS[k]));
        r[k] *= g; m[k] *= g;
        if (k > 0 && k < half) { r[N - k] = r[k]; m[N - k] = -m[k]; }
      }
      m[0] = 0; m[half] = 0;
      fft.inverse(r, m);
      const d = acc[c];
      for (let i = 0; i < N; i++) d[(((st + i) % L) + L) % L] += r[i] * win[i];
    }
    for (let i = 0; i < N; i++) norm[(((st + i) % L) + L) % L] += win[i] * win[i];
  }
  for (let c = 0; c < nch; c++) for (let i = 0; i < L; i++) out.ch[c][i] = norm[i] > 1e-6 ? acc[c][i] / norm[i] : 0;
  return out;
}

function medianOf(buf, n) {
  for (let i = 1; i < n; i++) {
    const v = buf[i];
    let j = i - 1;
    while (j >= 0 && buf[j] > v) { buf[j + 1] = buf[j]; j--; }
    buf[j + 1] = v;
  }
  return buf[n >> 1];
}

/**
 * Splits a loop into its tonal (harmonic) and percussive parts with median filtering
 * (Fitzgerald 2010) and soft masks; h + p add back up to the loop exactly. Circular, so both
 * parts still loop seamlessly.
 */
export function hpssCircular(pcm, { N = 2048, kt = 17, kf = 17 } = {}) {
  const L = pcmLen(pcm);
  const nch = pcm.ch.length;
  const H = N / 4;
  const half = N / 2;
  const bins = half + 1;
  const F = Math.ceil(L / H);
  const fft = new FFT(N);
  const win = new Float64Array(N);
  for (let i = 0; i < N; i++) win[i] = Math.sqrt(0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
  const spec = []; // [frame][channel] = { re, im }
  const mag = new Float32Array(F * bins);
  for (let f = 0; f < F; f++) {
    const st = f * H - half;
    const fr = [];
    for (let c = 0; c < nch; c++) {
      const x = pcm.ch[c];
      const re = new Float64Array(N), im = new Float64Array(N);
      for (let i = 0; i < N; i++) re[i] = x[(((st + i) % L) + L) % L] * win[i];
      fft.forward(re, im);
      fr.push({ re, im });
      for (let k = 0; k < bins; k++) mag[f * bins + k] += Math.hypot(re[k], im[k]) / nch;
    }
    spec.push(fr);
  }
  const buf = new Float64Array(Math.max(kt, kf));
  const hm = new Float32Array(F * bins), pm = new Float32Array(F * bins);
  const ht = kt >> 1, hf = kf >> 1;
  for (let f = 0; f < F; f++) {
    for (let k = 0; k < bins; k++) {
      for (let t = -ht; t <= ht; t++) buf[t + ht] = mag[(((f + t) % F) + F) % F * bins + k];
      hm[f * bins + k] = medianOf(buf, kt);
      let n = 0;
      for (let q = k - hf; q <= k + hf; q++) if (q >= 0 && q < bins) buf[n++] = mag[f * bins + q];
      pm[f * bins + k] = medianOf(buf, n);
    }
  }
  const h = makePcm(pcm.sr, nch, L), p = makePcm(pcm.sr, nch, L);
  const re = new Float64Array(N), im = new Float64Array(N);
  const norm = new Float64Array(L);
  for (let f = 0; f < F; f++) {
    const st = f * H - half;
    for (let i = 0; i < N; i++) norm[(((st + i) % L) + L) % L] += win[i] * win[i];
    for (let c = 0; c < nch; c++) {
      const S = spec[f][c];
      for (const [dst, isH] of [[h, true], [p, false]]) {
        for (let k = 0; k < bins; k++) {
          const a = hm[f * bins + k] ** 2, b = pm[f * bins + k] ** 2;
          const m = a + b > 1e-20 ? (isH ? a : b) / (a + b) : (isH ? 1 : 0);
          re[k] = S.re[k] * m; im[k] = S.im[k] * m;
          if (k > 0 && k < half) { re[N - k] = re[k]; im[N - k] = -im[k]; }
        }
        im[0] = 0; im[half] = 0;
        fft.inverse(re, im);
        const d = dst.ch[c];
        for (let i = 0; i < N; i++) d[(((st + i) % L) + L) % L] += re[i] * win[i];
      }
    }
  }
  for (const d of [h, p]) for (const x of d.ch) for (let i = 0; i < L; i++) x[i] = norm[i] > 1e-9 ? x[i] / norm[i] : 0;
  return { h, p };
}

/** Share of the loop's energy that is percussive (0 = pure tone, 1 = pure hits). */
export function percussiveShare(pcm) {
  const { h, p } = hpssCircular(pcm, { N: 2048 });
  let eh = 0, ep = 0;
  for (let c = 0; c < pcm.ch.length; c++) for (let i = 0; i < h.ch[c].length; i += 2) { eh += h.ch[c][i] ** 2; ep += p.ch[c][i] ** 2; }
  return ep / (eh + ep + 1e-20);
}

/**
 * 'Auto' picks the engine per loop, like a DAW's Beats/Tones warp modes: loops with drums keep
 * WSOLA (it copies real audio, so hits stay exactly as sharp); tonal loops (pads, chords,
 * vocals, melodies) use the phase vocoder, which keeps every partial clean.
 */
export function chooseWarpEngine(pcm) {
  return percussiveShare(pcm) < 0.12 ? 'pv' : 'wsola';
}

/**
 * Stretch a loop to outLen samples and optionally shift pitch by `semis`.
 * engine: 'auto' (default), 'wsola' (beats) or 'pv' (tones). formants: keep the spectral
 * envelope when pitch-shifting.
 */
export function warpLoop(pcm, outLen, semis = 0, { engine = 'auto', formants = false } = {}) {
  if (engine === 'auto') engine = chooseWarpEngine(pcm);
  const stretch = engine === 'wsola' ? stretchCircular : pvStretchCircular;
  if (!semis) return stretch(pcm, outLen);
  const p = Math.pow(2, semis / 12);
  const longLen = Math.max(16, Math.round(outLen * p));
  const st = stretch(pcm, longLen);
  // reading the stretched loop faster raises the pitch; the hits move with it
  const shifted = resampleCircular(st, outLen);
  if (!formants) return shifted;
  return keepFormants(shifted, stretch(pcm, outLen), p);
}

/** YIN pitch detector. Returns a (fractional) MIDI note or null if unpitched. */
export function detectPitch(x, sr, fmin = 45, fmax = 1400) {
  const tauMin = Math.max(2, Math.floor(sr / fmax));
  const tauMax = Math.ceil(sr / fmin);
  const W = Math.min(2048, x.length - tauMax - 2);
  if (W < 256) return null;
  let energy = 0;
  for (let j = 0; j < W; j++) energy += x[j] * x[j];
  if (energy / W < 1e-7) return null;
  const d = new Float64Array(tauMax + 2);
  for (let tau = 1; tau <= tauMax + 1; tau++) {
    let s = 0;
    for (let j = 0; j < W; j++) { const v = x[j] - x[j + tau]; s += v * v; }
    d[tau] = s;
  }
  const cm = new Float64Array(tauMax + 2);
  cm[0] = 1;
  let run = 0;
  for (let tau = 1; tau <= tauMax + 1; tau++) {
    run += d[tau];
    cm[tau] = run > 0 ? (d[tau] * tau) / run : 1;
  }
  let tb = -1;
  for (let tau = tauMin; tau <= tauMax; tau++) {
    if (cm[tau] < 0.15) {
      while (tau + 1 <= tauMax && cm[tau + 1] < cm[tau]) tau++;
      tb = tau;
      break;
    }
  }
  if (tb < 0) {
    let mn = Infinity;
    for (let tau = tauMin; tau <= tauMax; tau++) if (cm[tau] < mn) { mn = cm[tau]; tb = tau; }
    if (mn > 0.35) return null;
  }
  const a = cm[tb - 1];
  const b = cm[tb];
  const c = cm[tb + 1];
  const den = a - 2 * b + c;
  const shift = den !== 0 ? clamp((0.5 * (a - c)) / den, -1, 1) : 0;
  const f0 = sr / (tb + shift);
  return 69 + 12 * Math.log2(f0 / 440);
}

/** Rearranges loop slices (slice 0 stays first) — the classic MPC "chop". */
export function shuffleSlices(pcm, points, rng = Math.random) {
  const L = pcmLen(pcm);
  const pts = [...new Set([0, ...points.filter((p) => p > 0 && p < L)])].sort((a, b) => a - b);
  const segs = pts.map((p, i) => [p, i + 1 < pts.length ? pts[i + 1] : L]);
  if (segs.length < 3) return clonePcm(pcm);
  const rest = segs.slice(1);
  for (let i = rest.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [rest[i], rest[j]] = [rest[j], rest[i]];
  }
  const order = [segs[0], ...rest];
  const out = makePcm(pcm.sr, pcm.ch.length, L);
  const f = Math.round(pcm.sr * 0.0015);
  let w = 0;
  for (const [a, b] of order) {
    const n = b - a;
    for (let c = 0; c < pcm.ch.length; c++) {
      const s = pcm.ch[c];
      const d = out.ch[c];
      for (let i = 0; i < n && w + i < L; i++) {
        let g = 1;
        if (i < f) g = i / f;
        else if (n - 1 - i < f) g = (n - 1 - i) / f;
        d[w + i] = s[a + i] * g;
      }
    }
    w += n;
  }
  return out;
}

// ---------------------------------------------------------------- best-loop finder
function cosSim(a, b) {
  let d = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return na > 1e-12 && nb > 1e-12 ? d / Math.sqrt(na * nb) : 0;
}

/**
 * Scores every bar-aligned loop of `nBeats` beats in `mono` by how loopable it is:
 *  - repeat: the music right before and after it sounds the same (harmony, rhythm, level),
 *    so looping it is what the song itself does;
 *  - steady: no drop-outs, breakdowns or build-ups inside it.
 * tempo: the result of detectTempo for this audio. Returns up to `max` non-overlapping
 * candidates, best first: { beat (index into tempo.beats), score 0..1, repeat, steady }.
 */
export function rankLoops(mono, sr, tempo, nBeats, { max = 5, step = 4 } = {}) {
  const beats = tempo && tempo.beats;
  if (!beats || beats.length < nBeats + 1) return [];
  const B = beats.length;
  const ch = chromagram(mono, sr, 4096, 2048);
  const oe = onsetEnvelope(mono, sr, 1024, 512);
  const feat = beats.map((bt, i) => {
    const a = bt;
    const b = i + 1 < B ? beats[i + 1] : bt + tempo.beatSec;
    const c = new Float64Array(12);
    for (let f = 0; f < ch.count; f++) {
      const t = (f * ch.hop + ch.n / 2) / sr;
      if (t < a) continue;
      if (t >= b) break;
      for (let p = 0; p < 12; p++) c[p] += ch.frames[f * 12 + p];
    }
    const r = new Float64Array(4);
    for (let f = 0; f < oe.env.length; f++) {
      const t = (f * oe.hop + oe.n / 2) / sr;
      if (t < a) continue;
      if (t >= b) break;
      r[Math.min(3, Math.floor((4 * (t - a)) / (b - a)))] += oe.env[f];
    }
    const s0 = Math.max(0, Math.round(a * sr));
    const s1 = Math.min(mono.length, Math.round(b * sr));
    let e = 0;
    for (let k = s0; k < s1; k++) e += mono[k] * mono[k];
    return { c, r, rms: s1 > s0 ? Math.sqrt(e / (s1 - s0)) : 0, ok: s1 - s0 > sr * 0.05 };
  });
  const sim = (i, j) => {
    const x = feat[i], y = feat[j];
    if (!x.ok || !y.ok) return 0;
    const lvl = Math.min(x.rms, y.rms) / Math.max(1e-9, Math.max(x.rms, y.rms));
    return 0.45 * cosSim(x.c, y.c) + 0.35 * cosSim(x.r, y.r) + 0.2 * lvl;
  };
  const cands = [];
  for (let i = ((tempo.downbeat % step) + step) % step; i + nBeats <= B; i += step) {
    let rep = 0, cnt = 0;
    for (let k = 0; k < nBeats; k++) {
      if (i + k + nBeats < B) { rep += sim(i + k, i + k + nBeats); cnt++; }
      if (i + k - nBeats >= 0) { rep += sim(i + k, i + k - nBeats); cnt++; }
    }
    if (!cnt) continue;
    rep /= cnt;
    let m = 0;
    for (let k = 0; k < nBeats; k++) m += feat[i + k].rms;
    m /= nBeats;
    if (m < 0.003) continue; // silence
    let v = 0;
    for (let k = 0; k < nBeats; k++) v += (feat[i + k].rms - m) ** 2;
    const cv = Math.sqrt(v / nBeats) / m;
    const steady = 1 - Math.min(1, cv * 1.5);
    cands.push({ beat: i, repeat: rep, steady, score: clamp(0.72 * rep + 0.28 * steady, 0, 1) });
  }
  cands.sort((a, b) => b.score - a.score);
  const out = [];
  for (const c of cands) {
    if (out.some((o) => Math.abs(o.beat - c.beat) < Math.max(2, nBeats / 2))) continue;
    out.push(c);
    if (out.length >= max) break;
  }
  return out;
}

// ---------------------------------------------------------------- groove
/**
 * The loop's own timing feel, per 16th of a bar: how early/late its hits land (in steps,
 * −0.5..0.5, e.g. +0.33 on the off-16ths for a swung beat) and how loud each position is
 * relative to the loudest (0.5..1). Used to make the sequencer sit in the loop's pocket.
 * Returns null when the loop has too few hits to tell.
 */
export function extractGroove(mono, sr, nBeats) {
  const n = mono.length;
  const steps = Math.round(nBeats * 4);
  if (steps < 2 || n < sr * 0.2) return null;
  const stepLen = n / steps;
  const ons = findOnsets(mono, sr, { minGapSec: Math.max(0.035, (stepLen / sr) * 0.55), max: 256 });
  const M = Math.min(16, steps);
  const sOff = new Float64Array(M), sW = new Float64Array(M), sV = new Float64Array(M), cnt = new Float64Array(M);
  let used = 0;
  for (const o of ons) {
    const u = o.pos / stepLen;
    const k = Math.round(u);
    const dev = u - k;
    if (Math.abs(dev) > 0.45) continue;
    const slot = (((k % steps) + steps) % steps) % M;
    const w = Math.max(0.05, o.strength);
    sOff[slot] += dev * w;
    sW[slot] += w;
    sV[slot] += o.strength;
    cnt[slot]++;
    used++;
  }
  if (used < 3) return null;
  const off = new Array(16).fill(0);
  const vel = new Array(16).fill(0);
  let vmax = 0;
  for (let s = 0; s < M; s++) if (cnt[s]) vmax = Math.max(vmax, sV[s] / cnt[s]);
  const cls = (s) => s % 4;
  for (let s = 0; s < 16; s++) {
    const m = s % M;
    if (cnt[m]) {
      off[s] = sOff[m] / sW[m];
      vel[s] = 0.5 + 0.5 * (sV[m] / cnt[m]) / (vmax || 1);
    } else {
      // no hit at this position: borrow from the same place in other beats
      let o = 0, v = 0, c = 0;
      for (let t = 0; t < M; t++) if (cnt[t] && cls(t) === cls(m)) { o += sOff[t] / sW[t]; v += 0.5 + 0.5 * (sV[t] / cnt[t]) / (vmax || 1); c++; }
      off[s] = c ? o / c : 0;
      vel[s] = c ? v / c : 0.8;
    }
    off[s] = clamp(off[s], -0.45, 0.45);
  }
  // timing is relative to the downbeat: the loop starts on its first hit
  const o0 = off[0];
  for (let s = 0; s < 16; s++) off[s] = clamp(off[s] - o0, -0.45, 0.45);
  const swing = (off[1] + off[3] + off[5] + off[7]) / 4 - (off[0] + off[2] + off[4] + off[6]) / 4;
  return { off, vel, swing, hits: used };
}

// ---------------------------------------------------------------- slice roles (for the Kit track)
/**
 * Guesses which slices work as kick, snare and hat from their first 80 ms:
 * kick = most low-end weight, hat = brightest, snare = punchy and mid-heavy.
 * points: slice start positions (samples). Returns { kick, snare, hat, others[] } (slice indices).
 */
export function sliceRoles(mono, sr, points) {
  const n = mono.length;
  const lpA = Math.exp((-2 * Math.PI * 150) / sr);
  const hpA = Math.exp((-2 * Math.PI * 5000) / sr);
  const feats = points.map((a, i) => {
    const b = Math.min(i + 1 < points.length ? points[i + 1] : n, a + Math.round(0.08 * sr));
    let e = 0, lo = 0, hi = 0, early = 0, late = 0;
    let l = 0, hPrev = 0, hOut = 0;
    const e20 = a + Math.round(0.02 * sr);
    for (let k = a; k < b; k++) {
      const x = mono[k];
      l = (1 - lpA) * x + lpA * l;
      hOut = hpA * (hOut + x - hPrev);
      hPrev = x;
      e += x * x; lo += l * l; hi += hOut * hOut;
      if (k < e20) early += x * x; else late += x * x;
    }
    const len = Math.max(1, b - a);
    const rms = Math.sqrt(e / len);
    const punch = Math.sqrt((early / Math.max(1, Math.min(len, e20 - a))) / (late / Math.max(1, len - (e20 - a)) + 1e-9));
    return { lo: lo / (e + 1e-12), hi: hi / (e + 1e-12), rms, punch: Math.min(4, punch) };
  });
  const loud = Math.max(1e-9, ...feats.map((f) => f.rms));
  const pickBest = (score, exclude) => {
    let best = -1, bs = -Infinity;
    feats.forEach((f, i) => { if (exclude.includes(i)) return; const v = score(f); if (v > bs) { bs = v; best = i; } });
    return best;
  };
  const kick = pickBest((f) => f.lo * (f.rms / loud) * (0.6 + 0.4 * Math.min(1, f.punch / 2)), []);
  const hat = pickBest((f) => f.hi * (0.5 + 0.5 * f.rms / loud), [kick]);
  const snare = pickBest((f) => (1 - f.lo) * (1 - f.hi) * (f.rms / loud) * Math.min(2, f.punch), [kick, hat]);
  const used = [kick, snare, hat];
  const others = feats.map((_, i) => i).filter((i) => !used.includes(i)).sort((x, y) => feats[y].rms - feats[x].rms);
  return { kick: Math.max(0, kick), snare: Math.max(0, snare), hat: Math.max(0, hat), others };
}
