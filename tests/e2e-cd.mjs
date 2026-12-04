// Phase C + D browser checks: site access, embedded players, tab audio, pads, kit track,
// pattern chain, chance, groove, best loops, FLAC / ZIP / marker exports, keyboard control.
//   node e2e-cd.mjs <work dir> <extension dir>     (needs the test server on 127.0.0.1:8765)
// Three throwaway Chrome profiles: no site access, only the page allowed, page + embed allowed.
import { launch, evalIn, prepExt } from './cdp.mjs';
import { mkdirSync, readdirSync, statSync, rmSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const [SP, EXT] = process.argv.slice(2);
const OUT = `${SP}/e2e/out-cd`;
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0;
let passes = 0;
const notes = [];
const check = (name, cond, info = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${info !== '' ? '  — ' + (typeof info === 'string' ? info : JSON.stringify(info)) : ''}`);
  if (cond) passes++; else fails++;
};
const note = (name, info) => { console.log(`INFO  ${name}  — ${typeof info === 'string' ? info : JSON.stringify(info)}`); notes.push(name); };
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const SITE = 'http://127.0.0.1:8765';
let consoleIssues = 0;

async function session(name, opts) {
  const prof = `${SP}/e2e/profile-cd-${name}`;
  rmSync(prof, { recursive: true, force: true });
  // embed.test is a second "site" for the embedded player; it resolves to the same test server
  const cdp = await launch({ chromePath: CHROME, userDataDir: prof, downloadDir: OUT, extraArgs: ['--host-resolver-rules=MAP embed.test 127.0.0.1'] });
  const logs = [];
  cdp.on((m) => {
    if (m.method === 'Runtime.exceptionThrown') logs.push(['EXCEPTION', m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text]);
    if (m.method === 'Runtime.consoleAPICalled' && (m.params.type === 'error' || m.params.type === 'warning')) logs.push([m.params.type, m.params.args.map((a) => a.value ?? a.description).join(' ')]);
  });
  const { id: extId } = await cdp.send('Extensions.loadUnpacked', { path: prepExt(EXT, `${SP}/e2e/ext-cd-${name}`, opts) });
  const attach = async (targetId) => {
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    for (const d of ['Runtime', 'Page', 'DOM']) { try { await cdp.send(`${d}.enable`, {}, sessionId); } catch { /* workers have no Page */ } }
    return sessionId;
  };
  const open = async (url) => { const { targetId } = await cdp.send('Target.createTarget', { url }); return { targetId, s: await attach(targetId) }; };
  const ev = (s, e, o) => evalIn(cdp, s, e, o);
  const waitFor = async (s, expr, ms = 10000) => { const t0 = Date.now(); let v; while (Date.now() - t0 < ms) { v = await ev(s, expr); if (v) return v; await sleep(250); } return v; };
  const sw = async () => {
    for (let i = 0; i < 40; i++) {
      const { targetInfos } = await cdp.send('Target.getTargets');
      const t = targetInfos.find((x) => x.type === 'service_worker' && x.url.includes(extId));
      if (t) return attach(t.targetId);
      await sleep(250);
    }
    throw new Error('service worker not found');
  };
  /** The panel page, bound to one tab (like the side panel next to it). */
  const panelForTab = async (tabId, P) => {
    const tmp = P || await open(`chrome-extension://${extId}/panel/panel.html`);
    await sleep(300);
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 400, height: 1000, deviceScaleFactor: 1, mobile: false }, tmp.s);
    await cdp.send('Page.navigate', { url: `chrome-extension://${extId}/panel/panel.html?tab=${tabId}` }, tmp.s);
    await waitFor(tmp.s, `!!window.__lc`, 8000);
    return { ...tmp, tabId };
  };
  const panelFor = async (url, P) => {
    const tmp = P || await open(`chrome-extension://${extId}/panel/panel.html`);
    await sleep(600);
    const tabId = await ev(tmp.s, `chrome.tabs.query({ url: ${JSON.stringify(url)} }).then((t) => t[0] && t[0].id)`);
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 400, height: 1000, deviceScaleFactor: 1, mobile: false }, tmp.s);
    await cdp.send('Page.navigate', { url: `chrome-extension://${extId}/panel/panel.html?tab=${tabId}` }, tmp.s);
    await waitFor(tmp.s, `!!window.__lc`, 8000);
    return { ...tmp, tabId };
  };
  const click = async (s, selector) => {
    const r = await ev(s, `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; el.scrollIntoView({ block: 'center' }); const b = el.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
    if (!r) return false;
    for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', { type, x: r.x, y: r.y, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 }, s);
    return true;
  };
  const key = async (s, k, code, vk, mods = 0) => {
    const text = k === 'Enter' ? '\r' : undefined; // a real Enter (clicks a focused button)
    await cdp.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key: k, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers: mods, text }, s);
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers: mods }, s);
  };
  /** A click on Loopcatcher's toolbar icon while `urlPart` is the tab (Chrome's own action click). */
  const triggerAction = async (urlPart) => {
    const { targetInfos } = await cdp.send('Target.getTargets', { filter: [{}] });
    const t = targetInfos.find((x) => x.type === 'tab' && x.url.includes(urlPart));
    const page = targetInfos.find((x) => x.type === 'page' && x.url.includes(urlPart));
    if (!t || !page) return 'no tab target';
    await cdp.send('Target.activateTarget', { targetId: page.targetId }); // the icon is clicked on the tab in front
    await sleep(200);
    try { await cdp.send('Extensions.triggerAction', { id: extId, targetId: t.targetId }); return 'ok'; } catch (e) { return e.message; }
  };
  const panels = async () => (await cdp.send('Target.getTargets', { filter: [{}] })).targetInfos.filter((x) => x.type === 'page' && x.url.includes(`${extId}/panel/panel.html`)).length;
  const done = (expected = []) => {
    const bad = logs.filter(([, t]) => !/favicon/i.test(t) && !expected.some((re) => re.test(String(t))));
    if (bad.length) { consoleIssues += bad.length; for (const l of bad.slice(0, 12)) console.log('   console:', l[0], String(l[1]).slice(0, 240)); }
    cdp.close();
    return bad.length;
  };
  return { cdp, extId, open, ev, waitFor, sw, panelFor, panelForTab, panels, click, key, triggerAction, done };
}

const playIn = (H, page) => H.ev(page.s, `document.getElementById('v').play().then(() => 'ok').catch((e) => e.message)`);

try {
  // ======================================================================= 1. fresh install: no site access
  {
    const H = await session('none', { origins: [] });
    const sw = await H.sw();
    const reg = await H.ev(sw, `chrome.scripting.getRegisteredContentScripts().then((r) => r.length)`);
    const origins = await H.ev(sw, `chrome.permissions.getAll().then((p) => p.origins)`);
    check('fresh install: no site access and no content script anywhere', reg === 0 && origins.length === 0, { reg, origins });
    const manifest = await H.ev(sw, `chrome.runtime.getManifest()`);
    check('store manifest: optional site access, no <all_urls> host permission, no static content script',
      !manifest.host_permissions && !manifest.content_scripts && manifest.optional_host_permissions.includes('https://*/*') && manifest.permissions.includes('activeTab') && manifest.optional_permissions.includes('tabCapture'),
      { perms: manifest.permissions, optional: manifest.optional_host_permissions });

    const beh = await H.ev(sw, `chrome.sidePanel.getPanelBehavior().then((b) => b.openPanelOnActionClick)`);
    check('toolbar click is handled by Loopcatcher itself (so it grants activeTab)', beh === false, beh);
    const ids0 = await H.ev(sw, `chrome.tabs.query({}).then((t) => t.map((x) => x.id))`);
    const A = await H.open(`${SITE}/index.html`);
    await sleep(1000);
    await playIn(H, A);
    const ids1 = await H.ev(sw, `chrome.tabs.query({}).then((t) => t.map((x) => x.id))`);
    const tabId = ids1.find((i) => !ids0.includes(i));
    const hidden = await H.ev(sw, `chrome.tabs.get(${tabId}).then((t) => t.url === undefined)`);
    const P = await H.panelForTab(tabId);
    const ask = await H.waitFor(P.s, `(() => { const t = document.getElementById('statusText').textContent; return /Click the Loopcatcher icon/.test(t) ? { text: t, conns: window.__lc.conns.size, allow: !document.getElementById('btnAllow').classList.contains('hidden'), tabAudio: !document.getElementById('btnTabAudio').classList.contains('hidden') } : null; })()`, 8000);
    check('site not allowed: Chrome hides the tab, panel says “click the icon”, nothing injected', hidden && ask && ask.conns === 0 && !ask.allow && !ask.tabAudio, { hidden, ask });

    const before = await H.panels();
    const ta = await H.triggerAction('127.0.0.1:8765/index.html');
    await sleep(1200);
    const after = await H.panels();
    check('toolbar click opens the side panel', ta === 'ok' && after === before + 1, { ta, before, after });
    const via = await H.waitFor(P.s, `(() => { const s = window.__lc.S.status; return s && s.listening && s.buffered > 2 ? { title: s.source.title, toast: document.getElementById('toast').textContent } : null; })()`, 15000);
    const kept = await H.ev(sw, `chrome.permissions.getAll().then((p) => p.origins)`);
    check('one click on the icon: listens to that tab, no site-wide access stored', via && via.title === 'QA Groove' && kept.length === 0, { via, kept });
    check('offers “Always allow” once for that site', via && /Listening to 127\.0\.0\.1 for this visit/.test(via.toast) && /Always allow/.test(via.toast), via && via.toast);
    await H.click(P.s, '#toast .toast-action');
    await sleep(1200);
    note('“Always allow” opens Chrome’s permission prompt (a test can’t answer it)', await H.ev(P.s, `({ toast: document.getElementById('toast').textContent, origins: window.__lc.S.status && 'listening' })`));
    await H.waitFor(P.s, `(() => { const s = window.__lc.S.status; return s && s.buffered > 12; })()`, 20000);
    const g1 = await H.ev(P.s, `window.__lc.doGrab('latest').then(() => { const L = window.__lc.S.loop; return L && { bpm: +L.bpm.toFixed(2), key: L.key.name }; })`, { timeout: 60000 });
    check('grab works on a tab opened with one click', g1 && Math.abs(g1.bpm - 124) < 0.1 && g1.key === 'F# minor', g1);
    H.done([/permission/i]);
  }

  // ======================================================================= 2. page allowed, embedded player's site not
  {
    const H = await session('site', { origins: ['http://127.0.0.1/*'] });
    const sw = await H.sw();
    const reg = await H.waitFor(sw, `chrome.scripting.getRegisteredContentScripts().then((r) => r.length ? r.map((x) => ({ id: x.id, matches: x.matches, allFrames: x.allFrames, js: x.js })) : null)`, 5000);
    check('allowed site → content script registered for it (all frames)', reg && reg.length === 1 && reg[0].matches.join() === 'http://127.0.0.1/*' && reg[0].allFrames === true && reg[0].js.length === 2, reg);
    const E = await H.open(`${SITE}/embed.html`);
    await sleep(1500);
    const P = await H.panelFor(`${SITE}/embed.html`);
    const ask = await H.waitFor(P.s, `(() => { const a = document.getElementById('btnAllow'); const t = document.getElementById('statusText').textContent; return !a.classList.contains('hidden') && /embed\\.test/.test(t) ? { text: t, need: window.__lc.S.needAllow } : null; })()`, 12000);
    check('embedded player from another site: asks for that site too', ask && /layer is on embed\.test/.test(ask.text) && ask.need.origins.join() === 'http://embed.test/*', ask);
    await H.ev(P.s, `document.getElementById('btnSettings').click()`);
    await sleep(400);
    const sites = await H.ev(P.s, `[...document.querySelectorAll('#siteList .site-row')].map((r) => r.textContent.trim())`);
    check('Settings → Sites lists allowed sites with Remove + “Allow on all sites”', sites.some((t) => /^127\.0\.0\.1\s*Remove$/.test(t)) && sites.some((t) => /Allow on all sites/.test(t)), sites);
    H.done();
  }

  // ======================================================================= 3. page + embed allowed (+ tab capture)
  const H = await session('full', { origins: ['http://127.0.0.1/*', 'http://embed.test/*'], permissions: ['tabCapture'] });
  try {
    const E = await H.open(`${SITE}/embed.html`);
    await sleep(1500);
    let P = await H.panelFor(`${SITE}/embed.html`);
    const emb = await H.waitFor(P.s, `(() => { const lc = window.__lc, s = lc.S.status, c = lc.conns.get(lc.S.tab.id); return s && s.listening && s.buffered > 10 ? { title: s.source.title, frameId: c && c.frameId, top: s.top, allow: !document.getElementById('btnAllow').classList.contains('hidden') } : null; })()`, 30000);
    check('embedded player: panel connects to the player’s frame and listens', emb && emb.title === 'Embedded Groove' && emb.frameId > 0 && emb.top === false && !emb.allow, emb);
    const g = await H.ev(P.s, `window.__lc.doGrab('latest').then(() => { const L = window.__lc.S.loop; return L && { bpm: +L.bpm.toFixed(2), key: L.key.name, beats: L.beats, title: L.source.title }; })`, { timeout: 60000 });
    check('embedded player: grab gives the right loop', g && Math.abs(g.bpm - 124) < 0.1 && g.key === 'F# minor' && g.beats === 8, g);
    await H.ev(E.s, `document.getElementById('f').remove()`);
    const gone = await H.waitFor(P.s, `(() => { const lc = window.__lc, s = lc.S.status, c = lc.conns.get(lc.S.tab.id); return s && c && c.frameId === 0 && !s.hasMedia ? { text: document.getElementById('statusText').textContent, top: s.top } : null; })()`, 10000);
    check('player removed: back on the page itself, no false alarm', gone && gone.top === true && /No player on this page/.test(gone.text), gone);

    // ---------------------------------------------------------------- tab audio fallback
    const A = await H.open(`${SITE}/index.html`);
    await sleep(1000);
    await playIn(H, A);
    P = await H.panelFor(`${SITE}/index.html`, P);
    await H.waitFor(P.s, `(() => { const s = window.__lc.S.status; return s && s.listening && s.buffered > 4; })()`, 20000);
    const synth = await H.ev(P.s, `(async () => {
      const { TabCapture } = await import('./tabcap.js');
      const ac = new AudioContext(); const o = ac.createOscillator(); o.frequency.value = 440;
      const d = ac.createMediaStreamDestination(); o.connect(d); o.start();
      const tc = new TabCapture({ historySec: 10 });
      await tc.attach(d.stream, { id: 999, title: 'Synth' }, createDropoutFilter);
      await new Promise((r) => setTimeout(r, 2600));
      const st = tc.status();
      const gr = tc.grab(2);
      let zc = 0; for (let i = 1; i < gr.length; i++) if (gr.L[i - 1] < 0 && gr.L[i] >= 0) zc++;
      tc.stop(); o.stop(); ac.close();
      return { sr: gr.sr, sec: +(gr.length / gr.sr).toFixed(3), hz: +(zc / (gr.length / gr.sr)).toFixed(1), stereo: gr.R.length === gr.L.length, title: gr.source.title, tabAudio: st.tabAudio, listening: st.listening };
    })()`, { timeout: 30000 });
    check('tab-audio recorder: records a stream into a grab-ready buffer', synth.sec === 2 && Math.abs(synth.hz - 440) < 2 && synth.stereo && synth.tabAudio && synth.listening, synth);

    const ta = await H.triggerAction('127.0.0.1:8765/index.html');
    await sleep(800);
    const real = await H.ev(P.s, `window.__lc.toggleTabAudio().then(() => ({ on: !!(window.__lc.tabcap() && window.__lc.tabcap().listening), toast: document.getElementById('toast').textContent }))`, { timeout: 20000 });
    if (real.on) {
      const tst = await H.waitFor(P.s, `(() => { const s = window.__lc.S.status; return s && s.tabAudio && s.buffered > 10 ? { text: document.getElementById('statusText').textContent, pressed: document.getElementById('btnTabAudio').getAttribute('aria-pressed') } : null; })()`, 20000);
      check('Tab audio: records the whole tab', tst && /whole tab/.test(tst.text) && tst.pressed === 'true', tst);
      const tg = await H.ev(P.s, `window.__lc.doGrab('latest').then(() => { const L = window.__lc.S.loop; return L && { bpm: +L.bpm.toFixed(2), key: L.key.name, beats: L.beats, src: L.source.title }; })`, { timeout: 60000 });
      check('Tab audio: grab finds the same tempo and key', tg && Math.abs(tg.bpm - 124) < 0.15 && tg.key === 'F# minor', tg);
      // like pausing the video after a grab: the tab's own sound is muted while the loop plays
      const mon = await H.ev(P.s, `(async () => { const lc = window.__lc; const m = lc.tabcap().monitor; if (!lc.engine.playing) lc.engine.play(); await new Promise((r) => setTimeout(r, 300)); const during = m.gain.value; document.getElementById('btnPlay').click(); await new Promise((r) => setTimeout(r, 300)); return { during: +during.toFixed(3), after: +m.gain.value.toFixed(3), playing: lc.engine.playing }; })()`);
      check('Tab audio: tab muted while the loop plays, back after Stop', mon.during < 0.05 && mon.after > 0.9 && !mon.playing, mon);
      await H.ev(P.s, `window.__lc.toggleTabAudio()`);
      const back = await H.waitFor(P.s, `(() => { const s = window.__lc.S.status; return s && !s.tabAudio && s.listening ? document.getElementById('statusText').textContent : null; })()`, 6000);
      check('Tab audio off: back to the page’s player', !!back, back);
    } else {
      note('real tab capture needs a toolbar click Chrome only accepts from a person; not verifiable headless', { triggerAction: ta, result: real.toast });
    }

    // ---------------------------------------------------------------- fresh loop for the Phase C checks
    await playIn(H, A);
    await H.waitFor(P.s, `(() => { const s = window.__lc.S.status; return s && !s.tabAudio && s.buffered > 12; })()`, 20000);
    const base = await H.ev(P.s, `window.__lc.doGrab('latest').then(() => ({ bpm: +window.__lc.S.loop.bpm.toFixed(2), beats: window.__lc.S.loop.beats }))`, { timeout: 60000 });
    check('loop for the next checks', Math.abs(base.bpm - 124) < 0.1 && base.beats === 8, base);

    // ---------------------------------------------------------------- pads
    const pads = await H.ev(P.s, `(async () => {
      const lc = window.__lc, S = lc.S, E = lc.engine, wait = (ms) => new Promise((r) => setTimeout(r, ms));
      lc.showTab('pads'); await wait(150);
      const buttons = document.querySelectorAll('#pads > *').length;
      lc.selectPad(0); lc.setPadParam('pitch', 7); lc.setPadParam('choke', 1);
      lc.selectPad(1); lc.setPadParam('choke', 1);
      lc.selectPad(0);
      const ui = { pitch: document.getElementById('padPitch').value, choke: document.getElementById('padChoke').value };
      const v0 = E.hitPad(0);
      await wait(40);
      const v1 = E.hitPad(1);
      await wait(120);
      const r = { buttons, slices: S.slices.points.length, p0: E.pads.params[0], ui, choked: v0 && v0.env.gain.value, other: v1 && v1.env.gain.value, last: E.chokes.get(1) === v1 };
      lc.selectPad(2); lc.setPadParam('rev', true); lc.setPadParam('mode', 'gate');
      r.rev = E.pads.params[2].rev && E.pads.params[2].mode === 'gate';
      const v2 = E.hitPad(2); await wait(30); E.releasePad(2); await wait(90);
      r.gateReleased = v2 && v2.env.gain.value < 0.02;
      return r;
    })()`);
    check('16 pads from the loop’s slices', pads.buttons === 16 && pads.slices >= 8, pads);
    check('pad pitch / choke saved and shown', pads.p0.pitch === 7 && pads.p0.choke === 1 && pads.ui.pitch === '7' && pads.ui.choke === '1', pads.p0);
    check('choke group: a new hit cuts the previous pad', pads.choked < 0.02 && pads.other > 0.5 && pads.last, { choked: pads.choked, other: pads.other });
    check('reverse + gate pad stops on key release', pads.rev && pads.gateReleased, pads);
    // keyboard pads (real key events) + record into the kit track
    await H.ev(P.s, `(() => { document.activeElement && document.activeElement.blur(); window.__lc.engine.stop(); })()`);
    await H.key(P.s, 'w', 'KeyW', 87);
    const keyHit = await H.ev(P.s, `document.getElementById('pads').children[5].classList.contains('hit')`);
    check('pad key W plays pad 6', keyHit === true);
    const rec = await H.ev(P.s, `(async () => {
      const lc = window.__lc, S = lc.S, wait = (ms) => new Promise((r) => setTimeout(r, ms));
      S.seq.kit.notes = []; document.getElementById('padRec').click();
      lc.triggerPad(3); await wait(500); lc.triggerPad(4); await wait(300);
      document.getElementById('padRec').click();
      return { on: S.padRec, notes: S.seq.kit.notes.map((n) => n.pitch), playing: lc.engine.playing, pressed: document.getElementById('padRec').getAttribute('aria-pressed') };
    })()`);
    check('Rec: pad hits land in the Kit track', rec.notes.includes(3) && rec.notes.includes(4) && rec.playing && rec.on === false, rec);

    // ---------------------------------------------------------------- kit track, slots, chain, chance, groove
    const kit = await H.ev(P.s, `(async () => {
      const lc = window.__lc, S = lc.S, wait = (ms) => new Promise((r) => setTimeout(r, ms));
      lc.showTab('seq'); await wait(100);
      document.querySelector('#seqModes [data-mode="drums"]').click(); await wait(100);
      await lc.generateSeq(true); await wait(200);
      const q = S.seq;
      return { view: q.view, n: q.kit.notes.length, maxPitch: Math.max(...q.kit.notes.map((n) => n.pitch)), rollKit: lc.roll().kit, playing: lc.engine.playing, kitCount: lc.engine.tl.pats[0] && Object.keys(lc.engine.tl.pats[0].kit).length };
    })()`);
    check('Kit track: generated drum pattern on the pads', kit.view === 'kit' && kit.n > 4 && kit.maxPitch < 16 && kit.rollKit && kit.playing && kit.kitCount > 0, kit);
    const chain = await H.ev(P.s, `(async () => {
      const lc = window.__lc, S = lc.S, E = lc.engine, wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const a = S.seq.kit.notes.length;
      lc.loadSlot(1); await wait(50);
      const emptyB = S.seq.kit.notes.length === 0 && S.seq.slot === 1;
      await lc.generateSeq(true); await wait(100);
      document.getElementById('patChain').click(); await wait(100);
      const tl = E.tl;
      return { a, emptyB, b: S.seq.kit.notes.length, chain: S.seq.chain, pats: tl.pats.length, total: tl.total, steps: tl.pats.map((p) => p.steps), slots: [...document.querySelectorAll('#patSlots button')].map((b) => b.className) };
    })()`);
    check('pattern slots A/B + chain play one after another', chain.emptyB && chain.b > 0 && chain.chain && chain.pats === 2 && chain.total === chain.steps[0] + chain.steps[1], chain);
    const chance = await H.ev(P.s, `(async () => {
      const lc = window.__lc, S = lc.S, wait = (ms) => new Promise((r) => setTimeout(r, ms));
      document.getElementById('patChain').click(); lc.loadSlot(0); await wait(50);
      document.querySelector('#laneMode [data-lane="prob"]').click(); await wait(50);
      S.seq.kit.notes.forEach((n, i) => { if (i % 2 === 0) n.prob = 0.5; });
      lc.syncSeq();
      return { lane: lc.roll().lane, half: S.seq.kit.notes.filter((n) => n.prob === 0.5).length };
    })()`);
    check('Chance lane shown; notes carry a chance', chance.lane === 'prob' && chance.half > 0, chance);
    const groove = await H.ev(P.s, `(async () => {
      const lc = window.__lc, S = lc.S, E = lc.engine, wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const box = document.getElementById('grooveOn'); box.checked = true; box.dispatchEvent(new Event('change')); await wait(300);
      const r = { on: S.seq.groove, engine: E.seq.groove && E.seq.groove.off && E.seq.groove.off.length, label: document.getElementById('toast').textContent };
      box.checked = false; box.dispatchEvent(new Event('change'));
      return r;
    })()`);
    check('Groove taken from the loop drives the pattern', groove.on && groove.engine === 16, groove);

    // ---------------------------------------------------------------- best loops
    const best = await H.ev(P.s, `(async () => {
      const lc = window.__lc, S = lc.S;
      lc.showTab('loop');
      await lc.findBest();
      const rows = [...document.querySelectorAll('#bestList > *')];
      const first = S.loop.id;
      if (rows[1]) rows[1].click();
      return { rows: rows.length, shown: !document.getElementById('bestWrap').classList.contains('hidden'), changed: S.loop.id !== first, current: S.best && S.best.current, bpm: +S.loop.bpm.toFixed(2), beats: S.loop.beats };
    })()`, { timeout: 60000 });
    check('Best: ranked loops listed, picking one loads it', best.rows >= 2 && best.shown && best.changed && best.current === 1 && Math.abs(best.bpm - 124) < 0.1 && best.beats === 8, best);
    await H.ev(P.s, `document.getElementById('bestClose').click()`);

    // ---------------------------------------------------------------- exports: FLAC, ZIP, slice markers, kit MIDI, deterministic chance
    const ex = await H.ev(P.s, `(async () => {
      const lc = window.__lc, wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const t = () => document.getElementById('toast').textContent.replace('Show in folder', '');
      const out = {};
      document.getElementById('btnExport').click(); await wait(150);
      document.querySelector('#expFormat [data-fmt="flac"]').click(); await wait(50);
      out.flacOn = document.querySelector('#expFormat [data-fmt="flac"]').classList.contains('on');
      await lc.exportKind('loopdry'); out.flac = t();
      await lc.exportKind('slicemarks'); out.marks = t();
      const zip = document.getElementById('expZip'); zip.checked = true; zip.dispatchEvent(new Event('change'));
      await lc.exportKind('slices'); out.zip = t();
      zip.checked = false; zip.dispatchEvent(new Event('change'));
      document.querySelector('#expFormat [data-fmt="wav"]').click();
      await lc.exportKind('midi'); out.midi = t();
      await lc.exportKind('seqaudio'); await wait(400); await lc.exportKind('seqaudio'); out.seq = t();
      document.getElementById('exportMenu').classList.add('hidden');
      return out;
    })()`, { timeout: 240000 });
    await sleep(3000);
    const files = [];
    const walk = (d) => { for (const f of readdirSync(d)) { const p = `${d}/${f}`; if (statSync(p).isDirectory()) walk(p); else files.push(p); } };
    walk(OUT);
    const rel = files.map((f) => f.slice(OUT.length + 1));
    console.log(rel.map((f) => '    ' + f).join('\n'));
    const flac = files.find((f) => / - Loop\.flac$/.test(f));
    let flacInfo = null;
    if (flac) {
      try {
        const j = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', flac]).toString());
        execFileSync('ffmpeg', ['-v', 'error', '-xerror', '-i', flac, '-f', 'null', '-']);
        const s = j.streams[0];
        flacInfo = { codec: s.codec_name, sr: +s.sample_rate, ch: s.channels, bits: +s.bits_per_raw_sample, sec: +(+j.format.duration).toFixed(3), bpm: j.format.tags && (j.format.tags.BPM || j.format.tags.bpm) };
      } catch (e) { flacInfo = { error: String(e.message).slice(0, 200) }; }
    }
    check('FLAC export decodes cleanly at the loop’s exact length', ex.flacOn && flacInfo && flacInfo.codec === 'flac' && flacInfo.ch === 2 && Math.abs(flacInfo.sec - 8 * 60 / 124) < 0.002 && /^Saved/.test(ex.flac), { toast: ex.flac, flacInfo });
    const marked = files.find((f) => / - Loop \(\d+ slices\)\.wav$/.test(f));
    let cue = null;
    if (marked) {
      const b = readFileSync(marked);
      const find = (id) => { for (let o = 12; o + 8 <= b.length;) { const n = b.readUInt32LE(o + 4); if (b.toString('ascii', o, o + 4) === id) return o; o += 8 + n + (n & 1); } return -1; };
      const c = find('cue ');
      const l = find('LIST');
      cue = { points: c >= 0 ? b.readUInt32LE(c + 8) : 0, list: l >= 0 && b.toString('ascii', l + 8, l + 12) === 'adtl', labels: (b.toString('latin1').match(/Slice \d+/g) || []).length };
    }
    check('slice-marker WAV has cue points + labels', cue && cue.points >= 8 && cue.list && cue.labels >= cue.points, { file: marked && marked.slice(OUT.length + 1), cue });
    const zipFile = files.find((f) => f.endsWith('.zip'));
    let zipOk = null;
    if (zipFile) {
      try {
        const list = execFileSync('python3', ['-I', '-c', 'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; print("\\n".join(z.namelist()))', zipFile]).toString().trim().split('\n');
        zipOk = { n: list.length, wav: list.every((x) => x.endsWith('.flac')), first: list[0] }; // FLAC was the chosen format
      } catch (e) { zipOk = { error: String(e.message).slice(0, 200) }; }
    }
    check('slices as one ZIP (valid, every slice inside, in the chosen format)', zipOk && zipOk.n >= 8 && zipOk.wav && /^Saved/.test(ex.zip), { toast: ex.zip, zipOk });
    const kitMid = files.find((f) => / - Kit\.mid$/.test(f));
    let mid = null;
    if (kitMid) {
      const b = readFileSync(kitMid);
      const ons = [];
      for (let i = 0; i + 2 < b.length; i++) if ((b[i] & 0xf0) === 0x90 && b[i + 2] > 0 && b[i + 1] >= 36 && b[i + 1] < 52) ons.push(b[i + 1]);
      mid = { header: b.toString('ascii', 0, 4), notes: ons.length, range: [Math.min(...ons), Math.max(...ons)] };
    }
    check('Kit track exports as MIDI (pads on notes 36–51)', mid && mid.header === 'MThd' && mid.notes > 3 && mid.range[0] >= 36 && mid.range[1] <= 51, mid);
    const seqWavs = files.filter((f) => / - Sequencer( \(\d+\))?\.wav$/.test(f)).sort();
    // Chrome's offline renderer can round the last bit differently between runs; the pattern itself must match
    const pcm24 = (f) => { const b = readFileSync(f); let o = 12; while (b.toString('ascii', o, o + 4) !== 'data') o += 8 + b.readUInt32LE(o + 4); const n = b.readUInt32LE(o + 4) / 3; const out = new Int32Array(n); for (let i = 0; i < n; i++) out[i] = b.readIntLE(o + 8 + i * 3, 3); return out; };
    let maxDiff = -1;
    let energy = 0;
    if (seqWavs.length >= 2) {
      const a = pcm24(seqWavs[0]);
      const b = pcm24(seqWavs[seqWavs.length - 1]);
      maxDiff = a.length === b.length ? 0 : 1e9;
      for (let i = 0; i < Math.min(a.length, b.length); i++) { maxDiff = Math.max(maxDiff, Math.abs(a[i] - b[i])); energy += Math.abs(a[i]); }
    }
    check('patterns with chance render the same every export (within 2 LSB of 24-bit)', maxDiff >= 0 && maxDiff <= 2 && energy > 0, { files: seqWavs.length, maxDiffLsb: maxDiff });

    // ---------------------------------------------------------------- keyboard + screen-reader basics
    const kb = {};
    await H.ev(P.s, `(() => { window.__lc.engine.stop(); window.__lc.showTab('loop'); document.getElementById('tabbtn-loop').focus(); })()`);
    await H.key(P.s, 'ArrowRight', 'ArrowRight', 39);
    kb.tab = await H.ev(P.s, `({ active: window.__lc.S.activeTab, focus: document.activeElement.id, sel: document.getElementById('tabbtn-stems').getAttribute('aria-selected'), labelled: document.getElementById('tab-stems').getAttribute('aria-labelledby') })`);
    check('tabs: arrow keys move between tabs (tablist semantics)', kb.tab.active === 'stems' && kb.tab.focus === 'tabbtn-stems' && kb.tab.sel === 'true' && kb.tab.labelled === 'tabbtn-stems', kb.tab);
    await H.ev(P.s, `(() => { window.__lc.showTab('loop'); document.getElementById('wave').focus(); })()`);
    const w0 = await H.ev(P.s, `({ start: window.__lc.S.loop.start, beat: window.__lc.S.loop.len / window.__lc.S.loop.beats, beats: window.__lc.S.loop.beats })`);
    await H.key(P.s, 'ArrowLeft', 'ArrowLeft', 37);
    await sleep(400);
    const w1 = await H.ev(P.s, `({ start: window.__lc.S.loop.start, beats: window.__lc.S.loop.beats })`);
    await H.key(P.s, 'ArrowRight', 'ArrowRight', 39, 8); // Shift: longer by a beat
    await sleep(400);
    const w2 = await H.ev(P.s, `({ start: window.__lc.S.loop.start, beats: window.__lc.S.loop.beats })`);
    check('waveform: ← moves the loop a beat, Shift+→ adds a beat', Math.abs((w0.start - w1.start) / w0.beat - 1) < 0.02 && w1.beats === w0.beats && w2.beats === w0.beats + 1, { w0, w1, w2 });
    await H.ev(P.s, `window.__lc.undo(); window.__lc.undo();`);
    await H.ev(P.s, `(async () => { const lc = window.__lc; lc.showTab('seq'); document.querySelector('#seqModes [data-mode="melody"]').click(); await new Promise((r) => setTimeout(r, 200)); lc.engine.stop(); document.getElementById('roll').focus(); })()`);
    const n0 = await H.ev(P.s, `({ n: window.__lc.S.seq.notes.length, cur: window.__lc.roll().cur })`);
    await H.key(P.s, 'ArrowRight', 'ArrowRight', 39);
    const hadNote = await H.ev(P.s, `(() => { const r = window.__lc.roll(); return r.noteAt(r.cur.step, r.cur.pitch) >= 0; })()`);
    await H.key(P.s, 'Enter', 'Enter', 13);
    const n1 = await H.ev(P.s, `({ n: window.__lc.S.seq.notes.length, label: document.getElementById('roll').getAttribute('aria-valuetext') })`);
    await H.key(P.s, 'Enter', 'Enter', 13);
    const n2 = await H.ev(P.s, `window.__lc.S.seq.notes.length`);
    check('piano roll: arrows + Enter add and remove a note', n1.n === n0.n + (hadNote ? -1 : 1) && n2 === n0.n && /^Step 2,/.test(n1.label), { before: n0.n, after: n1.n, again: n2, label: n1.label });
    await H.ev(P.s, `(() => { window.__lc.showTab('fx'); document.getElementById('filterGraph').focus(); })()`);
    const f0 = await H.ev(P.s, `window.__lc.engine.fx.filter.freq`);
    await H.key(P.s, 'ArrowRight', 'ArrowRight', 39, 8);
    const f1 = await H.ev(P.s, `({ f: window.__lc.engine.fx.filter.freq, on: window.__lc.engine.fx.filter.on, txt: document.getElementById('filterGraph').getAttribute('aria-valuetext') })`);
    check('filter: Shift+→ raises the cutoff an octave', Math.abs(f1.f / f0 - 2) < 0.01 && f1.on && /kHz|Hz/.test(f1.txt), { f0, f1 });
    await H.ev(P.s, `document.getElementById('btnSettings').focus()`);
    await H.key(P.s, 'Enter', 'Enter', 13);
    await sleep(200);
    const inS = await H.ev(P.s, `document.getElementById('settings').contains(document.activeElement)`);
    await H.key(P.s, 'Escape', 'Escape', 27);
    await sleep(200);
    const backTo = await H.ev(P.s, `document.activeElement && document.activeElement.id`);
    check('dialogs: focus moves in on open, back to the button on Escape', inS && backTo === 'btnSettings', { inS, backTo });
    const aria = await H.ev(P.s, `(() => { const missing = [...document.querySelectorAll('button, input, select, canvas[tabindex]')].filter((el) => el.offsetParent !== null && !(el.getAttribute('aria-label') || el.textContent.trim() || el.title || (el.labels && el.labels.length) || el.closest('label'))); return { n: missing.length, ids: missing.slice(0, 8).map((e) => e.id || e.className || e.tagName) }; })()`);
    check('every visible control has a name for screen readers', aria.n === 0, aria);
  } finally {
    H.done();
  }
} catch (e) {
  console.log('E2E ERROR', e.stack || e.message);
  fails++;
}
console.log(`\nconsole errors/warnings: ${consoleIssues}`);
if (consoleIssues) fails++;
if (notes.length) console.log(`notes (not verifiable here): ${notes.length}`);
console.log(`\n${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
