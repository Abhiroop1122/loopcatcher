// Playback: one Stop silences everything, and only one Loopcatcher plays at a time.
//   node e2e-playback.mjs <work dir> <extension dir>     (needs the test server on 127.0.0.1:8765)
// Levels are read from the panel's real output (its analyser), so "silent" means silent.
//  1. Loop + pattern + a long pad + the one-shot preview: the main Stop silences all of them.
//  2. The pattern's ■ stops everything (not just the pattern); Mute leaves the loop playing.
//  3. Pressing the one-shot preview twice replaces the first instead of stacking.
//  4. Two panels (side panel + full tab, or two windows): sound in one stops the other.
//  5. "Open in a full tab" from the real side panel moves the session and closes the side panel.
//  Also: a restart while playing drops the old run's notes; changing a pattern setting after Stop
//  stays silent (and keeps Mute); the audio thread sleeps when idle and wakes on ▶; the toolbar
//  icon / Grab shortcut only reach the Loopcatcher window they were meant for.
import { launch, evalIn, prepExt } from './cdp.mjs';
import { rmSync } from 'node:fs';

const [SP, EXT] = process.argv.slice(2);
const SITE = 'http://127.0.0.1:8765';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let passes = 0;
let fails = 0;
const check = (name, cond, info = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${info !== '' ? '  — ' + (typeof info === 'string' ? info : JSON.stringify(info)) : ''}`);
  if (cond) passes++; else fails++;
};

const PROF = `${SP}/e2e/profile-playback`;
rmSync(PROF, { recursive: true, force: true });
const cdp = await launch({ chromePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', userDataDir: PROF, downloadDir: `${SP}/e2e/out-playback` });
const errors = [];
cdp.on((m) => {
  if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
});
const ev = (s, e, o) => evalIn(cdp, s, e, o);
const attach = async (targetId) => {
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  for (const d of ['Runtime', 'Page']) await cdp.send(`${d}.enable`, {}, sessionId).catch(() => {});
  return sessionId;
};
const open = async (url) => { const { targetId } = await cdp.send('Target.createTarget', { url }); return { targetId, s: await attach(targetId) }; };
const targets = async () => (await cdp.send('Target.getTargets', { filter: [{}] })).targetInfos;
const waitFor = async (s, expr, ms = 10000) => { const t0 = Date.now(); let v; while (Date.now() - t0 < ms) { v = await ev(s, expr).catch(() => null); if (v) return v; await sleep(250); } return v; };
const click = async (s, sel) => {
  const r = await ev(s, `(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return null; el.scrollIntoView({ block: 'center' }); const b = el.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
  if (!r) return false;
  for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', { type, x: r.x, y: r.y, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 }, s);
  return true;
};
/** Loudest sample the panel sends to the speakers over ~120 ms. */
const LEVEL = `(async () => { const a = window.__lc.engine.analyser; if (!a) return 0; const b = new Float32Array(a.fftSize); let m = 0; for (let i = 0; i < 6; i++) { a.getFloatTimeDomainData(b); for (const x of b) { const v = Math.abs(x); if (v > m) m = v; } await new Promise((r) => setTimeout(r, 20)); } return +m.toFixed(5); })()`;
const level = (P) => ev(P.s, LEVEL);
const SILENT = 1e-4;

try {
  const { id } = await cdp.send('Extensions.loadUnpacked', { path: prepExt(EXT, `${SP}/e2e/ext-playback`) });
  const page = await open(`${SITE}/index.html`);
  await sleep(1000);
  await ev(page.s, `document.getElementById('v').play().then(() => 'ok').catch((e) => e.message)`);
  const panelForTab = async (tabId) => {
    const P = await open(`chrome-extension://${id}/panel/panel.html?tab=${tabId}`);
    await waitFor(P.s, `!!window.__lc && !!window.__lc.engine`, 8000);
    return P;
  };
  const probe = await open(`chrome-extension://${id}/panel/panel.html`);
  await sleep(600);
  const tabId = await ev(probe.s, `chrome.tabs.query({ url: '${SITE}/index.html' }).then((t) => t[0] && t[0].id)`);
  await cdp.send('Target.closeTarget', { targetId: probe.targetId });
  const A = await panelForTab(tabId);
  await waitFor(A.s, `(() => { const s = window.__lc.S.status; return s && s.buffered > 14; })()`, 30000);
  const g = await ev(A.s, `window.__lc.doGrab('latest').then(() => { const L = window.__lc.S.loop; return L && { bpm: +L.bpm.toFixed(1), beats: L.beats }; })`, { timeout: 60000 });
  check('grabbed a loop to play with', !!g, g);
  await ev(page.s, `document.getElementById('v').pause()`);

  // ---- 1. everything at once, then the main Stop
  await ev(A.s, `(async () => {
    const lc = window.__lc;
    lc.showTab('seq');
    document.querySelector('#seqModes [data-mode="drums"]').click();
    await lc.generateSeq(true);
    lc.showTab('pads');
    lc.setPadParam(0, 'pitch', -24); // a long, low pad that keeps ringing
    lc.setPadParam(0, 'rel', 1000);
    if (!lc.engine.playing) lc.engine.play();
  })()`);
  await sleep(400);
  await ev(A.s, `(() => { const lc = window.__lc; lc.triggerPad(0); lc.engine.setShot(lc.S.loop.pcm, 60); lc.engine.previewShot(); })()`);
  await sleep(150);
  const loud = await level(A);
  check('loop + pattern + pad + preview are sounding', loud > 0.01, { level: loud, playing: await ev(A.s, 'window.__lc.engine.playing') });
  await click(A.s, '#btnPlay');
  await sleep(250);
  const after = await level(A);
  check('main Stop silences all of it (pads and previews too)', after < SILENT && !(await ev(A.s, 'window.__lc.engine.playing')), { level: after });

  // ---- 2. the pattern's own buttons
  await ev(A.s, `window.__lc.showTab('seq')`);
  await click(A.s, '#seqPlay');
  await sleep(400);
  const seqOn = await ev(A.s, `({ playing: window.__lc.engine.playing, pattern: window.__lc.engine.seq.enabled, icon: document.getElementById('seqPlay').getAttribute('aria-label') })`);
  check('pattern ▶ plays loop + pattern', seqOn.playing && seqOn.pattern && seqOn.icon === 'Stop pattern', seqOn);
  await click(A.s, '#seqMute');
  await sleep(200);
  const muted = await ev(A.s, `({ playing: window.__lc.engine.playing, pattern: window.__lc.engine.seq.enabled, pressed: document.getElementById('seqMute').getAttribute('aria-pressed') })`);
  check('Mute takes the pattern out, the loop keeps playing', muted.playing && !muted.pattern && muted.pressed === 'true', muted);
  await click(A.s, '#seqMute');
  await sleep(200);
  check('Mute again brings the pattern back', await ev(A.s, `window.__lc.engine.seq.enabled && window.__lc.engine.playing`));
  await ev(A.s, `window.__lc.triggerPad(0)`);
  await click(A.s, '#seqPlay');
  await sleep(250);
  const seqStop = { playing: await ev(A.s, 'window.__lc.engine.playing'), level: await level(A) };
  check('pattern ■ stops everything, not only the pattern', !seqStop.playing && seqStop.level < SILENT, seqStop);

  // ---- 3. previews don't stack
  const stack = await ev(A.s, `(async () => {
    const e = window.__lc.engine;
    e.previewShot();
    const first = e.shotVoice;
    let ended = false;
    first.addEventListener('ended', () => { ended = true; });
    await new Promise((r) => setTimeout(r, 80));
    e.previewShot();
    await new Promise((r) => setTimeout(r, 200));
    const r = { firstEnded: ended, replaced: e.shotVoice !== first };
    e.stopAll();
    return r;
  })()`);
  check('one-shot preview replaces the one still ringing', stack.firstEnded && stack.replaced, stack);

  // ---- 3b. restarting while playing (tempo ½/×2, stems, undo…) must not double the pattern
  const restart = await ev(A.s, `(async () => {
    const e = window.__lc.engine;
    e.setSeq({ enabled: true });
    e.play();
    await new Promise((r) => setTimeout(r, 300));
    const old = [e.seqGate, e.kitGate];
    e.play();
    await new Promise((r) => setTimeout(r, 120));
    const r = { oldSeq: +old[0].gain.value.toFixed(4), oldKit: +old[1].gain.value.toFixed(4), fresh: e.seqGate !== old[0] && e.kitGate !== old[1], playing: e.playing };
    e.stopAll();
    return r;
  })()`);
  check('a restart fades out the old run (no doubled notes)', restart.fresh && restart.oldSeq < 0.001 && restart.oldKit < 0.001 && restart.playing, restart);

  // ---- 3c. after Stop, editing the pattern's settings doesn't start playback again
  await ev(A.s, `window.__lc.showTab('seq')`);
  const quiet = await ev(A.s, `(async () => {
    const lc = window.__lc;
    lc.engine.stopAll();
    const chips = [...document.querySelectorAll('#seqStyles button')];
    const other = chips.find((b) => !b.classList.contains('on') && b.getAttribute('aria-pressed') !== 'true') || chips[0];
    other.click(); // a different feel: the pattern is redone
    await new Promise((r) => setTimeout(r, 600));
    await lc.generateSeq(false);
    return { playing: lc.engine.playing };
  })()`);
  check('changing a pattern setting after Stop stays silent', !quiet.playing && (await level(A)) < SILENT, quiet);
  const keepMute = await ev(A.s, `(async () => {
    const lc = window.__lc;
    lc.engine.play();
    document.getElementById('seqMute').click();
    await lc.generateSeq(false);
    const r = { muted: !lc.engine.seq.enabled, playing: lc.engine.playing };
    document.getElementById('seqMute').click();
    lc.engine.stopAll();
    return r;
  })()`);
  check('a muted pattern stays muted when its settings change', keepMute.muted && keepMute.playing, keepMute);

  // ---- 3d. idle: the audio thread sleeps, and ▶ wakes it straight away
  const idle = await ev(A.s, `(async () => {
    const e = window.__lc.engine;
    e.stopAll();
    e.lastSoundAt = 0;
    e.idleCheck();
    await new Promise((r) => setTimeout(r, 200));
    const slept = e.ctx.state;
    const blocked = e.blocked();
    e.play();
    await new Promise((r) => setTimeout(r, 300));
    return { slept, blocked, woke: e.ctx.state, playing: e.playing };
  })()`);
  const idleLevel = await level(A);
  await ev(A.s, `window.__lc.engine.stopAll()`);
  check('idle: audio sleeps, ▶ wakes it and plays', idle.slept === 'suspended' && !idle.blocked && idle.woke === 'running' && idleLevel > 0.01, { ...idle, level: idleLevel });

  // ---- 4. two panels on the same tab (like the side panel and the full-tab view)
  const B = await panelForTab(tabId);
  await waitFor(B.s, `!!window.__lc.S.loop`, 10000);
  check('second panel restores the same loop', await ev(B.s, `!!window.__lc.S.loop && window.__lc.S.loop.beats`) === g.beats);
  await ev(A.s, `window.__lc.engine.play()`);
  await sleep(300);
  check('panel A plays', (await level(A)) > 0.01);
  await ev(B.s, `window.__lc.triggerPad(2)`);
  await sleep(250);
  const aAfter = { playing: await ev(A.s, 'window.__lc.engine.playing'), level: await level(A), toast: await ev(A.s, `document.getElementById('toast').textContent`) };
  check('a pad in panel B stops panel A', !aAfter.playing && aAfter.level < SILENT && /another window/.test(aAfter.toast), aAfter);
  await ev(B.s, `window.__lc.engine.play()`);
  await sleep(200);
  await ev(A.s, `window.__lc.engine.play()`);
  await sleep(250);
  const both = { a: await ev(A.s, 'window.__lc.engine.playing'), b: await ev(B.s, 'window.__lc.engine.playing'), bLevel: await level(B) };
  check('playing in A stops B: never both at once', both.a && !both.b && both.bLevel < SILENT, both);
  await ev(A.s, `window.__lc.engine.stopAll()`);
  await cdp.send('Target.closeTarget', { targetId: B.targetId });
  await cdp.send('Target.closeTarget', { targetId: A.targetId });
  await sleep(1600); // let the session save

  // ---- 5. "Open in a full tab" from the real side panel
  const tabT = (await targets()).find((t) => t.type === 'tab' && t.url.startsWith(`${SITE}/index.html`));
  await cdp.send('Target.activateTarget', { targetId: page.targetId });
  await cdp.send('Extensions.triggerAction', { id, targetId: tabT.targetId });
  let side = null;
  for (let i = 0; i < 20 && !side; i++) { await sleep(250); side = (await targets()).find((t) => t.url === `chrome-extension://${id}/panel/panel.html`); }
  check('toolbar icon opens the side panel', !!side);
  if (side) {
    const S1 = { s: await attach(side.targetId) };
    await waitFor(S1.s, `!!window.__lc && !!window.__lc.S.loop`, 10000);
    // an unsaved change right before moving: the full tab must have it
    // the icon / shortcut in another window must not move this panel or grab here
    const sw = (await targets()).find((t) => t.type === 'service_worker' && t.url.startsWith(`chrome-extension://${id}/`));
    const W = sw ? await attach(sw.targetId) : null;
    const sideTab = await ev(S1.s, `window.__lc.S.tab && window.__lc.S.tab.id`);
    if (W) {
      const loopBefore = await ev(S1.s, `window.__lc.S.loop.id`);
      await ev(W, `chrome.runtime.sendMessage({ type: 'activate', tabId: 987654, windowId: 987654 }).catch(() => 0)`);
      await ev(W, `chrome.runtime.sendMessage({ type: 'command', command: 'grab', tabId: 987654, windowId: 987654 }).catch(() => 0)`);
      await sleep(600);
      const st = await ev(S1.s, `({ tab: window.__lc.S.tab && window.__lc.S.tab.id, busy: window.__lc.S.busy, loop: window.__lc.S.loop.id })`);
      check('icon / shortcut from another window is ignored', st.tab === sideTab && !st.busy && st.loop === loopBefore, { ...st, sideTab, loopBefore });
    } else check('found the service worker', false);
    const pre = await ev(S1.s, `(() => { const lc = window.__lc; const el = document.getElementById('sSwing'); el.value = 50; el.dispatchEvent(new Event('input')); return { beats: lc.S.loop.beats, swing: lc.engine.seq.swing }; })()`);
    await ev(S1.s, `document.getElementById('settings').classList.remove('hidden')`);
    await click(S1.s, '#btnPopout');
    let full = null;
    for (let i = 0; i < 24 && !full; i++) { await sleep(250); full = (await targets()).find((t) => t.url.startsWith(`chrome-extension://${id}/panel/panel.html?tab=`)); }
    let sideGone = false;
    for (let i = 0; i < 16 && !sideGone; i++) { sideGone = !(await targets()).some((t) => t.targetId === side.targetId); if (!sideGone) await sleep(250); }
    check('"Open in a full tab" opens the tab and closes the side panel', !!full && sideGone, { full: !!full, sideGone });
    if (full) {
      const F = { s: await attach(full.targetId) };
      const st = await waitFor(F.s, `(() => { const lc = window.__lc; return lc && lc.S.loop ? { beats: lc.S.loop.beats, swing: lc.engine.seq.swing } : null; })()`, 10000);
      check('the full tab carries on with the same loop and the latest edits', !!st && st.beats === pre.beats && Math.abs(st.swing - pre.swing) < 1e-6, { st, pre });
    }
  }
} catch (e) {
  check('no crash', false, e.stack || e.message);
}
check('no console errors', errors.length === 0, errors.slice(0, 5));
console.log(`\n${passes} passed, ${fails} failed`);
cdp.close();
await sleep(800);
try { rmSync(PROF, { recursive: true, force: true }); } catch (e) { /* run-all.sh cleans up */ }
process.exit(fails ? 1 : 0);
