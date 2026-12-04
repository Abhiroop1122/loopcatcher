import { launch, evalIn, prepExt } from './cdp.mjs';
import { mkdirSync, readdirSync, statSync, rmSync, writeFileSync } from 'node:fs';
const [SP, EXT] = process.argv.slice(2);
const OUT = `${SP}/e2e/out-extra`;
rmSync(OUT, { recursive: true, force: true }); mkdirSync(OUT, { recursive: true });
rmSync(`${SP}/e2e/profile-extra`, { recursive: true, force: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0, passes = 0;
const check = (n, c, i = '') => { console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${i !== '' ? '  — ' + (typeof i === 'string' ? i : JSON.stringify(i)) : ''}`); if (c) passes++; else fails++; };
const cdp = await launch({ chromePath: (process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'), userDataDir: `${SP}/e2e/profile-extra`, downloadDir: OUT });
const logs = [];
cdp.on((m) => {
  if (m.method === 'Runtime.exceptionThrown') logs.push(['EXCEPTION', m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text]);
  if (m.method === 'Runtime.consoleAPICalled' && (m.params.type === 'error' || m.params.type === 'warning')) logs.push([m.params.type, m.params.args.map((a) => a.value ?? a.description).join(' ')]);
});
async function attach(targetId) {
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  for (const d of ['Runtime', 'Page', 'DOM']) { try { await cdp.send(`${d}.enable`, {}, sessionId); } catch {} }
  return sessionId;
}
async function open(url) { const { targetId } = await cdp.send('Target.createTarget', { url }); return attach(targetId); }
async function waitFor(s, expr, ms = 10000) { const t0 = Date.now(); let v; while (Date.now() - t0 < ms) { v = await evalIn(cdp, s, expr); if (v) return v; await sleep(250); } return v; }
const key = async (s, k, code, vk, mods = 0, text) => {
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers: mods, text }, s);
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers: mods }, s);
};
const mouse = (s, type, x, y) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 }, s);

try {
  const { id: extId } = await cdp.send('Extensions.loadUnpacked', { path: prepExt(EXT, `${SP}/e2e/ext-extra`) });
  // ---------------------------------------------------------------- A. background service worker
  let sw = null;
  for (let i = 0; i < 20 && !sw; i++) {
    const { targetInfos } = await cdp.send('Target.getTargets');
    sw = targetInfos.find((t) => t.type === 'service_worker' && t.url.includes(extId));
    if (!sw) await sleep(250);
  }
  if (sw) {
    const s = await attach(sw.targetId);
    const beh = await evalIn(cdp, s, `chrome.sidePanel.getPanelBehavior().then((b) => b.openPanelOnActionClick)`);
    check('toolbar icon handled by Loopcatcher (opens the panel itself, grants activeTab)', beh === false, beh);
    const opts = await evalIn(cdp, s, `chrome.sidePanel.getOptions({}).then((o) => o.path || '')`);
    check('side panel page registered', /panel\/panel\.html$/.test(opts), opts);
    const cmds = await evalIn(cdp, s, `chrome.commands.getAll().then((c) => c.map((x) => x.name))`);
    check('keyboard commands registered', cmds.includes('_execute_action') && cmds.includes('grab-loop'), cmds);
  } else check('service worker running', false);

  // ---------------------------------------------------------------- setup
  const A = await open('http://127.0.0.1:8765/index.html');
  await sleep(1200);
  await evalIn(cdp, A, `document.getElementById('v').play()`);
  const P = await open(`chrome-extension://${extId}/panel/panel.html`);
  await sleep(1000);
  const tabA = await evalIn(cdp, P, `chrome.tabs.query({ url: 'http://127.0.0.1:8765/index.html' }).then((t) => t[0].id)`);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 400, height: 1000, deviceScaleFactor: 1, mobile: false }, P);
  await cdp.send('Page.navigate', { url: `chrome-extension://${extId}/panel/panel.html?tab=${tabA}` }, P);
  await waitFor(P, `(() => { const s = window.__lc && window.__lc.S.status; return s && s.buffered > 20; })()`, 35000);
  const ev = (e, o) => evalIn(cdp, P, e, o);

  // ---------------------------------------------------------------- B. every loop length
  const lens = await ev(`(async () => { const lc = window.__lc, out = {}; for (const b of [0.5, 1, 8]) { lc.setBars(b); await lc.doGrab('latest'); const L = lc.S.loop; out[b] = [L.beats, +(L.pcm.ch[0].length / L.pcm.sr).toFixed(3)]; } lc.setBars(2); await lc.doGrab('latest'); out[2] = [lc.S.loop.beats, +(lc.S.loop.pcm.ch[0].length / lc.S.loop.pcm.sr).toFixed(3)]; return out; })()`, { timeout: 60000 });
  const bar = 240 / 124;
  check('grab ½ / 1 / 2 / 8 bars', lens['0.5'][0] === 2 && Math.abs(lens['0.5'][1] - bar / 2) < 0.003 && lens['1'][0] === 4 && Math.abs(lens['1'][1] - bar) < 0.003 && lens['8'][0] === 32 && Math.abs(lens['8'][1] - 8 * bar) < 0.003 && lens['2'][0] === 8, lens);

  // ---------------------------------------------------------------- C. random + melody + warp pitch
  const rnd = await ev(`(async () => { const lc = window.__lc; const a = lc.S.loop.mediaStart; await lc.doGrab('random'); return [a, lc.S.loop.mediaStart, lc.S.loop.beats]; })()`);
  check('Random picks a different bar-aligned loop', rnd[1] != null && Math.abs(rnd[1] - rnd[0]) > 0.2 && rnd[2] === 8, rnd);
  const mel = await ev(`(async () => { const lc = window.__lc; await lc.doGrab('latest', { melody: true }); return { stems: !!lc.S.stems, mute: lc.S.stems && lc.S.stems.mute.drums, gain: lc.engine.stemGain.drums }; })()`);
  check('Melody = loop with drums muted', mel.stems && mel.mute && mel.gain === 0, mel);
  const wp = await ev(`(async () => {
    const lc = window.__lc, S = lc.S; const L0 = S.loop; const len0 = L0.pcm.ch[0].length, bpm0 = L0.bpm;
    document.getElementById('toolWarp').click();
    document.getElementById('warpBpm').value = String(bpm0.toFixed(2));
    const p = document.getElementById('warpPitch'); p.value = '3'; p.dispatchEvent(new Event('input'));
    document.getElementById('warpApply').click();
    for (let i = 0; i < 80 && S.loop === L0; i++) await new Promise((r) => setTimeout(r, 100));
    const L = S.loop; let diff = 0; for (let i = 0; i < len0; i += 97) diff += Math.abs(L.pcm.ch[0][i] - L0.pcm.ch[0][i]);
    const out = { edited: L.edited, sameLen: L.pcm.ch[0].length === len0, bpm: +L.bpm.toFixed(2), bpm0: +bpm0.toFixed(2), changed: diff > 1, label: document.getElementById('warpPitchVal').textContent };
    lc.undo(); document.getElementById('toolWarp').click();
    return out;
  })()`);
  check('Warp pitch +3 st keeps length and tempo', wp.edited && wp.sameLen && wp.bpm === wp.bpm0 && wp.changed && wp.label === '+3 st', wp);

  // ---------------------------------------------------------------- D. keyboard shortcuts in the panel
  await ev(`document.activeElement && document.activeElement.blur(), window.__lc.engine.stop()`);
  await key(P, ' ', 'Space', 32, 0, ' ');
  await sleep(150);
  const p1 = await ev(`window.__lc.engine.playing`);
  await key(P, ' ', 'Space', 32, 0, ' ');
  await sleep(150);
  const p2 = await ev(`window.__lc.engine.playing`);
  check('Space plays / stops', p1 === true && p2 === false, [p1, p2]);
  const r0 = await ev(`window.__lc.S.recent.length`);
  await key(P, 'g', 'KeyG', 71, 0, 'g');
  const r1 = await waitFor(P, `window.__lc.S.recent.length > ${r0} && !window.__lc.S.busy ? window.__lc.S.recent.length : 0`, 10000);
  check('G grabs a loop', r1 === r0 + 1, `${r0} → ${r1}`);
  const id0 = await ev(`window.__lc.S.loop.id`);
  await key(P, 'z', 'KeyZ', 90, 2);
  await sleep(150);
  const idU = await ev(`window.__lc.S.loop && window.__lc.S.loop.id`);
  await key(P, 'Z', 'KeyZ', 90, 10);
  await sleep(150);
  const idR = await ev(`window.__lc.S.loop && window.__lc.S.loop.id`);
  check('Ctrl/Cmd+Z undo, Shift+Ctrl/Cmd+Z redo', idU !== id0 && idR === id0, [id0, idU, idR]);

  // ---------------------------------------------------------------- E. slice pads from the keyboard
  await ev(`window.__lc.showTab('pads')`);
  await key(P, '1', 'Digit1', 49, 0, '1');
  const hit = await ev(`document.getElementById('pads').children[0].classList.contains('hit')`);
  check('pad key 1 triggers slice 1', hit === true);
  await ev(`window.__lc.showTab('loop')`);

  // ---------------------------------------------------------------- F. one-shot from the track, drums only
  const shot = await ev(`(async () => { const lc = window.__lc; lc.showTab('seq'); document.querySelector('#shotSrcChips [data-src="drums"]').click(); await lc.shotFrom('track'); const sh = lc.S.shot; return sh && { kind: sh.kind, where: sh.where, len: +((sh.b - sh.a) / sh.win.sr).toFixed(3), info: document.getElementById('shotInfo').textContent }; })()`, { timeout: 30000 });
  check('one-shot from the whole track, drums stem', shot && shot.kind === 'drums' && shot.where === 'track' && shot.len > 0.05, shot);
  await ev(`document.querySelector('#shotSrcChips [data-src="full"]').click()`);

  // ---------------------------------------------------------------- G. every sequencer mode × sound
  const seq = await ev(`(async () => {
    const lc = window.__lc, res = {};
    for (const mode of ['melody', 'chords', 'rhythm']) for (const inst of ['oneshot', 'pluck', 'pad', '808']) {
      document.querySelector('#seqModes [data-mode="' + mode + '"]').click();
      document.querySelector('#seqInst [data-inst="' + inst + '"]').click();
      await new Promise((r) => setTimeout(r, 120));
      await lc.generateSeq(true);
      await new Promise((r) => setTimeout(r, 250));
      res[mode + '/' + inst] = lc.S.seq.notes.length;
    }
    const sw = document.getElementById('sSwing'); sw.value = '40'; sw.dispatchEvent(new Event('input'));
    document.getElementById('octUp').click();
    return { res, swing: +lc.engine.seq.swing.toFixed(3), oct: lc.engine.seq.octave, playing: lc.engine.playing };
  })()`, { timeout: 60000 });
  check('all 12 mode × sound combinations generate and play', Object.values(seq.res).every((n) => n > 0) && Object.keys(seq.res).length === 12 && seq.playing, seq.res);
  check('swing + octave controls reach the engine', seq.swing === +(0.4 * 0.66).toFixed(3) && seq.oct === 1, { swing: seq.swing, oct: seq.oct });
  await ev(`document.getElementById('octDown').click()`);

  // ---------------------------------------------------------------- H. effects UI
  const fx1 = await ev(`(async () => {
    const lc = window.__lc, e = lc.engine; lc.showTab('fx');
    document.getElementById('fxClear').click();
    const out = {};
    for (const [id, k] of [['fxSatOn', 'sat'], ['fxDelOn', 'delay'], ['fxRevOn', 'reverb'], ['fxFiltOn', 'filter']]) { const c = document.getElementById(id); c.checked = true; c.dispatchEvent(new Event('change')); out[k] = e.fx[k].on; }
    for (const d of document.querySelectorAll('.dice')) d.click();
    out.diceAllOn = ['sat', 'delay', 'reverb', 'filter'].every((k) => e.fx[k].on);
    const names = new Set(); for (let i = 0; i < 9; i++) { document.getElementById('autoNext').click(); names.add(e.fx.filter.auto.preset); }
    out.sweeps = names.size;
    const bars = new Set(); for (let i = 0; i < 4; i++) { document.getElementById('autoBars').click(); bars.add(e.fx.filter.auto.bars); }
    out.sweepBars = [...bars].sort((a, b) => a - b);
    const off = document.getElementById('fxOn'); off.checked = false; off.dispatchEvent(new Event('change'));
    out.bypassed = !e.fx.enabled && e.chain.bypass.gain.value >= 0 ;
    off.checked = true; off.dispatchEvent(new Event('change'));
    out.enabledAgain = e.fx.enabled;
    await new Promise((r) => setTimeout(r, 300));
    return out;
  })()`);
  check('effect switches + dice', fx1.sat && fx1.delay && fx1.reverb && fx1.filter && fx1.diceAllOn, fx1);
  check('all 9 filter sweeps + 1/2/4/8-bar lengths', fx1.sweeps === 9 && JSON.stringify(fx1.sweepBars) === '[1,2,4,8]', fx1);
  check('FX on/off bypass', fx1.bypassed && fx1.enabledAgain);
  // filter graph drag
  const g = await ev(`(() => { const c = document.getElementById('filterGraph'); c.scrollIntoView({ block: 'center' }); const r = c.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, f: window.__lc.engine.fx.filter.freq }; })()`);
  await sleep(100);
  await mouse(P, 'mousePressed', g.x + g.w * 0.3, g.y + g.h * 0.6);
  await mouse(P, 'mouseMoved', g.x + g.w * 0.6, g.y + g.h * 0.3);
  await mouse(P, 'mouseReleased', g.x + g.w * 0.6, g.y + g.h * 0.3);
  const f2 = await ev(`({ f: window.__lc.engine.fx.filter.freq, q: window.__lc.engine.fx.filter.q, on: window.__lc.engine.fx.filter.on })`);
  check('dragging the filter graph sets cutoff + resonance', f2.on && f2.f !== g.f && f2.f > 300 && f2.q > 1, { before: g.f, after: f2 });
  // wildness knob drag
  const k = await ev(`(() => { const el = document.getElementById('knobWild'); el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: window.__lc.S.wild }; })()`);
  await sleep(100);
  await mouse(P, 'mousePressed', k.x, k.y);
  await mouse(P, 'mouseMoved', k.x, k.y - 40);
  await mouse(P, 'mouseReleased', k.x, k.y - 40);
  const w2 = await ev(`({ w: window.__lc.S.wild, label: document.getElementById('wildVal').textContent })`);
  check('Wildness knob drag', w2.w > k.w + 0.2, `${k.w.toFixed(2)} → ${w2.w.toFixed(2)} (${w2.label})`);
  const pr = await ev(`(async () => {
    const lc = window.__lc;
    document.getElementById('presetSave').click();
    document.getElementById('presetName').value = 'My Test Chain';
    document.getElementById('presetSaveOk').click();
    const saved = { n: lc.S.userPresets.length, sel: document.getElementById('presetSel').selectedOptions[0].textContent };
    document.getElementById('presetDelete').click();
    return { saved, after: lc.S.userPresets.length };
  })()`);
  check('save + delete a preset', pr.saved.n === 1 && pr.saved.sel === 'My Test Chain' && pr.after === 0, pr);

  // ---------------------------------------------------------------- I. settings + every export type
  const exp = await ev(`(async () => {
    const lc = window.__lc, out = {};
    const set = (id, v) => { const el = document.getElementById(id); el.value = v; el.dispatchEvent(new Event('change')); };
    set('setBits', '16'); set('setRate', '48000');
    lc.applyPreset(2); // Dub Space: delay + reverb + filter
    if (!lc.S.seq.notes.length) await lc.generateSeq(true);
    lc.showTab('pads');
    for (const k of ['loopfx', 'looptail', 'loopdry', 'mix', 'stems', 'slices', 'midi', 'seqaudio']) {
      await lc.exportKind(k);
      out[k] = document.getElementById('toast').textContent.replace('Show in folder', '');
    }
    lc.showTab('stems');
    await new Promise((r) => setTimeout(r, 200));
    document.querySelectorAll('#stemRows .stem .dl')[1].click();
    await new Promise((r) => setTimeout(r, 1500));
    out.stemBtn = document.getElementById('toast').textContent.replace('Show in folder', '');
    document.getElementById('btnSettings').click();
    document.getElementById('logExport').click();
    await new Promise((r) => setTimeout(r, 800));
    out.logItems = document.querySelectorAll('#logList .log-item').length;
    document.getElementById('settingsClose').click();
    set('setBits', '24'); set('setRate', '0');
    return out;
  })()`, { timeout: 300000 });
  console.log(JSON.stringify(exp));
  const allSaved = ['loopfx', 'looptail', 'loopdry', 'mix', 'stems', 'slices', 'midi', 'seqaudio'].every((k) => /^Saved \d+ file/.test(exp[k]));
  check('every export type saves', allSaved, Object.fromEntries(Object.entries(exp).map(([k, v]) => [k, String(v).slice(0, 24)])));
  check('single-stem button + sample log', /Saved the Bass stem/.test(exp.stemBtn) && exp.logItems > 3, { stem: exp.stemBtn, log: exp.logItems });

  // ---------------------------------------------------------------- J. new track → banner → second song (100 BPM, D major)
  await ev(`window.__lc.engine.stop()`);
  await evalIn(cdp, A, `(() => { const v = document.getElementById('v'); navigator.mediaSession.metadata = new MediaMetadata({ title: 'Second Song', artist: 'Test Channel' }); v.src = 'track2.wav'; return v.play().then(() => 1); })()`);
  const ban = await waitFor(P, `(() => { const b = document.getElementById('banner'); return !b.classList.contains('hidden') ? document.getElementById('bannerText').textContent : null; })()`, 8000);
  check('"New track loaded" banner appears', !!ban && /QA Groove/.test(ban), ban);
  await ev(`document.getElementById('bannerKeep').click()`);
  const kept = await ev(`({ hidden: document.getElementById('banner').classList.contains('hidden'), title: window.__lc.S.loop.source.title })`);
  check('"Keep my loop" keeps it', kept.hidden && kept.title === 'QA Groove', kept);
  await waitFor(P, `(() => { const s = window.__lc.S.status; return s && s.source.title === 'Second Song' && s.playing; })()`, 5000);
  await sleep(13000);
  const t2 = await ev(`window.__lc.doGrab('latest').then(() => { const L = window.__lc.S.loop; return { bpm: +L.bpm.toFixed(2), key: L.key.name, title: L.source.title, beats: L.beats }; })`, { timeout: 30000 });
  check('second song: 100 BPM, D major, correct title', Math.abs(t2.bpm - 100) < 0.1 && t2.key === 'D major' && t2.title === 'Second Song' && t2.beats === 8, t2);
  await evalIn(cdp, A, `(() => { const v = document.getElementById('v'); navigator.mediaSession.metadata = new MediaMetadata({ title: 'QA Groove', artist: 'Test Channel' }); v.src = 'track.wav'; return v.play().then(() => 1); })()`);
  const ban2 = await waitFor(P, `!document.getElementById('banner').classList.contains('hidden')`, 8000);
  await ev(`document.getElementById('bannerFresh').click()`);
  const fresh = await ev(`({ loop: window.__lc.S.loop, shot: window.__lc.S.shot, hidden: document.getElementById('banner').classList.contains('hidden') })`);
  check('"Start fresh" clears the loop', ban2 && fresh.loop === null && fresh.shot === null && fresh.hidden, fresh);

  // ---------------------------------------------------------------- K. clear / undo, recents, pop-out
  const cu = await ev(`(async () => { const lc = window.__lc; lc.undo(); const restored = !!lc.S.loop; document.getElementById('btnClear').click(); const cleared = lc.S.loop === null; document.getElementById('btnUndo').click(); return { restored, cleared, back: !!lc.S.loop }; })()`);
  check('Clear + Undo', cu.restored && cu.cleared && cu.back, cu);
  const rc = await ev(`(async () => { const lc = window.__lc; const before = lc.S.recent.length; document.getElementById('recentClear').click(); await new Promise((r) => setTimeout(r, 300)); return { before, after: lc.S.recent.length, hidden: document.getElementById('recentWrap').classList.contains('hidden') }; })()`);
  check('Clear recent loops', rc.before >= 5 && rc.after === 0 && rc.hidden, rc);
  await ev(`document.getElementById('btnSettings').click(), document.getElementById('btnPopout').click(), document.getElementById('settingsClose').click()`);
  await sleep(1200);
  const { targetInfos } = await cdp.send('Target.getTargets');
  const pop = targetInfos.filter((t) => t.type === 'page' && t.url.includes('/panel/panel.html?tab='));
  check('"Open in a full tab" opens a second panel', pop.length >= 2, pop.map((t) => t.url.split('/panel/')[1]));

  // ---------------------------------------------------------------- L. unsure key: "?" mark + stepping through likely keys
  const doc = await cdp.send('DOM.getDocument', {}, P);
  const fq = await cdp.send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: '#fileInput' }, P);
  await cdp.send('DOM.setFileInputFiles', { nodeId: fq.nodeId, files: [`${SP}/e2e/site/track3.wav`] }, P);
  await waitFor(P, `(() => { const L = window.__lc.S.loop; return L && L.source.title === 'track3'; })()`, 15000);
  const uk = await ev(`(() => { const el = document.getElementById('keyVal'); return { text: el.textContent, unsure: el.classList.contains('unsure'), title: el.title, alt: window.__lc.S.loop.key.alt && window.__lc.S.loop.key.alt.short, toast: document.getElementById('toast').textContent }; })()`);
  check('ambiguous key is marked "?" with the alternative', /\?$/.test(uk.text) && uk.unsure && /could also be/.test(uk.title) && /Not sure about the key/.test(uk.toast), uk);
  const k1 = await ev(`(() => { const el = document.getElementById('keyVal'); el.click(); return { text: el.textContent, unsure: el.classList.contains('unsure'), name: window.__lc.S.loop.key.name, toast: document.getElementById('toast').textContent }; })()`);
  check('clicking KEY picks the next likely key', k1.text === uk.alt && !k1.unsure && /Key set to/.test(k1.toast), k1);
  const seqCtx = await ev(`(() => { window.__lc.showTab('seq'); const t = document.getElementById('seqContext').textContent; window.__lc.showTab('loop'); return t; })()`);
  check('sequencer follows the chosen key', seqCtx.includes(k1.name), seqCtx);
  let cycled = '';
  for (let i = 0; i < 3 && !/\?$/.test(cycled); i++) cycled = await ev(`(() => { const el = document.getElementById('keyVal'); el.click(); return el.textContent; })()`);
  check('cycling returns to the detected key', cycled === uk.text, `${uk.text} → ${k1.text} → … → ${cycled}`);

  // ---------------------------------------------------------------- files
  await sleep(2000);
  const files = [];
  const walk = (d) => { for (const f of readdirSync(d)) { const p = `${d}/${f}`; if (statSync(p).isDirectory()) walk(p); else files.push(p.slice(OUT.length + 1)); } };
  walk(OUT);
  writeFileSync(`${SP}/e2e/extra-files.txt`, files.join('\n'));
  check('export files on disk', files.length === 28 && !files.some((f) => f.endsWith('.crdownload')), `${files.length} files`);
} catch (e) { console.log('E2E ERROR', e.stack || e.message); fails++; }
finally {
  console.log(`\nconsole errors/warnings: ${logs.length}`);
  for (const l of logs.slice(0, 20)) console.log('  ', l[0], String(l[1]).slice(0, 300));
  if (logs.length) fails++;
  cdp.close();
  console.log(`\n${passes} passed, ${fails} failed`);
  process.exit(fails ? 1 : 0);
}
