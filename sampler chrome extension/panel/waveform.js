// Waveform display with a draggable loop region, beat grid, slice markers and playhead.
// A new waveform "draws in" left to right; the part of the loop already played is tinted.
import { fitCanvas } from './ui.js';

const REDUCED = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const easeOut = (t) => 1 - Math.pow(1 - t, 3);

export class WaveView {
  constructor(canvas, opts = {}) {
    this.c = canvas;
    this.g = canvas.getContext('2d');
    this.onCommit = opts.onCommit || (() => {});
    this.snap = opts.snap || ((a, b) => ({ a, b }));
    this.minLenSec = opts.minLenSec || 0.05;
    this.colors = Object.assign({
      wave: '#8e8e8e',
      played: '#e6e6e6',
      dim: '#3b3b3b',
      region: 'rgba(255, 255, 255, 0.035)',
      handle: '#f2a541',
      grid: 'rgba(255, 255, 255, 0.05)',
      bar: 'rgba(255, 255, 255, 0.13)',
      slice: 'rgba(255, 255, 255, 0.55)',
      sliceText: 'rgba(255, 255, 255, 0.45)',
      playhead: '#ffffff',
      axis: 'rgba(255, 255, 255, 0.06)'
    }, opts.colors || {});
    this.src = null;
    this.viewA = 0;
    this.viewB = 1;
    this.regA = 0;
    this.regB = 0;
    this.beat = 0;
    this.slices = null;
    this.editable = false;
    this.showRegion = true;
    this.playhead = null;
    this.drag = null;
    this.pk = null;
    this.pkKey = '';
    this.reveal = 1;
    this.anim = null;
    this.hi = -1; // highlighted slice
    canvas.addEventListener('pointerdown', (e) => this.down(e));
    canvas.addEventListener('pointermove', (e) => this.move(e));
    canvas.addEventListener('pointerup', (e) => this.up(e));
    canvas.addEventListener('pointercancel', (e) => this.up(e));
    canvas.addEventListener('keydown', (e) => this.key(e));
    new ResizeObserver(() => this.draw()).observe(canvas);
  }

  /** ←/→ move the loop a beat; Shift+←/→ change its length; Alt makes the step a quarter. */
  key(e) {
    if (!this.editable || !this.src || e.metaKey || e.ctrlKey) return;
    const dir = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
    if (!dir) return;
    e.preventDefault();
    e.stopPropagation();
    const n = this.srcLen();
    const step = (this.beat > 0 ? this.beat : this.src.sr * 0.05) * (e.altKey ? 0.25 : 1);
    let a = this.regA;
    let b = this.regB;
    let mode = 'move';
    if (e.shiftKey) {
      mode = 'end';
      b = Math.min(n, Math.max(a + this.minLenSec * this.src.sr, b + dir * step));
    } else {
      a += dir * step;
      b += dir * step;
      if (a < 0) { b -= a; a = 0; }
      if (b > n) { a -= b - n; b = n; }
    }
    const r = this.snap(a, b, mode);
    a = Math.max(0, Math.round(r.a));
    b = Math.min(n, Math.round(r.b));
    if ((a !== this.regA || b !== this.regB) && b - a > 16) this.onCommit({ a, b, mode });
  }

  set(o) {
    const fresh = o.src && o.src !== this.src;
    Object.assign(this, o);
    this.pkKey = '';
    if (fresh && !REDUCED && o.animate !== false) this.drawIn();
    else this.draw();
  }

  /** Bars grow from the centre line in a quick left-to-right sweep. */
  drawIn(ms = 460) {
    const t0 = performance.now();
    this.reveal = 0;
    const step = (now) => {
      const t = Math.min(1, (now - t0) / ms);
      this.reveal = t;
      this.draw();
      if (t < 1) this.anim = requestAnimationFrame(step);
      else this.anim = null;
    };
    if (this.anim) cancelAnimationFrame(this.anim);
    this.anim = requestAnimationFrame(step);
    // panels hidden in the background don't run animation frames: never get stuck half-drawn
    setTimeout(() => { if (this.reveal < 1) { this.reveal = 1; if (this.anim) cancelAnimationFrame(this.anim); this.anim = null; this.draw(); } }, ms + 400);
  }

  clear() {
    this.src = null;
    this.pk = null;
    this.pkKey = '';
    this.draw();
  }

  srcLen() { return this.src ? this.src.ch[0].length : 0; }
  xOf(s) { return ((s - this.viewA) / Math.max(1, this.viewB - this.viewA)) * this.c.width; }
  sOf(x) { return this.viewA + (x / Math.max(1, this.c.width)) * (this.viewB - this.viewA); }

  ensurePeaks(W) {
    const key = `${W}|${this.viewA}|${this.viewB}|${this.srcLen()}`;
    if (this.pk && this.pkKey === key) return;
    this.pkKey = key;
    const pk = new Float32Array(W * 2);
    const chs = this.src.ch;
    const n = this.srcLen();
    for (let x = 0; x < W; x++) {
      const s0 = Math.max(0, Math.floor(this.sOf(x)));
      const s1 = Math.min(n, Math.max(s0 + 1, Math.floor(this.sOf(x + 1))));
      const stride = Math.max(1, Math.floor((s1 - s0) / 256));
      let mn = 0;
      let mx = 0;
      for (const c of chs) {
        for (let i = s0; i < s1; i += stride) {
          const v = c[i];
          if (v < mn) mn = v;
          if (v > mx) mx = v;
        }
      }
      pk[2 * x] = mn;
      pk[2 * x + 1] = mx;
    }
    this.pk = pk;
  }

  draw() {
    const dpr = fitCanvas(this.c);
    this.dpr = dpr;
    const g = this.g;
    const W = this.c.width;
    const H = this.c.height;
    g.clearRect(0, 0, W, H);
    if (!this.src || !this.srcLen()) return;
    this.ensurePeaks(W);
    const mid = Math.round(H / 2);
    const amp = H / 2 - 6 * dpr;
    const a = this.drag ? this.drag.a : this.regA;
    const b = this.drag ? this.drag.b : this.regB;
    const xa = this.xOf(a);
    const xb = this.xOf(b);
    const xp = this.playhead != null ? this.xOf(a + this.playhead * (b - a)) : -1;

    if (this.showRegion) {
      g.fillStyle = this.colors.region;
      g.fillRect(xa, 0, xb - xa, H);
    }
    g.fillStyle = this.colors.axis;
    g.fillRect(0, mid, W, Math.max(1, dpr * 0.5));

    // beat grid under the waveform
    if (this.showRegion && this.beat > 0) {
      let k = 0;
      for (let s = a; s <= b + 1 && k < 2048; s = a + ++k * this.beat) {
        const x = Math.round(this.xOf(s));
        g.fillStyle = k % 4 === 0 ? this.colors.bar : this.colors.grid;
        g.fillRect(x, 0, Math.max(1, dpr * 0.75), H);
      }
    }

    const pk = this.pk;
    const rev = this.reveal;
    const spread = W * 0.35;
    const front = rev * (W + spread);
    // three passes: outside the loop (dim), inside & already played (accent), inside (light)
    const kindOf = (x) => {
      const inR = !this.showRegion || (x >= xa && x <= xb);
      if (!inR) return 0;
      return xp >= 0 && x <= xp && x >= xa ? 2 : 1;
    };
    const fills = [this.colors.dim, this.colors.wave, this.colors.played];
    for (let kind = 0; kind < 3; kind++) {
      g.beginPath();
      let any = false;
      for (let x = 0; x < W; x++) {
        if (kindOf(x) !== kind) continue;
        let s = 1;
        if (rev < 1) { s = (front - x) / spread; if (s <= 0) continue; s = s >= 1 ? 1 : easeOut(s); }
        const y0 = mid - pk[2 * x + 1] * amp * s;
        const y1 = mid - pk[2 * x] * amp * s;
        g.rect(x, y0, 1, Math.max(1, y1 - y0));
        any = true;
      }
      if (any) { g.fillStyle = fills[kind]; g.fill(); }
    }

    if (this.slices && this.showRegion) {
      g.font = `${9 * dpr}px Inter, -apple-system, system-ui, sans-serif`;
      this.slices.forEach((p, i) => {
        const x = Math.round(this.xOf(a + p));
        const hot = i === this.hi;
        g.fillStyle = hot ? this.colors.handle : this.colors.slice;
        g.fillRect(x, 0, Math.max(1, dpr * (hot ? 1.5 : 1)), H);
        if (i < 16) {
          g.fillStyle = hot ? this.colors.handle : this.colors.sliceText;
          g.fillText(String(i + 1), x + 3 * dpr, 10 * dpr);
        }
      });
    }

    if (this.showRegion) {
      g.fillStyle = this.colors.handle;
      for (const x of [xa, xb]) {
        g.fillRect(Math.round(x - dpr * 0.75), 0, Math.max(1.5, 1.5 * dpr), H);
        if (this.editable) {
          const gw = 5 * dpr;
          const gh = 18 * dpr;
          const r = 2 * dpr;
          const gx = Math.round(x - gw / 2);
          const gy = Math.round(mid - gh / 2);
          g.beginPath();
          if (g.roundRect) g.roundRect(gx, gy, gw, gh, r); else g.rect(gx, gy, gw, gh);
          g.fill();
        }
      }
    }

    if (xp >= 0) {
      g.fillStyle = this.colors.playhead;
      g.globalAlpha = 0.9;
      g.fillRect(Math.round(xp - dpr * 0.5), 0, Math.max(1, dpr * 1.25), H);
      g.globalAlpha = 1;
    }
  }

  hit(x) {
    const tol = 10 * (this.dpr || 1);
    const xa = this.xOf(this.regA);
    const xb = this.xOf(this.regB);
    if (Math.abs(x - xa) < tol) return 'start';
    if (Math.abs(x - xb) < tol) return 'end';
    if (x > xa && x < xb) return 'move';
    return null;
  }

  down(e) {
    if (!this.editable || !this.src) return;
    const x = e.offsetX * (this.dpr || 1);
    const mode = this.hit(x);
    if (!mode) return;
    this.c.setPointerCapture(e.pointerId);
    this.drag = { mode, s0: this.sOf(x), a0: this.regA, b0: this.regB, a: this.regA, b: this.regB };
    if (mode === 'move') this.c.style.cursor = 'grabbing';
    e.preventDefault();
  }

  move(e) {
    const x = e.offsetX * (this.dpr || 1);
    if (!this.drag) {
      if (!this.editable || !this.src) { this.c.style.cursor = 'default'; return; }
      const h = this.hit(x);
      this.c.style.cursor = h === 'start' || h === 'end' ? 'ew-resize' : h === 'move' ? 'grab' : 'default';
      return;
    }
    const d = this.drag;
    const n = this.srcLen();
    const minLen = this.minLenSec * this.src.sr;
    const s = this.sOf(x);
    let a = d.a0;
    let b = d.b0;
    if (d.mode === 'start') a = Math.min(s, b - minLen);
    else if (d.mode === 'end') b = Math.max(s, a + minLen);
    else {
      const delta = s - d.s0;
      a = d.a0 + delta;
      b = d.b0 + delta;
      if (a < 0) { b -= a; a = 0; }
      if (b > n) { a -= b - n; b = n; }
    }
    a = Math.max(0, a);
    b = Math.min(n, b);
    const r = this.snap(a, b, d.mode);
    d.a = Math.max(0, Math.round(r.a));
    d.b = Math.min(n, Math.round(r.b));
    this.draw();
  }

  up() {
    if (!this.drag) return;
    const { a, b, mode } = this.drag;
    this.drag = null;
    this.c.style.cursor = 'default';
    const changed = a !== this.regA || b !== this.regB;
    if (changed && b - a > 16) this.onCommit({ a, b, mode });
    this.draw();
  }
}

/**
 * Live input strip: a scrolling mirrored waveform of what the tab is playing right now
 * (≈ 100 peaks per second from the capture), so you can see Loopcatcher hearing it.
 */
export class LiveStrip {
  constructor(canvas, { seconds = 12, color = '#6b6b6b', hot = '#cfcfcf' } = {}) {
    this.c = canvas;
    this.g = canvas.getContext('2d');
    this.seconds = seconds;
    this.rate = 100; // peaks per second
    this.buf = new Float32Array(seconds * this.rate);
    this.n = 0; // peaks written (total)
    this.lastPush = 0;
    this.color = color;
    this.hot = hot;
    this.dirty = true;
    this._active = false;
  }

  /** Scrolling while audio comes in; otherwise idle (no redraws). */
  get active() { return this._active; }
  set active(v) { v = !!v; if (v !== this._active) { this._active = v; this.dirty = true; } }

  push(peaks) {
    if (!peaks || !peaks.length) return;
    for (const p of peaks) { this.buf[this.n % this.buf.length] = p; this.n++; }
    this.lastPush = performance.now();
    this.dirty = true;
  }

  reset() { this.buf.fill(0); this.n = 0; this.dirty = true; }

  /** True when the next frame would look different (or the canvas was resized). */
  wants() {
    const dpr = window.devicePixelRatio || 1;
    return this._active || this.dirty || Math.round(this.c.clientWidth * dpr) !== this.c.width || Math.round(this.c.clientHeight * dpr) !== this.c.height;
  }

  draw() {
    this.dirty = false;
    const dpr = fitCanvas(this.c);
    const g = this.g;
    const W = this.c.width;
    const H = this.c.height;
    g.clearRect(0, 0, W, H);
    const mid = H / 2;
    const total = this.buf.length;
    // smooth scroll between capture updates (~150 ms apart)
    const since = this.active ? Math.min(0.2, (performance.now() - this.lastPush) / 1000) : 0;
    const shift = since * this.rate;
    const bar = 2 * dpr;
    const gap = 1 * dpr;
    const cols = Math.floor(W / (bar + gap));
    const per = total / cols; // peaks per column
    g.fillStyle = 'rgba(255,255,255,0.06)';
    g.fillRect(0, Math.round(mid), W, Math.max(1, dpr * 0.5));
    for (let i = 0; i < cols; i++) {
      // column i covers peaks ending (cols - i) * per before "now"
      const endBack = (cols - 1 - i) * per + shift;
      const idx = this.n - 1 - Math.floor(endBack);
      if (idx < 0 || idx < this.n - total) continue;
      let v = 0;
      for (let k = 0; k < Math.max(1, Math.round(per)); k++) {
        const j = idx - k;
        if (j < 0) break;
        const p = this.buf[j % total];
        if (p > v) v = p;
      }
      const h = Math.max(dpr, Math.min(1, Math.sqrt(v)) * (H - 2 * dpr));
      const x = Math.round(W - (cols - i) * (bar + gap));
      const fresh = i > cols - 6;
      g.fillStyle = this.active && fresh ? this.hot : this.color;
      g.fillRect(x, Math.round(mid - h / 2), bar, Math.round(h));
    }
  }
}
