// Warp quality: the new 'Auto' engine (phase vocoder for tonal loops, WSOLA for loops with drums) vs the old WSOLA-only warp.
// Usage: node warptest.mjs "<extension folder>"   (exits non-zero if the new engine is worse)
import { pathToFileURL } from 'node:url';
const EXT = process.argv[2];
const dsp = await import(pathToFileURL(`${EXT}/panel/dsp.js`).href);
const { FFT, hann } = await import(pathToFileURL(`${EXT}/panel/fft.js`).href);
let fails = 0;
const check = (name, cond, info = '') => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${info ? '  — ' + info : ''}`); if (!cond) fails++; };
const sr = 44100;
const stereo = (f) => ({ sr, ch: [f, Float32Array.from(f)] });
const dB = (x) => 10 * Math.log10(x + 1e-20);

function spectrum(x, n = 65536) {
  const fft = new FFT(n), w = hann(n), re = new Float64Array(n), im = new Float64Array(n);
  const o = Math.max(0, Math.floor((x.length - n) / 2));
  for (let i = 0; i < n; i++) re[i] = (x[o + i] || 0) * w[i];
  fft.forward(re, im);
  const m = new Float64Array(n / 2);
  for (let k = 0; k < n / 2; k++) m[k] = re[k] * re[k] + im[k] * im[k];
  return { m, hz: sr / n };
}
// share of energy within ±6 Hz of the given partials (1 = perfectly clean)
function purity(x, freqs) {
  const { m, hz } = spectrum(x);
  let tot = 0, near = 0;
  for (let k = 1; k < m.length; k++) { const f = k * hz; if (f < 50 || f > 5000) continue; tot += m[k]; if (freqs.some((p) => Math.abs(f - p) <= 6)) near += m[k]; }
  return near / tot;
}
// amplitude wobble: std/mean of 10 ms RMS (a steady chord should stay steady)
function wobble(x) {
  const h = Math.round(0.01 * sr), r = [];
  for (let i = 0; i + h <= x.length; i += h) { let s = 0; for (let j = 0; j < h; j++) s += x[i + j] ** 2; r.push(Math.sqrt(s / h)); }
  const mean = r.reduce((a, b) => a + b) / r.length;
  return Math.sqrt(r.reduce((a, b) => a + (b - mean) ** 2, 0) / r.length) / mean;
}
function seam(x) {
  let avg = 0; for (let i = 1; i < x.length; i++) avg += Math.abs(x[i] - x[i - 1]); avg /= x.length - 1;
  return Math.abs(x[0] - x[x.length - 1]) / avg;
}
const run = (pcm, len, semis, eng, formants = false) => { const t = Date.now(); const o = dsp.warpLoop(pcm, len, semis, { engine: eng, formants }); return { o, ms: Date.now() - t }; };

// 1. steady chord, stretched ±10 %
{
  // a seamless loop like the ones Loopcatcher cuts: every partial fits a whole number of cycles
  const n = 4 * sr, f = [220, 277.25, 329.75], x = new Float32Array(n);
  for (let i = 0; i < n; i++) for (const p of f) x[i] += 0.2 * Math.sin((2 * Math.PI * p * i) / sr);
  for (const ratio of [1.1, 0.9]) {
    const len = Math.round(n * ratio);
    const a = run(stereo(x), len, 0, 'wsola'), b = run(stereo(x), len, 0, 'auto');
    const pa = purity(a.o.ch[0], f), pb = purity(b.o.ch[0], f);
    check(`chord ×${ratio}: cleaner tone`, pb >= pa - 0.002 && pb > 0.99, `purity old (WSOLA) ${(pa * 100).toFixed(2)}% → new ${(pb * 100).toFixed(2)}% · ${b.ms} ms`);
    check(`chord ×${ratio}: exact length, seamless`, b.o.ch[0].length === len && seam(b.o.ch[0]) < 4, `seam ${seam(b.o.ch[0]).toFixed(2)} (≈1 = an ordinary step)`);
  }
}
// 1b. dense pad: 7 detuned voices with slow swells (where a single splice point can't fit every partial)
{
  const n = 4 * sr, x = new Float32Array(n), f = [];
  for (const base of [146.75, 220, 277.25, 329.75]) for (const det of [-0.5, 0.5]) f.push(base + det);
  for (let i = 0; i < n; i++) { const sw = 0.6 + 0.4 * Math.sin((2 * Math.PI * 0.5 * i) / sr); for (const p of f) x[i] += 0.1 * sw * Math.sin((2 * Math.PI * p * i) / sr); }
  for (const ratio of [1.18, 0.85]) {
    const len = Math.round(n * ratio);
    const a = run(stereo(x), len, 0, 'wsola'), b = run(stereo(x), len, 0, 'auto');
    const pa = purity(a.o.ch[0], f), pb = purity(b.o.ch[0], f);
    check(`pad ×${ratio}: cleaner tone`, pb > pa && pb > 0.99, `purity old ${(pa * 100).toFixed(2)}% → new ${(pb * 100).toFixed(2)}%`);
  }
}
// 2. harmonic tone pitched +3 / −5 semitones: right pitch, same length
{
  const n = 4 * sr, x = new Float32Array(n);
  for (let i = 0; i < n; i++) for (let h = 1; h <= 10; h++) x[i] += (0.3 / h) * Math.sin((2 * Math.PI * 220 * h * i) / sr);
  for (const st of [3, -5]) {
    const b = run(stereo(x), n, st, 'auto');
    const want = 220 * Math.pow(2, st / 12);
    const m = dsp.detectPitch(b.o.ch[0].subarray(sr, sr + 8192), sr);
    const got = m == null ? 0 : 440 * Math.pow(2, (m - 69) / 12);
    check(`pitch ${st > 0 ? '+' : ''}${st} st`, Math.abs(got / want - 1) < 0.005 && b.o.ch[0].length === n, `${got.toFixed(2)} Hz (want ${want.toFixed(2)}) · ${b.ms} ms`);
  }
}
// 3. drums: attacks stay sharp (little pre-echo before each hit)
{
  const bpm = 120, beat = (60 / bpm) * sr, n = Math.round(8 * beat), x = new Float32Array(n);
  let seed = 7; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };
  for (let b = 0; b < 8; b++) {
    const k0 = Math.round(b * beat);
    for (let i = 0; i < 0.25 * sr && k0 + i < n; i++) x[k0 + i] += 0.8 * Math.exp(-i / (0.06 * sr)) * Math.sin(2 * Math.PI * (55 + 90 * Math.exp(-i / 800)) * i / sr);
    const h0 = Math.round((b + 0.5) * beat);
    for (let i = 0; i < 0.03 * sr && h0 + i < n; i++) x[h0 + i] += 0.3 * Math.exp(-i / (0.006 * sr)) * rnd();
  }
  const ratio = 1.12, len = Math.round(n * ratio);
  const pre = (o) => { // energy in the 15 ms before each kick vs the 15 ms after, in dB (lower = sharper)
    let r = 0; const w = Math.round(0.015 * sr);
    for (let b = 1; b < 8; b++) {
      const t = Math.round(b * beat * ratio); let e0 = 0, e1 = 0;
      for (let i = 0; i < w; i++) { e0 += o[t - w - 2 + i] ** 2; e1 += o[t + i] ** 2; }
      r += dB(e0 / e1);
    }
    return r / 7;
  };
  const a = run(stereo(x), len, 0, 'wsola'), b = run(stereo(x), len, 0, 'auto'), c = run(stereo(x), len, 0, 'pv');
  const pa = pre(a.o.ch[0]), pb = pre(b.o.ch[0]), pc = pre(c.o.ch[0]);
  check('drums ×1.12: hits stay sharp (Auto picks Beats)', pb < -60, `pre-echo old ${pa.toFixed(1)} dB · new ${pb.toFixed(1)} dB (Tones engine would give ${pc.toFixed(1)} dB)`);
  // where do the kicks land? (they must stay on the new grid so the loop still lines up in a DAW)
  const onset = (y, t0) => { for (let i = t0 - Math.round(0.03 * sr); i < t0 + Math.round(0.03 * sr); i++) if (Math.abs(y[i]) > 0.05) return (i - t0) / sr * 1000; return 99; };
  const offs = [1, 2, 3, 4, 5, 6, 7].map((k) => onset(b.o.ch[0], Math.round(k * beat * ratio)));
  const worst = Math.max(...offs.map(Math.abs));
  check('drums ×1.12: kicks land on the new grid', worst < 3, offs.map((v) => v.toFixed(1)).join(' ') + ' ms');
  const beatsOut = dsp.detectTempo(dsp.toMono(b.o), sr).bpm;
  check('drums ×1.12: new tempo', Math.abs(beatsOut - bpm / ratio) < 0.6, `${beatsOut} BPM (want ${(bpm / ratio).toFixed(1)}) · ${b.ms} ms for ${(len / sr).toFixed(1)} s`);
}
// 4. a sung vowel pitched +5 st: formants stay put with "Keep formants"
{
  const n = 4 * sr, f0 = 150, x = new Float32Array(n);
  const formants = [[700, 110], [1220, 120], [2600, 160]];
  for (let h = 1; h * f0 < 5000; h++) {
    const fh = h * f0; let g = 0;
    for (const [fc, bw] of formants) g += 1 / (1 + ((fh - fc) / (bw / 2)) ** 2);
    for (let i = 0; i < n; i++) x[i] += 0.08 * g * Math.sin((2 * Math.PI * fh * i) / sr + h);
  }
  const f1 = (o) => { // strongest smoothed band between 400 and 1000 Hz
    const { m, hz } = spectrum(o); let best = 0, bf = 0;
    for (let f = 400; f <= 1000; f += 10) { let s = 0; for (let k = Math.round((f - 60) / hz); k <= Math.round((f + 60) / hz); k++) s += m[k]; if (s > best) { best = s; bf = f; } }
    return bf;
  };
  const plain = run(stereo(x), n, 5, 'auto', false), kept = run(stereo(x), n, 5, 'auto', true);
  const fp = f1(plain.o.ch[0]), fk = f1(kept.o.ch[0]);
  check('voice +5 st: first formant stays near 700 Hz with "Keep formants"', Math.abs(fk - 700) <= 110 && Math.abs(fp - 700) > Math.abs(fk - 700), `plain ${fp} Hz · kept ${fk} Hz · ${kept.ms} ms`);
}
console.log(fails ? `\n${fails} FAILED` : '\nWARP ALL PASSED');
process.exit(fails ? 1 : 0);
