// Screenshots of every panel view (for reviewing the UI). Usage: node ui-shots.mjs <work dir> <extension> [width]
import { launch, evalIn, prepExt } from './cdp.mjs';
import { writeFileSync, mkdirSync, rmSync } from 'node:fs';
const [SP, EXT, W = '380'] = process.argv.slice(2);
const SHOTS = `${SP}/ui`;
mkdirSync(SHOTS, { recursive: true });
rmSync(`${SP}/e2e/profile-ui`, { recursive: true, force: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cdp = await launch({ chromePath: (process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'), userDataDir: `${SP}/e2e/profile-ui`, downloadDir: `${SP}/ui/dl` });
const logs = [];
cdp.on((m) => {
  if (m.method === 'Runtime.exceptionThrown') logs.push(['EXCEPTION', m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text]);
  if (m.method === 'Runtime.consoleAPICalled' && (m.params.type === 'error' || m.params.type === 'warning')) logs.push([m.params.type, m.params.args.map((a) => a.value ?? a.description).join(' ')]);
  if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') logs.push(['LOG', m.params.entry.text + ' ' + (m.params.entry.url || '')]);
});
async function open(url) {
  const { targetId } = await cdp.send('Target.createTarget', { url });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  for (const d of ['Runtime', 'Log', 'Page']) await cdp.send(`${d}.enable`, {}, sessionId);
  return { targetId, sessionId };
}
const ev = (s, e) => evalIn(cdp, s, e);
async function shot(s, name, full = true) {
  const m = await cdp.send('Page.getLayoutMetrics', {}, s);
  const h = Math.ceil(full ? Math.max(700, m.cssContentSize.height) : 760);
  const r = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: Number(W), height: h, scale: 2 }, captureBeyondViewport: true }, s);
  writeFileSync(`${SHOTS}/${name}.png`, Buffer.from(r.data, 'base64'));
}
try {
  const { id: extId } = await cdp.send('Extensions.loadUnpacked', { path: prepExt(EXT, `${SP}/e2e/ext-ui`) });
  const page = await open('http://127.0.0.1:8765/index.html');
  await sleep(1200);
  await ev(page.sessionId, `document.getElementById('v').play().then(() => 'ok').catch(e => e.message)`);
  const panel = await open(`chrome-extension://${extId}/panel/panel.html`);
  await sleep(800);
  const tab = await ev(panel.sessionId, `chrome.tabs.query({ url: 'http://127.0.0.1:8765/index.html' }).then((t) => t[0] && t[0].id)`);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: Number(W), height: 760, deviceScaleFactor: 2, mobile: false }, panel.sessionId);
  await cdp.send('Page.navigate', { url: `chrome-extension://${extId}/panel/panel.html?tab=${tab}` }, panel.sessionId);
  await sleep(1500);
  await shot(panel.sessionId, '00-empty', false);
  for (let i = 0; i < 60; i++) { const b = await ev(panel.sessionId, `(() => { const s = window.__lc && window.__lc.S.status; return s ? s.buffered : 0; })()`); if (b > 12) break; await sleep(400); }
  await shot(panel.sessionId, '01-listening', false);
  await ev(panel.sessionId, `window.__lc.doGrab('latest')`);
  await sleep(900);
  await shot(panel.sessionId, '02-loop');
  for (const t of ['stems', 'pads', 'seq', 'fx']) {
    await ev(panel.sessionId, `window.__lc.showTab('${t}')`);
    if (t === 'stems') { await ev(panel.sessionId, `window.__lc.separateStems()`); }
    if (t === 'seq') { await ev(panel.sessionId, `window.__lc.generateSeq(true)`); }
    if (t === 'fx') { await ev(panel.sessionId, `window.__lc.rollFx()`); }
    await sleep(700);
    await shot(panel.sessionId, `03-${t}`);
  }
  await ev(panel.sessionId, `window.__lc.showTab('seq'); document.querySelector('#seqModes [data-mode="drums"]').click(); document.getElementById('seqGen').click()`);
  await sleep(800);
  await shot(panel.sessionId, '04-kit');
  await ev(panel.sessionId, `window.__lc.showTab('loop'); document.getElementById('btnBest').click()`);
  await sleep(2500);
  await shot(panel.sessionId, '05-best');
  await ev(panel.sessionId, `document.getElementById('btnExport').click()`);
  await sleep(400);
  await shot(panel.sessionId, '06-export', false);
  await ev(panel.sessionId, `document.body.click(); document.getElementById('btnSettings').click()`);
  await sleep(400);
  await shot(panel.sessionId, '07-settings', false);
  await ev(panel.sessionId, `document.getElementById('settingsClose').click(); document.getElementById('btnHelp').click()`);
  await sleep(400);
  await shot(panel.sessionId, '08-help', false);
} catch (e) { console.error('ERROR', e); }
console.log('console problems:', JSON.stringify(logs, null, 1));
cdp.close();
process.exit(0);
