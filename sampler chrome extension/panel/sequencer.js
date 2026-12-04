// Pattern generator: builds melodies, chord progressions and rhythms that fit the
// sample's detected key and tempo. Notes: { step, len, pitch (MIDI), vel (0..1) }, 16 steps per bar.

export const STYLES = {
  steady:  [1, 0, 0.3, 0, 1, 0, 0.3, 0, 1, 0, 0.3, 0, 1, 0, 0.3, 0],
  offbeat: [0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0.3],
  chop:    [0.9, 0.6, 0.4, 0.7, 0.3, 0.8, 0.5, 0.6, 0.9, 0.4, 0.7, 0.5, 0.3, 0.8, 0.6, 0.7],
  gallop:  [1, 0, 0.9, 0.9, 1, 0, 0.9, 0.9, 1, 0, 0.9, 0.9, 1, 0, 0.9, 0.9],
  '332':   [1, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1, 0, 0, 1, 0],
  sparse:  [0.8, 0, 0, 0.15, 0, 0, 0.35, 0, 0, 0.25, 0, 0, 0.3, 0, 0, 0.1]
};

export const STYLE_LABELS = [
  ['steady', 'Steady'], ['offbeat', 'Offbeat'], ['chop', 'Chop'],
  ['gallop', 'Gallop'], ['332', '3-3-2'], ['sparse', 'Sparse']
];

export const SCALES = { major: [0, 2, 4, 5, 7, 9, 11], minor: [0, 2, 3, 5, 7, 8, 10] };

const PROGS = {
  minor: [[0, 5, 2, 6], [0, 3, 6, 2], [0, 5, 3, 4], [0, 6, 5, 6], [0, 3, 4, 0], [0, 2, 5, 6], [5, 6, 0, 0], [0, 4, 5, 3]],
  major: [[0, 4, 5, 3], [5, 3, 0, 4], [0, 5, 3, 4], [1, 4, 0, 0], [0, 3, 4, 3], [3, 4, 2, 5], [0, 2, 3, 4], [3, 0, 4, 5]]
};

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

export function degreeToMidi(deg, tonic, mode, baseOct) {
  const scale = SCALES[mode] || SCALES.minor;
  const oct = Math.floor(deg / 7);
  const idx = ((deg % 7) + 7) % 7;
  return 12 * (baseOct + 1) + tonic + scale[idx] + 12 * oct;
}

export function isInScale(midi, tonic, mode) {
  const scale = SCALES[mode] || SCALES.minor;
  return scale.includes((((midi - tonic) % 12) + 12) % 12);
}

function onsetSteps(style, steps, hits, rng, { forceDownbeat = true } = {}) {
  const tpl = STYLES[style] || STYLES.steady;
  const k = 0.35 + 1.3 * hits;
  const out = [];
  for (let s = 0; s < steps; s++) {
    const p = clamp(tpl[s % 16] * k, 0, 1);
    if (p > 0 && rng() < p) out.push(s);
  }
  if (forceDownbeat && style !== 'offbeat') {
    for (let b = 0; b < steps; b += 16) if (!out.includes(b)) out.push(b);
  }
  // at least two hits per bar
  for (let b = 0; b < steps; b += 16) {
    const inBar = out.filter((s) => s >= b && s < b + 16);
    if (inBar.length < 2) {
      const order = [...Array(16).keys()].sort((x, y) => tpl[y] - tpl[x]);
      for (const s of order) {
        if (!out.includes(b + s)) { out.push(b + s); break; }
      }
    }
  }
  return [...new Set(out)].sort((a, b) => a - b);
}

function chordDegreesAt(prog, step, steps, bars) {
  const span = bars === 1 ? 8 : (bars * 16) / 4;
  return prog[Math.floor(step / span) % prog.length];
}

function lengths(onsets, steps, lengthFactor, maxLen = 16) {
  return onsets.map((s, i) => {
    const next = i + 1 < onsets.length ? onsets[i + 1] : steps;
    const gap = Math.max(1, next - s);
    return clamp(Math.round(gap * (0.25 + 0.75 * lengthFactor)), 1, maxLen);
  });
}

/**
 * @param {object} o
 *  mode: 'melody'|'chords'|'rhythm', style, bars (1|2|4), hits 0..1, length 0..1,
 *  key {tonic, mode}, center (MIDI note the instrument sounds best around), seed
 */
export function generatePattern(o) {
  const rng = mulberry32(o.seed || (Math.random() * 1e9) | 0);
  const bars = o.bars || 2;
  const steps = bars * 16;
  const tonic = o.key ? o.key.tonic : 9;
  const kmode = o.key && o.key.mode === 'major' ? 'major' : 'minor';
  const hits = clamp(o.hits ?? 0.5, 0, 1);
  const lenF = clamp(o.length ?? 0.6, 0, 1);
  const center = o.center ?? 60;
  const baseOct = Math.floor(center / 12) - 1;
  const progs = PROGS[kmode];
  const prog = progs[Math.floor(rng() * progs.length)];
  const notes = [];

  if (o.mode === 'rhythm') {
    const on = onsetSteps(o.style, steps, hits, rng);
    const ln = lengths(on, steps, lenF, 4);
    const root = Math.round(center);
    on.forEach((s, i) => {
      let pitch = root;
      const r = rng();
      if (r < 0.1 * hits) pitch = root + 12;
      else if (r < 0.16 * hits) pitch = root + 7;
      const vel = s % 4 === 0 ? 1 : s % 2 === 0 ? 0.8 : 0.62 + rng() * 0.15;
      notes.push({ step: s, len: ln[i], pitch, vel });
    });
    return { notes, prog, bars };
  }

  if (o.mode === 'chords') {
    const span = bars === 1 ? 8 : (bars * 16) / 4;
    let on = onsetSteps(o.style, steps, hits, rng);
    // every chord change gets a hit for steady / sparse / gallop / 3-3-2
    if (o.style !== 'offbeat' && o.style !== 'chop') {
      for (let s = 0; s < steps; s += span) if (!on.includes(s)) on.push(s);
      on = [...new Set(on)].sort((a, b) => a - b);
    }
    let prevMean = center;
    let lastChordIdx = -1;
    let voicing = [];
    on.forEach((s, i) => {
      const chordIdx = Math.floor(s / span);
      if (chordIdx !== lastChordIdx) {
        const rootDeg = prog[chordIdx % prog.length];
        const degs = [rootDeg, rootDeg + 2, rootDeg + 4];
        if (rng() < 0.3) degs.push(rootDeg + 6);
        const base = degs.map((d) => degreeToMidi(d, tonic, kmode, baseOct - 1));
        // choose inversion closest to previous chord
        let best = base;
        let bestD = Infinity;
        for (let shift = -1; shift <= 1; shift++) {
          for (let inv = 0; inv < base.length; inv++) {
            // inversion: the lowest `inv` chord tones move up an octave
            const v = base.map((m, j) => m + (j < inv ? 12 : 0) + 12 * shift);
            const mean = v.reduce((a, b) => a + b, 0) / v.length;
            const dd = Math.abs(mean - prevMean);
            if (dd < bestD) { bestD = dd; best = v; }
          }
        }
        voicing = best.sort((a, b) => a - b);
        prevMean = voicing.reduce((a, b) => a + b, 0) / voicing.length;
        lastChordIdx = chordIdx;
      }
      const segEnd = Math.min(steps, (chordIdx + 1) * span);
      const next = Math.min(i + 1 < on.length ? on[i + 1] : steps, segEnd);
      const len = clamp(Math.round((next - s) * (0.25 + 0.75 * lenF)), 1, 16);
      const vel = s % 16 === 0 ? 0.9 : 0.75;
      for (const p of voicing) notes.push({ step: s, len, pitch: p, vel });
    });
    return { notes, prog, bars };
  }

  // melody: build a one-bar motif, then sequence it through the progression
  const motifOn = onsetSteps(o.style, 16, hits, rng);
  const lo = 0;
  const hi = 11;
  let deg = prog[0] + (rng() < 0.5 ? 2 : 4);
  const motif = [];
  for (const s of motifOn) {
    const chordRoot = chordDegreesAt(prog, s, steps, bars);
    const strong = s % 4 === 0;
    if (strong && rng() < 0.7) {
      const tones = [chordRoot, chordRoot + 2, chordRoot + 4, chordRoot + 7, chordRoot - 3];
      let bestT = tones[0];
      let bd = Infinity;
      for (const t of tones) {
        const dd = Math.abs(t - deg) + rng() * 0.5;
        if (t >= lo && t <= hi && dd < bd) { bd = dd; bestT = t; }
      }
      deg = bestT;
    } else {
      const r = rng();
      const delta = r < 0.35 ? 1 : r < 0.7 ? -1 : r < 0.82 ? 2 : r < 0.94 ? -2 : 0;
      deg += delta;
    }
    if (deg > hi) deg = hi - (deg - hi);
    if (deg < lo) deg = lo + (lo - deg);
    motif.push({ s, rel: deg - prog[0] });
  }
  const allOn = [];
  for (let b = 0; b < bars; b++) {
    const chordRoot = chordDegreesAt(prog, b * 16, steps, bars);
    for (const m of motif) {
      if (b > 0 && rng() < 0.22) continue; // variation: drop some notes
      let d = chordRoot + m.rel;
      if (b > 0 && rng() < 0.2) d += rng() < 0.5 ? 1 : -1;
      while (d > hi + 2) d -= 7;
      while (d < lo - 2) d += 7;
      allOn.push({ step: b * 16 + m.s, deg: d });
    }
    if (b > 0 && rng() < 0.35) {
      // add a passing note
      const s = b * 16 + 2 * Math.floor(rng() * 8);
      if (!allOn.some((n) => n.step === s)) allOn.push({ step: s, deg: chordRoot + 2 });
    }
  }
  allOn.sort((a, b) => a.step - b.step);
  if (allOn.length) {
    // resolve the last note onto a chord tone of the tonic
    const last = allOn[allOn.length - 1];
    const options = [0, 2, 4, 7];
    last.deg = options.reduce((best, t) => (Math.abs(t - last.deg) < Math.abs(best - last.deg) ? t : best), 0);
  }
  const ln = lengths(allOn.map((n) => n.step), steps, lenF, 8);
  allOn.forEach((n, i) => {
    const strong = n.step % 4 === 0;
    notes.push({
      step: n.step,
      len: ln[i],
      pitch: degreeToMidi(n.deg, tonic, kmode, baseOct),
      vel: strong ? 0.92 : 0.7 + rng() * 0.15
    });
  });
  return { notes, prog, bars };
}

export function notesByStep(notes, steps) {
  const map = new Array(steps);
  for (const n of notes) {
    if (n.step < 0 || n.step >= steps) continue;
    (map[n.step] || (map[n.step] = [])).push(n);
  }
  return map;
}

// ---------------------------------------------------------------- Kit (the loop's own slices as a drum kit)
// Per style: probability of kick / snare / hat on each 16th of a bar.
const KIT_TEMPLATES = {
  steady:  { kick: [1, 0, 0, 0, 0, 0, 0, 0.45, 0, 0, 0.85, 0, 0, 0, 0, 0], snare: [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0.15], hat: [0.9, 0, 0.8, 0, 0.9, 0, 0.8, 0, 0.9, 0, 0.8, 0, 0.9, 0, 0.8, 0.3] },
  offbeat: { kick: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], snare: [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0], hat: [0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0.25] },
  chop:    { kick: [1, 0, 0, 0.3, 0, 0, 0.5, 0, 0.2, 0, 0.7, 0, 0, 0.3, 0, 0], snare: [0, 0, 0, 0, 0.9, 0, 0, 0.25, 0, 0, 0, 0, 0.9, 0, 0.3, 0], hat: [0.6, 0.4, 0.6, 0.4, 0.6, 0.4, 0.6, 0.4, 0.6, 0.4, 0.6, 0.4, 0.6, 0.4, 0.6, 0.4] },
  gallop:  { kick: [1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0], snare: [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0], hat: [1, 0, 0.9, 0.9, 1, 0, 0.9, 0.9, 1, 0, 0.9, 0.9, 1, 0, 0.9, 0.9] },
  '332':   { kick: [1, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1, 0, 0, 1, 0], snare: [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0], hat: [0.7, 0, 0.7, 0, 0.7, 0, 0.7, 0, 0.7, 0, 0.7, 0, 0.7, 0, 0.7, 0] },
  sparse:  { kick: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.7, 0, 0, 0, 0, 0], snare: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0], hat: [0.4, 0, 0, 0, 0.4, 0, 0, 0, 0.4, 0, 0, 0, 0.4, 0, 0, 0] }
};

/**
 * A drum pattern for the Kit track. roles: { kick, snare, hat, others } slice indices
 * (from sliceRoles). Notes use pitch = pad index. hits 0..1 thins out or fills in the pattern.
 */
export function generateKitPattern({ style = 'steady', bars = 2, hits = 0.5, seed = 1, roles }) {
  const rng = mulberry32(seed);
  const tpl = KIT_TEMPLATES[style] || KIT_TEMPLATES.steady;
  const k = 0.45 + 1.1 * clamp(hits, 0, 1);
  const notes = [];
  const others = roles.others || [];
  for (let s = 0; s < bars * 16; s++) {
    const i = s % 16;
    const lastBar = s >= (bars - 1) * 16;
    const add = (pad, vel) => { if (pad != null && pad >= 0 && !notes.some((n) => n.step === s && n.pitch === pad)) notes.push({ step: s, len: 1, pitch: pad, vel: clamp(vel, 0.05, 1) }); };
    // the backbone (downbeat kick, backbeat snare) always plays; the rest follows density
    const kp = tpl.kick[i];
    if (kp >= 1 || (kp > 0 && rng() < clamp(kp * k, 0, 1))) add(roles.kick, i % 4 === 0 ? 1 : 0.82);
    const sp = tpl.snare[i];
    if (sp >= 1 || (sp > 0 && rng() < clamp(sp * k, 0, 1))) add(roles.snare, sp >= 0.9 ? 0.95 : 0.45);
    const hp = tpl.hat[i];
    if (hp > 0 && rng() < clamp(hp * k, 0, 1)) add(roles.hat, (i % 4 === 0 ? 0.8 : i % 2 === 0 ? 0.62 : 0.45) + rng() * 0.12);
    // fills and colour from the other slices: more of them at higher density, mostly in the last bar
    if (others.length && rng() < (lastBar ? 0.16 : 0.05) * hits * 2 && i % 2 === 1) add(others[Math.floor(rng() * Math.min(4, others.length))], 0.55 + rng() * 0.2);
  }
  notes.sort((a, b) => a.step - b.step || a.pitch - b.pitch);
  return notes;
}
