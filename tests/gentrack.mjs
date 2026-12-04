// Synthetic test track with ground-truth stems. Options:
//   bpm, seconds, sr, drift (e.g. 0.03 = tempo rises 3% over the track), ambiguous (old progression)
export function genTrack(opts = {}) {
  const { sr = 48000, seconds = 40, bpm = 124, seed = 7, drift = 0 } = opts;
  let s = seed >>> 0;
  const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  const n = Math.round(sr * seconds);
  const mk = () => [new Float32Array(n), new Float32Array(n)];
  const drums = mk(), bass = mk(), pad = mk(), vox = mk();
  // beat grid with optional linear tempo drift
  const T = [0];
  const maxBeats = Math.ceil((seconds * bpm * 1.2) / 60) + 8;
  for (let b = 0; b < maxBeats; b++) {
    const local = bpm * (1 + drift * (b / maxBeats * 1.2 - 0.5));
    T.push(T[b] + 60 / local);
  }
  const beatTime = (x) => { const i = Math.floor(x); return T[i] + (x - i) * (T[i + 1] - T[i]); };
  const nBeats = T.findIndex((t) => t > seconds) - 1;
  const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);
  const chords = opts.major ? [[62, 66, 69], [55, 59, 62], [57, 61, 64], [62, 66, 69]]
    : opts.ambiguous ? [[54, 57, 61], [50, 54, 57], [57, 61, 64], [52, 56, 59]] : [[54, 57, 61], [50, 54, 57], [52, 56, 59], [54, 57, 61]];
  const roots = opts.major ? [38, 43, 45, 38] : opts.ambiguous ? [42, 38, 45, 40] : [42, 38, 40, 42];
  const add = (st, i, l, r) => { if (i >= 0 && i < n) { st[0][i] += l; st[1][i] += r; } };
  for (let b = 0; b < nBeats; b++) {
    const i0 = Math.round(T[b] * sr);
    let ph = 0;
    for (let j = 0; j < sr * 0.25; j++) {
      const t = j / sr; const f = 50 + 100 * Math.exp(-t / 0.03);
      ph += 2 * Math.PI * f / sr; const v = Math.sin(ph) * Math.exp(-t / 0.12) * 0.9;
      add(drums, i0 + j, v, v);
    }
    if (b % 4 === 1 || b % 4 === 3) {
      let lp = 0;
      for (let j = 0; j < sr * 0.15; j++) { const t = j / sr; const nz = rnd() * 2 - 1; lp += (nz - lp) * 0.5; const v = (nz - lp) * Math.exp(-t / 0.05) * 0.45; add(drums, i0 + j, v * 0.9, v); }
    }
    const ih = Math.round(beatTime(b + 0.5) * sr); let prev = 0; const pan = b % 2 ? 0.7 : 1;
    for (let j = 0; j < sr * 0.05; j++) { const nz = rnd() * 2 - 1; const v = (nz - prev) * Math.exp(-j / sr / 0.012) * 0.18; prev = nz; add(drums, ih + j, v * pan, v * (1.7 - pan)); }
  }
  for (let e = 0; e < nBeats * 2; e++) {
    if (e % 2 === 0 && e % 8 !== 0) continue;
    const t0 = beatTime(e / 2); const barIdx = Math.floor(e / 8) % 4;
    const f = mtof(roots[barIdx]); const i0 = Math.round(t0 * sr); const len = Math.round(sr * (beatTime(e / 2 + 0.45) - t0));
    for (let j = 0; j < len; j++) {
      const t = j / sr; let v = 0;
      for (let h = 1; h <= 5; h++) v += Math.sin(2 * Math.PI * f * h * t) / (h * h);
      v *= 0.5 * Math.min(1, j / 200) * Math.min(1, (len - j) / 400);
      add(bass, i0 + j, v, v);
    }
  }
  const nBars = Math.floor(nBeats / 4);
  for (let br = 0; br < nBars; br++) {
    const ch = chords[br % 4]; const i0 = Math.round(beatTime(br * 4) * sr); const len = Math.round((beatTime(br * 4 + 4) - beatTime(br * 4)) * sr);
    for (const m of ch) {
      const fl = mtof(m) * 1.004, fr = mtof(m) * 0.996;
      for (let j = 0; j < len; j++) {
        const t = j / sr; const env = Math.min(1, j / (sr * 0.05)) * Math.min(1, (len - j) / (sr * 0.05)) * 0.06;
        let l = 0, r = 0; for (let h = 1; h <= 4; h++) { l += Math.sin(2 * Math.PI * fl * h * t + h) / h; r += Math.sin(2 * Math.PI * fr * h * t + 2 * h) / h; }
        add(pad, i0 + j, l * env, r * env * 0.6);
      }
    }
  }
  const mel = opts.major ? [74, 71, 69, 66, 67, 71, 74, 69, 69, 73, 76, 73, 74, 69, 66, 62] : opts.ambiguous ? [73, 69, 66, 69, 74, 73, 69, 66, 73, 76, 73, 69, 71, 68, 64, 68] : [66, 69, 73, 69, 74, 69, 66, 62, 71, 68, 64, 68, 73, 69, 66, 66];
  for (let q = 0; q + 2 < nBeats; q += 2) {
    const m = mel[(q / 2) % mel.length]; const f = mtof(m); const i0 = Math.round(beatTime(q) * sr); const len = Math.round((beatTime(q + 1.8) - beatTime(q)) * sr);
    let ph = 0;
    for (let j = 0; j < len; j++) {
      const t = j / sr; const fv = f * (1 + 0.012 * Math.sin(2 * Math.PI * 5.5 * t));
      ph += 2 * Math.PI * fv / sr;
      const env = Math.min(1, j / (sr * 0.03)) * Math.min(1, (len - j) / (sr * 0.08)) * 0.16;
      const v = (Math.sin(ph) + 0.4 * Math.sin(2 * ph) + 0.2 * Math.sin(3 * ph)) * env;
      add(vox, i0 + j, v, v);
    }
  }
  const mix = mk();
  for (let c = 0; c < 2; c++) for (let i = 0; i < n; i++) mix[c][i] = drums[c][i] + bass[c][i] + pad[c][i] + vox[c][i];
  let pk = 0; for (const c of mix) for (const v of c) pk = Math.max(pk, Math.abs(v));
  const g = 0.9 / pk;
  for (const st of [mix, drums, bass, pad, vox]) for (const c of st) for (let i = 0; i < n; i++) c[i] *= g;
  return { sr, n, mix, drums, bass, pad, vox, bpm, beatTimes: T.slice(0, nBeats + 1) };
}

export function wav16(sr, ch) {
  const n = ch[0].length, nch = ch.length, data = n * nch * 2;
  const b = Buffer.alloc(44 + data);
  b.write('RIFF', 0); b.writeUInt32LE(36 + data, 4); b.write('WAVE', 8); b.write('fmt ', 12);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(nch, 22); b.writeUInt32LE(sr, 24);
  b.writeUInt32LE(sr * nch * 2, 28); b.writeUInt16LE(nch * 2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(data, 40);
  let o = 44;
  for (let i = 0; i < n; i++) for (let c = 0; c < nch; c++) { b.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(ch[c][i] * 32767))), o); o += 2; }
  return b;
}
