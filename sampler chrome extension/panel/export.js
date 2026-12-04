// File writers (WAV with loop/tempo/marker metadata, FLAC, store-only ZIP, Standard MIDI)
// and download helpers.

function writeStr(view, off, s) {
  for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i) & 0xff);
}

function asciiBytes(s) {
  // RIFF INFO strings are plain bytes; keep printable ASCII only.
  const clean = String(s).replace(/[^\x20-\x7e]/g, '?');
  const out = new Uint8Array(clean.length + 1);
  for (let i = 0; i < clean.length; i++) out[i] = clean.charCodeAt(i);
  return out;
}

/**
 * Encodes PCM to WAV. Options:
 *  bitDepth 16 | 24 | 32 (32 = float), loop (adds a 'smpl' loop over the whole file),
 *  bpm + beats (adds an 'acid' chunk so DAWs pick up the tempo), rootNote, title, comment,
 *  markers: [{ pos (sample frame), label }] (adds 'cue ' points + 'labl' names, e.g. slice starts).
 */
export function encodeWav(pcm, opts = {}) {
  const bitDepth = opts.bitDepth === 16 || opts.bitDepth === 32 ? opts.bitDepth : 24;
  const nch = pcm.ch.length;
  const len = pcm.ch[0].length;
  const sr = Math.round(pcm.sr);
  const bps = bitDepth / 8;
  const isFloat = bitDepth === 32;
  const dataBytes = len * nch * bps;

  const chunks = [];
  // fmt
  {
    const b = new ArrayBuffer(8 + 16);
    const v = new DataView(b);
    writeStr(v, 0, 'fmt ');
    v.setUint32(4, 16, true);
    v.setUint16(8, isFloat ? 3 : 1, true);
    v.setUint16(10, nch, true);
    v.setUint32(12, sr, true);
    v.setUint32(16, sr * nch * bps, true);
    v.setUint16(20, nch * bps, true);
    v.setUint16(22, bitDepth, true);
    chunks.push(new Uint8Array(b));
  }
  if (isFloat) {
    const b = new ArrayBuffer(12);
    const v = new DataView(b);
    writeStr(v, 0, 'fact');
    v.setUint32(4, 4, true);
    v.setUint32(8, len, true);
    chunks.push(new Uint8Array(b));
  }
  // data
  {
    const b = new ArrayBuffer(8 + dataBytes + (dataBytes & 1));
    const v = new DataView(b);
    writeStr(v, 0, 'data');
    v.setUint32(4, dataBytes, true);
    let o = 8;
    const ch = pcm.ch;
    if (isFloat) {
      for (let i = 0; i < len; i++) for (let c = 0; c < nch; c++) { v.setFloat32(o, ch[c][i], true); o += 4; }
    } else if (bitDepth === 24) {
      for (let i = 0; i < len; i++) {
        for (let c = 0; c < nch; c++) {
          let s = Math.round(Math.max(-1, Math.min(1, ch[c][i])) * 8388607);
          if (s < 0) s += 0x1000000;
          v.setUint8(o, s & 0xff); v.setUint8(o + 1, (s >> 8) & 0xff); v.setUint8(o + 2, (s >> 16) & 0xff);
          o += 3;
        }
      }
    } else {
      for (let i = 0; i < len; i++) {
        for (let c = 0; c < nch; c++) {
          const dither = (Math.random() - Math.random()) / 32768; // TPDF
          const s = Math.round(Math.max(-1, Math.min(1, ch[c][i] + dither)) * 32767);
          v.setInt16(o, Math.max(-32768, Math.min(32767, s)), true);
          o += 2;
        }
      }
    }
    chunks.push(new Uint8Array(b));
  }
  // smpl (loop points for samplers)
  if (opts.loop) {
    const b = new ArrayBuffer(8 + 36 + 24);
    const v = new DataView(b);
    writeStr(v, 0, 'smpl');
    v.setUint32(4, 60, true);
    v.setUint32(8, 0, true);
    v.setUint32(12, 0, true);
    v.setUint32(16, Math.round(1e9 / sr), true);
    v.setUint32(20, Math.max(0, Math.min(127, opts.rootNote ?? 60)), true);
    v.setUint32(24, 0, true);
    v.setUint32(28, 0, true);
    v.setUint32(32, 0, true);
    v.setUint32(36, 1, true);
    v.setUint32(40, 0, true);
    v.setUint32(44, 0, true);       // cue id
    v.setUint32(48, 0, true);       // forward loop
    v.setUint32(52, 0, true);       // start
    v.setUint32(56, Math.max(0, len - 1), true); // end (inclusive)
    v.setUint32(60, 0, true);
    v.setUint32(64, 0, true);       // infinite
    chunks.push(new Uint8Array(b));
  }
  // acid (tempo / beats, read by Ableton, FL Studio, Acid, etc.)
  if (opts.bpm && opts.beats) {
    const b = new ArrayBuffer(8 + 24);
    const v = new DataView(b);
    writeStr(v, 0, 'acid');
    v.setUint32(4, 24, true);
    v.setUint32(8, 0x02 | 0x04, true); // root note set, stretch on
    v.setUint16(12, Math.max(0, Math.min(127, opts.rootNote ?? 60)), true);
    v.setUint16(14, 0x8000, true);
    v.setFloat32(16, 0, true);
    v.setUint32(20, Math.max(1, Math.round(opts.beats)), true);
    v.setUint16(24, 4, true);
    v.setUint16(26, 4, true);
    v.setFloat32(28, opts.bpm, true);
    chunks.push(new Uint8Array(b));
  }
  // cue points + labels (slice markers)
  const marks = (opts.markers || []).filter((m) => m.pos >= 0 && m.pos < len);
  if (marks.length) {
    const b = new ArrayBuffer(8 + 4 + 24 * marks.length);
    const v = new DataView(b);
    writeStr(v, 0, 'cue ');
    v.setUint32(4, 4 + 24 * marks.length, true);
    v.setUint32(8, marks.length, true);
    marks.forEach((m, i) => {
      const o = 12 + 24 * i;
      v.setUint32(o, i + 1, true);                // cue id
      v.setUint32(o + 4, Math.round(m.pos), true); // play-order position
      writeStr(v, o + 8, 'data');
      v.setUint32(o + 12, 0, true);
      v.setUint32(o + 16, 0, true);
      v.setUint32(o + 20, Math.round(m.pos), true); // sample offset
    });
    chunks.push(new Uint8Array(b));
    const labels = marks.map((m, i) => [i + 1, asciiBytes(m.label || `Slice ${i + 1}`)]);
    let size = 4;
    for (const [, t] of labels) size += 8 + 4 + t.length + ((4 + t.length) & 1);
    const lb = new Uint8Array(8 + size);
    const lv = new DataView(lb.buffer);
    writeStr(lv, 0, 'LIST');
    lv.setUint32(4, size, true);
    writeStr(lv, 8, 'adtl');
    let o = 12;
    for (const [id, t] of labels) {
      writeStr(lv, o, 'labl');
      lv.setUint32(o + 4, 4 + t.length, true);
      lv.setUint32(o + 8, id, true);
      lb.set(t, o + 12);
      o += 8 + 4 + t.length + ((4 + t.length) & 1);
    }
    chunks.push(lb);
  }
  // LIST/INFO with provenance
  const info = [];
  if (opts.title) info.push(['INAM', asciiBytes(opts.title.slice(0, 250))]);
  if (opts.comment) info.push(['ICMT', asciiBytes(opts.comment.slice(0, 1000))]);
  info.push(['ISFT', asciiBytes('Loopcatcher')]);
  {
    let size = 4;
    for (const [, bytes] of info) size += 8 + bytes.length + (bytes.length & 1);
    const b = new Uint8Array(8 + size);
    const v = new DataView(b.buffer);
    writeStr(v, 0, 'LIST');
    v.setUint32(4, size, true);
    writeStr(v, 8, 'INFO');
    let o = 12;
    for (const [id, bytes] of info) {
      writeStr(v, o, id);
      v.setUint32(o + 4, bytes.length, true);
      b.set(bytes, o + 8);
      o += 8 + bytes.length + (bytes.length & 1);
    }
    chunks.push(b);
  }

  let total = 4;
  for (const c of chunks) total += c.length;
  const head = new Uint8Array(8);
  const hv = new DataView(head.buffer);
  writeStr(hv, 0, 'RIFF');
  hv.setUint32(4, total, true);
  const wave = new Uint8Array([0x57, 0x41, 0x56, 0x45]); // WAVE
  return new Blob([head, wave, ...chunks], { type: 'audio/wav' });
}

// ---------------------------------------------------------------- integer samples
/** Float PCM → integer samples per channel. 16-bit gets TPDF dither (rng is swappable for tests). */
export function quantize(pcm, bitDepth, rng = Math.random) {
  const max = bitDepth === 16 ? 32767 : 8388607;
  return pcm.ch.map((c) => {
    const out = new Int32Array(c.length);
    for (let i = 0; i < c.length; i++) {
      const d = bitDepth === 16 ? (rng() - rng()) / 32768 : 0;
      out[i] = Math.max(-max - 1, Math.min(max, Math.round(Math.max(-1, Math.min(1, c[i] + d)) * max)));
    }
    return out;
  });
}

// ---------------------------------------------------------------- FLAC
class BitWriter {
  constructor(size = 1 << 16) { this.buf = new Uint8Array(size); this.pos = 0; this.acc = 0; this.n = 0; }
  grow(need) {
    if (this.pos + need <= this.buf.length) return;
    let s = this.buf.length * 2;
    while (s < this.pos + need) s *= 2;
    const b = new Uint8Array(s);
    b.set(this.buf.subarray(0, this.pos));
    this.buf = b;
  }
  /** Writes the low `bits` bits of v (bits ≤ 32; v may be negative = two's complement). */
  put(v, bits) {
    if (bits > 24) { this.put(Math.floor(v / 0x1000000) & ((1 << (bits - 24)) - 1), bits - 24); v &= 0xffffff; bits = 24; }
    this.grow(8);
    this.acc = (this.acc * (1 << bits)) + (v & ((1 << bits) - 1));
    this.n += bits;
    while (this.n >= 8) {
      this.n -= 8;
      this.buf[this.pos++] = Math.floor(this.acc / (1 << this.n)) & 0xff;
      this.acc &= (1 << this.n) - 1;
    }
  }
  zeros(k) { while (k > 24) { this.put(0, 24); k -= 24; } if (k > 0) this.put(0, k); }
  align() { if (this.n) this.put(0, 8 - this.n); }
  bytes() { return this.buf.subarray(0, this.pos); }
}

const CRC8 = new Uint8Array(256);
const CRC16 = new Uint16Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = c & 0x80 ? ((c << 1) ^ 0x07) & 0xff : (c << 1) & 0xff;
  CRC8[i] = c;
  let d = i << 8;
  for (let k = 0; k < 8; k++) d = d & 0x8000 ? ((d << 1) ^ 0x8005) & 0xffff : (d << 1) & 0xffff;
  CRC16[i] = d;
}
const crc8 = (b, a, e) => { let c = 0; for (let i = a; i < e; i++) c = CRC8[c ^ b[i]]; return c; };
const crc16 = (b, a, e) => { let c = 0; for (let i = a; i < e; i++) c = ((c << 8) & 0xffff) ^ CRC16[(c >> 8) ^ b[i]]; return c; };

function fixedResidual(x, order, out) {
  const n = x.length;
  for (let i = order; i < n; i++) {
    let p = 0;
    switch (order) {
      case 1: p = x[i - 1]; break;
      case 2: p = 2 * x[i - 1] - x[i - 2]; break;
      case 3: p = 3 * x[i - 1] - 3 * x[i - 2] + x[i - 3]; break;
      case 4: p = 4 * x[i - 1] - 6 * x[i - 2] + 4 * x[i - 3] - x[i - 4]; break;
      default: p = 0;
    }
    out[i - order] = x[i] - p;
  }
  return n - order;
}

/** Best Rice parameter and its cost in bits for residuals r[a..b). */
function riceCost(r, a, b, maxK) {
  let sum = 0;
  for (let i = a; i < b; i++) { const v = r[i]; sum += v >= 0 ? 2 * v : -2 * v - 1; }
  const n = b - a;
  if (!n) return { k: 0, bits: 0 };
  let k = sum > n ? Math.min(maxK, Math.max(0, Math.floor(Math.log2(sum / n)))) : 0;
  const cost = (kk) => {
    let bits = n * (kk + 1);
    for (let i = a; i < b; i++) { const v = r[i]; const u = v >= 0 ? 2 * v : -2 * v - 1; bits += Math.floor(u / (1 << kk)); }
    return bits;
  };
  let best = cost(k);
  for (const kk of [k - 1, k + 1]) {
    if (kk < 0 || kk > maxK) continue;
    const c = cost(kk);
    if (c < best) { best = c; k = kk; }
  }
  return { k, bits: best };
}

/** Plans the residual coding (partition order + Rice params) for a block of `size` samples. */
function planResidual(r, len, size, order, maxK) {
  let best = null;
  for (let po = 0; po <= 6; po++) {
    if (size % (1 << po)) break;
    const part = size >> po;
    if (part <= order) break;
    const ks = [];
    let bits = 6;
    let a = 0;
    for (let p = 0; p < 1 << po; p++) {
      const e = p === 0 ? part - order : a + part;
      const rc = riceCost(r, a, Math.min(e, len), maxK);
      ks.push(rc.k);
      bits += (maxK > 14 ? 5 : 4) + rc.bits;
      a = e;
    }
    if (!best || bits < best.bits) best = { po, ks, bits };
  }
  return best;
}

function planSubframe(x, bps, scratch) {
  const n = x.length;
  let constant = true;
  for (let i = 1; i < n; i++) if (x[i] !== x[0]) { constant = false; break; }
  if (constant) return { type: 'const', bits: 8 + bps };
  let best = { type: 'verbatim', bits: 8 + n * bps };
  const maxK = bps > 16 ? 30 : 14;
  for (let order = 0; order <= Math.min(4, n - 1); order++) {
    const r = scratch[order];
    const len = fixedResidual(x, order, r);
    const plan = planResidual(r, len, n, order, maxK);
    if (!plan) continue;
    const bits = 8 + order * bps + plan.bits;
    if (bits < best.bits) best = { type: 'fixed', order, plan, r, len, bits, maxK };
  }
  return best;
}

function writeSubframe(w, x, bps, sf) {
  if (sf.type === 'const') { w.put(0, 8); w.put(x[0], bps); return; }
  if (sf.type === 'verbatim') { w.put(0b00000010, 8); for (let i = 0; i < x.length; i++) w.put(x[i], bps); return; }
  w.put((0b001000 | sf.order) << 1, 8);
  for (let i = 0; i < sf.order; i++) w.put(x[i], bps);
  const wide = sf.maxK > 14;
  w.put(wide ? 1 : 0, 2);
  w.put(sf.plan.po, 4);
  const part = x.length >> sf.plan.po;
  let a = 0;
  for (let p = 0; p < sf.plan.ks.length; p++) {
    const k = sf.plan.ks[p];
    const e = p === 0 ? part - sf.order : a + part;
    w.put(k, wide ? 5 : 4);
    const div = 1 << k;
    for (let i = a; i < e; i++) {
      const v = sf.r[i];
      const u = v >= 0 ? 2 * v : -2 * v - 1;
      const q = Math.floor(u / div);
      w.zeros(q);
      w.put(1, 1);
      if (k) w.put(u & (div - 1), k);
    }
    a = e;
  }
}

function utf8Num(n) {
  if (n < 0x80) return [n];
  if (n < 0x800) return [0xc0 | (n >> 6), 0x80 | (n & 0x3f)];
  if (n < 0x10000) return [0xe0 | (n >> 12), 0x80 | ((n >> 6) & 0x3f), 0x80 | (n & 0x3f)];
  if (n < 0x200000) return [0xf0 | (n >> 18), 0x80 | ((n >> 12) & 0x3f), 0x80 | ((n >> 6) & 0x3f), 0x80 | (n & 0x3f)];
  return [0xf8 | (n >> 24), 0x80 | ((n >> 18) & 0x3f), 0x80 | ((n >> 12) & 0x3f), 0x80 | ((n >> 6) & 0x3f), 0x80 | (n & 0x3f)];
}

/**
 * Lossless FLAC (fixed predictors, Rice-coded residuals, stereo decorrelation).
 * opts: bitDepth 16 | 24, title, comment, bpm, tags (extra "KEY=value" strings), ints (pre-quantized
 * samples, for tests). Typically 45–65 % of the WAV size for music.
 */
export function encodeFlac(pcm, opts = {}) {
  const bps = opts.bitDepth === 16 ? 16 : 24;
  const sr = Math.round(pcm.sr);
  const ch = opts.ints || quantize(pcm, bps);
  const nch = ch.length;
  const total = ch[0].length;
  const BS = 4096;
  const w = new BitWriter(Math.ceil(Math.max(1 << 16, total * nch * (bps / 8) * 0.8)));
  // marker + STREAMINFO
  w.put(0x664c6143, 32); // fLaC
  w.put(0, 1); w.put(0, 7); w.put(34, 24);
  w.put(BS, 16); w.put(BS, 16);
  w.put(0, 24); w.put(0, 24);
  w.put(sr, 20); w.put(nch - 1, 3); w.put(bps - 1, 5);
  w.put(Math.floor(total / 0x100000000), 4); w.put(total >>> 0, 32);
  for (let i = 0; i < 4; i++) w.put(0, 32); // MD5 unknown (allowed by the spec)
  // VORBIS_COMMENT (little-endian lengths, UTF-8)
  const enc = new TextEncoder();
  const vendor = enc.encode('Loopcatcher');
  const tags = [];
  if (opts.title) tags.push('TITLE=' + opts.title);
  if (opts.comment) tags.push('COMMENT=' + opts.comment);
  if (opts.bpm) tags.push('BPM=' + Math.round(opts.bpm * 100) / 100);
  for (const t of opts.tags || []) tags.push(t);
  const tagBytes = tags.map((t) => enc.encode(t));
  const vcLen = 4 + vendor.length + 4 + tagBytes.reduce((a, b) => a + 4 + b.length, 0);
  w.put(1, 1); w.put(4, 7); w.put(vcLen, 24);
  const le32 = (v) => { w.put(v & 0xff, 8); w.put((v >>> 8) & 0xff, 8); w.put((v >>> 16) & 0xff, 8); w.put((v >>> 24) & 0xff, 8); };
  le32(vendor.length); for (const b of vendor) w.put(b, 8);
  le32(tagBytes.length);
  for (const t of tagBytes) { le32(t.length); for (const b of t) w.put(b, 8); }

  const scratch = [0, 1, 2, 3, 4].map(() => new Int32Array(BS));
  const scratch2 = [0, 1, 2, 3, 4].map(() => new Int32Array(BS));
  const mid = new Int32Array(BS);
  const side = new Int32Array(BS);
  const rate = { 44100: 0b1001, 48000: 0b1010, 96000: 0b1011, 88200: 0b0100, 32000: 0b1000, 22050: 0b0111 }[sr] ?? 0;
  for (let f = 0, start = 0; start < total; f++, start += BS) {
    const n = Math.min(BS, total - start);
    const xs = ch.map((c) => c.subarray(start, start + n));
    let assign = nch - 1;
    let subs;
    if (nch === 2) {
      const L = xs[0], R = xs[1];
      const m = mid.subarray(0, n), s = side.subarray(0, n);
      for (let i = 0; i < n; i++) { s[i] = L[i] - R[i]; m[i] = (L[i] + R[i]) >> 1; }
      const pL = planSubframe(L, bps, scratch);
      const pR = planSubframe(R, bps, scratch2);
      // keep residual buffers apart: copy the winning plans' residuals out before re-planning
      const keep = (p) => (p.r ? { ...p, r: p.r.slice(0, p.len) } : p);
      const kL = keep(pL), kR = keep(pR);
      const pS = keep(planSubframe(s, bps + 1, scratch));
      const pM = keep(planSubframe(m, bps, scratch2));
      const opts4 = [
        { a: 0b0001, bits: kL.bits + kR.bits, subs: [[L, bps, kL], [R, bps, kR]] },
        { a: 0b1000, bits: kL.bits + pS.bits, subs: [[L, bps, kL], [s, bps + 1, pS]] },
        { a: 0b1001, bits: pS.bits + kR.bits, subs: [[s, bps + 1, pS], [R, bps, kR]] },
        { a: 0b1010, bits: pM.bits + pS.bits, subs: [[m, bps, pM], [s, bps + 1, pS]] }
      ];
      const best = opts4.reduce((x, y) => (y.bits < x.bits ? y : x));
      assign = best.a;
      subs = best.subs;
    } else {
      subs = xs.map((x) => { const p = planSubframe(x, bps, scratch); return [x, bps, p.r ? { ...p, r: p.r.slice(0, p.len) } : p]; });
    }
    const h0 = w.pos;
    w.put(0b11111111111110, 14); w.put(0, 1); w.put(0, 1);
    const bsCode = n === BS ? 0b1100 : 0b0111;
    w.put(bsCode, 4); w.put(rate, 4); w.put(assign, 4); w.put(bps === 16 ? 0b100 : 0b110, 3); w.put(0, 1);
    for (const b of utf8Num(f)) w.put(b, 8);
    if (bsCode === 0b0111) w.put(n - 1, 16);
    w.put(crc8(w.buf, h0, w.pos), 8);
    for (const [x, b, sf] of subs) writeSubframe(w, x, b, sf);
    w.align();
    w.put(crc16(w.buf, h0, w.pos), 16);
  }
  return new Blob([w.bytes().slice()], { type: 'audio/flac' });
}

// ---------------------------------------------------------------- ZIP (store only)
const CRC32 = new Int32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC32[i] = c;
}
export function crc32(bytes) {
  let c = -1;
  for (let i = 0; i < bytes.length; i++) c = CRC32[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

/**
 * Bundles files into one .zip (no compression — audio doesn't shrink much and this stays fast).
 * files: [{ name ('folder/file.wav'), blob }]. Returns a Blob.
 */
export async function makeZip(files, date = new Date()) {
  const enc = new TextEncoder();
  const dosTime = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
  const dosDate = (Math.max(0, date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  const parts = [];
  const central = [];
  let offset = 0;
  for (const f of files) {
    const data = new Uint8Array(await f.blob.arrayBuffer());
    const name = enc.encode(f.name);
    const crc = crc32(data);
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true);
    h.setUint16(4, 20, true);
    h.setUint16(6, 0x0800, true); // UTF-8 names
    h.setUint16(8, 0, true);
    h.setUint16(10, dosTime, true);
    h.setUint16(12, dosDate, true);
    h.setUint32(14, crc, true);
    h.setUint32(18, data.length, true);
    h.setUint32(22, data.length, true);
    h.setUint16(26, name.length, true);
    h.setUint16(28, 0, true);
    parts.push(new Uint8Array(h.buffer), name, data);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true);
    c.setUint16(4, 20, true);
    c.setUint16(6, 20, true);
    c.setUint16(8, 0x0800, true);
    c.setUint16(10, 0, true);
    c.setUint16(12, dosTime, true);
    c.setUint16(14, dosDate, true);
    c.setUint32(16, crc, true);
    c.setUint32(20, data.length, true);
    c.setUint32(24, data.length, true);
    c.setUint16(28, name.length, true);
    c.setUint32(42, offset, true);
    central.push(new Uint8Array(c.buffer), name);
    offset += 30 + name.length + data.length;
  }
  const cdSize = central.reduce((a, b) => a + b.length, 0);
  const e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true);
  e.setUint16(8, files.length, true);
  e.setUint16(10, files.length, true);
  e.setUint32(12, cdSize, true);
  e.setUint32(16, offset, true);
  return new Blob([...parts, ...central, new Uint8Array(e.buffer)], { type: 'application/zip' });
}

// ---------------------------------------------------------------- MIDI
function vlq(n) {
  const bytes = [n & 0x7f];
  n >>>= 7;
  while (n > 0) { bytes.unshift((n & 0x7f) | 0x80); n >>>= 7; }
  return bytes;
}

const SHARPS_MAJOR = { 0: 0, 7: 1, 2: 2, 9: 3, 4: 4, 11: 5, 6: 6, 1: -5, 8: -4, 3: -3, 10: -2, 5: -1 };

/** Standard MIDI File (format 0, 480 PPQ). notes use 16th-note steps. */
export function encodeMidi({ notes, bpm, bars, tonic = 9, mode = 'minor', name = 'Loopcatcher', transpose = 0 }) {
  const PPQ = 480;
  const T16 = PPQ / 4;
  const ev = [];
  const nameBytes = Array.from(asciiBytes(name)).slice(0, -1);
  ev.push({ t: 0, o: 0, d: [0xff, 0x03, ...vlq(nameBytes.length), ...nameBytes] });
  const mpq = Math.round(60000000 / (bpm || 120));
  ev.push({ t: 0, o: 0, d: [0xff, 0x51, 0x03, (mpq >> 16) & 0xff, (mpq >> 8) & 0xff, mpq & 0xff] });
  ev.push({ t: 0, o: 0, d: [0xff, 0x58, 0x04, 0x04, 0x02, 0x18, 0x08] });
  const relMajor = mode === 'minor' ? (tonic + 3) % 12 : tonic;
  const sf = SHARPS_MAJOR[relMajor] ?? 0;
  ev.push({ t: 0, o: 0, d: [0xff, 0x59, 0x02, sf & 0xff, mode === 'minor' ? 1 : 0] });
  for (const n of notes) {
    const p = Math.max(0, Math.min(127, Math.round(n.pitch + transpose)));
    const v = Math.max(1, Math.min(127, Math.round((n.vel ?? 0.8) * 127)));
    const on = Math.round(n.step * T16);
    const off = Math.round((n.step + Math.max(0.25, n.len)) * T16) - 1;
    ev.push({ t: on, o: 2, d: [0x90, p, v] });
    ev.push({ t: Math.max(on + 1, off), o: 1, d: [0x80, p, 0x40] });
  }
  const endT = Math.max(...ev.map((e) => e.t), Math.round((bars || 1) * 16 * T16));
  ev.push({ t: endT, o: 3, d: [0xff, 0x2f, 0x00] });
  ev.sort((a, b) => a.t - b.t || a.o - b.o);
  const track = [];
  let last = 0;
  for (const e of ev) {
    track.push(...vlq(e.t - last), ...e.d);
    last = e.t;
  }
  const head = [0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, (PPQ >> 8) & 0xff, PPQ & 0xff];
  const tl = track.length;
  const trkHead = [0x4d, 0x54, 0x72, 0x6b, (tl >>> 24) & 0xff, (tl >>> 16) & 0xff, (tl >>> 8) & 0xff, tl & 0xff];
  return new Blob([new Uint8Array(head), new Uint8Array(trkHead), new Uint8Array(track)], { type: 'audio/midi' });
}

// ---------------------------------------------------------------- names + downloads
export function safeName(s, max = 80) {
  let out = String(s || '')
    .normalize('NFC')
    .replace(/[\\/:*?"<>|~\u0000-\u001f\u007f]+/g, ' ')
    .replace(/[^\p{L}\p{M}\p{N}\s\-_.#()&+,'!]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s]+|[.\s]+$/g, '');
  if (out.length > max) out = out.slice(0, max).trim();
  return out || 'Loopcatcher';
}

export function safeFolder(s) {
  const f = safeName(s, 40).replace(/[.]/g, '').trim() || 'Loopcatcher';
  // Windows device names can't be folders (Chrome refuses them on every system)
  return /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(f) ? f + '_' : f;
}

/** Saves a blob through chrome.downloads (falls back to an <a download> link). */
export async function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  try {
    if (typeof chrome !== 'undefined' && chrome.downloads && chrome.downloads.download) {
      const id = await chrome.downloads.download({ url, filename, conflictAction: 'uniquify', saveAs: false });
      setTimeout(() => URL.revokeObjectURL(url), 5 * 60 * 1000);
      return id;
    }
  } catch (e) {
    console.warn('chrome.downloads failed, using link download', e);
  }
  const a = document.createElement('a');
  a.href = url;
  a.download = filename.split('/').pop();
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60 * 1000);
  return null;
}
