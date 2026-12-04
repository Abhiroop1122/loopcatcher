// Phase C checks in Node: FLAC (bit-exact through ffmpeg), ZIP (unzip -t), WAV slice markers,
// groove extraction, best-loop ranking, and the engine's pattern timeline.
// Usage: node phasec.mjs <extension folder>
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const EXT = process.argv[2];
const P = (f) => pathToFileURL(`${EXT}/panel/${f}`).href;
const dsp = await import(P('dsp.js'));
const ex = await import(P('export.js'));
const seqm = await import(P('sequencer.js'));

let fails = 0;
const check = (name, cond, info = '') => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${info ? '  — ' + info : ''}`); if (!cond) fails++; };
const tmp = mkdtempSync(join(tmpdir(), 'lc-phasec-'));
const has = (cmd) => { try { execFileSync('which', [cmd], { stdio: 'ignore' }); return true; } catch { return false; } };

// ---------------------------------------------------------------- test audio
function music(sr, sec, seed = 1) {
  const rng = seqm.mulberry32(seed);
  const n = Math.round(sr * sec);
  const L = new Float32Array(n), R = new Float32Array(n);
  const beat = Math.round(sr * 0.5);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const ph = i % beat;
    const kick = ph < sr * 0.15 ? Math.sin(2 * Math.PI * 55 * (ph / sr) * (1 + 2 * Math.exp(-ph / (sr * 0.02)))) * Math.exp(-ph / (sr * 0.05)) : 0;
    const chord = 0.12 * (Math.sin(2 * Math.PI * 220 * t) + Math.sin(2 * Math.PI * 277.2 * t) + Math.sin(2 * Math.PI * 329.6 * t));
    const hat = (rng() * 2 - 1) * 0.05 * Math.exp(-((i % (beat / 2)) / (sr * 0.01)));
    L[i] = 0.6 * kick + chord + hat;
    R[i] = 0.6 * kick + chord * 0.9 - hat;
  }
  return { sr, ch: [L, R] };
}

// ---------------------------------------------------------------- FLAC
if (!has('ffmpeg')) console.log('SKIP  FLAC decode checks (ffmpeg not installed)');
for (const [sr, bits, nch] of [[44100, 16, 2], [48000, 24, 2], [48000, 16, 1], [96000, 24, 2]]) {
  const pcm = music(sr, 3.3, bits);
  if (nch === 1) pcm.ch = [pcm.ch[0]];
  // a constant block and a digital-silence block exercise the CONSTANT subframe
  pcm.ch.forEach((c) => { c.fill(0, 4096 * 5, 4096 * 6); c.fill(0.25, 4096 * 7, 4096 * 8); });
  const rng = seqm.mulberry32(7);
  const ints = ex.quantize(pcm, bits, rng);
  const t0 = performance.now();
  const blob = ex.encodeFlac(pcm, { bitDepth: bits, ints, title: 'Test loop', bpm: 120, comment: 'Loopcatcher test' });
  const ms = performance.now() - t0;
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const wavBytes = pcm.ch[0].length * nch * (bits / 8);
  const f = join(tmp, `t${sr}_${bits}_${nch}.flac`);
  writeFileSync(f, bytes);
  const label = `[${sr} Hz ${bits}-bit ${nch === 1 ? 'mono' : 'stereo'}]`;
  if (!has('ffmpeg')) continue;
  let ok = false;
  let info = '';
  try {
    const fmt = bits === 16 ? 's16le' : 's32le';
    const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', f, '-f', fmt, '-acodec', bits === 16 ? 'pcm_s16le' : 'pcm_s32le', '-'], { maxBuffer: 1 << 28 });
    const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    const n = ints[0].length;
    const step = bits === 16 ? 2 : 4;
    ok = raw.byteLength === n * nch * step;
    let bad = 0;
    for (let i = 0; ok && i < n; i++) {
      for (let c = 0; c < nch; c++) {
        const o = (i * nch + c) * step;
        const v = bits === 16 ? dv.getInt16(o, true) : dv.getInt32(o, true) >> 8;
        if (v !== ints[c][i]) { bad++; if (bad < 3) info += ` [${i},${c}] ${v}≠${ints[c][i]}`; }
      }
    }
    ok = ok && bad === 0;
    info = `${(bytes.length / 1024).toFixed(0)} KB = ${((bytes.length / wavBytes) * 100).toFixed(0)}% of WAV, ${ms.toFixed(0)} ms` + info;
  } catch (e) { info = String(e.stderr || e.message).slice(0, 300); }
  check(`${label} FLAC decodes bit-exact`, ok, info);
  try {
    const probe = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=sample_rate,channels,bits_per_raw_sample:format_tags=TITLE,BPM', '-of', 'json', f]).toString();
    const j = JSON.parse(probe);
    const st = j.streams[0];
    const tags = j.format.tags || {};
    check(`${label} FLAC header + tags`, Number(st.sample_rate) === sr && st.channels === nch && Number(st.bits_per_raw_sample) === bits && (tags.TITLE || tags.title) === 'Test loop' && String(tags.BPM || tags.bpm) === '120', probe.replace(/\s+/g, ' ').slice(0, 160));
  } catch (e) { check(`${label} FLAC header + tags`, false, String(e.message).slice(0, 200)); }
}
// strict decode: ffmpeg with CRC checks on
if (has('ffmpeg')) {
  const pcm = music(48000, 2, 3);
  const f = join(tmp, 'crc.flac');
  writeFileSync(f, new Uint8Array(await ex.encodeFlac(pcm, { bitDepth: 24 }).arrayBuffer()));
  let err = '';
  try { execFileSync('ffmpeg', ['-v', 'error', '-err_detect', 'crccheck+bitstream+buffer+explode', '-i', f, '-f', 'null', '-'], { stdio: ['ignore', 'ignore', 'pipe'] }); } catch (e) { err = String(e.stderr || e.message); }
  check('FLAC frame CRCs verify (ffmpeg -err_detect explode)', err === '', err.slice(0, 200));
}

// ---------------------------------------------------------------- WAV markers
{
  const pcm = music(44100, 1, 4);
  const marks = [0, 11025, 22050, 33075].map((pos, i) => ({ pos, label: `Slice ${i + 1}` }));
  const blob = ex.encodeWav(pcm, { bitDepth: 16, loop: true, bpm: 120, beats: 2, markers: marks });
  const b = new Uint8Array(await blob.arrayBuffer());
  const dv = new DataView(b.buffer);
  const chunks = {};
  for (let o = 12; o + 8 <= b.length;) {
    const id = String.fromCharCode(...b.slice(o, o + 4));
    const size = dv.getUint32(o + 4, true);
    const key = id === 'LIST' ? 'LIST-' + String.fromCharCode(...b.slice(o + 8, o + 12)) : id;
    chunks[key] = { o, size };
    o += 8 + size + (size & 1);
  }
  const cue = chunks['cue '];
  let cueOk = !!cue && dv.getUint32(cue.o + 8, true) === 4;
  const pos = [];
  for (let i = 0; cueOk && i < 4; i++) pos.push(dv.getUint32(cue.o + 12 + 24 * i + 20, true));
  cueOk = cueOk && pos.join() === marks.map((m) => m.pos).join();
  const adtl = chunks['LIST-adtl'];
  const txt = adtl ? Buffer.from(b.slice(adtl.o, adtl.o + 8 + adtl.size)).toString('latin1') : '';
  check('WAV slice markers: cue points at slice starts', cueOk, `positions ${pos.join(', ')}`);
  check('WAV slice markers: labels', adtl && (txt.match(/labl/g) || []).length === 4 && txt.includes('Slice 3'), `${(txt.match(/labl/g) || []).length} labels`);
  check('WAV with markers still has data/smpl/acid', !!chunks.data && !!chunks.smpl && !!chunks.acid);
  if (has('ffprobe')) {
    const f = join(tmp, 'marks.wav');
    writeFileSync(f, b);
    let ok = true;
    try { execFileSync('ffprobe', ['-v', 'error', f]); } catch { ok = false; }
    check('WAV with markers opens in ffprobe', ok);
  }
}

// ---------------------------------------------------------------- ZIP
{
  const files = [
    { name: 'Loop - Test/loop.wav', blob: ex.encodeWav(music(22050, 0.5, 5), { bitDepth: 16 }) },
    { name: 'Loop - Test/notes ü.txt', blob: new Blob(['hello zip\n']) },
    { name: 'Loop - Test/empty.txt', blob: new Blob([]) }
  ];
  const zip = await ex.makeZip(files, new Date(2026, 11, 4, 12, 30, 10));
  const f = join(tmp, 't.zip');
  writeFileSync(f, new Uint8Array(await zip.arrayBuffer()));
  if (has('unzip')) {
    let out = '';
    let ok = true;
    try { out = execFileSync('unzip', ['-t', f]).toString(); } catch (e) { ok = false; out = String(e.stdout || e.message); }
    check('ZIP passes unzip -t (CRCs, 3 files)', ok && /No errors detected/.test(out) && (out.match(/OK/g) || []).length === 3, out.split('\n').slice(-2).join(' '));
  }
  if (has('python3')) {
    // Python's zipfile follows the UTF-8 name flag (macOS's old unzip does not)
    const txt = execFileSync('python3', ['-I', '-c', 'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); print(repr(z.namelist())); sys.stdout.write(z.read("Loop - Test/notes \u00fc.txt").decode())', f]).toString();
    check('ZIP: UTF-8 file name and content round-trip', txt.includes('notes ü.txt') && txt.endsWith('hello zip\n'), txt.split('\n')[0]);
  }
  check('crc32 known value', ex.crc32(new TextEncoder().encode('123456789')) === 0xcbf43926);
}

// ---------------------------------------------------------------- groove
{
  const sr = 44100;
  const bpm = 100;
  const beats = 8;
  const stepLen = (60 / bpm / 4) * sr;
  const n = Math.round(beats * 4 * stepLen);
  for (const swing of [0, 0.3]) {
    const x = new Float32Array(n);
    const rng = seqm.mulberry32(9);
    for (let s = 0; s < beats * 4; s++) {
      const pos = Math.round((s + (s % 2 ? swing : 0)) * stepLen);
      const amp = s % 4 === 0 ? 0.9 : s % 2 === 0 ? 0.5 : 0.3;
      for (let i = 0; i < sr * 0.03 && pos + i < n; i++) x[pos + i] += (rng() * 2 - 1) * amp * Math.exp(-i / (sr * 0.006));
    }
    const g = dsp.extractGroove(x, sr, beats);
    const odd = g ? (g.off[1] + g.off[3] + g.off[5] + g.off[7]) / 4 : NaN;
    const even = g ? (g.off[2] + g.off[4] + g.off[6]) / 3 : NaN;
    check(`groove: ${swing ? '30% swung' : 'straight'} 16ths measured`, g && Math.abs(odd - swing) < 0.05 && Math.abs(even) < 0.04, g ? `odd ${odd.toFixed(3)} even ${even.toFixed(3)} (${g.hits} hits)` : 'null');
    if (g) check(`groove: accents follow the hits (${swing ? 'swung' : 'straight'})`, g.vel[0] > g.vel[2] && g.vel[2] > g.vel[1], g.vel.slice(0, 4).map((v) => v.toFixed(2)).join(' '));
  }
  const quiet = dsp.extractGroove(new Float32Array(sr * 2), sr, 4);
  check('groove: silence gives none', quiet === null);
}

// ---------------------------------------------------------------- best loop
{
  // 24 bars at 120 BPM: bars 0-9 riff A, bars 10-13 a changing fill (different chord every beat +
  // noise bursts), bars 14-23 riff B. The best 2-bar loops must sit inside A or B, not the fill.
  const sr = 22050;
  const bpm = 120;
  const beatS = Math.round((60 / bpm) * sr);
  const bars = 24;
  const n = bars * 4 * beatS;
  const x = new Float32Array(n);
  const rng = seqm.mulberry32(11);
  const notesA = [220, 261.6, 329.6, 293.7];
  const notesB = [196, 246.9, 293.7, 246.9];
  for (let b = 0; b < bars * 4; b++) {
    const bar = Math.floor(b / 4);
    const fill = bar >= 10 && bar < 14;
    const f = fill ? 150 + rng() * 500 : (bar < 10 ? notesA : notesB)[b % 4];
    for (let i = 0; i < beatS; i++) {
      const p = b * beatS + i;
      const kick = i < sr * 0.1 ? Math.sin(2 * Math.PI * 60 * (i / sr)) * Math.exp(-i / (sr * 0.04)) : 0;
      x[p] = 0.5 * kick + 0.2 * Math.sin(2 * Math.PI * f * (p / sr)) + (fill ? (rng() * 2 - 1) * 0.15 * (rng() < 0.3 ? 1 : 0.2) : 0);
    }
  }
  const tempo = dsp.detectTempo(x, sr);
  const t0 = performance.now();
  const best = dsp.rankLoops(x, sr, tempo, 8, { max: 5 });
  const ms = performance.now() - t0;
  const barOf = (c) => Math.round(tempo.beats[c.beat] / ((240 / bpm)));
  const inFill = (c) => { const a = barOf(c); return a + 2 > 10 && a < 14; };
  check('best loop: finds candidates', best.length >= 3, `${best.length} found in ${ms.toFixed(0)} ms (tempo ${tempo && tempo.bpm})`);
  check('best loop: top 3 avoid the changing fill', best.slice(0, 3).every((c) => !inFill(c)), best.map((c) => `bar ${barOf(c)} ${c.score.toFixed(2)}`).join(', '));
  const worst = dsp.rankLoops(x, sr, tempo, 8, { max: 100 }).filter(inFill);
  check('best loop: fill scores lower than the riffs', worst.length > 0 && Math.max(...worst.map((c) => c.score)) < best[0].score, worst.length ? `best fill ${Math.max(...worst.map((c) => c.score)).toFixed(2)} vs top ${best[0].score.toFixed(2)}` : 'no fill candidates');
  const distinct = best.every((c, i) => best.every((d, j) => i === j || Math.abs(c.beat - d.beat) >= 4));
  check('best loop: suggestions do not overlap', distinct);
}

// ---------------------------------------------------------------- engine timeline (pure parts)
{
  // engine.js touches AudioContext only when used; seqTimeline is pure
  const eng = await import(P('engine.js'));
  const tl = eng.seqTimeline({ chain: [{ bars: 1, notes: [{ step: 0, len: 1, pitch: 60, vel: 1 }], kit: [] }, { bars: 2, notes: [], kit: [{ step: 4, len: 1, pitch: 3, vel: 1 }] }] });
  check('pattern chain: A (1 bar) → B (2 bars) = 48 steps', tl.total === 48 && tl.pats[1].start === 16 && tl.count === 2);
  check('pattern chain: kit note lands in B', !!(tl.pats[1].kit[4] && tl.pats[1].kit[4][0].pitch === 3));
  const one = eng.seqTimeline({ notes: [], kit: [], bars: 2 });
  check('empty pattern: nothing to play', one.count === 0 && one.total === 32);
}

rmSync(tmp, { recursive: true, force: true });
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
