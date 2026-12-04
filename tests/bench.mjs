// Accuracy benchmark: runs the panel's analysis + loop pick on songs with known answers.
//   node bench.mjs <extension-folder>                       → 30 varied synthetic songs
//   node bench.mjs <extension-folder> --dir <folder>        → real recordings listed in <folder>/truth.csv
//        truth.csv lines: file,bpm,key   e.g.  track01.mp3,124,F#m   (key: "F#m", "A", "Bb minor", "C major")
// Writes a markdown report to work/bench-report.md (or --out <file>). Exit code 1 if a target is missed.
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { genSong, BENCH } from './gensong.mjs';

const args = process.argv.slice(2);
const EXT = resolve(args[0]);
const dirArg = args.includes('--dir') ? resolve(args[args.indexOf('--dir') + 1]) : null;
const here = dirname(new URL(import.meta.url).pathname);
const outPath = args.includes('--out') ? resolve(args[args.indexOf('--out') + 1]) : join(here, 'work', 'bench-report.md');
const dsp = await import(pathToFileURL(`${EXT}/panel/dsp.js`).href);
const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLAT = { Db: 1, Eb: 3, Gb: 6, Ab: 8, Bb: 10 };

function parseKey(str) {
  const m = String(str).trim().match(/^([A-Ga-g])([#b]?)\s*(m|min|minor|maj|major)?$/i);
  if (!m) return null;
  const letter = m[1].toUpperCase();
  let tonic = NAMES.indexOf(letter);
  if (m[2] === '#') tonic = (tonic + 1) % 12;
  if (m[2] === 'b') tonic = FLAT[letter + 'b'] ?? (tonic + 11) % 12;
  const mode = m[3] && /^m(in(or)?)?$/i.test(m[3]) ? 'minor' : 'major';
  return { tonic, mode };
}
const keyStr = (k) => NAMES[k.tonic] + (k.mode === 'minor' ? 'm' : '');

// MIREX weighted key score
function keyScore(est, truth) {
  if (est.tonic === truth.tonic && est.mode === truth.mode) return 1;
  if (est.mode === truth.mode && ((est.tonic - truth.tonic + 12) % 12 === 7 || (est.tonic - truth.tonic + 12) % 12 === 5)) return 0.5;
  if (truth.mode === 'minor' && est.mode === 'major' && est.tonic === (truth.tonic + 3) % 12) return 0.3;
  if (truth.mode === 'major' && est.mode === 'minor' && est.tonic === (truth.tonic + 9) % 12) return 0.3;
  if (est.tonic === truth.tonic) return 0.2;
  return 0;
}

// Same steps as the panel: analysis on the clip, then the latest 2-bar loop
function analyse(pcm) {
  const sr = pcm.sr;
  const mono = dsp.toMono(pcm);
  const chroma = dsp.chromagram(mono, sr);
  const tempo = dsp.detectTempo(mono, sr, { chroma });
  const key = dsp.detectKey(mono, sr, chroma);
  let loop = null;
  if (tempo) {
    const xf = Math.round(0.012 * sr);
    const nominal = Math.round(8 * tempo.beatSec * sr);
    const cands = tempo.beats.map((t, i) => i).filter((i) => (((i - tempo.downbeat) % 4) + 4) % 4 === 0
      && Math.round(tempo.beats[i] * sr) >= xf && Math.round(tempo.beats[i] * sr) + nominal + Math.round(0.01 * sr) <= mono.length);
    if (cands.length) {
      const i = cands[cands.length - 1];
      const pos = Math.round(tempo.beats[i] * sr);
      const si = dsp.refineTransientInfo(mono, sr, pos, 30, 20);
      let start = si.pos;
      let found = si.found;
      if (start < xf || start + nominal > mono.length) { start = pos; found = false; }
      const len = dsp.loopLengthFromBeats(mono, sr, tempo, i, 8, { pos: start, found });
      loop = { start: start / sr, len: len / sr };
    }
  }
  return { tempo, key, loop };
}

function decode(file) {
  const r = spawnSync('ffmpeg', ['-v', 'error', '-i', file, '-t', '90', '-f', 'f32le', '-ac', '2', '-ar', '44100', '-'], { maxBuffer: 1 << 30 });
  if (r.status !== 0) throw new Error(`ffmpeg could not read ${file}: ${r.stderr}`);
  const f = new Float32Array(r.stdout.buffer, r.stdout.byteOffset, r.stdout.length >> 2);
  const n = f.length >> 1;
  const L = new Float32Array(n), R = new Float32Array(n);
  for (let i = 0; i < n; i++) { L[i] = f[2 * i]; R[i] = f[2 * i + 1]; }
  return { sr: 44100, ch: [L, R] };
}

const rows = [];
if (dirArg) {
  const csv = readFileSync(join(dirArg, 'truth.csv'), 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#') && !/^file\s*,/i.test(l));
  for (const line of csv) {
    const [file, bpm, key] = line.split(',').map((x) => x.trim());
    const truthKey = parseKey(key);
    if (!truthKey) { console.log(`skip ${file}: unreadable key "${key}"`); continue; }
    rows.push({ name: file, truth: { bpm: Number(bpm), ...truthKey }, get pcm() { return decode(join(dirArg, file)); } });
  }
} else {
  for (const c of BENCH) {
    const song = genSong({ ...c, seconds: 30, sr: 44100 });
    rows.push({ name: c.name, truth: song.truth, pcm: { sr: song.sr, ch: song.ch }, style: c });
  }
}

const results = [];
for (const r of rows) {
  const t0 = Date.now();
  const a = analyse(r.pcm);
  const ms = Date.now() - t0;
  const tb = r.truth.bpm;
  const bpm = a.tempo ? a.tempo.bpm : 0;
  const near = (x, y) => Math.abs(x - y) / y <= 0.04;
  const acc1 = near(bpm, tb);
  const acc2 = [1, 2, 0.5, 3, 1 / 3].some((f) => near(bpm, tb * f));
  const exact = Math.abs(bpm - tb) <= 0.5;
  const ks = keyScore(a.key, r.truth);
  const res = { name: r.name, truthBpm: tb, bpm, exact, acc1, acc2, tempoSure: a.tempo ? a.tempo.certain : false,
    truthKey: keyStr(r.truth), key: a.key.short, keyScore: ks, keySure: a.key.certain, alt: a.key.alt.short, ms };
  if (a.loop && r.truth.beatTimes) {
    const bt = r.truth.beatTimes;
    let k = 0; for (let i = 0; i < bt.length; i++) if (Math.abs(bt[i] - a.loop.start) < Math.abs(bt[k] - a.loop.start)) k = i;
    res.startOffMs = (a.loop.start - bt[k]) * 1000;
    res.onBeat = Math.abs(res.startOffMs) <= 10;
    // bar line: beat k is a bar start in the song (or, for half-time feels, every other bar line also counts)
    res.onBar = res.onBeat && k % 4 === 0;
    const beatsInLoop = Math.round(a.loop.len / (60 / Math.max(1, bpm)));
    if (k + 8 < bt.length && Math.abs(bpm - tb) / tb < 0.04) res.lenErrMs = Math.abs(a.loop.len - (bt[k + 8] - bt[k])) * 1000;
    res.beatsInLoop = beatsInLoop;
  }
  results.push(res);
  const flag = (b) => (b ? '✓' : '✗');
  console.log(`${flag(res.acc2)} ${flag(res.keyScore === 1)} ${r.name.padEnd(32)} tempo ${String(bpm).padEnd(6)} (true ${tb})${res.tempoSure ? '' : ' unsure'}  key ${res.key.padEnd(4)}${res.keySure ? ' ' : '?'} (true ${res.truthKey})${res.startOffMs != null ? `  start ${res.startOffMs.toFixed(1)} ms ${res.onBar ? 'bar' : res.onBeat ? 'beat' : 'OFF'}` : ''}${res.lenErrMs != null ? `  len err ${res.lenErrMs.toFixed(1)} ms` : ''}`);
}

const N = results.length;
const pct = (n) => `${Math.round((n / N) * 100)}%`;
const wrongKeys = results.filter((r) => r.keyScore < 1);
const rightKeys = results.filter((r) => r.keyScore === 1);
const withLoop = results.filter((r) => r.startOffMs != null);
const lenErrs = results.filter((r) => r.lenErrMs != null).map((r) => r.lenErrMs).sort((a, b) => a - b);
const summary = {
  songs: N,
  tempoExact: results.filter((r) => r.exact).length,
  tempoAcc1: results.filter((r) => r.acc1).length,
  tempoAcc2: results.filter((r) => r.acc2).length,
  keyExact: rightKeys.length,
  keyMirex: results.reduce((s, r) => s + r.keyScore, 0) / N,
  wrongKeysFlagged: wrongKeys.filter((r) => !r.keySure).length,
  wrongKeys: wrongKeys.length,
  rightKeysFlagged: rightKeys.filter((r) => !r.keySure).length,
  loopsOnBeat: withLoop.filter((r) => r.onBeat).length,
  loopsOnBar: withLoop.filter((r) => r.onBar).length,
  loops: withLoop.length,
  lenErrMedian: lenErrs.length ? lenErrs[lenErrs.length >> 1] : null,
  lenErrWorst: lenErrs.length ? lenErrs[lenErrs.length - 1] : null
};
const lines = [];
lines.push(`# Loopcatcher accuracy benchmark — ${dirArg ? 'real recordings' : '30 varied synthetic songs'}`, '');
lines.push(`Run ${new Date().toISOString().slice(0, 16).replace('T', ' ')} · ${N} songs`, '');
lines.push('| Measure | Result |', '| --- | --- |');
lines.push(`| Tempo exact (±0.5 BPM) | ${summary.tempoExact}/${N} (${pct(summary.tempoExact)}) |`);
lines.push(`| Tempo within 4% | ${summary.tempoAcc1}/${N} (${pct(summary.tempoAcc1)}) |`);
lines.push(`| Tempo within 4% allowing ½ / ×2 / ×3 | ${summary.tempoAcc2}/${N} (${pct(summary.tempoAcc2)}) |`);
lines.push(`| Key exactly right | ${summary.keyExact}/${N} (${pct(summary.keyExact)}) |`);
lines.push(`| Key weighted score (MIREX: fifth 0.5, relative 0.3, parallel 0.2) | ${summary.keyMirex.toFixed(3)} |`);
lines.push(`| Wrong keys flagged "unsure" | ${summary.wrongKeysFlagged}/${summary.wrongKeys} |`);
lines.push(`| Right keys flagged "unsure" (false alarms) | ${summary.rightKeysFlagged}/${summary.keyExact} |`);
if (summary.loops) {
  lines.push(`| Loop starts on a beat (±10 ms) | ${summary.loopsOnBeat}/${summary.loops} |`);
  lines.push(`| Loop starts on the bar line | ${summary.loopsOnBar}/${summary.loops} |`);
  if (summary.lenErrMedian != null) lines.push(`| Loop length error vs true bars (median / worst) | ${summary.lenErrMedian.toFixed(1)} / ${summary.lenErrWorst.toFixed(1)} ms |`);
}
lines.push('', '| Song | Tempo (true) | Key (true) | Loop start |', '| --- | --- | --- | --- |');
for (const r of results) {
  lines.push(`| ${r.name} | ${r.acc2 ? '✓' : '✗'} ${r.bpm} (${r.truthBpm})${r.tempoSure ? '' : ' unsure'} | ${r.keyScore === 1 ? '✓' : '✗'} ${r.key}${r.keySure ? '' : '?'} (${r.truthKey}) | ${r.startOffMs == null ? '—' : `${r.onBar ? 'bar' : r.onBeat ? 'beat' : 'OFF'} ${r.startOffMs.toFixed(1)} ms`} |`);
}
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, lines.join('\n') + '\n');
console.log('\n' + lines.slice(0, 16).join('\n'));
console.log(`\nreport: ${outPath}`);

// targets (synthetic set only — real recordings are reported, not graded)
if (!dirArg) {
  const fails = [];
  if (summary.tempoAcc2 / N < 0.9) fails.push('tempo (½/×2 allowed) below 90%');
  if (summary.keyExact / N < 0.9) fails.push('key below 90%');
  if (summary.loops && summary.loopsOnBeat / summary.loops < 0.9) fails.push('loop starts on a beat below 90%');
  if (summary.lenErrWorst != null && summary.lenErrWorst > 10) fails.push('worst loop-length error above 10 ms');
  if (summary.keyExact && summary.rightKeysFlagged / summary.keyExact > 0.1) fails.push('too many false "unsure" key flags');
  if (summary.wrongKeys && summary.wrongKeysFlagged / summary.wrongKeys < 0.5) fails.push('fewer than half of wrong keys flagged');
  console.log(fails.length ? `\nTARGETS MISSED: ${fails.join('; ')}` : '\nALL TARGETS MET');
  process.exit(fails.length ? 1 : 0);
}
