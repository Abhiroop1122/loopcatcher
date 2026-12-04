// Filter display: live spectrum + filter response curve with a draggable cutoff/resonance handle.
import { fitCanvas } from './ui.js';

const FMIN = 20;
const FMAX = 20000;
const QMIN = 0.5;
const QMAX = 20;

export class FilterGraph {
  constructor(canvas, engine, { onChange = () => {} } = {}) {
    this.c = canvas;
    this.engine = engine;
    this.onChange = onChange;
    this.spec = null;
    this.freqs = null;
    this.mag = null;
    this.phase = null;
    canvas.addEventListener('pointerdown', (e) => {
      canvas.setPointerCapture(e.pointerId);
      this.fromPointer(e, true);
    });
    canvas.addEventListener('pointermove', (e) => {
      if (canvas.hasPointerCapture(e.pointerId)) this.fromPointer(e, false);
    });
    // keyboard: ←/→ cutoff (a third of an octave, Shift = an octave), ↑/↓ resonance
    canvas.addEventListener('keydown', (e) => {
      const f = this.engine.fx.filter;
      let freq = f.freq;
      let q = f.q;
      const big = e.shiftKey;
      if (e.key === 'ArrowRight') freq *= big ? 2 : 2 ** (1 / 3);
      else if (e.key === 'ArrowLeft') freq /= big ? 2 : 2 ** (1 / 3);
      else if (e.key === 'ArrowUp') q *= big ? 1.6 : 1.15;
      else if (e.key === 'ArrowDown') q /= big ? 1.6 : 1.15;
      else return;
      e.preventDefault();
      e.stopPropagation();
      freq = Math.round(Math.min(FMAX, Math.max(FMIN, freq)));
      q = Math.round(Math.min(QMAX, Math.max(QMIN, q)) * 100) / 100;
      this.onChange({ on: true, freq, q }, true);
      canvas.setAttribute('aria-valuetext', `${freq < 1000 ? freq + ' Hz' : (freq / 1000).toFixed(1) + ' kHz'}, resonance ${q}`);
    });
  }

  xOfF(f, W) { return (Math.log(f / FMIN) / Math.log(FMAX / FMIN)) * W; }
  fOfX(x, W) { return FMIN * Math.pow(FMAX / FMIN, Math.min(1, Math.max(0, x / W))); }
  yOfQ(q, H) { return H * 0.08 + H * 0.84 * (1 - Math.log(q / QMIN) / Math.log(QMAX / QMIN)); }
  qOfY(y, H) {
    const t = 1 - (y - H * 0.08) / (H * 0.84);
    return QMIN * Math.pow(QMAX / QMIN, Math.min(1, Math.max(0, t)));
  }

  fromPointer(e, first) {
    const dpr = window.devicePixelRatio || 1;
    const W = this.c.width;
    const H = this.c.height;
    const freq = Math.round(this.fOfX(e.offsetX * dpr, W));
    const q = Math.round(this.qOfY(e.offsetY * dpr, H) * 100) / 100;
    this.onChange({ on: true, freq, q }, first);
  }

  draw() {
    const dpr = fitCanvas(this.c);
    const g = this.c.getContext('2d');
    const W = this.c.width;
    const H = this.c.height;
    const f = this.engine.fx.filter;
    const active = f.on && this.engine.fx.enabled;
    g.clearRect(0, 0, W, H);

    g.font = `${8.5 * dpr}px -apple-system, system-ui, sans-serif`;
    g.textBaseline = 'bottom';
    for (const fr of [50, 100, 200, 500, 1000, 2000, 5000, 10000]) {
      const x = Math.round(this.xOfF(fr, W));
      g.fillStyle = 'rgba(255,255,255,0.06)';
      g.fillRect(x, 0, Math.max(1, dpr * 0.6), H);
      g.fillStyle = 'rgba(255,255,255,0.3)';
      g.fillText(fr >= 1000 ? fr / 1000 + 'k' : String(fr), x + 2 * dpr, H - 2 * dpr);
    }

    const an = this.engine.analyser;
    const ctx = this.engine.ctx;
    if (an && ctx) {
      if (!this.spec || this.spec.length !== an.frequencyBinCount) this.spec = new Float32Array(an.frequencyBinCount);
      an.getFloatFrequencyData(this.spec);
      const nyq = ctx.sampleRate / 2;
      const N = this.spec.length;
      g.beginPath();
      g.moveTo(0, H);
      for (let x = 0; x <= W; x += 2 * dpr) {
        const fr = this.fOfX(x, W);
        const bin = Math.min(N - 1, Math.max(0, Math.round((fr / nyq) * N)));
        const db = this.spec[bin];
        const v = isFinite(db) ? Math.min(1, Math.max(0, (db + 100) / 90)) : 0;
        g.lineTo(x, H - v * H * 0.9);
      }
      g.lineTo(W, H);
      g.closePath();
      g.fillStyle = 'rgba(242, 105, 60, 0.22)';
      g.fill();
    }

    if (active && ctx && this.engine.chain) {
      const n = Math.max(16, Math.floor(W / (2 * dpr)));
      if (!this.freqs || this.freqs.length !== n) {
        this.freqs = new Float32Array(n);
        this.mag = new Float32Array(n);
        this.phase = new Float32Array(n);
      }
      for (let i = 0; i < n; i++) this.freqs[i] = Math.min(ctx.sampleRate / 2 - 1, this.fOfX((i / (n - 1)) * W, W));
      this.engine.chain.filter.getFrequencyResponse(this.freqs, this.mag, this.phase);
      const y0 = H * 0.42;
      g.beginPath();
      for (let i = 0; i < n; i++) {
        const db = 20 * Math.log10(Math.max(1e-6, this.mag[i]));
        const y = Math.min(H, Math.max(0, y0 - (db / 24) * H * 0.4));
        const x = (i / (n - 1)) * W;
        if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
      }
      g.strokeStyle = '#f2693c';
      g.lineWidth = 2 * dpr;
      g.stroke();
      g.lineTo(W, H);
      g.lineTo(0, H);
      g.closePath();
      g.fillStyle = 'rgba(242, 105, 60, 0.12)';
      g.fill();

      const live = this.engine.chain.filter.frequency.value;
      const hx = this.xOfF(Math.min(FMAX, Math.max(FMIN, f.freq)), W);
      const hy = this.yOfQ(Math.min(QMAX, Math.max(QMIN, f.q)), H);
      if (Math.abs(live - f.freq) > 1) {
        const lx = this.xOfF(Math.min(FMAX, Math.max(FMIN, live)), W);
        g.fillStyle = 'rgba(244, 207, 63, 0.6)';
        g.fillRect(Math.round(lx), 0, Math.max(1, dpr), H);
      }
      g.beginPath();
      g.arc(hx, hy, 6 * dpr, 0, Math.PI * 2);
      g.fillStyle = '#f2f2f2';
      g.fill();
      g.lineWidth = 2 * dpr;
      g.strokeStyle = '#f2693c';
      g.stroke();
    } else {
      g.fillStyle = 'rgba(242, 105, 60, 0.9)';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.font = `${11 * dpr}px -apple-system, system-ui, sans-serif`;
      g.fillText(this.engine.fx.enabled ? 'off · drag to start' : 'FX bypassed', W / 2, H / 2);
      g.textAlign = 'left';
    }
  }
}
