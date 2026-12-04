// Small UI helpers: rotary knob, toast, formatting.

export const $ = (id) => document.getElementById(id);

export function fmtTime(sec) {
  if (sec == null || !isFinite(sec)) return '';
  const s = Math.max(0, sec);
  const m = Math.floor(s / 60);
  const r = s - m * 60;
  return `${m}:${r.toFixed(2).padStart(5, '0')}`;
}

// Yields so the UI can repaint before heavy work. requestAnimationFrame is paused while the
// panel is hidden, so a timer guarantees we never wait on it forever.
export const nextFrame = () => new Promise((resolve) => {
  let done = false;
  const finish = () => { if (!done) { done = true; resolve(); } };
  requestAnimationFrame(() => setTimeout(finish, 0));
  setTimeout(finish, 50);
});

export function debounce(fn, ms) {
  let t = null;
  let args = [];
  const d = (...a) => { args = a; clearTimeout(t); t = setTimeout(() => { t = null; fn(...args); }, ms); };
  /** Runs a pending call now (returns its result), or does nothing. */
  d.flush = () => { if (t == null) return undefined; clearTimeout(t); t = null; return fn(...args); };
  return d;
}

let toastTimer = null;
/** Shows a short message. `action` = { label, fn } adds a button (e.g. "Show in folder"). */
export function toast(msg, isError = false, ms = 2800, action = null) {
  const el = $('toast');
  if (!el) return;
  el.textContent = '';
  const span = document.createElement('span');
  span.textContent = msg;
  el.appendChild(span);
  if (action && action.label) {
    const b = document.createElement('button');
    b.className = 'toast-action';
    b.textContent = action.label;
    b.onclick = () => { el.classList.add('hidden'); try { action.fn(); } catch (e) { console.warn(e); } };
    el.appendChild(b);
    ms = Math.max(ms, 6000);
  }
  el.classList.toggle('err', !!isError);
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), ms);
}

const NS = 'http://www.w3.org/2000/svg';

export class Knob {
  constructor(el, { value = 0.5, def = value, onChange = () => {}, label = '' } = {}) {
    this.el = el;
    this.v = value;
    this.def = def;
    this.onChange = onChange;
    el.tabIndex = 0;
    el.setAttribute('role', 'slider');
    el.setAttribute('aria-label', label || el.title || 'knob');
    el.setAttribute('aria-valuemin', '0');
    el.setAttribute('aria-valuemax', '100');
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 36 36');
    const bg = document.createElementNS(NS, 'circle');
    bg.setAttribute('cx', '18'); bg.setAttribute('cy', '18'); bg.setAttribute('r', '13');
    bg.setAttribute('class', 'kb');
    this.arc = document.createElementNS(NS, 'path');
    this.arc.setAttribute('class', 'ka');
    this.ptr = document.createElementNS(NS, 'line');
    this.ptr.setAttribute('class', 'kp');
    svg.append(bg, this.arc, this.ptr);
    el.appendChild(svg);

    let startY = 0;
    let startV = 0;
    el.addEventListener('pointerdown', (e) => {
      el.setPointerCapture(e.pointerId);
      startY = e.clientY;
      startV = this.v;
      e.preventDefault();
    });
    el.addEventListener('pointermove', (e) => {
      if (!el.hasPointerCapture(e.pointerId)) return;
      this.set(startV + (startY - e.clientY) / 140, true);
    });
    el.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.set(this.v - e.deltaY / 1200, true);
    }, { passive: false });
    el.addEventListener('dblclick', () => this.set(this.def, true));
    el.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowUp' || e.key === 'ArrowRight') { this.set(this.v + 0.02, true); e.preventDefault(); }
      if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') { this.set(this.v - 0.02, true); e.preventDefault(); }
    });
    this.render();
  }

  set(v, fire = false) {
    const nv = Math.min(1, Math.max(0, v));
    const changed = nv !== this.v;
    this.v = nv;
    this.render();
    if (fire && changed) this.onChange(this.v);
  }

  render() {
    const r = 13;
    const a0 = -135;
    const a1 = a0 + 270 * this.v;
    const pt = (deg, rad) => {
      const t = (deg * Math.PI) / 180;
      return [18 + rad * Math.sin(t), 18 - rad * Math.cos(t)];
    };
    const [x0, y0] = pt(a0, r);
    const [x1, y1] = pt(a1, r);
    if (this.v <= 0.001) this.arc.setAttribute('d', '');
    else this.arc.setAttribute('d', `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${r} ${r} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`);
    const [px, py] = pt(a1, 8);
    this.ptr.setAttribute('x1', '18'); this.ptr.setAttribute('y1', '18');
    this.ptr.setAttribute('x2', px.toFixed(2)); this.ptr.setAttribute('y2', py.toFixed(2));
    this.el.setAttribute('aria-valuenow', String(Math.round(this.v * 100)));
  }
}

/** Keeps a canvas' backing store matched to its CSS size. Returns device pixel ratio. */
export function fitCanvas(canvas, cssHeight) {
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
  const h = Math.max(1, Math.round((cssHeight || canvas.clientHeight) * dpr));
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  return dpr;
}
