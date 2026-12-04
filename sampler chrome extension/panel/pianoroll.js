// Editable piano roll + lower lane (velocity or chance), drawn on canvas.
// Two layouts: notes (rows are MIDI pitches) and kit (rows are the 16 pads, pitch = pad index).
import { NOTE_NAMES } from './dsp.js';
import { isInScale } from './sequencer.js';
import { fitCanvas } from './ui.js';

const C = {
  bg: '#151515',
  rowIn: '#181818',
  rowOut: '#121212',
  rowTonic: '#1f1b14',
  line: 'rgba(255,255,255,0.035)',
  bar: 'rgba(255,255,255,0.22)',
  beat: 'rgba(255,255,255,0.09)',
  step: 'rgba(255,255,255,0.03)',
  keyWhite: '#2c2c2c',
  keyBlack: '#1a1a1a',
  label: '#7a7a7a',
  note: '#f2a541',
  noteEdge: '#ffd9a0',
  playhead: '#ffffff'
};
export const KIT_COLORS = ['#e69f00', '#56b4e9', '#009e73', '#cc79a7'];

export class PianoRoll {
  constructor(canvas, laneCanvas, { onChange = () => {}, onAudition = () => {} } = {}) {
    this.c = canvas;
    this.v = laneCanvas;
    this.onChange = onChange;
    this.onAudition = onAudition;
    this.notes = [];
    this.steps = 32;
    this.tonic = 9;
    this.mode = 'minor';
    this.low = 48;
    this.high = 72;
    this.tool = 'draw';
    this.kit = false;      // rows are pads 0..15
    this.kitCount = 16;
    this.lane = 'vel';     // 'vel' | 'prob'
    this.scaleLock = true;
    this.playStep = null;
    this.rowH = 11;
    this.labelW = 30;
    this.drag = null;
    this.changed = false;
    this.cur = null;
    this.focused = false;

    canvas.addEventListener('pointerdown', (e) => this.down(e));
    canvas.addEventListener('pointermove', (e) => this.move(e));
    canvas.addEventListener('pointerup', () => this.up());
    canvas.addEventListener('pointercancel', () => this.up());
    laneCanvas.addEventListener('pointerdown', (e) => { laneCanvas.setPointerCapture(e.pointerId); this.laneAt(e); });
    laneCanvas.addEventListener('pointermove', (e) => { if (laneCanvas.hasPointerCapture(e.pointerId)) this.laneAt(e); });
    laneCanvas.addEventListener('pointerup', () => this.up());
    canvas.addEventListener('keydown', (e) => this.key(e));
    canvas.addEventListener('focus', () => { this.focused = true; if (!this.cur) this.cur = this.startCell(); this.draw(); });
    canvas.addEventListener('blur', () => { this.focused = false; this.draw(); });
    new ResizeObserver(() => this.draw()).observe(canvas);
  }

  startCell() {
    const n = this.notes[0];
    if (n) return { step: n.step, pitch: n.pitch };
    const pitch = this.kit ? 0 : Math.round((this.low + this.high) / 2);
    return { step: 0, pitch: this.snapPitch(pitch) };
  }

  /** Keyboard editing: arrows move the cursor, Enter adds/removes a note,
   *  Shift+←/→ shortens/lengthens the note under the cursor, Delete removes it. */
  key(e) {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const cur = this.cur || (this.cur = this.startCell());
    const idx = this.noteAt(cur.step, cur.pitch);
    const note = idx >= 0 ? this.notes[idx] : null;
    let handled = true;
    let edited = false;
    if (e.shiftKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      if (note) {
        const len = Math.max(1, Math.min(this.steps - note.step, note.len + (e.key === 'ArrowRight' ? 1 : -1)));
        if (len !== note.len) { note.len = len; edited = true; }
      }
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      cur.step = Math.max(0, Math.min(this.steps - 1, cur.step + (e.key === 'ArrowRight' ? 1 : -1)));
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      const d = e.key === 'ArrowUp' ? 1 : -1;
      let p = cur.pitch + d;
      if (!this.kit && this.scaleLock) while (p >= this.low && p <= this.high && !isInScale(p, this.tonic, this.mode)) p += d;
      if (p >= this.low && p <= this.high) cur.pitch = p;
      if (this.kit ? cur.pitch < this.kitCount : true) { if (this.noteAt(cur.step, cur.pitch) >= 0) this.onAudition(cur.pitch); }
    } else if (e.key === 'Enter') {
      if (note) this.notes.splice(idx, 1);
      else if (!this.kit || cur.pitch < this.kitCount) {
        this.notes.push({ step: cur.step, len: 1, pitch: cur.pitch, vel: 0.8 });
        this.onAudition(cur.pitch);
      }
      edited = true;
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      if (note) { this.notes.splice(idx, 1); edited = true; }
    } else handled = false;
    if (!handled) return;
    e.preventDefault();
    e.stopPropagation();
    this.scrollToCursor();
    this.draw();
    const label = this.kit ? `Pad ${cur.pitch + 1}` : NOTE_NAMES[((cur.pitch % 12) + 12) % 12] + (Math.floor(cur.pitch / 12) - 1);
    const has = this.noteAt(cur.step, cur.pitch) >= 0;
    this.c.setAttribute('aria-valuetext', `Step ${cur.step + 1}, ${label}${has ? ', note' : ''}`);
    if (edited) {
      this.notes.sort((a, b) => a.step - b.step || a.pitch - b.pitch);
      this.onChange(this.notes);
    }
  }

  scrollToCursor() {
    const wrap = this.c.parentElement;
    if (!wrap || !this.cur) return;
    const rh = this.rowHeight();
    const y = (this.high - this.cur.pitch) * rh;
    if (y < wrap.scrollTop) wrap.scrollTop = y - rh;
    else if (y + rh > wrap.scrollTop + wrap.clientHeight) wrap.scrollTop = y + 2 * rh - wrap.clientHeight;
  }

  set({ notes, steps, tonic, mode, kit, kitCount, lane, scaleLock, keepRange = false }) {
    if (notes) this.notes = notes;
    if (steps) this.steps = steps;
    if (tonic != null) this.tonic = tonic;
    if (mode) this.mode = mode;
    if (kit != null) this.kit = kit;
    if (kitCount != null) this.kitCount = Math.max(1, Math.min(16, kitCount));
    if (lane) this.lane = lane;
    if (scaleLock != null) this.scaleLock = scaleLock;
    if (!keepRange) this.computeRange();
    this.draw();
  }

  computeRange() {
    if (this.kit) { this.low = 0; this.high = 15; return; }
    let lo;
    let hi;
    if (this.notes.length) {
      lo = Math.min(...this.notes.map((n) => n.pitch)) - 3;
      hi = Math.max(...this.notes.map((n) => n.pitch)) + 3;
    } else {
      lo = 48 + this.tonic;
      hi = 72 + this.tonic;
    }
    while (hi - lo < 24) { lo--; hi++; }
    this.low = Math.max(0, lo);
    this.high = Math.min(127, hi);
  }

  rows() { return this.high - this.low + 1; }
  rowHeight() { return this.kit ? 13 : this.rowH; }

  geom() {
    const dpr = window.devicePixelRatio || 1;
    const lw = this.labelW * dpr;
    const rh = this.rowHeight() * dpr;
    const cw = (this.c.width - lw) / this.steps;
    return { dpr, lw, rh, cw };
  }

  /** Nearest pitch in the key (ties go up). */
  snapPitch(p) {
    if (this.kit || !this.scaleLock || isInScale(p, this.tonic, this.mode)) return p;
    if (isInScale(p + 1, this.tonic, this.mode)) return p + 1;
    if (isInScale(p - 1, this.tonic, this.mode)) return p - 1;
    return p;
  }

  noteColor(n) { return this.kit ? KIT_COLORS[Math.floor(n.pitch / 4) % 4] : C.note; }

  draw() {
    const cssH = this.rows() * this.rowHeight();
    this.c.style.height = cssH + 'px';
    fitCanvas(this.c, cssH);
    const g = this.c.getContext('2d');
    const W = this.c.width;
    const H = this.c.height;
    const { dpr, lw, rh, cw } = this.geom();
    g.clearRect(0, 0, W, H);
    g.fillStyle = C.bg;
    g.fillRect(0, 0, W, H);
    g.font = `${8.5 * dpr}px Inter, -apple-system, system-ui, sans-serif`;
    g.textBaseline = 'middle';
    const hair = Math.max(1, dpr * 0.5);
    for (let p = this.high; p >= this.low; p--) {
      const y = (this.high - p) * rh;
      if (this.kit) {
        const off = p >= this.kitCount;
        g.fillStyle = off ? C.rowOut : p % 2 ? C.rowIn : '#1a1a1a';
        g.fillRect(lw, y, W - lw, rh);
        g.fillStyle = KIT_COLORS[Math.floor(p / 4) % 4];
        g.globalAlpha = off ? 0.2 : 0.8;
        g.fillRect(0, y + dpr, 2 * dpr, rh - 2 * dpr);
        g.globalAlpha = 1;
        g.fillStyle = off ? '#3d3d3d' : C.label;
        g.fillText(String(p + 1), 7 * dpr, y + rh / 2);
      } else {
        const pc = ((p % 12) + 12) % 12;
        const inScale = isInScale(p, this.tonic, this.mode);
        g.fillStyle = pc === this.tonic ? C.rowTonic : inScale ? C.rowIn : C.rowOut;
        g.fillRect(lw, y, W - lw, rh);
        const black = [1, 3, 6, 8, 10].includes(pc);
        g.fillStyle = black ? C.keyBlack : C.keyWhite;
        g.fillRect(0, y, lw - 3 * dpr, rh - hair);
        if (pc === 0 || pc === this.tonic) {
          g.fillStyle = pc === this.tonic ? '#c9a46a' : C.label;
          g.fillText(NOTE_NAMES[pc] + (Math.floor(p / 12) - 1), 3 * dpr, y + rh / 2);
        }
      }
      g.fillStyle = C.line;
      g.fillRect(lw, y + rh - hair, W - lw, hair);
    }
    for (let s = 0; s <= this.steps; s++) {
      const x = lw + s * cw;
      g.fillStyle = s % 16 === 0 ? C.bar : s % 4 === 0 ? C.beat : C.step;
      g.fillRect(Math.round(x), 0, Math.max(1, dpr * (s % 16 === 0 ? 1 : 0.6)), H);
    }
    for (const n of this.notes) {
      if (n.pitch < this.low || n.pitch > this.high) continue;
      const x = lw + n.step * cw;
      const y = (this.high - n.pitch) * rh;
      const w = Math.max(2 * dpr, n.len * cw - dpr);
      const prob = n.prob ?? 1;
      g.globalAlpha = (0.35 + 0.65 * n.vel) * (prob < 1 ? 0.55 + 0.45 * prob : 1);
      g.fillStyle = this.noteColor(n);
      roundRect(g, x + dpr * 0.5, y + dpr, w, rh - 2 * dpr, 1.5 * dpr);
      g.fill();
      if (prob < 1) {
        // chance notes are drawn hollow-ish: a darker core shows they may not play
        g.globalAlpha = 0.55;
        g.fillStyle = C.bg;
        g.fillRect(x + 2 * dpr, y + 3 * dpr, Math.max(0, w - 3 * dpr), Math.max(0, rh - 6 * dpr));
      }
      g.globalAlpha = 1;
    }
    if (this.focused && this.cur && this.cur.pitch >= this.low && this.cur.pitch <= this.high) {
      g.strokeStyle = C.note;
      g.lineWidth = Math.max(1, dpr);
      g.strokeRect(lw + this.cur.step * cw + dpr * 0.5, (this.high - this.cur.pitch) * rh + dpr * 0.5, cw - dpr, rh - dpr);
    }
    if (this.playStep != null) {
      const x = lw + this.playStep * cw;
      g.fillStyle = C.playhead;
      g.globalAlpha = 0.85;
      g.fillRect(Math.round(x), 0, Math.max(1, 1.5 * dpr), H);
      g.globalAlpha = 1;
    }
    this.drawLane();
  }

  drawLane() {
    fitCanvas(this.v);
    const g = this.v.getContext('2d');
    const W = this.v.width;
    const H = this.v.height;
    const { dpr, lw, cw } = this.geom();
    const scale = W / Math.max(1, this.c.width);
    g.clearRect(0, 0, W, H);
    g.fillStyle = C.label;
    g.font = `${8 * dpr}px Inter, -apple-system, system-ui, sans-serif`;
    g.textBaseline = 'top';
    g.fillText(this.lane === 'prob' ? '%' : 'vel', 4 * dpr, 4 * dpr);
    g.lineWidth = Math.max(1, 1.5 * dpr);
    for (const n of this.notes) {
      const v = this.lane === 'prob' ? (n.prob ?? 1) : n.vel;
      const x = (lw + (n.step + 0.5) * cw) * scale;
      const y = H - v * (H - 6 * dpr) - 2 * dpr;
      g.strokeStyle = g.fillStyle = this.noteColor(n);
      g.globalAlpha = 0.9;
      g.beginPath();
      g.moveTo(x, H);
      g.lineTo(x, y);
      g.stroke();
      g.beginPath();
      g.arc(x, y, 2.2 * dpr, 0, Math.PI * 2);
      g.fill();
      g.globalAlpha = 1;
    }
  }

  cellAt(e) {
    const { dpr, lw, rh, cw } = this.geom();
    const x = e.offsetX * dpr;
    const y = e.offsetY * dpr;
    if (x < lw) return null;
    const step = Math.floor((x - lw) / cw);
    const pitch = this.high - Math.floor(y / rh);
    if (step < 0 || step >= this.steps || pitch < this.low || pitch > this.high) return null;
    return { step, pitch };
  }

  noteAt(step, pitch) {
    return this.notes.findIndex((n) => n.pitch === pitch && step >= n.step && step < n.step + n.len);
  }

  cellAtClamped(e) {
    const { dpr, lw, rh, cw } = this.geom();
    const x = e.offsetX * dpr;
    const y = e.offsetY * dpr;
    const step = Math.max(0, Math.min(this.steps - 1, Math.floor((x - lw) / cw)));
    const pitch = Math.max(this.low, Math.min(this.high, this.high - Math.floor(y / rh)));
    return { step, pitch };
  }

  nearNoteEnd(e, n) {
    const { dpr, lw, cw } = this.geom();
    const endX = lw + (n.step + n.len) * cw;
    return endX - e.offsetX * dpr < Math.max(6 * dpr, cw * 0.35);
  }

  // Draw tool: click empty cell = new note (drag to stretch); drag a note = move it;
  // drag a note's right edge = change its length; click a note = delete it.
  down(e) {
    const cell = this.cellAt(e);
    if (!cell) return;
    this.c.setPointerCapture(e.pointerId);
    if (this.tool === 'erase') {
      this.drag = { mode: 'erase' };
      this.eraseAt(cell);
      return;
    }
    const idx = this.noteAt(cell.step, cell.pitch);
    if (idx >= 0) {
      const n = this.notes[idx];
      this.drag = {
        mode: this.nearNoteEnd(e, n) ? 'resize' : 'move',
        note: n, x0: e.offsetX, y0: e.offsetY, step0: n.step, pitch0: n.pitch, cell0: cell, moved: false
      };
      return;
    }
    const pitch = this.snapPitch(cell.pitch);
    if (pitch > this.high || pitch < this.low) return;
    if (this.noteAt(cell.step, pitch) >= 0) return;
    const note = { step: cell.step, len: 1, pitch, vel: 0.8 };
    this.notes.push(note);
    this.changed = true;
    this.drag = { mode: 'draw', note };
    this.onAudition(pitch);
    this.draw();
  }

  eraseAt(cell) {
    const idx = this.noteAt(cell.step, cell.pitch);
    if (idx >= 0) {
      this.notes.splice(idx, 1);
      this.changed = true;
      this.draw();
    }
  }

  move(e) {
    const d = this.drag;
    if (!d) {
      const cell = this.cellAt(e);
      if (!cell) { this.c.style.cursor = 'default'; return; }
      if (this.tool === 'erase') { this.c.style.cursor = 'pointer'; return; }
      const idx = this.noteAt(cell.step, cell.pitch);
      this.c.style.cursor = idx < 0 ? 'crosshair' : this.nearNoteEnd(e, this.notes[idx]) ? 'ew-resize' : 'grab';
      return;
    }
    if (d.mode === 'erase') {
      const cell = this.cellAt(e);
      if (cell) this.eraseAt(cell);
      return;
    }
    const cell = this.cellAtClamped(e);
    const n = d.note;
    if (d.mode === 'draw' || d.mode === 'resize') {
      if (d.mode === 'resize' && (Math.abs(e.offsetX - d.x0) > 3 || Math.abs(e.offsetY - d.y0) > 3)) d.moved = true;
      const len = Math.max(1, Math.min(this.steps - n.step, cell.step - n.step + 1));
      if (len !== n.len) { n.len = len; this.changed = true; this.draw(); }
      return;
    }
    // move
    if (Math.abs(e.offsetX - d.x0) > 3 || Math.abs(e.offsetY - d.y0) > 3) d.moved = true;
    if (!d.moved) return;
    const step = Math.max(0, Math.min(this.steps - n.len, d.step0 + (cell.step - d.cell0.step)));
    let pitch = Math.max(this.low, Math.min(this.high, d.pitch0 + (cell.pitch - d.cell0.pitch)));
    pitch = Math.max(this.low, Math.min(this.high, this.snapPitch(pitch)));
    if (step !== n.step || pitch !== n.pitch) {
      const pitchChanged = pitch !== n.pitch;
      n.step = step;
      n.pitch = pitch;
      this.changed = true;
      if (pitchChanged) this.onAudition(pitch);
      this.draw();
    }
  }

  laneAt(e) {
    const dpr = window.devicePixelRatio || 1;
    const { lw, cw } = this.geom();
    const scale = this.c.width / Math.max(1, this.v.width);
    const x = e.offsetX * dpr * scale;
    const step = Math.floor((x - lw) / cw);
    const H = this.v.height;
    const raw = Math.min(1, Math.max(0, 1 - (e.offsetY * dpr - 2 * dpr) / (H - 6 * dpr)));
    let hit = false;
    for (const n of this.notes) {
      if (n.step !== step) continue;
      if (this.lane === 'prob') {
        const p = Math.round(raw * 20) / 20; // 5% steps
        if (p >= 1) delete n.prob; else n.prob = Math.max(0.05, p);
      } else n.vel = Math.max(0.05, raw);
      hit = true;
    }
    if (hit) { this.changed = true; this.draw(); }
  }

  up() {
    const d = this.drag;
    if (d && (d.mode === 'move' || d.mode === 'resize') && !d.moved) {
      const i = this.notes.indexOf(d.note);
      if (i >= 0) { this.notes.splice(i, 1); this.changed = true; this.draw(); }
    }
    this.drag = null;
    if (this.changed) {
      this.changed = false;
      this.notes.sort((a, b) => a.step - b.step || a.pitch - b.pitch);
      this.onChange(this.notes);
    }
  }
}

function roundRect(g, x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2);
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}
