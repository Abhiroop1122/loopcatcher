import { readFileSync, existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { genTrack } from './gentrack.mjs';
const [SP, EXT] = process.argv.slice(2);
const dsp = await import(pathToFileURL(`${EXT}/panel/dsp.js`).href);
let rng = 12345; const rnd = () => { rng = (rng * 1664525 + 1013904223) >>> 0; return rng / 4294967296; };
let fails = 0;
function loopsFor(mono, sr, barsList) {
  const tempo = dsp.detectTempo(mono, sr);
  const out = [];
  for (const bars of barsList) {
    const beats = Math.max(1, Math.round(bars * 4)), nominal = Math.round(beats * tempo.beatSec * sr), step = bars >= 1 ? 4 : 2;
    tempo.beats.forEach((t, i) => {
      if ((((i - tempo.downbeat) % step) + step) % step) return;
      const pos = Math.round(t * sr);
      if (pos < 0.03 * sr || pos + nominal + 0.1 * sr > mono.length) return;
      const si = dsp.refineTransientInfo(mono, sr, pos, 30, 20);
      out.push({ bars, start: si.pos, nominal, len: dsp.loopLengthFromBeats(mono, sr, tempo, i, beats, si), found: si.found });
    });
  }
  return { tempo, out };
}
// 1. steady tracks, many capture offsets: a steady track must never be stretched
for (const [name, opts] of [['F#m 124', { bpm: 124 }], ['D major 100', { bpm: 100, major: true, seed: 11 }]]) for (const sr of [48000, 44100]) {
  const T = genTrack({ sr, seconds: 40, ...opts });
  const full = dsp.toMono({ sr, ch: T.mix });
  let n = 0, bad = 0, worst = 0;
  for (let k = 0; k < 12; k++) {
    const off = Math.floor(rnd() * sr * 3);
    const mono = full.subarray(off, off + Math.round(sr * 34));
    const { out } = loopsFor(mono, sr, [0.5, 1, 2, 4, 8]);
    for (const o of out) { n++; if (o.len !== o.nominal) { bad++; worst = Math.max(worst, Math.abs(o.len - o.nominal) / sr * 1000); } }
  }
  console.log(`${bad ? 'FAIL' : 'PASS'}  steady ${name} @${sr}: ${n} loops (½-8 bars, 12 capture offsets), stretched: ${bad}${bad ? ` (worst ${worst.toFixed(1)} ms)` : ''}`);
  if (bad) fails++;
}
// 2. real YouTube capture (steady electronic track) — made by `run-all.sh --youtube`
if (!existsSync(`${SP}/e2e/yt-hist.json`)) console.log('SKIP  real YouTube capture (run with --youtube once to record one)');
else {
  const d = JSON.parse(readFileSync(`${SP}/e2e/yt-hist.json`, 'utf8'));
  const dec = (b) => { const buf = Buffer.from(b, 'base64'); return new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length)); };
  // the live capture runs through the dropout filter; recordings made before it existed are cleaned here
  const { loadDropoutFilter, filterCapture } = await import('./dropouts-helper.mjs');
  const cap = filterCapture(loadDropoutFilter(EXT), d.sr, dec(d.l), dec(d.r));
  if (cap.stats.count) console.log(`      capture dropouts removed: ${cap.stats.count} (${(cap.stats.frames / d.sr * 1000).toFixed(1)} ms)`);
  const mono = dsp.toMono({ sr: d.sr, ch: [cap.l, cap.r] });
  const { out, tempo } = loopsFor(mono, d.sr, [0.5, 1, 2, 4]);
  const bad = out.filter((o) => o.len !== o.nominal);
  console.log(`${bad.length ? 'FAIL' : 'PASS'}  real YouTube capture (${tempo.bpm} BPM): ${out.length} loops, stretched: ${bad.length}`);
  if (bad.length) fails++;
}
// 3. drifting tracks: drift must still be measured
for (const drift of [0.04, -0.04, 0.03]) {
  const sr = 48000;
  const T = genTrack({ sr, seconds: 36, drift });
  const mono = dsp.toMono({ sr, ch: T.mix });
  const { out } = loopsFor(mono, sr, [2, 4, 8]);
  const bt = T.beatTimes;
  let good = 0, gridGood = 0, tot = 0; const errs = [], gerrs = [];
  for (const o of out) {
    let k = 0; for (let i = 0; i < bt.length; i++) if (Math.abs(bt[i] - o.start / sr) < Math.abs(bt[k] - o.start / sr)) k = i;
    const beats = o.bars * 4; if (k + beats >= bt.length) continue;
    const trueLen = (bt[k + beats] - bt[k]) * sr;
    tot++;
    errs.push(Math.abs(o.len - trueLen) / sr * 1000); gerrs.push(Math.abs(o.nominal - trueLen) / sr * 1000);
    if (Math.abs(o.len - trueLen) / sr < 0.0065) good++;
    if (Math.abs(o.nominal - trueLen) / sr < 0.0065) gridGood++;
  }
  errs.sort((a, b) => a - b); gerrs.sort((a, b) => a - b);
  console.log(`      error ms — Loopcatcher: median ${errs[errs.length >> 1].toFixed(1)}, worst ${errs[errs.length - 1].toFixed(1)} | plain grid: median ${gerrs[gerrs.length >> 1].toFixed(1)}, worst ${gerrs[gerrs.length - 1].toFixed(1)}`);
  const ok = good / tot >= 0.75 && errs[errs.length - 1] < gerrs[gerrs.length - 1];
  console.log(`${ok ? 'PASS' : 'FAIL'}  drift ${drift > 0 ? '+' : ''}${drift * 100}%: ${good}/${tot} loops within 6.5 ms of the real bar length (plain grid: ${gridGood}/${tot})`);
  if (!ok) fails++;
}
console.log(fails ? `\n${fails} FAILED` : '\nSTRESS ALL PASSED');
process.exit(fails ? 1 : 0);
