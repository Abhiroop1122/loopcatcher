// Updating an unpacked copy: Chrome keeps running the old version (manifest, background, page
// scripts) until the extension is reloaded, while the side panel already loads the new files.
//   node e2e-update.mjs <work dir> <extension dir>     (needs the test server on 127.0.0.1:8765)
// 1. Loopcatcher 1.0.0 (fixtures/v1.0.0) is loaded and the page gets its script; then the folder
//    is replaced by the current version without reloading. Grab must still work, and the panel
//    must offer "Finish update".
// 2. "Finish update" reloads the extension; the page keeps the orphaned 1.0 script. Grab works.
// 3. Reload again (2.x → 2.x): the page now has an orphaned copy of the current script. Grab works.
import { launch, evalIn } from './cdp.mjs';
import { rmSync, cpSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const [SP, EXT] = process.argv.slice(2);
const V1 = fileURLToPath(new URL('./fixtures/v1.0.0/', import.meta.url));
const SITE = 'http://127.0.0.1:8765';
const NEW = JSON.parse(readFileSync(`${EXT}/manifest.json`, 'utf8')).version;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let passes = 0;
let fails = 0;
const check = (name, cond, info = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${info !== '' ? '  — ' + (typeof info === 'string' ? info : JSON.stringify(info)) : ''}`);
  if (cond) passes++; else fails++;
};

const DIR = `${SP}/e2e/ext-update`;
const PROF = `${SP}/e2e/profile-update`;
rmSync(DIR, { recursive: true, force: true });
rmSync(PROF, { recursive: true, force: true });
cpSync(EXT, DIR, { recursive: true });
cpSync(V1, DIR, { recursive: true }); // manifest, background and page script of 1.0.0

const cdp = await launch({ chromePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', userDataDir: PROF, downloadDir: `${SP}/e2e/out-update` });
const errors = [];
cdp.on((m) => {
  if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
});
const ev = (s, e, o) => evalIn(cdp, s, e, o);
const attach = async (targetId) => {
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  await cdp.send('Runtime.enable', {}, sessionId).catch(() => {});
  return sessionId;
};
const targets = async () => (await cdp.send('Target.getTargets', { filter: [{}] })).targetInfos;

async function extPage(fn) {
  const { targetId } = await cdp.send('Target.createTarget', { url: 'chrome://extensions' });
  const X = await attach(targetId);
  await sleep(1200);
  try { return await fn(X); } finally { await cdp.send('Target.closeTarget', { targetId }); }
}

try {
  // Load unpacked needs Developer mode, as in the user's Chrome (a reload is refused without it)
  await extPage((X) => ev(X, `chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true })`));
  const { id } = await cdp.send('Extensions.loadUnpacked', { path: DIR });
  const { targetId: pageT } = await cdp.send('Target.createTarget', { url: `${SITE}/index.html` });
  const page = await attach(pageT);
  const play = async () => {
    for (let i = 0; i < 30; i++) {
      const t = await ev(page, `(() => { const v = document.getElementById('v'); if (!v) return 0; if (v.paused) v.play().catch(() => {}); return v.currentTime; })()`).catch(() => 0);
      if (t > 0.5) return t;
      await sleep(300);
    }
    return 0;
  };
  check('1.0.0 loaded, page playing', (await play()) > 0.5);
  await sleep(1500); // the 1.0 page script runs at document_idle

  // the folder is updated on disk; Chrome is not told
  cpSync(EXT, DIR, { recursive: true });

  const version = () => extPage((X) => ev(X, `chrome.developerPrivate.getExtensionInfo('${id}').then((e) => e.state + ' ' + e.version)`));

  async function clickIconAndGrab(label, { chip }) {
    const tab = (await targets()).find((t) => t.type === 'tab' && t.url.startsWith(SITE));
    await cdp.send('Target.activateTarget', { targetId: pageT });
    await play();
    await cdp.send('Extensions.triggerAction', { id, targetId: tab.targetId });
    let pt;
    for (let i = 0; i < 20 && !pt; i++) { await sleep(250); pt = (await targets()).find((t) => t.url.startsWith(`chrome-extension://${id}/panel/panel.html`)); }
    check(`${label}: icon opens the side panel`, !!pt);
    if (!pt) return null;
    const P = await attach(pt.targetId);
    let st = null;
    for (let i = 0; i < 60; i++) {
      await sleep(400);
      st = await ev(P, `(() => { const lc = window.__lc; const s = lc && lc.S.status; return s ? { text: document.getElementById('statusText').textContent, buf: s.buffered, listening: s.listening } : null; })()`).catch(() => null);
      if (st && st.buf > 12) break;
    }
    check(`${label}: listening to the page`, !!(st && st.listening && st.buf > 12), st || 'no status');
    const shown = await ev(P, `(() => { const b = document.getElementById('btnUpdate'); return b.classList.contains('hidden') ? '' : b.title; })()`);
    if (chip) check(`${label}: offers "Finish update"`, shown.includes('1.0.0') && shown.includes(NEW), shown);
    else check(`${label}: no update offered`, shown === '', shown);
    await ev(P, `window.__before = window.__lc.S.loop`);
    const r = await ev(P, `(() => { const b = document.getElementById('btnGrab').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
    for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', { type, x: r.x, y: r.y, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 }, P);
    let got = null;
    for (let i = 0; i < 40 && !got; i++) {
      await sleep(250);
      got = await ev(P, `(() => { const L = window.__lc.S.loop; return L && L !== window.__before ? { bpm: +L.bpm.toFixed(1), beats: L.beats, key: L.key && L.key.name } : null; })()`).catch(() => null);
    }
    check(`${label}: Grab makes a new loop`, !!got, got || await ev(P, `({ toast: document.getElementById('toast').textContent, busy: window.__lc.S.busy, grabDisabled: document.getElementById('btnGrab').disabled, at: ${JSON.stringify(r)}, hit: (document.elementFromPoint(${r.x}, ${r.y}) || {}).id })`));
    const copies = await ev(P, `chrome.scripting.executeScript({ target: { tabId: ${await ev(P, 'window.__lc.S.tab.id')} }, func: () => typeof window.__loopcatcherCS2 === 'function' && window.__loopcatcherCS2() }).then((r) => r.map((x) => x.result))`);
    check(`${label}: one live page script, current version`, copies.length === 1 && copies[0] === true, copies);
    return P;
  }

  // 1. stale: 1.0.0 still running, new files on disk
  const P = await clickIconAndGrab('Not reloaded yet', { chip: true });
  check('Chrome still reports 1.0.0', (await version()) === 'ENABLED 1.0.0');

  // 2. "Finish update" (the page keeps its 1.0 script, now orphaned)
  if (P) {
    const r = await ev(P, `(() => { const b = document.getElementById('btnUpdate').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
    for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', { type, x: r.x, y: r.y, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 }, P).catch(() => {});
  }
  let v = '';
  for (let i = 0; i < 20 && v !== `ENABLED ${NEW}`; i++) { await sleep(500); v = await version().catch(() => ''); }
  check(`"Finish update" reloads into ${NEW}`, v === `ENABLED ${NEW}`, v);
  await clickIconAndGrab('After update, page not reloaded', { chip: false });

  // 3. another reload (as after any later update): the page holds an orphaned copy of this version
  await extPage((X) => ev(X, `chrome.developerPrivate.reload('${id}', { failQuietly: true })`));
  await sleep(1500);
  await clickIconAndGrab('Reloaded again, page not reloaded', { chip: false });
} catch (e) {
  check('no crash', false, e.stack || e.message);
}
const real = errors.filter((e) => !/Extension context invalidated/i.test(e));
check('no console errors', real.length === 0, real.slice(0, 5));
console.log(`\n${passes} passed, ${fails} failed`);
cdp.close();
await sleep(800);
try { rmSync(PROF, { recursive: true, force: true }); } catch (e) { /* Chrome may still be writing; run-all.sh cleans up */ }
process.exit(fails ? 1 : 0);
