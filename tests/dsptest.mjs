import { pathToFileURL } from 'node:url';
import { genTrack } from './gentrack.mjs';
const EXT = process.argv[2];
const P = (f) => pathToFileURL(`${EXT}/panel/${f}`).href;
const dsp = await import(P('dsp.js'));
const seqm = await import(P('sequencer.js'));
const ex = await import(P('export.js'));

let fails = 0;
const check = (name, cond, info = '') => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${info ? '  — ' + info : ''}`); if (!cond) fails++; };

for (const sr of [48000, 44100]) {
  const T = genTrack({ sr, seconds: 30 });
  const pcm = { sr, ch: T.mix };
  const mono = dsp.toMono(pcm);
  let t = performance.now();
  const chroma = dsp.chromagram(mono, sr);
  const tempo = dsp.detectTempo(mono, sr, { chroma });
  const key = dsp.detectKey(mono, sr, chroma);
  const ms = (performance.now() - t).toFixed(0);
  check(`[${sr}] tempo`, tempo && Math.abs(tempo.bpm - 124) < 0.05, `${tempo && tempo.bpm} BPM (${ms} ms analysis)`);
  check(`[${sr}] key`, key.tonic === 6 && key.mode === 'minor', `${key.name} conf ${key.confidence.toFixed(2)}`);
  // downbeat: beats[downbeat] should be at a bar start (multiple of bar length)
  const barSec = 240 / 124;
  const db = tempo.beats[tempo.downbeat];
  const phase = ((db % barSec) + barSec) % barSec;
  check(`[${sr}] downbeat`, Math.min(phase, barSec - phase) < 0.03, `first downbeat at ${db.toFixed(3)} s (bar phase ${phase.toFixed(3)})`);
  const firstBeatErr = Math.min(...tempo.beats.slice(0, 8).map((b) => { const p = ((b % tempo.beatSec) + tempo.beatSec) % tempo.beatSec; return Math.min(p, tempo.beatSec - p); }));
  check(`[${sr}] beat phase`, firstBeatErr < 0.02, `grid offset ${(firstBeatErr * 1000).toFixed(1)} ms`);

  // seamless loop, cut the way the panel does: start on the downbeat hit, crossfade at the end
  const xf = Math.round(0.012 * sr);
  const beatSmp = tempo.beatSec * sr, nominal = Math.round(8 * beatSmp);
  const cands = tempo.beats.map((b, i) => i).filter((i) => (i - tempo.downbeat) % 4 === 0 && Math.round(tempo.beats[i] * sr) >= xf && Math.round(tempo.beats[i] * sr) + nominal + Math.round(0.01 * sr) <= mono.length);
  const bi = cands[cands.length - 1];
  const si = dsp.refineTransientInfo(mono, sr, Math.round(tempo.beats[bi] * sr), 30, 20);
  const start = si.pos;
  const len = dsp.loopLengthFromBeats(mono, sr, tempo, bi, 8, si);
  check(`[${sr}] steady tempo keeps exact length`, len === nominal, `${len} vs ${nominal}`);
  const loop = dsp.cutLoop(pcm, start, len, xf);
  const L = loop.ch[0];
  const wrapJump = Math.abs(L[0] - L[L.length - 1]);
  let avgStep = 0; for (let i = 1; i < L.length; i++) avgStep += Math.abs(L[i] - L[i - 1]); avgStep /= L.length - 1;
  check(`[${sr}] loop seam`, wrapJump < avgStep * 4, `wrap jump ${wrapJump.toFixed(4)} vs avg step ${avgStep.toFixed(4)}`);
  // DAW alignment: the downbeat kick must start at sample 0 (allow up to 3 ms early, never late)
  const barPhase = ((start / sr) % barSec + barSec) % barSec;
  const offMs = (Math.min(barPhase, barSec - barPhase) * (barPhase > barSec / 2 ? -1 : 1)) * 1000;
  check(`[${sr}] loop starts on the downbeat`, offMs <= 0.5 && offMs > -3, `${offMs.toFixed(2)} ms from the bar line`);
  // the kick's attack must be untouched by the crossfade: it's in the first 3 ms at full level
  let pk50 = 0; for (let i = 0; i < Math.round(0.05 * sr); i++) pk50 = Math.max(pk50, Math.abs(L[i]));
  const orig = pcm.ch[0];
  let same = true; for (let i = 0; i < Math.round(0.05 * sr); i++) if (L[i] !== orig[start + i]) { same = false; break; }
  check(`[${sr}] downbeat attack untouched`, same && pk50 > 0.3, `peak ${pk50.toFixed(2)} in first 50 ms`);

  // time-stretch to 120 BPM
  t = performance.now();
  const outLen = Math.round(len * 124 / 120);
  const st = dsp.warpLoop(loop, outLen, 0);
  const st2 = dsp.warpLoop(loop, len, 3);
  const finite = (p) => p.ch.every((c) => c.every((v) => Number.isFinite(v)));
  check(`[${sr}] warp`, dsp.pcmLen(st) === outLen && finite(st) && dsp.pcmLen(st2) === len && finite(st2) && dsp.peakOf(st) > 0.2, `${(performance.now() - t).toFixed(0)} ms, peak ${dsp.peakOf(st).toFixed(2)}`);

  // onsets on the loop (kicks every beat + claps + hats)
  const ons = dsp.findOnsets(dsp.toMono(loop), sr);
  check(`[${sr}] onsets`, ons.length >= 8 && ons.length <= 24, `${ons.length} onsets`);
}

// tempo drift: the loop length should follow the real bar, not the average tempo
{
  const sr = 48000;
  const T = genTrack({ sr, seconds: 36, drift: 0.04 });
  const pcm = { sr, ch: T.mix };
  const mono = dsp.toMono(pcm);
  const tempo = dsp.detectTempo(mono, sr);
  const beatSmp = tempo.beatSec * sr, nominal = Math.round(8 * beatSmp);
  const cands = tempo.beats.map((b, i) => i).filter((i) => (i - tempo.downbeat) % 4 === 0 && Math.round(tempo.beats[i] * sr) + nominal + Math.round(0.1 * sr) <= mono.length);
  const bi = cands[cands.length - 1];
  const si = dsp.refineTransientInfo(mono, sr, Math.round(tempo.beats[bi] * sr), 30, 20);
  const start = si.pos;
  const len = dsp.loopLengthFromBeats(mono, sr, tempo, bi, 8, si);
  // true bar: find the nearest beat index in the ground truth
  const bt = T.beatTimes;
  let k = 0; for (let i = 0; i < bt.length; i++) if (Math.abs(bt[i] - start / sr) < Math.abs(bt[k] - start / sr)) k = i;
  const trueLen = Math.round((bt[k + 8] - bt[k]) * sr);
  const errMeasured = Math.abs(len - trueLen) / sr * 1000, errNominal = Math.abs(nominal - trueLen) / sr * 1000;
  check('drift: measured loop length matches the real 2 bars', errMeasured < 2 && errNominal > 5, `measured err ${errMeasured.toFixed(2)} ms vs grid err ${errNominal.toFixed(2)} ms (avg ${tempo.bpm} BPM)`);
  const loop = dsp.cutLoop(pcm, start, len, Math.round(0.012 * sr));
  const L = loop.ch[0];
  let avg = 0; for (let i = 1; i < L.length; i++) avg += Math.abs(L[i] - L[i - 1]); avg /= L.length - 1;
  check('drift: seamless wrap', Math.abs(L[0] - L[L.length - 1]) < avg * 4, Math.abs(L[0] - L[L.length - 1]).toFixed(4));
}

// pitch
{
  const sr = 48000; const x = new Float32Array(sr / 2);
  for (let i = 0; i < x.length; i++) x[i] = Math.sin(2 * Math.PI * 220 * i / sr) * 0.5 + 0.2 * Math.sin(2 * Math.PI * 440 * i / sr);
  const m = dsp.detectPitch(x, sr);
  check('pitch 220 Hz → A3', m != null && Math.abs(m - 57) < 0.1, String(m && m.toFixed(3)));
  const nz = new Float32Array(sr / 2).map(() => Math.random() * 2 - 1);
  check('noise → unpitched', dsp.detectPitch(nz, sr) === null);
}

// stems (worker code run in-process)
{
  const T = genTrack({ sr: 48000, seconds: 8 });
  globalThis.self = { postMessage: (m) => { if (m.done || m.error) globalThis.__res = m; } };
  await import(pathToFileURL(`${EXT}/panel/stems-worker.js`).href);
  const t = performance.now();
  self.onmessage({ data: { id: 1, sr: 48000, l: T.mix[0], r: T.mix[1], circular: true } });
  const res = globalThis.__res;
  check('stems ran', res && res.done, res && res.error);
  const ms = (performance.now() - t).toFixed(0);
  const corr = (a, b) => { let s = 0, sa = 0, sb = 0; for (let i = 0; i < a.length; i++) { s += a[i] * b[i]; sa += a[i] * a[i]; sb += b[i] * b[i]; } return s / Math.sqrt(sa * sb + 1e-20); };
  const truth = { drums: T.drums, bass: T.bass, vocals: T.vox, melody: T.pad };
  const out = [];
  for (const k of ['drums', 'bass', 'vocals', 'melody']) out.push(`${k} ${corr(res.stems[k][0], truth[k][0]).toFixed(2)}`);
  // sum of stems should reconstruct the mix
  let err = 0, ref = 0;
  for (let i = 0; i < T.n; i++) { const s = res.stems.drums[0][i] + res.stems.bass[0][i] + res.stems.vocals[0][i] + res.stems.melody[0][i]; err += (s - T.mix[0][i]) ** 2; ref += T.mix[0][i] ** 2; }
  const snr = 10 * Math.log10(ref / (err + 1e-20));
  check('stems sum back to the mix', snr > 60, `reconstruction SNR ${snr.toFixed(1)} dB`);
  const cd = corr(res.stems.drums[0], T.drums[0]), cb = corr(res.stems.bass[0], T.bass[0]), cv = corr(res.stems.vocals[0], T.vox[0]), cm = corr(res.stems.melody[0], T.pad[0]);
  check('stem correlation with ground truth', cd > 0.7 && cb > 0.7 && cv > 0.5 && cm > 0.5, `${out.join(', ')} (${ms} ms for 8 s)`);
}

// sequencer
{
  const key = { tonic: 6, mode: 'minor' };
  for (const mode of ['melody', 'chords', 'rhythm']) for (const style of Object.keys(seqm.STYLES)) for (const bars of [1, 2, 4]) {
    const p = seqm.generatePattern({ mode, style, bars, hits: 0.5, length: 0.6, key, center: 66, seed: 42 });
    const ok = p.notes.length > 0 && p.notes.every((n) => n.step >= 0 && n.step < bars * 16 && n.len >= 1 && n.step + n.len <= bars * 16 + 16 && n.pitch >= 20 && n.pitch <= 110 && n.vel > 0 && n.vel <= 1);
    const inKey = mode === 'rhythm' || p.notes.every((n) => seqm.isInScale(n.pitch, 6, 'minor'));
    if (!ok || !inKey) check(`pattern ${mode}/${style}/${bars}`, false, JSON.stringify(p.notes.slice(0, 4)));
  }
  check('patterns valid + in key (54 combos)', true);
}

// writers
{
  const sr = 48000; const pcm = { sr, ch: [new Float32Array(1000).fill(0.5), new Float32Array(1000).fill(-0.5)] };
  for (const bits of [16, 24, 32]) {
    const blob = ex.encodeWav(pcm, { bitDepth: bits, loop: true, bpm: 124, beats: 8, rootNote: 66, title: 'Test', comment: 'Sampled from x' });
    const b = Buffer.from(await blob.arrayBuffer());
    const riffOk = b.toString('ascii', 0, 4) === 'RIFF' && b.readUInt32LE(4) === b.length - 8 && b.toString('ascii', 8, 12) === 'WAVE';
    // walk chunks
    let o = 12, ids = [], dataLen = 0;
    while (o + 8 <= b.length) { const id = b.toString('ascii', o, o + 4); const sz = b.readUInt32LE(o + 4); ids.push(id); if (id === 'data') dataLen = sz; o += 8 + sz + (sz & 1); }
    check(`wav ${bits}-bit`, riffOk && o === b.length && dataLen === 1000 * 2 * bits / 8 && ids.includes('smpl') && ids.includes('acid') && ids.includes('LIST'), ids.join(','));
  }
  const mid = Buffer.from(await ex.encodeMidi({ notes: [{ step: 0, len: 4, pitch: 66, vel: 0.9 }, { step: 4, len: 2, pitch: 69, vel: 0.7 }], bpm: 124, bars: 1, tonic: 6, mode: 'minor' }).arrayBuffer());
  check('midi header', mid.toString('ascii', 0, 4) === 'MThd' && mid.toString('ascii', 14, 18) === 'MTrk' && mid.readUInt32BE(18) === mid.length - 22, `${mid.length} bytes`);
  check('safe names', ex.safeName('Clubtronic: BRS / Topic? "x"') === 'Clubtronic BRS Topic x' && ex.safeName('F#m 124bpm') === 'F#m 124bpm', ex.safeName('Clubtronic: BRS / Topic? "x"'));
}
// capture dropout filter (content/dropouts.js)
{
  const { loadDropoutFilter, filterCapture } = await import('./dropouts-helper.mjs');
  const create = loadDropoutFilter(EXT);
  const sr = 44100;
  const T = genTrack({ sr, seconds: 8 });
  const L0 = T.mix[0], R0 = T.mix[1];
  // insert a 1024-frame dropout at 3.0 s that straddles a chunk boundary, plus a 300 ms real silence at 6 s
  const at = 4096 * 32 - 300, gap = 1024, sil = Math.round(0.3 * sr);
  const L = new Float32Array(L0.length + gap), R = new Float32Array(R0.length + gap);
  L.set(L0.subarray(0, at)); R.set(R0.subarray(0, at)); L.set(L0.subarray(at), at + gap); R.set(R0.subarray(at), at + gap);
  const s6 = 6 * sr; L.fill(0, s6, s6 + sil); R.fill(0, s6, s6 + sil);
  const out = filterCapture(create, sr, L, R);
  let same = out.l.length === L0.length;
  for (let i = 0; same && i < at + 2000; i++) if (out.l[i] !== L0[i]) same = false;
  check('capture dropout removed, music joins up exactly', same && out.stats.count === 1 && out.stats.frames === gap, `${out.stats.count} removed, ${out.l.length - L0.length} frames difference`);
  let silKept = 0; for (let i = s6 - gap; i < s6 - gap + sil; i++) if (out.l[i] === 0 && out.r[i] === 0) silKept++;
  check('real silence (300 ms) is kept', silKept === sil, `${silKept}/${sil}`);
  // quiet fade into short zeros (natural decay) is kept
  const Q = new Float32Array(sr), Q2 = new Float32Array(sr);
  for (let i = 0; i < 20000; i++) Q[i] = Q2[i] = 0.0005 * Math.sin(i * 0.05);
  for (let i = 22000; i < sr; i++) Q[i] = Q2[i] = 0.3 * Math.sin(i * 0.05) + 1e-3;
  const q = filterCapture(create, sr, Q, Q2);
  check('quiet-to-zero gap before music is kept', q.l.length === sr && q.stats.count === 0, `${q.stats.count} removed`);
}
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
