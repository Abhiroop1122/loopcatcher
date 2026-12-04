// Renders the Loopcatcher icon (dark rounded square, yellow loop ring with a play notch) to PNG.
import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(w, h, rgba) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 4 + 1)] = 0; rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4); }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

// shape in unit coords (0..1); returns [r,g,b,a] for a sample point
function shade(x, y) {
  const r = 0.2; // corner radius
  const inRect = (() => {
    const dx = Math.max(r - x, 0, x - (1 - r));
    const dy = Math.max(r - y, 0, y - (1 - r));
    return dx * dx + dy * dy <= r * r;
  })();
  if (!inRect) return [0, 0, 0, 0];
  const cx = 0.5, cy = 0.5;
  const d = Math.hypot(x - cx, y - cy);
  const ang = Math.atan2(y - cy, x - cx); // -pi..pi
  // ring with a gap at the top-right (loop arrow)
  const ringR = 0.27, ringW = 0.085;
  const inRing = Math.abs(d - ringR) < ringW / 2 && !(ang > -1.25 && ang < -0.35);
  // arrow head at the end of the gap
  const ax = cx + ringR * Math.cos(-0.35), ay = cy + ringR * Math.sin(-0.35);
  const tx = -Math.sin(-0.35), ty = Math.cos(-0.35); // tangent (clockwise)
  const nx = Math.cos(-0.35), ny = Math.sin(-0.35);
  const px = x - ax, py = y - ay;
  const along = -(px * tx + py * ty);
  const across = px * nx + py * ny;
  const inHead = along > -0.02 && along < 0.13 && Math.abs(across) < (0.13 - along) * 0.75;
  // centre dot
  const inDot = d < 0.075;
  if (inRing || inHead) return [244, 207, 63, 255];
  if (inDot) return [242, 105, 60, 255];
  return [24, 24, 24, 255];
}

function render(size) {
  const ss = 4;
  const out = Buffer.alloc(size * size * 4);
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < ss; sy++) for (let sx = 0; sx < ss; sx++) {
        const c = shade((px + (sx + 0.5) / ss) / size, (py + (sy + 0.5) / ss) / size);
        r += c[0] * c[3]; g += c[1] * c[3]; b += c[2] * c[3]; a += c[3];
      }
      const i = (py * size + px) * 4;
      if (a > 0) { out[i] = Math.round(r / a); out[i + 1] = Math.round(g / a); out[i + 2] = Math.round(b / a); }
      out[i + 3] = Math.round(a / (ss * ss));
    }
  }
  return png(size, size, out);
}

const dir = process.argv[2];
for (const s of [16, 32, 48, 128]) writeFileSync(`${dir}/icon${s}.png`, render(s));
console.log('icons written');
