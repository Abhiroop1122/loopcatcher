// Chrome Web Store images: five 1280×800 screenshots and a 440×280 promo tile, made from the real panel.
//   node store-shots.mjs <work dir> <extension> [site=http://127.0.0.1:8765]   (needs the test site served)
// Output: ../store/screenshots/
import { launch, evalIn, prepExt } from './cdp.mjs';
import { writeFileSync, mkdirSync, rmSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const [SP, EXT, SITE = 'http://127.0.0.1:8765'] = process.argv.slice(2);
const OUT = fileURLToPath(new URL('../store/screenshots/', import.meta.url));
const TMP = `${SP}/store-shots`;
rmSync(TMP, { recursive: true, force: true });
mkdirSync(TMP, { recursive: true });
mkdirSync(OUT, { recursive: true });
rmSync(`${SP}/e2e/profile-store`, { recursive: true, force: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cdp = await launch({ chromePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', userDataDir: `${SP}/e2e/profile-store`, downloadDir: `${TMP}/dl` });
const errors = [];
cdp.on((m) => {
  if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
});
async function open(url) {
  const { targetId } = await cdp.send('Target.createTarget', { url });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  for (const d of ['Runtime', 'Page']) await cdp.send(`${d}.enable`, {}, sessionId);
  return sessionId;
}
const ev = (s, e) => evalIn(cdp, s, e, { timeout: 90000 });
const PW = 400;
const PH = 720;
async function panelShot(s, name, scrollTo = null) {
  if (scrollTo) await ev(s, `document.querySelector(${JSON.stringify(scrollTo)}).scrollIntoView({ block: 'start' })`);
  else await ev(s, `window.scrollTo(0, 0)`);
  await sleep(500);
  const y = await ev(s, `window.scrollY`);
  const r = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y, width: PW, height: PH, scale: 2 }, captureBeyondViewport: true }, s);
  writeFileSync(`${TMP}/${name}.png`, Buffer.from(r.data, 'base64'));
}

const SLIDES = [
  ['loop', 'Grab the last bars.', 'On the beat, seamless, with tempo and key.'],
  ['stems', 'Split it into stems.', 'Drums, bass, vocals and melody. Mute, solo, mix.'],
  ['pads', 'Play it on sixteen pads.', 'Pitch, decay, reverse, choke groups. Record what you play.'],
  ['seq', 'Build on top of it.', 'Melody, chords and a kit made from your slices.'],
  ['export', 'Straight into your DAW.', 'WAV or FLAC, stems, slices, MIDI, or one ZIP.']
];

function frame(img, title, sub) {
  return `<!doctype html><html><head><meta charset="utf-8"><style>
  html,body{margin:0;width:1280px;height:800px;background:#161616;overflow:hidden;font-family:Inter,-apple-system,system-ui,sans-serif;-webkit-font-smoothing:antialiased}
  .wrap{display:flex;align-items:center;height:100%;padding:0 96px 0 120px;gap:88px}
  .copy{flex:1;color:#e8e8e8}
  .brand{display:flex;align-items:center;gap:10px;color:#8a8a8a;font-size:15px;letter-spacing:.02em;margin-bottom:40px}
  .brand img{width:24px;height:24px;border-radius:6px}
  h1{font-size:48px;line-height:1.08;font-weight:600;letter-spacing:-.02em;margin:0 0 18px}
  p{font-size:20px;line-height:1.45;color:#9a9a9a;margin:0;max-width:440px}
  .bar{width:36px;height:3px;background:#f2a541;border-radius:2px;margin-bottom:26px}
  .shot{width:${PW}px;height:${PH}px;border-radius:12px;overflow:hidden;box-shadow:0 0 0 1px rgba(255,255,255,.07),0 30px 80px rgba(0,0,0,.55)}
  .shot img{width:${PW}px;height:${PH}px;display:block}
  </style></head><body><div class="wrap"><div class="copy">
  <div class="brand"><img src="icon.png" alt="">Loopcatcher</div>
  <div class="bar"></div><h1>${title}</h1><p>${sub}</p></div>
  <div class="shot"><img src="${img}.png" alt=""></div></div></body></html>`;
}

try {
  const { id: extId } = await cdp.send('Extensions.loadUnpacked', { path: prepExt(EXT, `${SP}/e2e/ext-store`) });
  const page = await open(`${SITE}/index.html`);
  await sleep(1200);
  await ev(page, `document.getElementById('v').play().then(() => 'ok').catch((e) => e.message)`);
  const P = await open(`chrome-extension://${extId}/panel/panel.html`);
  await sleep(800);
  const tab = await ev(P, `chrome.tabs.query({ url: '${SITE}/index.html' }).then((t) => t[0] && t[0].id)`);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: PW, height: PH, deviceScaleFactor: 2, mobile: false }, P);
  await cdp.send('Page.navigate', { url: `chrome-extension://${extId}/panel/panel.html?tab=${tab}` }, P);
  for (let i = 0; i < 80; i++) { const b = await ev(P, `(() => { const s = window.__lc && window.__lc.S.status; return s ? s.buffered : 0; })()`); if (b > 20) break; await sleep(400); }
  await ev(P, `window.__lc.doGrab('latest')`);
  await sleep(1200);
  await panelShot(P, 'loop');
  await ev(P, `(async () => { window.__lc.showTab('stems'); await window.__lc.separateStems(); })()`);
  await sleep(900);
  await panelShot(P, 'stems');
  await ev(P, `(() => { const lc = window.__lc; lc.showTab('pads'); lc.selectPad(4); lc.triggerPad(4); })()`);
  await sleep(700);
  await panelShot(P, 'pads');
  await ev(P, `(async () => { const lc = window.__lc; lc.showTab('seq'); document.querySelector('#seqModes [data-mode="drums"]').click(); await lc.generateSeq(true); })()`);
  await sleep(1200);
  await panelShot(P, 'seq');
  await ev(P, `(() => { window.__lc.engine.stop(); window.__lc.showTab('loop'); document.getElementById('btnExport').click(); })()`);
  await sleep(600);
  await panelShot(P, 'export');

  writeFileSync(`${TMP}/icon.png`, readFileSync(`${EXT}/icons/icon128.png`));
  const C = await open('about:blank');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }, C);
  let n = 0;
  for (const [img, title, sub] of SLIDES) {
    writeFileSync(`${TMP}/${img}.html`, frame(img, title, sub));
    await cdp.send('Page.navigate', { url: `file://${TMP}/${img}.html` }, C);
    await sleep(700);
    const r = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 1280, height: 800, scale: 1 } }, C);
    writeFileSync(`${OUT}/${++n}-${img}-1280x800.png`, Buffer.from(r.data, 'base64'));
  }
  // small promo tile
  writeFileSync(`${TMP}/promo.html`, `<!doctype html><html><head><meta charset="utf-8"><style>
    html,body{margin:0;width:440px;height:280px;background:#161616;font-family:Inter,-apple-system,system-ui,sans-serif;-webkit-font-smoothing:antialiased;color:#e8e8e8}
    .w{display:flex;flex-direction:column;justify-content:center;height:100%;padding:0 40px}
    img{width:48px;height:48px;border-radius:11px;margin-bottom:22px}
    b{font-size:30px;font-weight:600;letter-spacing:-.02em}
    span{font-size:15px;color:#9a9a9a;margin-top:8px}
    i{display:block;width:28px;height:3px;background:#f2a541;border-radius:2px;margin-top:22px}
  </style></head><body><div class="w"><img src="icon.png" alt=""><b>Loopcatcher</b><span>Sample any video. Seamless loops, on the beat.</span><i></i></div></body></html>`);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 440, height: 280, deviceScaleFactor: 1, mobile: false }, C);
  await cdp.send('Page.navigate', { url: `file://${TMP}/promo.html` }, C);
  await sleep(600);
  const pr = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 440, height: 280, scale: 1 } }, C);
  writeFileSync(`${OUT}/promo-440x280.png`, Buffer.from(pr.data, 'base64'));
  console.log(`wrote ${n} screenshots + promo tile to ${OUT}`);
} catch (e) {
  console.error('ERROR', e.stack || e.message);
  errors.push(String(e.message));
}
console.log('console errors:', errors.length ? errors : 0);
cdp.close();
process.exit(errors.length ? 1 : 0);
