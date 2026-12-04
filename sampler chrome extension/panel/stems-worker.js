// On-device stem separation (runs in a module worker).
// Harmonic/percussive median filtering + frequency and stereo-centre masks split audio into
// drums / bass / vocals / melody. The four masks always sum to 1, so the stems add back up
// to the original. With `circular`, the STFT wraps around so separated loops stay seamless.
import { FFT } from './fft.js';

const STEMS = ['drums', 'bass', 'vocals', 'melody'];

self.onmessage = (e) => {
  const { id, sr, l, r, circular, opts } = e.data;
  try {
    const stems = separate(sr, l, r, !!circular, (p) => self.postMessage({ id, progress: p }), opts || {});
    const transfer = [];
    for (const k of STEMS) for (const a of stems.out[k]) transfer.push(a.buffer);
    self.postMessage({ id, done: true, stems: stems.out, mono: stems.mono }, transfer);
  } catch (err) {
    self.postMessage({ id, error: String((err && err.message) || err) });
  }
};

function insertionMedian(buf, n) {
  for (let i = 1; i < n; i++) {
    const v = buf[i];
    let j = i - 1;
    while (j >= 0 && buf[j] > v) { buf[j + 1] = buf[j]; j--; }
    buf[j + 1] = v;
  }
  return buf[n >> 1];
}

function smoothstep(a, b, x) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

function separate(sr, lIn, rIn, circular, progress, opts) {
  const N = opts.n || 2048;
  const H = N / 4;
  const half = N / 2;
  const bins = N / 2 + 1;
  const origLen = lIn.length;
  let l = lIn;
  let r = rIn;
  let pad = 0;
  if (!circular) {
    pad = N;
    l = new Float32Array(origLen + 2 * pad);
    r = new Float32Array(origLen + 2 * pad);
    l.set(lIn, pad);
    r.set(rIn, pad);
  }
  const L = l.length;
  if (L < N) throw new Error('Audio too short to separate');
  const F = Math.ceil(L / H);
  const fft = new FFT(N);
  const win = new Float64Array(N);
  for (let i = 0; i < N; i++) win[i] = Math.sqrt(0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));

  const re = new Float64Array(N);
  const im = new Float64Array(N);
  const Lr = new Float64Array(bins), Li = new Float64Array(bins);
  const Rr = new Float64Array(bins), Ri = new Float64Array(bins);

  const frameStart = (f) => f * H - half;
  const loadFrame = (f) => {
    const st = frameStart(f);
    for (let j = 0; j < N; j++) {
      const idx = (((st + j) % L) + L) % L;
      re[j] = l[idx] * win[j];
      im[j] = r[idx] * win[j];
    }
    fft.forward(re, im);
    // unpack two real spectra from one complex FFT
    for (let k = 0; k < bins; k++) {
      const nk = (N - k) % N;
      const zr = re[k], zi = im[k], wr = re[nk], wi = im[nk];
      Lr[k] = 0.5 * (zr + wr);
      Li[k] = 0.5 * (zi - wi);
      Rr[k] = 0.5 * (zi + wi);
      Ri[k] = 0.5 * (wr - zr);
    }
  };

  // ---- pass 1: magnitude spectrogram + stereo check
  const mag = new Float32Array(F * bins);
  let midE = 0;
  let sideE = 0;
  for (let f = 0; f < F; f++) {
    loadFrame(f);
    const o = f * bins;
    for (let k = 0; k < bins; k++) {
      const ml = Math.sqrt(Lr[k] * Lr[k] + Li[k] * Li[k]);
      const mr = Math.sqrt(Rr[k] * Rr[k] + Ri[k] * Ri[k]);
      mag[o + k] = 0.5 * (ml + mr);
      const sr_ = Lr[k] + Rr[k], si_ = Li[k] + Ri[k];
      const dr_ = Lr[k] - Rr[k], di_ = Li[k] - Ri[k];
      midE += sr_ * sr_ + si_ * si_;
      sideE += dr_ * dr_ + di_ * di_;
    }
    if ((f & 31) === 0) progress(0.3 * (f / F));
  }
  const isMono = sideE < 0.003 * midE;

  // per-bin weights
  const bassW = new Float64Array(bins);
  const vocalBand = new Float64Array(bins);
  for (let k = 0; k < bins; k++) {
    const fHz = (k * sr) / N;
    bassW[k] = fHz <= 120 ? 1 : fHz >= 250 ? 0 : 0.5 + 0.5 * Math.cos((Math.PI * (fHz - 120)) / 130);
    let vb = 0;
    if (fHz >= 300 && fHz <= 6000) vb = 1;
    else if (fHz > 150 && fHz < 300) vb = (fHz - 150) / 150;
    else if (fHz > 6000 && fHz < 12000) vb = 1 - (fHz - 6000) / 6000;
    vocalBand[k] = vb;
  }

  // ---- kick assist: median filtering hears a kick's low "boom" as a sustained tone.
  // In the sub-160 Hz band, energy that jumps above both the level before the hit and
  // the sustain level after it is treated as drum energy.
  const wrapF = (i) => ((i % F) + F) % F;
  const kLow = Math.max(2, Math.round((160 / sr) * N));
  const kickM = opts.kick === false ? null : new Float32Array(F * kLow);
  if (kickM) {
    const E = new Float64Array(F);
    let maxE = 0;
    for (let f = 0; f < F; f++) {
      let s = 0;
      for (let k = 1; k < kLow; k++) s += mag[f * bins + k];
      E[f] = s;
      if (s > maxE) maxE = s;
    }
    const D = Math.max(3, Math.round((0.16 * sr) / H) + Math.round(N / H / 2));
    for (let f = 0; f < F; f++) {
      const e0 = E[f];
      if (e0 < maxE * 0.15) continue;
      let pre = Infinity;
      for (let d = 1; d <= 4; d++) pre = Math.min(pre, E[wrapF(f - d)]);
      if (e0 < 1.5 * pre) continue;
      const rise = e0 - E[wrapF(f - 1)];
      if (rise <= 0 || rise < E[wrapF(f + 1)] - e0 || rise < E[wrapF(f - 1)] - E[wrapF(f - 2)]) continue;
      for (let k = 1; k < kLow; k++) {
        let preK = Infinity;
        for (let d = 2; d <= 4; d++) preK = Math.min(preK, mag[wrapF(f - d) * bins + k]);
        let postK = Infinity;
        for (let d = D; d <= D + 2; d++) postK = Math.min(postK, mag[wrapF(f + d) * bins + k]);
        const floor = 1.15 * Math.max(preK, postK);
        for (let d = -1; d < D; d++) {
          const ff = wrapF(f + d);
          const m = mag[ff * bins + k];
          if (m <= 1e-12) continue;
          const ex = Math.max(0, m - floor) / m;
          const idx = ff * kLow + k;
          if (ex > kickM[idx]) kickM[idx] = ex;
        }
      }
    }
  }

  // ---- pass 2: masks + resynthesis
  const out = {};
  for (const k of STEMS) out[k] = [new Float32Array(L), new Float32Array(L)];
  const norm = new Float64Array(L);
  const spec = {};
  for (const k of STEMS) spec[k] = { lr: new Float64Array(bins), li: new Float64Array(bins), rr: new Float64Array(bins), ri: new Float64Array(bins) };
  const KH = opts.kh || 17;
  const KV = opts.kv || 31;
  const hh = KH >> 1;
  const hv = KV >> 1;
  const POW = opts.pow || 2;
  const tmp = new Float32Array(Math.max(KH, KV));
  const vSmooth = new Float64Array(bins);

  for (let f = 0; f < F; f++) {
    loadFrame(f);
    const o = f * bins;
    for (let k = 0; k < bins; k++) {
      for (let d = -hh; d <= hh; d++) {
        const ff = (((f + d) % F) + F) % F;
        tmp[d + hh] = mag[ff * bins + k];
      }
      const hMed = insertionMedian(tmp, KH);
      for (let d = -hv; d <= hv; d++) {
        const kk = Math.min(bins - 1, Math.max(0, k + d));
        tmp[d + hv] = mag[o + kk];
      }
      const pMed = insertionMedian(tmp, KV);
      const h2 = Math.pow(hMed, POW);
      const p2 = Math.pow(pMed, POW);
      const tot = h2 + p2;
      let mh = tot > 1e-20 ? h2 / tot : 0.5;
      if (kickM && k > 0 && k < kLow) mh = Math.min(mh, 1 - kickM[f * kLow + k]);
      const mp = 1 - mh;

      let v = 0;
      if (!isMono && vocalBand[k] > 0) {
        const sr_ = Lr[k] + Rr[k], si_ = Li[k] + Ri[k];
        const num = sr_ * sr_ + si_ * si_;
        const den = 2 * (Lr[k] * Lr[k] + Li[k] * Li[k] + Rr[k] * Rr[k] + Ri[k] * Ri[k]) + 1e-20;
        v = smoothstep(0.82, 0.97, num / den) * vocalBand[k];
      }
      vSmooth[k] = 0.6 * v + 0.4 * vSmooth[k];
      v = vSmooth[k];
      const b = bassW[k];
      const masks = [mp, mh * b, mh * (1 - b) * v, mh * (1 - b) * (1 - v)];
      for (let s = 0; s < 4; s++) {
        const m = masks[s];
        const sp = spec[STEMS[s]];
        sp.lr[k] = Lr[k] * m; sp.li[k] = Li[k] * m;
        sp.rr[k] = Rr[k] * m; sp.ri[k] = Ri[k] * m;
      }
    }

    const st = frameStart(f);
    for (let s = 0; s < 4; s++) {
      const sp = spec[STEMS[s]];
      // pack: Z = X_left + i * X_right  ->  ifft gives left (re) and right (im)
      re[0] = sp.lr[0]; im[0] = sp.rr[0];
      re[half] = sp.lr[half]; im[half] = sp.rr[half];
      for (let k = 1; k < half; k++) {
        const a = sp.lr[k], bb = sp.li[k], c = sp.rr[k], d = sp.ri[k];
        re[k] = a - d; im[k] = bb + c;
        re[N - k] = a + d; im[N - k] = c - bb;
      }
      fft.inverse(re, im);
      const ol = out[STEMS[s]][0];
      const or = out[STEMS[s]][1];
      for (let j = 0; j < N; j++) {
        const idx = (((st + j) % L) + L) % L;
        ol[idx] += re[j] * win[j];
        or[idx] += im[j] * win[j];
      }
    }
    for (let j = 0; j < N; j++) {
      const idx = (((st + j) % L) + L) % L;
      norm[idx] += win[j] * win[j];
    }
    if ((f & 15) === 0) progress(0.3 + 0.7 * (f / F));
  }

  for (const k of STEMS) {
    for (const a of out[k]) for (let i = 0; i < L; i++) if (norm[i] > 1e-9) a[i] /= norm[i];
  }
  if (!circular) {
    for (const k of STEMS) out[k] = out[k].map((a) => a.slice(pad, pad + origLen));
  }
  progress(1);
  return { out, mono: isMono };
}
