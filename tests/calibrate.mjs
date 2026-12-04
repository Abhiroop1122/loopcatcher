// Prints the analyzer's confidence numbers on cases with known answers, to set the "unsure" thresholds.
import { readFileSync, existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { genTrack } from './gentrack.mjs';
const [WORK, EXT] = process.argv.slice(2);
const dsp = await import(pathToFileURL(`${EXT}/panel/dsp.js`).href);
const dec = (b) => { const buf = Buffer.from(b, 'base64'); return new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length)); };
const cases = [];
for (const [name, o, truth] of [
  ['synthetic F#m 124 (30 s)', { bpm: 124, seconds: 30 }, 'F#m'],
  ['synthetic F#m 124 (6 s)', { bpm: 124, seconds: 6 }, 'F#m'],
  ['synthetic D 100 (30 s)', { bpm: 100, major: true, seed: 11, seconds: 30 }, 'D'],
  ['ambiguous F#m/A (30 s)', { bpm: 124, ambiguous: true, seconds: 30 }, 'F#m'],
  ['drift +4% (30 s)', { bpm: 124, drift: 0.04, seconds: 30 }, 'F#m']
]) { const T = genTrack({ sr: 44100, ...o }); cases.push([name, dsp.toMono({ sr: 44100, ch: T.mix }), 44100, truth]); }
for (const [name, f, truth] of [['YouTube deep house (21 s)', 'yt-hist.json', 'Em?'], ['YouTube "D minor" backing (5 s)', 'yt-short-dminor.json', 'Dm']]) {
  const p = `${WORK}/e2e/${f}`;
  if (!existsSync(p)) continue;
  const d = JSON.parse(readFileSync(p, 'utf8'));
  cases.push([name, dsp.toMono({ sr: d.sr, ch: [dec(d.l), dec(d.r)] }), d.sr, truth]);
}
console.log('case'.padEnd(34), 'key'.padEnd(5), 'r'.padEnd(6), 'margin'.padEnd(7), 'frames'.padEnd(7), 'alt'.padEnd(5), 'certain', '| bpm   tempoConf');
for (const [name, mono, sr, truth] of cases) {
  const k = dsp.detectKey(mono, sr);
  const t = dsp.detectTempo(mono, sr);
  const frames = Math.floor((mono.length - 8192) / 4096) + 1;
  console.log(name.padEnd(34), k.short.padEnd(5), k.confidence.toFixed(3).padEnd(6), k.margin.toFixed(3).padEnd(7), String(frames).padEnd(7), k.alt.short.padEnd(5), String(k.certain).padEnd(7), '|', t ? String(t.bpm).padEnd(5) : '-', t ? t.confidence.toFixed(2) : '', ` (truth key ${truth})`);
}
