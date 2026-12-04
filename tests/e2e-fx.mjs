import { launch, evalIn, prepExt } from './cdp.mjs';
import { rmSync, mkdirSync, readdirSync, statSync } from 'node:fs';
const [SP, EXT] = process.argv.slice(2);
const OUT = `${SP}/e2e/out-fx`;
rmSync(OUT, { recursive: true, force: true }); mkdirSync(OUT, { recursive: true });
rmSync(`${SP}/e2e/profile-fx`, { recursive: true, force: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0, passes = 0;
const check = (n, c, i = '') => { console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${i !== '' ? '  — ' + (typeof i === 'string' ? i : JSON.stringify(i)) : ''}`); if (c) passes++; else fails++; };
const cdp = await launch({ chromePath: (process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'), userDataDir: `${SP}/e2e/profile-fx`, downloadDir: OUT });
const errs = [];
cdp.on((m) => { if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
try {
  const { id: extId } = await cdp.send('Extensions.loadUnpacked', { path: prepExt(EXT, `${SP}/e2e/ext-fx`) });
  const { targetId } = await cdp.send('Target.createTarget', { url: `chrome-extension://${extId}/panel/panel.html` });
  const { sessionId: s } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  for (const d of ['Runtime', 'Page', 'DOM']) await cdp.send(`${d}.enable`, {}, s);
  await sleep(1200);
  const ev = (e, o) => evalIn(cdp, s, e, o);
  const doc = await cdp.send('DOM.getDocument', {}, s);
  const q = await cdp.send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: '#fileInput' }, s);
  await cdp.send('DOM.setFileInputFiles', { nodeId: q.nodeId, files: [`${SP}/e2e/site/track.wav`] }, s);
  for (let i = 0; i < 40 && !(await ev(`!!(window.__lc && window.__lc.S.loop)`)); i++) await sleep(250);
  const r = await ev(`(async () => {
    const lc = window.__lc, e = lc.engine;
    e.stop();
    const fx = JSON.parse(JSON.stringify(e.fx));
    fx.enabled = true;
    fx.sat.on = false; fx.filter.on = false;
    fx.reverb = { on: true, wet: 0.6, size: 5 };
    fx.delay = { on: true, wet: 0.4, fb: 0.8, div: '1/4' };
    e.setFx(fx);
    const L = lc.S.loop, sr = L.pcm.sr, cycle = L.pcm.ch[0].length;
    const tail = lc.tailSeconds(), warm = lc.warmFor(cycle / sr);
    const a = await lc.renderLoopFx(false);
    // reference: same loop after a very long settle (16 cycles ≈ 62 s)
    const ref = await e.renderOffline({ sampleRate: sr, frames: cycle, warmFrames: cycle * 16, loop: true, fx: true });
    // what the old build did: 2 warm-up cycles
    const old = await e.renderOffline({ sampleRate: sr, frames: cycle, warmFrames: cycle * 2, loop: true, fx: true });
    const errDb = (x, y) => { let n = 0, d = 0; for (let c = 0; c < 2; c++) for (let i = 0; i < y.ch[c].length; i++) { const v = y.ch[c][i]; d += v * v; n += (x.ch[c][i] - v) ** 2; } return 10 * Math.log10(n / d); };
    const c0 = a.pcm.ch[0];
    let avg = 0; for (let i = 1; i < c0.length; i++) avg += Math.abs(c0[i] - c0[i - 1]); avg /= c0.length - 1;
    const t = await lc.renderLoopTail(false);
    const tc = t.pcm.ch[0];
    const rms = (arr, a0, a1) => { let x = 0; for (let i = a0; i < a1; i++) x += arr[i] * arr[i]; return Math.sqrt(x / Math.max(1, a1 - a0)); };
    const db = (v) => 20 * Math.log10(v + 1e-12);
    const loopEnd = cycle;
    return {
      tail: +tail.toFixed(2), warm, newErr: +errDb(a.pcm, ref).toFixed(1), oldErr: +errDb(old, ref).toFixed(1),
      seam: Math.abs(c0[0] - c0[c0.length - 1]), avg,
      tailLen: tc.length, expectLen: Math.round(t.beats * 60 / lc.engine.bpm() * sr), tailBars: t.tailBars, beats: t.beats,
      loopDb: +db(rms(tc, 0, loopEnd)).toFixed(1),
      firstTailBarDb: +db(rms(tc, loopEnd, loopEnd + Math.round(sr * 240 / lc.engine.bpm()))).toFixed(1),
      lastTailDb: +db(rms(tc, tc.length - Math.round(0.2 * sr), tc.length)).toFixed(1),
      lastSample: Math.abs(tc[tc.length - 1])
    };
  })()`, { timeout: 120000 });
  console.log(JSON.stringify(r));
  check('tail length estimate (5 s reverb, 80% echo)', r.tail > 10 && r.tail < 25, `${r.tail} s → ${r.warm} warm-up cycles`);
  check('seamless FX loop now matches a fully settled render', r.newErr < -40, `${r.newErr} dB error (old build: ${r.oldErr} dB)`);
  check('seamless FX loop still wraps cleanly', r.seam < r.avg * 4, `${r.seam.toFixed(4)} vs ${r.avg.toFixed(4)}`);
  check('FX + tail: whole bars after the loop', r.tailLen === r.expectLen && r.tailBars >= 1 && r.beats === 8 + r.tailBars * 4, `${r.tailBars} tail bars, ${r.beats} beats`);
  check('FX + tail: reverb/echo ring out after the loop', r.firstTailBarDb > r.loopDb - 25, `loop ${r.loopDb} dB, first tail bar ${r.firstTailBarDb} dB`);
  check('FX + tail: decays to silence, no cut at the end', r.lastTailDb < r.loopDb - 45 && r.lastSample < 1e-3, `last 200 ms ${r.lastTailDb} dB`);

  const ex = await ev(`(async () => { await window.__lc.exportKind('looptail'); await window.__lc.exportKind('everything'); return document.getElementById('toast').textContent; })()`, { timeout: 240000 });
  await sleep(2500);
  const files = [];
  const walk = (d) => { for (const f of readdirSync(d)) { const p = `${d}/${f}`; if (statSync(p).isDirectory()) walk(p); else files.push(p.slice(OUT.length + 1)); } };
  walk(OUT);
  console.log(files.map((f) => '    ' + f).join('\n'));
  check('exports include FX + tail files', files.some((f) => f.endsWith('Loop (FX + tail).wav') && !f.includes('/track 124bpm F#m 2bar/')) && files.some((f) => f.includes('/track 124bpm F#m 2bar/') && f.endsWith('Loop (FX + tail).wav')) && files.some((f) => f.endsWith('Loop (FX).wav')), ex);
  const noTail = await ev(`(async () => { const e = window.__lc.engine; const fx = JSON.parse(JSON.stringify(e.fx)); fx.reverb.on = false; fx.delay.on = false; e.setFx(fx); await window.__lc.exportKind('looptail'); return document.getElementById('toast').textContent; })()`);
  check('clear message when no reverb/echo is on', /Turn on Reverb or Delay/.test(noTail), noTail);
} catch (e) { console.log('ERROR', e.stack || e.message); fails++; }
finally {
  console.log('exceptions:', errs.length, errs.slice(0, 3));
  if (errs.length) fails++;
  cdp.close();
  console.log(`${passes} passed, ${fails} failed`);
  process.exit(fails ? 1 : 0);
}
