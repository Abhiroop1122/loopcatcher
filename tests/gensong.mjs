// Varied synthetic songs with exact ground truth (tempo, key, beat and bar times) for the benchmark.
// genSong({ bpm, tonic, mode, prog, drums, bass, swing, drift, lofi, seconds, sr, seed })
//   drums: 'four' | 'boombap' | 'halftime' | 'dnb' | 'none'
//   bass:  'offbeat' | 'root' | 'long' | 'syncop'
//   prog:  array of scale degrees, one chord per bar (default: minor i-VI-VII-i, major I-IV-V-I)
const SCALES = { major: [0, 2, 4, 5, 7, 9, 11], minor: [0, 2, 3, 5, 7, 8, 10] };
const DRUMS = {
  four: { kick: [0, 4, 8, 12], snare: [4, 12], hat: [2, 6, 10, 14] },
  boombap: { kick: [0, 6, 10], snare: [4, 12], hat: [0, 2, 4, 6, 8, 10, 12, 14] },
  halftime: { kick: [0, 3, 10], snare: [8], hat: [0, 2, 4, 6, 8, 10, 12, 13, 14, 15] },
  dnb: { kick: [0, 10], snare: [4, 12], hat: [0, 2, 4, 6, 8, 10, 12, 14] },
  none: { kick: [], snare: [], hat: [] }
};
const BASS = {
  offbeat: [0, 2, 6, 10, 14],
  root: [0, 4, 8, 12],
  long: [0],
  syncop: [0, 3, 6, 10]
};

export function genSong(o = {}) {
  const sr = o.sr || 44100, seconds = o.seconds || 30, bpm = o.bpm || 124;
  const tonic = o.tonic ?? 9, mode = o.mode || 'minor', drift = o.drift || 0, swing = o.swing || 0;
  const scale = SCALES[mode];
  const prog = o.prog || (mode === 'minor' ? [0, 5, 6, 0] : [0, 3, 4, 0]);
  const pat = DRUMS[o.drums || 'four'];
  const bassSteps = BASS[o.bass || 'offbeat'];
  let s = (o.seed || 1) >>> 0;
  const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  const n = Math.round(sr * seconds);
  const L = new Float32Array(n), R = new Float32Array(n);
  // beat grid (with optional linear tempo drift)
  const T = [0];
  const maxBeats = Math.ceil((seconds * bpm * 1.25) / 60) + 8;
  for (let b = 0; b < maxBeats; b++) T.push(T[b] + 60 / (bpm * (1 + drift * (b / maxBeats * 1.25 - 0.5))));
  const beatTime = (x) => { const i = Math.floor(x); return T[i] + (x - i) * (T[i + 1] - T[i]); };
  // 16th-note step → time, with swing on the off-beat 8ths
  const stepTime = (bar, st) => beatTime(bar * 4 + st / 4 + (st % 4 === 2 ? swing / 4 : 0));
  const nBeats = T.findIndex((t) => t > seconds) - 1;
  const nBars = Math.floor(nBeats / 4);
  const add = (i, l, r) => { if (i >= 0 && i < n) { L[i] += l; R[i] += r; } };
  const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);
  const deg = (d) => tonic + scale[((d % 7) + 7) % 7] + 12 * Math.floor(d / 7);
  for (let bar = 0; bar < nBars; bar++) {
    // drums
    for (const st of pat.kick) {
      const i0 = Math.round(stepTime(bar, st) * sr); let ph = 0;
      for (let j = 0; j < sr * 0.25; j++) { const t = j / sr; ph += 2 * Math.PI * (50 + 100 * Math.exp(-t / 0.03)) / sr; const v = Math.sin(ph) * Math.exp(-t / 0.12) * 0.85; add(i0 + j, v, v); }
    }
    for (const st of pat.snare) {
      const i0 = Math.round(stepTime(bar, st) * sr); let lp = 0;
      for (let j = 0; j < sr * 0.18; j++) { const t = j / sr; const nz = rnd() * 2 - 1; lp += (nz - lp) * 0.5; const v = ((nz - lp) * 0.5 + 0.3 * Math.sin(2 * Math.PI * 190 * t)) * Math.exp(-t / 0.06) * 0.5; add(i0 + j, v * 0.9, v); }
    }
    for (const st of pat.hat) {
      const i0 = Math.round(stepTime(bar, st) * sr); let prev = 0; const pan = st % 4 === 2 ? 0.75 : 1;
      for (let j = 0; j < sr * 0.04; j++) { const nz = rnd() * 2 - 1; const v = (nz - prev) * Math.exp(-j / sr / 0.01) * 0.14; prev = nz; add(i0 + j, v * pan, v * (1.75 - pan)); }
    }
    const d = prog[bar % prog.length];
    // bass
    const broot = 36 + deg(d) % 12;
    for (let k = 0; k < bassSteps.length; k++) {
      const st = bassSteps[k];
      const nextSt = k + 1 < bassSteps.length ? bassSteps[k + 1] : 16;
      const t0 = stepTime(bar, st), t1 = stepTime(bar, Math.min(16, nextSt)) - 0.02;
      const f = mtof(broot); const i0 = Math.round(t0 * sr); const len = Math.max(1, Math.round((t1 - t0) * sr));
      for (let j = 0; j < len; j++) { const t = j / sr; let v = 0; for (let h = 1; h <= 4; h++) v += Math.sin(2 * Math.PI * f * h * t) / (h * h); v *= 0.42 * Math.min(1, j / 220) * Math.min(1, (len - j) / 500); add(i0 + j, v, v); }
    }
    // chord pad (wide stereo), one chord per bar
    const chord = [deg(d), deg(d + 2), deg(d + 4)].map((m) => 57 + ((m - 57) % 12 + 12) % 12);
    const p0 = Math.round(beatTime(bar * 4) * sr), plen = Math.round((beatTime(bar * 4 + 4) - beatTime(bar * 4)) * sr);
    for (const m of chord) {
      const fl = mtof(m) * 1.004, fr = mtof(m) * 0.996;
      for (let j = 0; j < plen; j++) { const t = j / sr; const env = Math.min(1, j / (sr * 0.05)) * Math.min(1, (plen - j) / (sr * 0.05)) * 0.055; let l = 0, r = 0; for (let h = 1; h <= 4; h++) { l += Math.sin(2 * Math.PI * fl * h * t + h) / h; r += Math.sin(2 * Math.PI * fr * h * t + 2 * h) / h; } add(p0 + j, l * env, r * env * 0.6); }
    }
    // centre lead on chord tones (half notes), resolving to the tonic on the last bar of the phrase
    for (let half = 0; half < 2; half++) {
      const tones = [deg(d) + 12, deg(d + 2) + 12, deg(d + 4) + 12];
      let m = tones[(bar + half) % 3];
      if (bar % prog.length === prog.length - 1 && half === 1) m = tonic + 72 - (tonic + 72 > 79 ? 12 : 0);
      while (m > 81) m -= 12;
      while (m < 64) m += 12;
      const f = mtof(m), i0 = Math.round(beatTime(bar * 4 + half * 2) * sr), len = Math.round((beatTime(bar * 4 + half * 2 + 1.8) - beatTime(bar * 4 + half * 2)) * sr);
      let ph = 0;
      for (let j = 0; j < len; j++) { const t = j / sr; ph += 2 * Math.PI * f * (1 + 0.01 * Math.sin(2 * Math.PI * 5.5 * t)) / sr; const env = Math.min(1, j / (sr * 0.03)) * Math.min(1, (len - j) / (sr * 0.08)) * 0.13; const v = (Math.sin(ph) + 0.35 * Math.sin(2 * ph)) * env; add(i0 + j, v, v); }
    }
  }
  if (o.lofi) {
    let l1 = 0, r1 = 0; const a = Math.exp(-2 * Math.PI * 3500 / sr);
    for (let i = 0; i < n; i++) { l1 = L[i] * (1 - a) + l1 * a; r1 = R[i] * (1 - a) + r1 * a; const nz = (rnd() * 2 - 1) * 0.006; L[i] = l1 + nz; R[i] = r1 + nz; }
  }
  let pk = 0; for (let i = 0; i < n; i++) pk = Math.max(pk, Math.abs(L[i]), Math.abs(R[i]));
  const g = 0.9 / pk; for (let i = 0; i < n; i++) { L[i] *= g; R[i] *= g; }
  const beatTimes = T.slice(0, nBeats + 1);
  return { sr, ch: [L, R], truth: { bpm, tonic, mode, beatTimes, barTimes: beatTimes.filter((_, i) => i % 4 === 0), drums: o.drums || 'four' } };
}

// The benchmark set: 30 songs across styles, tempos and keys (deterministic).
export const BENCH = [
  { name: 'house 124 F#m offbeat bass', bpm: 124, tonic: 6, mode: 'minor', drums: 'four', bass: 'offbeat' },
  { name: 'house 120 C major', bpm: 120, tonic: 0, mode: 'major', drums: 'four', bass: 'offbeat' },
  { name: 'house 126 Bbm root bass', bpm: 126, tonic: 10, mode: 'minor', drums: 'four', bass: 'root' },
  { name: 'techno 132 Dm long bass', bpm: 132, tonic: 2, mode: 'minor', drums: 'four', bass: 'long' },
  { name: 'house 118 E major', bpm: 118, tonic: 4, mode: 'major', drums: 'four', bass: 'root' },
  { name: 'house 128 Gm', bpm: 128, tonic: 7, mode: 'minor', drums: 'four', bass: 'offbeat' },
  { name: 'house 122 Ab major offbeat', bpm: 122, tonic: 8, mode: 'major', drums: 'four', bass: 'offbeat' },
  { name: 'boom-bap 90 Am swing', bpm: 90, tonic: 9, mode: 'minor', drums: 'boombap', bass: 'syncop', swing: 0.35 },
  { name: 'boom-bap 86 Cm swing', bpm: 86, tonic: 0, mode: 'minor', drums: 'boombap', bass: 'syncop', swing: 0.5 },
  { name: 'boom-bap 94 F major', bpm: 94, tonic: 5, mode: 'major', drums: 'boombap', bass: 'root', swing: 0.2 },
  { name: 'boom-bap 98 Ebm', bpm: 98, tonic: 3, mode: 'minor', drums: 'boombap', bass: 'syncop' },
  { name: 'trap halftime 140 Fm', bpm: 140, tonic: 5, mode: 'minor', drums: 'halftime', bass: 'long' },
  { name: 'trap halftime 150 C#m', bpm: 150, tonic: 1, mode: 'minor', drums: 'halftime', bass: 'long' },
  { name: 'trap halftime 136 G major', bpm: 136, tonic: 7, mode: 'major', drums: 'halftime', bass: 'syncop' },
  { name: 'dnb 174 Am', bpm: 174, tonic: 9, mode: 'minor', drums: 'dnb', bass: 'long' },
  { name: 'dnb 172 D major', bpm: 172, tonic: 2, mode: 'major', drums: 'dnb', bass: 'root' },
  { name: 'dnb 176 Bm', bpm: 176, tonic: 11, mode: 'minor', drums: 'dnb', bass: 'syncop' },
  { name: 'no drums 100 Em', bpm: 100, tonic: 4, mode: 'minor', drums: 'none', bass: 'root' },
  { name: 'no drums 80 Bb major', bpm: 80, tonic: 10, mode: 'major', drums: 'none', bass: 'root' },
  { name: 'no drums 110 F#m long', bpm: 110, tonic: 6, mode: 'minor', drums: 'none', bass: 'long' },
  { name: 'lo-fi 85 Dm swing', bpm: 85, tonic: 2, mode: 'minor', drums: 'boombap', bass: 'syncop', swing: 0.4, lofi: true },
  { name: 'lo-fi 75 Eb major', bpm: 75, tonic: 3, mode: 'major', drums: 'boombap', bass: 'root', swing: 0.3, lofi: true },
  { name: 'lo-fi 124 house Am', bpm: 124, tonic: 9, mode: 'minor', drums: 'four', bass: 'offbeat', lofi: true },
  { name: 'live drift +3% 118 Gm', bpm: 118, tonic: 7, mode: 'minor', drums: 'four', bass: 'root', drift: 0.03 },
  { name: 'live drift -3% 96 A major', bpm: 96, tonic: 9, mode: 'major', drums: 'boombap', bass: 'syncop', drift: -0.03 },
  { name: 'live drift +2% 128 Cm', bpm: 128, tonic: 0, mode: 'minor', drums: 'four', bass: 'offbeat', drift: 0.02 },
  { name: 'pop vi-IV-I-V 104 G major', bpm: 104, tonic: 7, mode: 'major', drums: 'four', bass: 'root', prog: [5, 3, 0, 4] },
  { name: 'pop I-V-vi-IV 112 D major', bpm: 112, tonic: 2, mode: 'major', drums: 'boombap', bass: 'root', prog: [0, 4, 5, 3] },
  { name: 'minor i-iv-v-i 100 C#m', bpm: 100, tonic: 1, mode: 'minor', drums: 'four', bass: 'root', prog: [0, 3, 4, 0] },
  { name: 'minor i-VII-VI-VII 120 Em', bpm: 120, tonic: 4, mode: 'minor', drums: 'four', bass: 'offbeat', prog: [0, 6, 5, 6] }
].map((c, i) => ({ seed: 101 + i, ...c }));
