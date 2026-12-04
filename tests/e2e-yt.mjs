// Live check on a real YouTube video: capture, ad skipping, grab, seamless wrap, auto-pause, stems.
// Exits non-zero if anything fails. Also saves the captured audio (work/e2e/yt-hist.json) for stress.mjs.
import { launch, evalIn, prepExt } from './cdp.mjs';
import { writeFileSync, rmSync, mkdirSync } from 'node:fs';
const [SP, EXT] = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const FALLBACK_VIDEO = 'https://www.youtube.com/watch?v=9oPDOZGa5Lc';
rmSync(`${SP}/e2e/profile-yt`, { recursive: true, force: true });
mkdirSync(`${SP}/e2e/shots`, { recursive: true });
let fails = 0;
let passes = 0;
const check = (n, c, i = '') => { console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${i !== '' ? '  — ' + (typeof i === 'string' ? i : JSON.stringify(i)) : ''}`); if (c) passes++; else fails++; };
const cdp = await launch({
  chromePath: (process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'),
  userDataDir: `${SP}/e2e/profile-yt`, downloadDir: `${SP}/e2e/out-yt`,
  extraArgs: ['--user-agent=Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36']
});
const logs = [];
cdp.on((m) => { if (m.method === 'Runtime.exceptionThrown') logs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
async function open(url) {
  const { targetId } = await cdp.send('Target.createTarget', { url });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  await cdp.send('Runtime.enable', {}, sessionId); await cdp.send('Page.enable', {}, sessionId);
  return { targetId, sessionId };
}
const ev = (s, e, o) => evalIn(cdp, s, e, o);
async function waitFor(s, expr, ms) { const t0 = Date.now(); let v; while (Date.now() - t0 < ms) { try { v = await ev(s, expr); } catch { v = null; } if (v) return v; await sleep(500); } return v; }

try {
  const { id: extId } = await cdp.send('Extensions.loadUnpacked', { path: prepExt(EXT, `${SP}/e2e/ext-yt`, { origins: ['https://*.youtube.com/*'] }) });
  const yt = await open('https://www.youtube.com/results?search_query=' + (process.env.Q || 'deep+house+instrumental+124+bpm'));
  // wait for real results instead of a fixed delay; fall back to a known video
  let href = await waitFor(yt.sessionId, `(() => { const a = [...document.querySelectorAll('a#video-title, a#thumbnail')].map((x) => x.href).find((h) => h && h.includes('/watch?v=')); return a || null; })()`, 25000);
  if (!href) { console.log('search results did not load; using the fallback video'); href = FALLBACK_VIDEO; }
  console.log('video:', href.split('&')[0]);
  await cdp.send('Page.navigate', { url: href }, yt.sessionId);
  const started = await waitFor(yt.sessionId, `(() => { const v = document.querySelector('video'); if (!v) return null; if (v.paused) v.play().catch(() => {}); return v.currentTime > 0.5 ? { t: v.currentTime, ad: !!document.querySelector('.ad-showing') } : null; })()`, 30000);
  check('YouTube video plays', !!started, started || 'no playback');
  const panel = await open(`chrome-extension://${extId}/panel/panel.html`);
  await sleep(1000);
  const tabId = await ev(panel.sessionId, `chrome.tabs.query({ url: '*://www.youtube.com/*' }).then((t) => t[0] && t[0].id)`);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 400, height: 1000, deviceScaleFactor: 2, mobile: false }, panel.sessionId);
  await cdp.send('Page.navigate', { url: `chrome-extension://${extId}/panel/panel.html?tab=${tabId}` }, panel.sessionId);
  // wait for enough music (ads are skipped, so allow extra time)
  let sawAd = false;
  let st = null;
  for (let i = 0; i < 90; i++) {
    await sleep(1000);
    st = await ev(panel.sessionId, `(() => { const s = window.__lc && window.__lc.S.status; return s && { listening: s.listening, buffered: +s.buffered.toFixed(1), capturing: s.capturing, worklet: s.worklet, ad: s.ad, title: s.source.title, videoId: s.source.videoId }; })()`);
    if (st && st.ad) sawAd = true;
    if (st && st.buffered > 20 && !st.ad) break;
  }
  console.log('status:', JSON.stringify(st), sawAd ? '(an ad played and was skipped)' : '');
  check('capturing YouTube with the AudioWorklet', st && st.listening && st.capturing && st.worklet && !!st.videoId, st);
  check('enough music captured', st && st.buffered > 12, st && `${st.buffered} s`);
  const g = await ev(panel.sessionId, `window.__lc.doGrab('latest').then(() => { const L = window.__lc.S.loop; if (!L) return { error: document.getElementById('toast').textContent }; const c = L.pcm.ch[0], h = L.hist.ch[0]; return { bpm: +L.bpm.toFixed(2), key: L.key.name, conf: +L.key.confidence.toFixed(2), beats: L.beats, title: L.source.title, wrapErr: Math.abs((c[0] - c[c.length - 1]) - (h[L.start] - h[L.start - 1])), info: document.getElementById('loopInfo').textContent }; })`, { timeout: 60000 });
  console.log('grab:', JSON.stringify(g));
  check('grab: tempo found', g && !g.error && g.bpm >= 60 && g.bpm <= 200, g);
  check('grab: seamless wrap', g && g.wrapErr < 1e-4 && /seamless/.test(g.info), g && g.wrapErr);
  check('grab: video auto-paused', (await ev(yt.sessionId, `document.querySelector('video').paused`)) === true);
  const r = await cdp.send('Page.captureScreenshot', { format: 'png' }, panel.sessionId);
  writeFileSync(`${SP}/e2e/shots/yt-grab.png`, Buffer.from(r.data, 'base64'));
  const dump = await ev(panel.sessionId, `(() => { const h = window.__lc.S.hist; const toB64 = (f) => { const u = new Uint8Array(f.buffer, f.byteOffset, f.byteLength); let s = ''; for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode.apply(null, u.subarray(i, i + 32768)); return btoa(s); }; return { sr: h.sr, breaks: h.breaks, l: toB64(h.ch[0]), r: toB64(h.ch[1]) }; })()`);
  writeFileSync(`${SP}/e2e/yt-hist.json`, JSON.stringify(dump));
  const stems = await ev(panel.sessionId, `window.__lc.separateStems().then((ok) => ok && Object.keys(window.__lc.S.stems.pcm).length)`);
  check('stems split', stems === 4, stems);
} catch (e) { console.log('ERROR', e.message); fails++; }
finally {
  console.log('exceptions:', logs.length, logs.slice(0, 5));
  if (logs.length) fails++;
  cdp.close();
  console.log(`${passes} passed, ${fails} failed`);
  process.exit(fails ? 1 : 0);
}
