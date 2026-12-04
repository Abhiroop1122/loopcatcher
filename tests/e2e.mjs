import { launch, evalIn, prepExt } from './cdp.mjs';
import { writeFileSync, mkdirSync, readdirSync, statSync, rmSync } from 'node:fs';
const [SP, EXT] = process.argv.slice(2);
const OUT = `${SP}/e2e/out`, SHOTS = `${SP}/e2e/shots`;
rmSync(OUT, { recursive: true, force: true }); mkdirSync(OUT, { recursive: true }); mkdirSync(SHOTS, { recursive: true });
rmSync(`${SP}/e2e/profile`, { recursive: true, force: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0, passes = 0;
const check = (name, cond, info = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${info !== '' ? '  — ' + (typeof info === 'string' ? info : JSON.stringify(info)) : ''}`);
  if (cond) passes++; else fails++;
};
const cdp = await launch({ chromePath: (process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'), userDataDir: `${SP}/e2e/profile`, downloadDir: OUT });
const logs = [];
cdp.on((m) => {
  if (m.method === 'Runtime.exceptionThrown') logs.push(['EXCEPTION', m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text]);
  if (m.method === 'Runtime.consoleAPICalled' && (m.params.type === 'error' || m.params.type === 'warning')) logs.push([m.params.type, m.params.args.map((a) => a.value ?? a.description).join(' ')]);
  if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') logs.push(['LOG', m.params.entry.text + ' ' + (m.params.entry.url || '')]);
});
async function open(url) {
  const { targetId } = await cdp.send('Target.createTarget', { url });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  for (const d of ['Runtime', 'Log', 'Page', 'DOM']) await cdp.send(`${d}.enable`, {}, sessionId);
  return { targetId, sessionId };
}
const ev = (sess, expr, opts) => evalIn(cdp, sess, expr, opts);
async function waitFor(sess, expr, ms = 10000) {
  const t0 = Date.now();
  let v;
  while (Date.now() - t0 < ms) { v = await ev(sess, expr); if (v) return v; await sleep(250); }
  return v;
}
async function shot(sess, name) {
  const r = await cdp.send('Page.captureScreenshot', { format: 'png' }, sess);
  writeFileSync(`${SHOTS}/${name}.png`, Buffer.from(r.data, 'base64'));
}
const ST = `(() => { const s = window.__lc && window.__lc.S.status; return s ? { listening: s.listening, buffered: +s.buffered.toFixed(2), ctx: s.ctxState, capturing: s.capturing, worklet: s.worklet, ad: s.ad, title: s.source && s.source.title, playing: s.playing } : null; })()`;

try {
  const { id: extId } = await cdp.send('Extensions.loadUnpacked', { path: prepExt(EXT, `${SP}/e2e/ext-main`) });
  const pageA = await open('http://127.0.0.1:8765/index.html');
  await sleep(1200);
  check('test video plays', (await ev(pageA.sessionId, `document.getElementById('v').play().then(() => 'ok').catch(e => e.message)`)) === 'ok');
  const panel = await open(`chrome-extension://${extId}/panel/panel.html`);
  await sleep(1000);
  const tabA = await ev(panel.sessionId, `chrome.tabs.query({ url: 'http://127.0.0.1:8765/index.html' }).then((t) => t[0] && t[0].id)`);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 400, height: 1000, deviceScaleFactor: 2, mobile: false }, panel.sessionId);
  const PANEL_URL = `chrome-extension://${extId}/panel/panel.html?tab=${tabA}`;
  await cdp.send('Page.navigate', { url: PANEL_URL }, panel.sessionId);
  await sleep(1200);
  await shot(panel.sessionId, '00-first-run');

  // ---------------------------------------------------------------- 1. listening
  await waitFor(panel.sessionId, `(() => { const s = window.__lc && window.__lc.S.status; return s && s.buffered > 12; })()`, 25000);
  const st = await ev(panel.sessionId, ST);
  check('listening via AudioWorklet', st && st.listening && st.capturing && st.worklet && st.ctx === 'running', st);
  check('source title from Media Session', st && st.title === 'QA Groove', st && st.title);
  const ui1 = await ev(panel.sessionId, `({ sub: document.getElementById('grabSub').textContent, state: document.getElementById('statusText').textContent, buf: document.getElementById('bufferText').textContent, live: document.getElementById('listenBar').classList.contains('live') })`);
  check('listen bar + grab readiness', /bar/.test(ui1.sub) && ui1.state === 'Listening' && ui1.live && /\d+ s/.test(ui1.buf), ui1);
  await shot(panel.sessionId, '01-listening');

  // ---------------------------------------------------------------- 2. YouTube ad skipping
  await ev(pageA.sessionId, `window.setAd(true)`);
  await sleep(600);
  const b0 = (await ev(panel.sessionId, ST)).buffered;
  await sleep(2500);
  const adSt = await ev(panel.sessionId, ST);
  const adText = await ev(panel.sessionId, `document.getElementById('statusText').textContent`);
  check('ad audio is not recorded', adSt.ad === true && adSt.buffered - b0 < 0.3 && /Ad playing/.test(adText), `${b0} → ${adSt.buffered} s, "${adText}"`);
  await ev(pageA.sessionId, `window.setAd(false)`);
  await sleep(9500);
  const afterAd = await ev(panel.sessionId, ST);
  check('recording resumes after the ad', afterAd.ad === false && afterAd.buffered > adSt.buffered + 8, `${afterAd.buffered} s`);

  // ---------------------------------------------------------------- 3. grab
  const g = await ev(panel.sessionId, `window.__lc.doGrab('latest').then(() => {
    const L = window.__lc.S.loop; if (!L) return null;
    const c = L.pcm.ch[0], h = L.hist.ch[0], sr = L.pcm.sr;
    let pk = 0; for (let i = 0; i < 0.05 * sr; i++) pk = Math.max(pk, Math.abs(c[i]));
    let first = -1; for (let i = 0; i < 0.05 * sr; i++) if (Math.abs(c[i]) > 0.3 * pk) { first = i; break; }
    const wrapErr = Math.abs((c[0] - c[c.length - 1]) - (h[L.start] - h[L.start - 1]));
    return { bpm: L.bpm, key: L.key.name, beats: L.beats, sec: c.length / sr, ms: L.mediaStart, me: L.mediaEnd, playing: window.__lc.engine.playing,
      firstHitMs: first / sr * 1000, wrapErr, info: document.getElementById('loopInfo').textContent, recent: window.__lc.S.recent.length };
  })`);
  console.log('grab:', JSON.stringify(g));
  check('grab: tempo 124', g && Math.abs(g.bpm - 124) < 0.1, g && g.bpm);
  check('grab: key F# minor', g && g.key === 'F# minor', g && g.key);
  check('grab: exactly 2 bars', g && g.beats === 8 && Math.abs(g.sec - 8 * 60 / 124) < 0.002, g && g.sec);
  check('grab: downbeat hit at the very start (DAW-aligned)', g && g.firstHitMs >= 0 && g.firstHitMs < 3, g && `${g.firstHitMs.toFixed(2)} ms`);
  check('grab: wrap reproduces the source transition', g && g.wrapErr < 1e-4, g && g.wrapErr.toExponential(1));
  check('grab: media timestamps', g && g.ms != null && g.me > g.ms, g && `${g.ms} → ${g.me}`);
  check('grab: loop playing + added to recent', g && g.playing && g.recent === 1 && /seamless/.test(g.info), g && g.info);
  check('grab: auto-paused the video', (await ev(pageA.sessionId, `document.getElementById('v').paused`)) === true);
  await sleep(500);
  const rms = await ev(panel.sessionId, `(() => { const a = window.__lc.engine.analyser; const b = new Float32Array(a.fftSize); a.getFloatTimeDomainData(b); let s = 0, pk = 0; for (const v of b) { s += v*v; pk = Math.max(pk, Math.abs(v)); } return { rms: Math.sqrt(s / b.length), pk }; })()`);
  check('panel audio output (non-silent, under 1.0)', rms.rms > 0.01 && rms.pk <= 1, rms);
  await shot(panel.sessionId, '02-grabbed');

  // ---------------------------------------------------------------- 4. edits, undo/redo, tap
  const ed = await ev(panel.sessionId, `(async () => {
    const lc = window.__lc, S = lc.S, r = {};
    const wait = (ms) => new Promise((res) => setTimeout(res, ms));
    lc.setBars(4); r.bars4 = S.loop.beats;
    const s0 = S.loop.start; document.getElementById('nudgeL').click(); r.nudge = Math.round((s0 - S.loop.start) / (S.loop.len / S.loop.beats) * 100) / 100;
    document.getElementById('bpmDouble').click(); r.dbl = [S.loop.beats, Math.round(lc.engine.bpm())];
    document.getElementById('bpmHalf').click(); r.half = [S.loop.beats, Math.round(lc.engine.bpm())];
    document.getElementById('toolWarp').click();
    document.getElementById('warpBpm').value = '120';
    document.getElementById('warpApply').click();
    for (let i = 0; i < 60 && (S.busy || !S.loop.edited); i++) await wait(100);
    r.warped = [Math.round(lc.engine.bpm() * 100) / 100, S.loop.edited];
    lc.undo(); r.undone = [Math.round(lc.engine.bpm() * 100) / 100, S.loop.edited];
    lc.redo(); r.redone = [Math.round(lc.engine.bpm() * 100) / 100, S.loop.edited];
    lc.undo();
    document.getElementById('toolWarp').click();
    lc.applyTap(62.4); r.tap = [Math.round(lc.engine.bpm() * 10) / 10, S.loop.beats, Math.round(S.loop.pcm.ch[0].length / S.loop.pcm.sr * 100) / 100];
    lc.undo(); r.afterTapUndo = Math.round(lc.engine.bpm() * 10) / 10;
    lc.showTab('pads'); r.slices = S.slices.points.length;
    document.querySelector('#sliceModes [data-mode="onsets"]').click(); r.onsetSlices = S.slices.points.length;
    document.getElementById('sliceChop').click(); r.chopped = S.loop.edited;
    lc.undo();
    lc.setBars(2); r.back = S.loop.beats;
    return r;
  })()`);
  console.log('edits:', JSON.stringify(ed));
  check('bars → 4', ed.bars4 === 16);
  check('shift one beat', ed.nudge === 1, ed.nudge);
  check('½ / ×2', ed.dbl[0] === 32 && ed.dbl[1] === 248 && ed.half[0] === 16 && ed.half[1] === 124, ed);
  check('warp to 120 BPM', ed.warped[0] === 120 && ed.warped[1] === true, ed.warped);
  check('undo / redo', ed.undone[0] === 124 && !ed.undone[1] && ed.redone[0] === 120 && ed.redone[1], { undone: ed.undone, redone: ed.redone });
  check('tap tempo: half time keeps the audio, relabels the beats', ed.tap[0] === 62 && ed.tap[1] === 8 && Math.abs(ed.tap[2] - 16 * 60 / 124) < 0.01 && ed.afterTapUndo === 124, ed.tap);
  check('slices (grid + at each hit)', ed.slices === 16 && ed.onsetSlices >= 4, `${ed.slices} / ${ed.onsetSlices}`);
  check('chop + undo back to 2 bars', ed.chopped === true && ed.back === 8);
  await shot(panel.sessionId, '03-slices');
  await ev(panel.sessionId, `window.__lc.showTab('loop')`);

  // ---------------------------------------------------------------- 5. stems + carry over edits
  const stems = await ev(panel.sessionId, `(async () => { const lc = window.__lc; lc.showTab('stems'); const t = performance.now(); const ok = await lc.separateStems(); const s = lc.S.stems; const rms = (p) => { let x = 0; for (const v of p.ch[0]) x += v*v; return Math.sqrt(x / p.ch[0].length); }; return { ok, ms: Math.round(performance.now() - t), rms: s && Object.fromEntries(Object.entries(s.pcm).map(([k, p]) => [k, Math.round(rms(p) * 1000) / 1000])), rows: document.querySelectorAll('#stemRows .stem').length }; })()`);
  check('stems separated', stems.ok && stems.rows === 4 && Object.values(stems.rms).every((v) => v > 0.005), stems);
  await sleep(300);
  await shot(panel.sessionId, '04-stems');
  const carry = await ev(panel.sessionId, `(async () => {
    const lc = window.__lc, S = lc.S;
    document.querySelectorAll('#stemRows .stem')[0].querySelector('.m').click();
    const muted = lc.engine.stemGain.drums === 0;
    lc.showTab('loop');
    document.getElementById('nudgeR').click();
    for (let i = 0; i < 80 && !(S.stems && S.stems.loopId === S.loop.id); i++) await new Promise((r) => setTimeout(r, 100));
    return { muted, carried: !!(S.stems && S.stems.loopId === S.loop.id), drumsMuted: !!(S.stems && S.stems.mute.drums), gain: lc.engine.stemGain.drums };
  })()`);
  check('stems + mute survive an edit', carry.muted && carry.carried && carry.drumsMuted && carry.gain === 0, carry);
  await ev(panel.sessionId, `(() => { window.__lc.undo(); window.__lc.showTab('stems'); document.getElementById('btnStemReset').click(); })()`);

  // ---------------------------------------------------------------- 6. sequencer + piano roll mouse editing
  const sq = await ev(panel.sessionId, `(async () => { const lc = window.__lc; lc.showTab('seq'); await lc.shotFrom('loop'); await lc.generateSeq(true); const sh = lc.S.shot; return { shot: sh && { len: (sh.b - sh.a) / sh.win.sr, root: sh.root }, notes: lc.S.seq.notes.length, enabled: lc.engine.seq.enabled, playing: lc.engine.playing, ctx: document.getElementById('seqContext').textContent }; })()`);
  check('one-shot picked', sq.shot && sq.shot.len > 0.05 && sq.shot.len <= 1.01, sq.shot);
  check('pattern generated + playing', sq.notes > 0 && sq.enabled && sq.playing && /F# minor/.test(sq.ctx), sq.ctx);
  const geo = await ev(panel.sessionId, `(async () => {
    const lc = window.__lc, roll = lc.roll(), S = lc.S;
    const steps = S.seq.bars * 16;
    const n = S.seq.notes.find((x) => x.step + x.len + 2 <= steps && !S.seq.notes.some((o) => o !== x && o.pitch === x.pitch && o.step < x.step + x.len + 3 && o.step + o.len > x.step));
    if (!n) return null;
    window.__testNote = n;
    const c = document.getElementById('roll');
    c.scrollIntoView({ block: 'center' });
    const wrap = document.getElementById('rollWrap');
    wrap.scrollTop = Math.max(0, (roll.high - n.pitch) * 11 - 80);
    await new Promise((r) => setTimeout(r, 120));
    const rect = c.getBoundingClientRect();
    const cw = (c.clientWidth - 30) / steps;
    return { x: rect.left + 30 + (n.step + 0.3) * cw, y: rect.top + (roll.high - n.pitch) * 11 + 5.5, cw, step: n.step, count: S.seq.notes.length };
  })()`);
  if (geo) {
    const mouse = (type, x, y) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 }, panel.sessionId);
    await mouse('mousePressed', geo.x, geo.y);
    for (let k = 1; k <= 4; k++) await mouse('mouseMoved', geo.x + (2 * geo.cw * k) / 4, geo.y);
    await mouse('mouseReleased', geo.x + 2 * geo.cw, geo.y);
    await sleep(150);
    const moved = await ev(panel.sessionId, `window.__testNote.step`);
    check('piano roll: drag moves a note', moved === geo.step + 2, `${geo.step} → ${moved}`);
    await mouse('mousePressed', geo.x + 2 * geo.cw, geo.y);
    await mouse('mouseReleased', geo.x + 2 * geo.cw, geo.y);
    await sleep(150);
    const del = await ev(panel.sessionId, `({ gone: !window.__lc.S.seq.notes.includes(window.__testNote), count: window.__lc.S.seq.notes.length, edited: window.__lc.S.seq.edited })`);
    check('piano roll: click deletes a note', del.gone && del.count === geo.count - 1 && del.edited, del);
  } else check('piano roll test note found', false);
  const chords = await ev(panel.sessionId, `(async () => { window.__lc.generateSeq(true); await new Promise(r => setTimeout(r, 200)); document.querySelector('#seqModes [data-mode="chords"]').click(); await new Promise(r => setTimeout(r, 300)); document.querySelector('#seqInst [data-inst="pad"]').click(); await new Promise(r => setTimeout(r, 400)); return window.__lc.S.seq.notes.length; })()`);
  check('chords mode', chords > 0, chords);
  await sleep(300);
  await shot(panel.sessionId, '05-sequencer');

  // ---------------------------------------------------------------- 7. effects
  const fx = await ev(panel.sessionId, `(async () => { const lc = window.__lc; lc.showTab('fx'); lc.applyPreset(4); await new Promise(r => setTimeout(r, 900)); const f = lc.engine.chain.filter.frequency.value; await new Promise(r => setTimeout(r, 500)); return { fx: lc.engine.fx, f, f2: lc.engine.chain.filter.frequency.value, count: document.getElementById('fxCount').textContent }; })()`);
  check('preset applied (Acid Swirl)', fx.fx.filter.auto.preset === 'acid' && fx.fx.sat.on && fx.fx.delay.on, fx.count);
  check('filter sweep moving', Math.abs(fx.f - fx.f2) > 5, `${Math.round(fx.f)} → ${Math.round(fx.f2)} Hz`);
  await shot(panel.sessionId, '06-effects');
  check('FX roll', /on/.test(await ev(panel.sessionId, `(() => { window.__lc.rollFx(); return document.getElementById('fxCount').textContent; })()`)));

  // ---------------------------------------------------------------- 8. export everything
  const ex = await ev(panel.sessionId, `(async () => { const lc = window.__lc; lc.applyPreset(4); await lc.exportKind('everything'); const t = document.getElementById('toast'); return { text: t.textContent, action: !!t.querySelector('.toast-action') }; })()`, { timeout: 180000 });
  check('export toast offers Show in folder', /Saved \d+ files/.test(ex.text) && ex.action, ex.text);
  await sleep(3000);
  const files = [];
  const walk = (d) => { for (const f of readdirSync(d)) { const p = `${d}/${f}`; if (statSync(p).isDirectory()) walk(p); else files.push([p.slice(OUT.length + 1), statSync(p).size]); } };
  walk(OUT);
  check('export produced named files', files.length >= 9 && files.every(([f]) => f.startsWith('Loopcatcher/') && !f.endsWith('.crdownload')), `${files.length} files`);
  console.log(files.map(([f, s]) => `    ${f} (${s} B)`).join('\n'));

  // ---------------------------------------------------------------- 9. power
  const pw = await ev(panel.sessionId, `(async () => { const p = document.getElementById('power'); p.click(); await new Promise(r => setTimeout(r, 2500)); const off = { l: window.__lc.S.status && window.__lc.S.status.listening, t: document.getElementById('statusText').textContent, sub: document.getElementById('btnGrab').title }; p.click(); await new Promise(r => setTimeout(r, 2500)); return { off, on: window.__lc.S.status && window.__lc.S.status.listening }; })()`);
  check('switch off stops listening', pw.off.l === false && /Off/.test(pw.off.t) && /listening on/.test(pw.off.sub), pw.off);
  check('switch on resumes listening', pw.on === true);

  // ---------------------------------------------------------------- 10. tab switching keeps the old tab listening
  await ev(pageA.sessionId, `document.getElementById('v').play()`);
  await sleep(4000);
  const pageB = await open('http://127.0.0.1:8765/b.html');
  await sleep(1200);
  await ev(pageB.sessionId, `document.getElementById('v').play().then(() => 1).catch(() => 0)`);
  const tabB = await ev(panel.sessionId, `chrome.tabs.query({ url: 'http://127.0.0.1:8765/b.html' }).then((t) => t[0] && t[0].id)`);
  const bufA = (await ev(panel.sessionId, ST)).buffered;
  await ev(panel.sessionId, `window.__lc.bindTabId(${tabB})`);
  const onB = await waitFor(panel.sessionId, `(() => { const s = window.__lc.S.status; return s && s.listening && s.source.title === 'QA Groove B' ? { n: window.__lc.conns.size, title: s.source.title } : null; })()`, 8000);
  check('switch to tab B listens there', onB && onB.n === 2, onB);
  await sleep(2500);
  await ev(panel.sessionId, `window.__lc.bindTabId(${tabA})`);
  await sleep(400);
  const backA = await ev(panel.sessionId, `(() => { const s = window.__lc.S.status; return { title: s && s.source.title, buffered: s && s.buffered, n: window.__lc.conns.size }; })()`);
  check('back on tab A, its buffer was kept', backA.title === 'QA Groove' && backA.buffered >= bufA && backA.n === 2, `${bufA} → ${backA.buffered} s`);

  // ---------------------------------------------------------------- 11. reopen the panel: work is restored
  await sleep(1600); // let the debounced saves land
  await cdp.send('Page.reload', {}, panel.sessionId);
  await waitFor(panel.sessionId, `!!window.__lc`, 8000);
  await sleep(800);
  const rs = await ev(panel.sessionId, `(() => { const S = window.__lc.S; return { loop: !!S.loop, withSource: !!(S.loop && S.loop.hist), restored: /Restored/.test(document.getElementById('toast').textContent), bpm: S.loop && Math.round(S.loop.bpm * 10) / 10, notes: S.seq.notes.length, mode: S.seq.mode, recent: S.recent.length, shot: !!S.shot, toast: document.getElementById('toast').textContent }; })()`);
  check('reopen restores loop (with its source audio), pattern, one-shot and recents', rs.loop && rs.restored && rs.withSource && rs.bpm === 124 && rs.notes > 0 && rs.mode === 'chords' && rs.recent >= 1 && rs.shot, rs);
  await shot(panel.sessionId, '07-restored');
  const rec = await ev(panel.sessionId, `(async () => { const S = window.__lc.S; await window.__lc.openRecent(S.recent[0].rid); await new Promise(r => setTimeout(r, 300)); return { bpm: Math.round(S.loop.bpm * 10) / 10, rid: S.loop.rid === S.recent[0].rid, beats: S.loop.beats }; })()`);
  check('recent loop reopens', rec.bpm === 124 && rec.rid && rec.beats === 8, rec);

  // ---------------------------------------------------------------- 12. open an audio file
  const doc = await cdp.send('DOM.getDocument', {}, panel.sessionId);
  const q = await cdp.send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: '#fileInput' }, panel.sessionId);
  await cdp.send('DOM.setFileInputFiles', { nodeId: q.nodeId, files: [`${SP}/e2e/site/track.wav`] }, panel.sessionId);
  const fl = await waitFor(panel.sessionId, `(() => { const L = window.__lc.S.loop; return L && L.source.isFile ? { bpm: +L.bpm.toFixed(2), key: L.key.name, title: L.source.title } : null; })()`, 15000);
  check('open audio file → loop', fl && Math.abs(fl.bpm - 124) < 0.1 && fl.key === 'F# minor' && fl.title === 'track', fl || await ev(panel.sessionId, `({ toast: document.getElementById('toast').textContent, busy: window.__lc.S.busy, file: !!window.__lc.S.fileHist, loop: window.__lc.S.loop && window.__lc.S.loop.source })`));

  // help sheet renders
  await ev(panel.sessionId, `document.getElementById('btnHelp').click()`);
  await sleep(200);
  await shot(panel.sessionId, '08-help');
  check('help sheet opens', await ev(panel.sessionId, `!document.getElementById('helpDrawer').classList.contains('hidden')`));
  await ev(panel.sessionId, `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`);
  check('Escape closes it', await ev(panel.sessionId, `document.getElementById('helpDrawer').classList.contains('hidden')`));
} catch (e) {
  console.log('E2E ERROR', e.stack || e.message);
  fails++;
} finally {
  const relevant = logs.filter(([, t]) => !/favicon/i.test(t));
  console.log(`\nconsole errors/warnings: ${relevant.length}`);
  for (const l of relevant.slice(0, 30)) console.log('  ', l[0], String(l[1]).slice(0, 300));
  if (relevant.length) fails++;
  cdp.close();
  console.log(`\n${passes} passed, ${fails} failed`);
  process.exit(fails ? 1 : 0);
}
