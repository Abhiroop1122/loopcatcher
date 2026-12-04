// Loads the extension's capture dropout filter (a classic content script) into Node.
import { readFileSync } from 'node:fs';
export function loadDropoutFilter(EXT) {
  const src = readFileSync(`${EXT}/content/dropouts.js`, 'utf8');
  return new Function(`${src}\nreturn createDropoutFilter;`)();
}
// Runs stereo audio through the filter in 4096-frame chunks, like the live capture.
export function filterCapture(create, sr, L, R) {
  const outL = [], outR = [];
  const f = create(sr, (l, r) => { outL.push(Float32Array.from(l)); outR.push(Float32Array.from(r)); });
  for (let i = 0; i < L.length; i += 4096) f.push(L.subarray(i, i + 4096), R.subarray(i, i + 4096));
  const join = (parts) => { const n = parts.reduce((a, p) => a + p.length, 0); const o = new Float32Array(n); let k = 0; for (const p of parts) { o.set(p, k); k += p.length; } return o; };
  return { l: join(outL), r: join(outR), stats: f.stats };
}
