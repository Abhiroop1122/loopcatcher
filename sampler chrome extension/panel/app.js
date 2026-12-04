// Loopcatcher side panel controller.
import { $, Knob, toast, fmtTime, nextFrame, debounce } from './ui.js';
import { Engine, STEM_NAMES, DELAY_DIVS, AUTO_PRESETS, defaultFx, cloneFx } from './engine.js';
import {
  pcmLen, slicePcm, toMono, detectTempo, detectKey, chromagram, refineTransient, cutLoop,
  loopLengthFromBeats, refineTransientInfo, findOnsets, warpLoop, reversePcm, shuffleSlices, detectPitch, fadeEdges,
  mixPcms, peakOf, midiName, ensureStereo, pcmFromAudioBuffer, zeroCrossNear, clamp, keyName,
  keyShort, makePcm, rankLoops, extractGroove, sliceRoles
} from './dsp.js';
import { STYLE_LABELS, generatePattern, generateKitPattern } from './sequencer.js';
import { encodeWav, encodeFlac, encodeMidi, makeZip, downloadBlob, safeName, safeFolder } from './export.js';
import { WaveView, LiveStrip } from './waveform.js';
import { PianoRoll } from './pianoroll.js';
import { FilterGraph } from './filtergraph.js';
import { idbGet, idbSet, idbDel, idbKeys } from './idb.js';
import { TabCapture } from './tabcap.js';

const engine = new Engine();
const hasChrome = typeof chrome !== 'undefined' && !!chrome.runtime && !!chrome.runtime.id;

// ------------------------------------------------------------------ settings / storage
const DEFAULTS = {
  historySec: 45, xfadeMs: 12, autoPause: true, autoPlay: true, bitDepth: 24, exportRate: 0,
  preventClip: true, folder: 'Loopcatcher', power: true, bars: 2, master: 0.85, exportFormat: 'wav', exportZip: false
};
let settings = { ...DEFAULTS };

const store = {
  async get(keys) {
    if (!hasChrome || !chrome.storage) return {};
    try { return await chrome.storage.local.get(keys); } catch (e) { return {}; }
  },
  async set(obj) {
    if (!hasChrome || !chrome.storage) return;
    try { await chrome.storage.local.set(obj); } catch (e) { console.warn('storage', e); }
  }
};
const saveSettings = debounce(() => store.set({ settings }), 300);
const saveFx = debounce(() => store.set({ fx: engine.fx, wild: S.wild }), 400);

// ------------------------------------------------------------------ state
const S = {
  power: true,
  tab: null,
  port: null,
  status: null,
  retries: 0,
  connectError: '',
  hist: null,
  fileHist: null,
  loop: null,
  bars: 2,
  snap: true,
  zoomOut: false,
  undo: [],
  redo: [],
  stems: null,
  separating: null,
  slices: null,
  sliceMode: '16',
  sliceOpen: false,
  padSel: 0,
  warpEngine: 'auto',
  warpOpen: false,
  shot: null,
  shotSrc: 'full',
  seq: {
    view: 'notes', mode: 'melody', style: 'steady', bars: 2, inst: 'oneshot', hits: 0.5, length: 0.6, notes: [], seed: 1, octave: 0, edited: false,
    kit: { notes: [], style: 'steady', seed: 1, edited: false },
    slot: 0, slots: [null, null, null, null], chain: false, chainSlots: [], lane: 'vel', scaleLock: true, groove: false, grooveAmt: 1
  },
  padParams: [],
  padRec: false,
  kitRoles: null,
  grooveCache: null,
  best: null,
  wild: 0.38,
  userPresets: [],
  presetIdx: 0,
  log: [],
  recent: [],
  bannerDismissed: null,
  busy: false,
  busyText: '',
  activeTab: 'loop',
  lastKey: null
};

const BUILTIN_PRESETS = [
  { name: 'Clean', fx: {} },
  { name: 'Tape Warmth', fx: { sat: { on: true, drive: 2.5 }, filter: { on: true, type: 'lowpass', freq: 9000, q: 0.8 }, reverb: { on: true, wet: 0.12, size: 1.2 } } },
  { name: 'Dub Space', fx: { delay: { on: true, wet: 0.38, fb: 0.62, div: '1/4d' }, reverb: { on: true, wet: 0.3, size: 3.5 }, filter: { on: true, type: 'highpass', freq: 180, q: 0.7 } } },
  { name: 'Lo-Fi Radio', fx: { sat: { on: true, drive: 6.5 }, filter: { on: true, type: 'highpass', freq: 650, q: 1.4 }, reverb: { on: true, wet: 0.08, size: 0.6 } } },
  { name: 'Acid Swirl', fx: { sat: { on: true, drive: 5 }, filter: { on: true, type: 'lowpass', freq: 900, q: 12, auto: { preset: 'acid', bars: 2, range: 1 } }, delay: { on: true, wet: 0.2, fb: 0.4, div: '1/8d' } } },
  { name: 'Underwater', fx: { filter: { on: true, type: 'lowpass', freq: 420, q: 2 }, reverb: { on: true, wet: 0.35, size: 2.8 } } },
  { name: 'Club Pump', fx: { sat: { on: true, drive: 3 }, filter: { on: true, type: 'lowpass', freq: 1400, q: 4, auto: { preset: 'wobble', bars: 1, range: 0.8 } } } },
  { name: 'Cathedral', fx: { reverb: { on: true, wet: 0.6, size: 5.5 }, delay: { on: true, wet: 0.12, fb: 0.3, div: '1/4' } } },
  { name: 'Riser', fx: { filter: { on: true, type: 'highpass', freq: 900, q: 3, auto: { preset: 'rise', bars: 4, range: 1 } }, reverb: { on: true, wet: 0.25, size: 2.5 } } },
  { name: 'Gate Chop', fx: { filter: { on: true, type: 'lowpass', freq: 2500, q: 1, auto: { preset: 'gate', bars: 1, range: 1.2 } }, delay: { on: true, wet: 0.18, fb: 0.35, div: '1/8' } } },
  { name: 'Dusty Vinyl', fx: { sat: { on: true, drive: 3.5 }, filter: { on: true, type: 'lowpass', freq: 4200, q: 0.9 }, reverb: { on: true, wet: 0.1, size: 0.8 } } },
  { name: 'Dub Sweep', fx: { filter: { on: true, type: 'lowpass', freq: 1100, q: 6, auto: { preset: 'dub', bars: 4, range: 1 } }, delay: { on: true, wet: 0.3, fb: 0.55, div: '1/4d' } } }
];

function mergeFx(p) {
  const fx = defaultFx();
  if (!p) return fx;
  if (typeof p.enabled === 'boolean') fx.enabled = p.enabled;
  for (const k of ['sat', 'delay', 'reverb']) if (p[k]) Object.assign(fx[k], p[k]);
  if (p.filter) {
    const { auto, ...rest } = p.filter;
    Object.assign(fx.filter, rest);
    if (auto) Object.assign(fx.filter.auto, auto);
  }
  return fx;
}

// ------------------------------------------------------------------ small helpers
/** Sets a button's text while keeping its leading icon (if any). */
function setLabel(btn, text, icon = null) {
  if (!btn) return;
  btn.textContent = '';
  if (icon) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'i');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', '#' + icon);
    svg.appendChild(use);
    btn.appendChild(svg);
  }
  btn.appendChild(document.createTextNode(text));
}
function setIcon(btn, icon) {
  const use = btn && btn.querySelector('use');
  if (use) use.setAttribute('href', '#' + icon);
}
const STEM_LABEL = { drums: 'Drums', bass: 'Bass', vocals: 'Vocals', melody: 'Melody' };
const STEM_COLOR = { drums: '#d55e00', bass: '#cc79a7', vocals: '#56b4e9', melody: '#009e73' };
const SHOT_LABEL = { full: 'Full', drums: 'Drums', bass: 'Bass', melody: 'Synths', vocals: 'Vocals' };
const PAD_KEYS = ['1', '2', '3', '4', 'q', 'w', 'e', 'r', 'a', 's', 'd', 'f', 'z', 'x', 'c', 'v'];
// the same keys by position, so AZERTY / QWERTZ keyboards play the same 4×4 block
const PAD_CODES = ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'KeyQ', 'KeyW', 'KeyE', 'KeyR', 'KeyA', 'KeyS', 'KeyD', 'KeyF', 'KeyZ', 'KeyX', 'KeyC', 'KeyV'];
const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
// one muted hue per row of four pads (Okabe–Ito, toned down) — colour marks the row, not decoration
const PAD_COLORS = ['#e69f00', '#56b4e9', '#009e73', '#cc79a7'];
const MAX_LISTEN_TABS = 3;
const RECENT_MAX = 8;
const RECENT_MEM_MAX = 3;

const gcd = (a, b) => (b ? gcd(b, a % b) : a);
const lcm = (a, b) => (a * b) / gcd(a, b);

function barsLabel(b) {
  if (Math.abs(b - 0.5) < 1e-6) return '½ bar';
  if (Math.abs(b - Math.round(b)) < 1e-6) return `${Math.round(b)} bar${Math.round(b) === 1 ? '' : 's'}`;
  return `${b.toFixed(2)} bars`;
}
function barsShort(b) {
  if (Math.abs(b - 0.5) < 1e-6) return 'half';
  if (Math.abs(b - Math.round(b)) < 1e-6) return String(Math.round(b));
  return b.toFixed(2);
}
function fmtBpm(b) {
  if (!b || !isFinite(b)) return '';
  return Math.abs(b - Math.round(b)) < 0.005 ? b.toFixed(1) : b.toFixed(2);
}
function currentKey() {
  return (S.loop && S.loop.key) || S.lastKey || { tonic: 9, mode: 'minor', name: 'A minor', short: 'Am' };
}
function capturable(url) {
  if (!url) return false;
  if (!/^(https?|file):/i.test(url)) return false;
  if (/^https:\/\/(chromewebstore\.google\.com|chrome\.google\.com\/webstore)/i.test(url)) return false;
  return true;
}
function setBusy(on, text = '') {
  S.busy = on;
  S.busyText = on ? text : '';
  $('busy').classList.toggle('hidden', !on);
  renderStatus();
}

// ------------------------------------------------------------------ tab connections
// The panel follows the active tab, but keeps listening to up to MAX_LISTEN_TABS recent tabs
// (while the panel is open) so switching tabs doesn't throw away what you just heard.
const params = new URLSearchParams(location.search);
const fixedTab = params.has('tab') ? Number(params.get('tab')) : null;
let myWindowId = null;
let reconnectTimer = null;
const CS_PORT = 'loopcatcher:2'; // must match content.js (older page scripts use another name)
const conns = new Map(); // tabId -> { tabId, port, got, status, used }
const pending = new Map();
let grabSeq = 0;

async function bindTab() {
  if (!hasChrome) return;
  let tab = null;
  try {
    if (fixedTab != null) tab = await chrome.tabs.get(fixedTab);
    else {
      const q = myWindowId != null ? { active: true, windowId: myWindowId } : { active: true, lastFocusedWindow: true };
      [tab] = await chrome.tabs.query(q);
    }
  } catch (e) { tab = null; }
  if (!tab) { setTab(null); return; }
  if (S.tab && tab.id === S.tab.id && S.port) { S.tab = tab; renderStatus(); return; }
  setTab(tab);
}

function rejectPending(msg) {
  for (const [, p] of pending) p.reject(new Error(msg));
  pending.clear();
}

function isActiveTab(tabId) { return !!(S.tab && S.tab.id === tabId); }

function dropConn(c) {
  if (conns.get(c.tabId) === c) conns.delete(c.tabId);
  try { c.port.disconnect(); } catch (e) { /* ignore */ }
}

function pruneConns() {
  const list = [...conns.values()].sort((a, b) => b.used - a.used);
  let kept = 0;
  for (const c of list) {
    if (isActiveTab(c.tabId)) continue;
    kept++;
    if (kept >= MAX_LISTEN_TABS) dropConn(c);
  }
}

function setTab(tab) {
  clearTimeout(reconnectTimer);
  if (!S.tab || !tab || S.tab.id !== tab.id) rejectPending('Switched tabs.');
  S.tab = tab;
  S.connectError = '';
  S.needAllow = null;
  S.noMediaSince = 0;
  S.retries = 0;
  const c = tab ? conns.get(tab.id) : null;
  if (tab && tabAudioOn(tab.id)) {
    S.port = c ? c.port : null;
    S.status = tabcap.last || null;
  } else if (c) {
    c.used = Date.now();
    S.port = c.port;
    S.status = c.status;
    if (S.status) onStatus(S.status);
  } else {
    S.port = null;
    S.status = null;
    if (tab && capturable(tab.url)) connect(tab, false);
  }
  pruneConns();
  renderStatus();
}

// ---- site access: Loopcatcher only runs on sites the user allowed (or the tab they clicked it on)
function originPattern(url) {
  try {
    const u = new URL(url);
    if (u.protocol === 'file:') return 'file:///*';
    if (!/^https?:$/.test(u.protocol)) return null;
    return `${u.protocol}//${u.hostname}/*`;
  } catch (e) { return null; }
}
function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, '') || 'this file'; } catch (e) { return ''; }
}
async function allowed(patterns) {
  if (!hasChrome || !chrome.permissions) return true;
  try { return await chrome.permissions.contains({ origins: patterns }); } catch (e) { return false; }
}

async function inject(tabId, frameIds = null) {
  const target = frameIds ? { tabId, frameIds } : { tabId, allFrames: true };
  try {
    // content.js skips frames that already have a live copy and replaces copies orphaned by an update
    await chrome.scripting.executeScript({ target, files: ['content/dropouts.js', 'content/content.js'] });
    return true;
  } catch (e) {
    console.info('Loopcatcher: could not run in tab', tabId, e && e.message);
    return false;
  }
}

/** Finds the frame whose player is most worth listening to (playing > loaded > present). */
async function probeFrames(tabId) {
  let res = [];
  try {
    res = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: () => {
        let best = 0;
        for (const m of document.querySelectorAll('video, audio')) {
          let sc = 1;
          if (m.currentSrc || m.srcObject) sc += 10;
          if (m.readyState > 1) sc += 5;
          if (!m.paused && !m.ended) sc += 100;
          if (sc > best) best = sc;
        }
        const live = window.__loopcatcherCS2;
        return { score: best, cs: typeof live === 'function' && live() };
      }
    });
  } catch (e) { return null; }
  let best = null;
  for (const r of res || []) {
    const v = r && r.result;
    if (v && v.score && (!best || v.score > best.score || (v.score === best.score && r.frameId === 0))) best = { frameId: r.frameId, score: v.score, cs: v.cs };
  }
  return best;
}

async function attachTab(tab) {
  if (!tab || !isActiveTab(tab.id)) return;
  const ok = await inject(tab.id);
  if (!isActiveTab(tab.id) || conns.has(tab.id)) return;
  if (ok) {
    S.needAllow = null;
    offerAlways(tab);
    const best = await probeFrames(tab.id);
    if (!isActiveTab(tab.id) || conns.has(tab.id)) return;
    connect(S.tab, true, best ? best.frameId : 0);
    return;
  }
  const pat = originPattern(tab.url);
  if (pat && !(await allowed([pat]))) {
    S.needAllow = { origins: [pat], host: hostOf(tab.url) };
  } else if (/^file:/i.test(tab.url)) {
    S.connectError = 'Turn on “Allow access to file URLs” for Loopcatcher in chrome://extensions';
  } else {
    S.connectError = 'Chrome does not allow extensions on this page.';
  }
  renderStatus();
}

/** Connected through a toolbar click only (activeTab): offer to remember the site, once per site. */
const offeredAlways = new Set();
async function offerAlways(tab) {
  const pat = originPattern(tab.url);
  if (!pat || pat.startsWith('file:') || offeredAlways.has(pat) || (await allowed([pat]))) return;
  offeredAlways.add(pat);
  const host = hostOf(tab.url);
  toast(`Listening to ${host} for this visit`, false, 8000, {
    label: 'Always allow',
    fn: () => {
      chrome.permissions.request({ origins: [pat] }).then((ok) => {
        if (ok) { chrome.runtime.sendMessage({ type: 'sync-sites' }).catch(() => {}); toast(`Loopcatcher will hear ${host} from now on`); }
      }, () => {});
    }
  });
}

/** The toolbar icon (or the grab shortcut) was used on a tab: it may now be readable. */
async function activateTab(tabId) {
  if (fixedTab != null && tabId !== fixedTab) return;
  S.clicked = tabId;
  let tab;
  try { tab = await chrome.tabs.get(tabId); } catch (e) { return; }
  if (!S.tab || S.tab.id !== tabId) { setTab(tab); return; }
  S.tab = tab;
  const c = conns.get(tabId);
  if (c && c.got) { renderStatus(); return; }
  if (c) dropConn(c);
  S.port = null;
  S.status = null;
  S.connectError = '';
  S.needAllow = null;
  S.retries = 0;
  renderStatus();
  if (capturable(tab.url)) attachTab(tab);
}

/** Called with each status: moves to the frame that actually holds the player. */
async function followPlayer(c, m) {
  const now = performance.now();
  const lost = !m.hasMedia;
  if (!lost || now - (c.probedAt || 0) < 2500 || !isActiveTab(c.tabId)) return;
  c.probedAt = now;
  const tab = S.tab;
  if (m.embeds && m.embeds.length && c.frameId === 0) {
    const pats = [...new Set(m.embeds.map((o) => originPattern(o + '/')).filter(Boolean))];
    const missing = [];
    for (const p of pats) if (!(await allowed([p]))) missing.push(p);
    if (!isActiveTab(c.tabId)) return;
    S.needAllow = missing.length ? { origins: missing, host: hostOf(missing[0].replace('/*', '/')), embed: true } : null;
    if (missing.length) renderStatus();
  }
  const best = await probeFrames(c.tabId);
  if (!isActiveTab(c.tabId) || conns.get(c.tabId) !== c) return;
  const target = best ? best.frameId : 0;
  if (target === c.frameId) return;
  if (best && !best.cs && !(await inject(c.tabId, [target]))) return;
  if (!isActiveTab(c.tabId) || conns.get(c.tabId) !== c) return;
  connect(tab, true, target);
}

function tabAudioOn(tabId) {
  return !!(tabcap && tabcap.listening && tabId != null && tabcap.tabId === tabId);
}

function connect(tab, injected, frameId = 0) {
  if (!tab || !hasChrome) return;
  clearTimeout(reconnectTimer);
  const old = conns.get(tab.id);
  if (old) dropConn(old);
  let port;
  try {
    port = chrome.tabs.connect(tab.id, { name: CS_PORT, frameId });
  } catch (e) {
    return;
  }
  const c = { tabId: tab.id, port, got: false, status: null, used: Date.now(), frameId, probedAt: 0 };
  conns.set(tab.id, c);
  if (isActiveTab(tab.id)) S.port = port;
  if (!injected) {
    // A live page script answers at once. Silence means nobody is there that speaks this
    // version (e.g. a script left by an older Loopcatcher): run our own instead.
    setTimeout(() => {
      if (conns.get(tab.id) !== c || c.got) return;
      dropConn(c);
      if (isActiveTab(tab.id)) { S.port = null; attachTab(S.tab); }
    }, 1500);
  }
  port.onMessage.addListener((m) => {
    if (conns.get(tab.id) !== c || !m || typeof m !== 'object') return;
    if (!c.got) {
      c.got = true;
      if (isActiveTab(tab.id)) S.retries = 0;
      if (S.power) { try { port.postMessage({ type: 'listen', on: true, historySec: settings.historySec }); } catch (e) { /* ignore */ } }
    }
    if (m.type === 'status') {
      c.status = m;
      if (isActiveTab(tab.id) && !tabAudioOn(tab.id)) {
        S.status = m;
        S.connectError = '';
        if (m.hasMedia && S.needAllow) S.needAllow = null;
        onStatus(m);
        followPlayer(c, m);
      }
    } else if (m.type === 'grab-chunk') {
      const p = pending.get(m.id);
      if (p) (p.chunks || (p.chunks = []))[m.part] = m;
    } else if (m.type === 'grab-result') {
      const p = pending.get(m.id);
      if (!p) return;
      pending.delete(m.id);
      if (m.error) { p.reject(new Error(m.error)); return; }
      try { p.resolve(decodeGrab(m, p.chunks || [])); } catch (e) { p.reject(e); }
    } else if (m.type === 'error') {
      console.warn('content:', m.message);
    }
  });
  port.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    if (conns.get(tab.id) !== c) return;
    conns.delete(tab.id);
    if (!isActiveTab(tab.id)) return;
    S.port = null;
    S.status = null;
    rejectPending('The tab disconnected.');
    if (!c.got && !injected) {
      attachTab(S.tab);
      return;
    }
    if (c.frameId !== 0 && c.got) {
      // the embedded player went away (frame navigated or removed): fall back to the page
      connect(S.tab, true, 0);
      return;
    }
    renderStatus();
    if (S.retries++ < 12) {
      reconnectTimer = setTimeout(() => {
        if (isActiveTab(tab.id) && !conns.has(tab.id) && capturable(S.tab.url)) connect(S.tab, true, c.frameId);
      }, 1200);
    }
  });
}

// ---- whole-tab audio (fallback when the page's player can't be read directly)
let tabcap = null;

function stopTabAudio() {
  if (!tabcap) return;
  tabcap.stop();
  tabcap.last = null;
  const c = S.tab ? conns.get(S.tab.id) : null;
  S.port = c ? c.port : null;
  S.status = c ? c.status : null;
  renderStatus();
}

async function toggleTabAudio() {
  const tab = S.tab;
  if (!tab || !hasChrome) return;
  if (tabAudioOn(tab.id)) { stopTabAudio(); return; }
  if (!tabcap) {
    tabcap = new TabCapture({
      historySec: settings.historySec,
      onStatus: (st) => {
        if (!tabcap.listening) {
          const err = st.error;
          stopTabAudio();
          if (err) toast(err);
          return;
        }
        tabcap.last = st;
        if (S.tab && tabcap.tabId === S.tab.id) { S.status = st; onStatus(st); }
      }
    });
  }
  tabcap.historySec = settings.historySec;
  const filter = typeof globalThis.createDropoutFilter === 'function' ? globalThis.createDropoutFilter : null;
  try {
    // permissions.request() inside start() must run in this click, before any await
    const started = tabcap.start(tab, { createFilter: filter });
    setBusy(true, 'Starting tab audio…');
    await started;
    syncTabMonitor();
    if (!S.power) { S.power = true; $('power').checked = true; sendListen(); }
    if (isActiveTab(tab.id)) { S.status = tabcap.status(); tabcap.last = S.status; }
  } catch (e) {
    toast(String(e && e.message ? e.message : e));
  } finally {
    setBusy(false);
  }
}

/** Like pausing the video after a grab: while the loop plays, the tab's own sound is muted here. */
function syncTabMonitor() {
  if (tabcap && tabcap.listening) tabcap.setMonitor(!(engine.playing && settings.autoPause));
}

// ---- one Loopcatcher plays at a time (side panels in other windows, the full-tab view)
const INSTANCE = Math.random().toString(36).slice(2);
let audioBus = null;
function setupAudioBus() {
  try { audioBus = new BroadcastChannel('loopcatcher-audio'); } catch (e) { return; }
  audioBus.onmessage = (e) => {
    const m = e.data;
    if (!m || m.type !== 'claim' || m.from === INSTANCE) return;
    const was = engine.playing;
    engine.stopAll();
    if (was) toast('Stopped here — Loopcatcher is playing in another window');
  };
  engine.onSound = () => { try { audioBus.postMessage({ type: 'claim', from: INSTANCE }); } catch (e) { /* closed */ } };
}

/** Offer whole-tab audio only when listening to the page's player isn't working. */
const canTabCapture = (() => {
  try { return !!(chrome.tabCapture || (chrome.runtime.getManifest().optional_permissions || []).includes('tabCapture')); } catch (e) { return false; }
})();

function tabAudioOffer() {
  if (!hasChrome || !canTabCapture || !S.tab || !capturable(S.tab.url)) return false;
  if (tabAudioOn(S.tab.id)) return true;
  if (S.needAllow) return false;
  if (S.connectError) return true;
  const st = S.status;
  if (!st || !S.power) return false;
  if (st.error || st.silent) return true;
  if (!st.hasMedia) {
    if (!S.noMediaSince) S.noMediaSince = Date.now();
    return Date.now() - S.noMediaSince > 5000;
  }
  S.noMediaSince = 0;
  return false;
}

async function afterAllow() {
  if (!S.needAllow && !S.allowing) return;
  S.needAllow = null;
  S.allowing = false;
  chrome.runtime.sendMessage({ type: 'sync-sites' }).catch(() => {});
  renderSites();
  const tab = S.tab;
  if (!tab) return;
  const c = conns.get(tab.id);
  if (c && c.got) {
    c.probedAt = 0;
    if (c.status) followPlayer(c, c.status);
    renderStatus();
    return;
  }
  if (c) dropConn(c);
  S.port = null;
  S.status = null;
  S.connectError = '';
  renderStatus();
  await attachTab(tab);
}

function requestSite() {
  const need = S.needAllow;
  if (!need || !hasChrome) return;
  S.allowing = true;
  chrome.permissions.request({ origins: need.origins }).then((ok) => {
    if (ok) afterAllow();
    else { S.allowing = false; toast(`Loopcatcher stays off on ${need.host}.`); }
  }, (e) => { S.allowing = false; toast(e.message); });
}

function siteLabel(o) {
  if (o === '<all_urls>' || o === '*://*/*') return 'All sites';
  if (o === 'https://*/*') return 'All sites (https)';
  if (o === 'http://*/*') return 'All sites (http)';
  if (o.startsWith('file:')) return 'Local files';
  return o.replace(/^[\w*]+:\/\//, '').replace(/\/\*$/, '').replace(/^www\./, '');
}

async function renderSites() {
  const box = $('siteList');
  if (!box) return;
  box.textContent = '';
  if (!hasChrome || !chrome.permissions) return;
  let origins = [];
  try { ({ origins = [] } = await chrome.permissions.getAll()); } catch (e) { origins = []; }
  origins = origins.filter((o) => /^(https?|file|\*):/.test(o) || o === '<all_urls>');
  const all = origins.some((o) => o === '<all_urls>' || o === '*://*/*' || o === 'https://*/*');
  for (const o of origins.sort((a, b) => siteLabel(a).localeCompare(siteLabel(b)))) {
    const row = document.createElement('div');
    row.className = 'recent-item site-row';
    const name = document.createElement('span');
    name.className = 'rt';
    name.textContent = siteLabel(o);
    name.title = o;
    const rm = document.createElement('button');
    rm.className = 'link';
    rm.textContent = 'Remove';
    rm.setAttribute('aria-label', `Stop Loopcatcher on ${siteLabel(o)}`);
    rm.onclick = async () => {
      await chrome.permissions.remove({ origins: [o] }).catch(() => false);
      chrome.runtime.sendMessage({ type: 'sync-sites' }).catch(() => {});
      renderSites();
    };
    row.append(name, rm);
    box.append(row);
  }
  if (!origins.length) {
    const row = document.createElement('div');
    row.className = 'recent-item site-row';
    row.innerHTML = '<span class="rt muted">None yet — press Allow on a page with a player</span>';
    box.append(row);
  }
  if (!all) {
    const row = document.createElement('div');
    row.className = 'recent-item site-row';
    const b = document.createElement('button');
    b.className = 'link';
    b.textContent = 'Allow on all sites';
    b.onclick = () => {
      chrome.permissions.request({ origins: ['https://*/*', 'http://*/*'] }).then((ok) => {
        if (!ok) return;
        S.allowing = true;
        afterAllow();
      }, () => {});
    };
    row.append(b);
    box.append(row);
  }
}

function sendListen() {
  if (!S.power && tabcap && tabcap.listening) stopTabAudio();
  for (const c of conns.values()) {
    try { c.port.postMessage({ type: 'listen', on: S.power, historySec: settings.historySec }); } catch (e) { /* ignore */ }
  }
}

function requestGrab(seconds) {
  return new Promise((resolve, reject) => {
    if (!S.port) {
      reject(new Error(S.tab && capturable(S.tab.url) ? 'Not connected to the tab yet — try again in a moment.' : 'Open a tab that is playing a video first.'));
      return;
    }
    const id = ++grabSeq;
    pending.set(id, { resolve, reject });
    try { S.port.postMessage({ type: 'grab', id, seconds }); } catch (e) { pending.delete(id); reject(e); return; }
    setTimeout(() => {
      if (pending.has(id)) { pending.delete(id); reject(new Error('The tab did not answer in time.')); }
    }, 20000);
  });
}

function b64ToI16(b64) {
  const bin = atob(b64);
  const n = bin.length;
  const u8 = new Uint8Array(n);
  for (let i = 0; i < n; i++) u8[i] = bin.charCodeAt(i);
  return new Int16Array(u8.buffer, 0, n >> 1);
}

// A grab arrives as 16-bit chunks (see content.js sendGrab) — rebuild float audio.
function decodeGrab(m, chunks) {
  if (m.format !== 'i16' || chunks.length !== m.parts) throw new Error('The tab sent incomplete audio — try grabbing again.');
  const L = new Float32Array(m.length);
  const R = new Float32Array(m.length);
  const k = 1 / m.scale;
  let o = 0;
  for (const c of chunks) {
    if (!c) throw new Error('The tab sent incomplete audio — try grabbing again.');
    const a = b64ToI16(c.l);
    const b = b64ToI16(c.r);
    for (let i = 0; i < a.length; i++) { L[o + i] = a[i] * k; R[o + i] = b[i] * k; }
    o += a.length;
  }
  if (o !== m.length) throw new Error('The tab sent incomplete audio — try grabbing again.');
  return { ...m, L, R };
}

// ------------------------------------------------------------------ status rendering
function onStatus(m) {
  if (liveStrip && m.peaks && m.peaks.length) liveStrip.push(m.peaks);
  renderStatus();
  // "New track loaded" banner
  const src = m.source;
  const L = S.loop;
  const show = !!(L && L.source && !L.source.isFile && src && src.key && L.source.key &&
    src.key !== L.source.key && m.playing && S.bannerDismissed !== src.key);
  const banner = $('banner');
  if (show) {
    $('bannerText').textContent = `Keep working on your loop from “${L.source.title || 'the previous track'}”?`;
    banner.dataset.key = src.key;
    banner.classList.remove('hidden');
  } else if (L && src && L.source && src.key === L.source.key) {
    banner.classList.add('hidden');
  }
}

// status arrives ~7×/s: touch the DOM only when something changed (no idle re-layouts)
function setText(el, v) { if (el.textContent !== v) el.textContent = v; }
function setTitle(el, v) { if (el.title !== v) el.title = v; }
function setAttr(el, k, v) { if (el.getAttribute(k) !== v) el.setAttribute(k, v); }

function renderStatus() {
  const st = S.status;
  let text;
  let cls = '';
  if (S.busy && S.busyText) text = S.busyText;
  else if (!hasChrome) text = 'Preview mode (not running as an extension)';
  else if (!S.tab) text = 'No active tab';
  else if (!S.tab.url && !S.fileHist) text = S.clicked === S.tab.id ? 'Chrome doesn’t let extensions hear this page' : 'Click the Loopcatcher icon to listen here';
  else if (!capturable(S.tab.url)) text = S.fileHist ? 'Using your audio file' : 'Open a tab with a video or music player';
  else if (tabAudioOn(S.tab.id)) {
    if (!st) text = 'Starting tab audio…';
    else if (st.playing) { text = 'Listening to the whole tab'; cls = 'live'; }
    else text = st.buffered > 1 ? 'Tab is quiet · ready to grab' : 'Tab is quiet — press play';
  } else if (S.needAllow && !(st && st.hasMedia)) {
    text = S.needAllow.embed ? `Player is on ${S.needAllow.host} — allow it too` : `Allow Loopcatcher to hear ${S.needAllow.host}`;
  } else if (S.connectError) { text = S.connectError; cls = 'warn'; }
  else if (!S.port || !st) text = 'Connecting to the tab…';
  else if (!S.power) text = 'Off — turn the switch on to listen';
  else if (st.error) { text = st.error; cls = 'warn'; }
  else if (st.starting || !st.listening) text = 'Starting to listen…';
  else if (st.ctxState === 'suspended') { text = 'Click once on the video page so Loopcatcher can hear it'; cls = 'warn'; }
  else if (!st.hasMedia) text = 'No player on this page yet';
  else if (st.ad) { text = 'Ad playing — skipping it, waiting for the music'; cls = 'warn'; }
  else if (st.stalled) text = 'Video is buffering…';
  else if (st.silent) { text = 'Hearing silence — this site may block capture'; cls = 'warn'; }
  else if (st.playing) {
    text = 'Listening';
    if (st.rate && Math.abs(st.rate - 1) > 0.01) text += ` · video at ${st.rate}× speed`;
    cls = 'live';
  } else text = st.buffered > 1 ? 'Video paused · ready to grab' : 'Press play on the video';
  setText($('statusText'), text);
  const allow = $('btnAllow');
  allow.classList.toggle('hidden', !(hasChrome && S.needAllow && !(st && st.hasMedia)));
  if (S.needAllow) setTitle(allow, `Let Loopcatcher hear ${S.needAllow.host}`);
  const ta = $('btnTabAudio');
  const taOn = !!(S.tab && tabAudioOn(S.tab.id));
  ta.classList.toggle('hidden', !tabAudioOffer());
  setAttr(ta, 'aria-pressed', String(taOn));
  setTitle(ta, taOn ? 'Stop recording the whole tab' : 'Can’t hear the player? Record the whole tab’s sound instead');
  const bar = $('listenBar');
  bar.classList.toggle('live', cls === 'live');
  bar.classList.toggle('warn', cls === 'warn');
  const listening = !!(st && st.listening);
  const lv = listening ? st.level || 0 : 0;
  const dot = $('liveDot');
  const scale = `scale(${(1 + Math.min(1, Math.sqrt(lv)) * 0.6).toFixed(2)})`;
  if (dot.style.transform !== scale) dot.style.transform = scale;
  if (liveStrip) liveStrip.active = listening && !!st.playing && !st.ad && !st.stalled;
  setText($('bufferText'), listening ? `${Math.floor(st.buffered)} s` : '—');
  let line = '';
  if (st && st.source && (st.source.title || st.source.site)) {
    line = st.source.title || st.source.site;
    if (st.source.artist) line += ' — ' + st.source.artist;
    else if (st.source.site) line += ' — ' + st.source.site;
  } else if (S.tab && S.tab.title && capturable(S.tab.url)) {
    line = S.tab.title;
  } else if (S.fileHist) {
    line = S.fileHist.source.title;
  }
  const sl = $('sourceLine');
  setText(sl, line || 'Nothing playing yet');
  setTitle(sl, line);
  renderGrabState();
}

function grabReady() {
  const st = S.status;
  return !!((S.port || (S.tab && tabAudioOn(S.tab.id))) && st && st.listening && st.buffered > 1);
}

function renderGrabState() {
  const btn = $('btnGrab');
  const sub = $('grabSub');
  const st = S.status;
  const ready = grabReady();
  let text = '';
  let fill = 0;
  let tip = 'Grab the last bars that played (G)';
  if (S.busy) text = '';
  else if (ready) {
    const bpm = S.loop ? S.loop.bpm : 120;
    const need = (S.bars * 4 * 60) / bpm;
    const have = st.buffered;
    fill = Math.min(1, have / need);
    text = have + 0.5 < need ? `${Math.floor(have)} / ${Math.ceil(need)} s` : barsLabel(S.bars);
    tip = have + 0.5 < need ? `Heard ${Math.floor(have)} of the ~${Math.ceil(need)} s needed for ${barsLabel(S.bars)}` : `Grab the last ${barsLabel(S.bars)} (G)`;
  } else if (S.fileHist && !(S.tab && capturable(S.tab.url) && S.power)) { text = 'from file'; tip = `Grab from “${S.fileHist.source.title}”`; }
  else if (!S.power) tip = 'Turn listening on (top right) first';
  else if (st && st.ad) tip = 'Waiting for the ad to finish';
  else tip = 'Play something in this tab, then grab';
  setText(sub, text);
  setTitle(btn, tip);
  const w = (fill * 100).toFixed(1) + '%';
  if ($('grabFill').style.width !== w) $('grabFill').style.width = w;
  btn.classList.toggle('busy', S.busy);
  btn.classList.toggle('waiting', !S.busy && !ready && !S.fileHist);
  for (const id of ['btnGrab', 'btnRandom', 'btnMelody', 'btnBest', 'shotFromLoop', 'shotFromTrack', 'warpApply', 'seqGen']) {
    const el = $(id);
    if (el) el.disabled = S.busy;
  }
}

// ------------------------------------------------------------------ capture → history → analysis
async function getHistory() {
  const st = S.status;
  if (grabReady()) {
    const t0 = performance.now();
    const r = st.tabAudio ? tabcap.grab(settings.historySec) : await requestGrab(settings.historySec);
    S.lastGrabMs = performance.now() - t0;
    const hist = {
      hid: newHid(),
      sr: r.sr,
      ch: [r.L, r.R],
      breaks: r.breaks || [],
      sourceStart: r.sourceStart || 0,
      source: { ...r.source, isFile: false },
      endMediaTime: r.endMediaTime,
      rate: r.rate || 1,
      capturedAt: Date.now()
    };
    S.hist = hist;
    return hist;
  }
  if (S.fileHist) { S.hist = S.fileHist; return S.fileHist; }
  if (!hasChrome) throw new Error('Open an audio file to try Loopcatcher here.');
  if (!S.power) throw new Error('Listening is off — turn on the switch at the top and play the video.');
  if (!S.tab || !capturable(S.tab.url)) throw new Error('Open a tab that is playing a video (e.g. YouTube).');
  if (st && st.ctxState === 'suspended') throw new Error('Click once anywhere on the video page so Loopcatcher can hear it.');
  if (st && st.ad) throw new Error('An ad is playing — grab again once the music starts.');
  if (st && !st.hasMedia) throw new Error('No video or audio player found on this page.');
  throw new Error('Nothing captured yet — play the video for a few seconds, then grab.');
}

function chooseSegment(hist) {
  const n = pcmLen(hist);
  const sr = hist.sr;
  const cuts = [0, ...(hist.breaks || []).filter((b) => b > 0 && b < n).sort((a, b) => a - b), n];
  const segs = [];
  for (let i = 0; i < cuts.length - 1; i++) if (cuts[i + 1] > cuts[i]) segs.push({ a: cuts[i], b: cuts[i + 1] });
  if (!segs.length) return { a: 0, b: n };
  const min = 8 * sr;
  const last = segs[segs.length - 1];
  if (last.b - last.a >= min) return last;
  for (let i = segs.length - 2; i >= 0; i--) if (segs[i].b - segs[i].a >= min) return segs[i];
  return segs.reduce((m, s) => (s.b - s.a > m.b - m.a ? s : m), segs[0]);
}

async function analyze(hist) {
  if (hist.analysis) return hist.analysis;
  const seg = chooseSegment(hist);
  const mono = toMono(slicePcm(hist, seg.a, seg.b));
  await nextFrame();
  const chroma = chromagram(mono, hist.sr);
  const tempo = detectTempo(mono, hist.sr, { chroma });
  // The key uses all of the current track's audio (pauses and seeks don't matter for the key),
  // up to the last 2 minutes — more audio makes the key far more reliable.
  const n = pcmLen(hist);
  const ka = Math.max(hist.sourceStart || 0, n - Math.round(120 * hist.sr));
  let key;
  if (n - ka > seg.b - seg.a + hist.sr * 2) {
    await nextFrame();
    key = detectKey(toMono(slicePcm(hist, ka, n)), hist.sr);
  } else key = detectKey(mono, hist.sr, chroma);
  hist.analysis = { seg, mono, tempo, key };
  return hist.analysis;
}

function histMono(hist) {
  if (!hist._mono) hist._mono = toMono(hist);
  return hist._mono;
}

function xfadeSamples(sr) { return Math.round((settings.xfadeMs / 1000) * sr); }

function mediaTimeAt(hist, pos) {
  if (!hist) return null;
  if (hist.source && hist.source.isFile) return (pos + (hist.offset || 0)) / hist.sr;
  const n = pcmLen(hist);
  if ((hist.breaks || []).some((b) => b > pos && b < n)) return null;
  if (hist.endMediaTime == null || !isFinite(hist.endMediaTime)) return null;
  const t = hist.endMediaTime - ((n - pos) / hist.sr) * (hist.rate || 1);
  return t >= 0 ? t : null;
}

/**
 * Picks a bar-aligned region. mode: 'latest' | 'random' | 'first'.
 * The loop starts exactly on the downbeat hit (so it lines up with a DAW grid and the
 * sequencer), and its length is checked against where the next bar really starts.
 */
function pickRegion(hist, an, barsWanted, mode) {
  const { seg, tempo, mono } = an;
  const sr = hist.sr;
  const segLen = seg.b - seg.a;
  const xf = xfadeSamples(sr);
  const margin = Math.round(0.01 * sr);
  if (tempo) {
    const beatSmp = tempo.beatSec * sr;
    let bars = barsWanted;
    while (bars >= 0.5) {
      const beats = Math.max(1, Math.round(bars * 4));
      const nominal = Math.round(beats * beatSmp);
      const step = bars >= 1 ? 4 : 2;
      const cands = [];
      tempo.beats.forEach((t, i) => {
        if ((((i - tempo.downbeat) % step) + step) % step !== 0) return;
        const pos = Math.round(t * sr);
        if (pos < xf || pos + nominal + margin > segLen) return;
        cands.push(i);
      });
      if (cands.length) {
        let i;
        if (mode === 'random') {
          const cur = S.loop && S.loop.mediaStart;
          let pool = cands;
          if (cur != null) {
            const other = cands.filter((c) => {
              const mt = mediaTimeAt(hist, seg.a + Math.round(tempo.beats[c] * sr));
              return mt == null || Math.abs(mt - cur) > tempo.beatSec * 0.5;
            });
            if (other.length) pool = other;
          }
          i = pool[Math.floor(Math.random() * pool.length)];
        } else if (mode === 'first') i = cands[Math.min(cands.length - 1, Math.floor(cands.length * 0.15))];
        else i = cands[cands.length - 1];
        return { ...regionAtBeat(hist, an, i, beats), bars };
      }
      bars /= 2;
    }
  }
  // no steady beat: loop the whole segment
  const start = seg.a + Math.min(xf, Math.max(0, segLen - 64));
  return { start, len: Math.max(32, seg.b - start), beats: 4, bars: 1, ok: false, drift: false };
}

/** The loop of `beats` beats starting on beat i of the analysis: on the hit, real bar length. */
function regionAtBeat(hist, an, i, beats) {
  const { seg, tempo, mono } = an;
  const sr = hist.sr;
  const segLen = seg.b - seg.a;
  const xf = xfadeSamples(sr);
  const nominal = Math.round(beats * tempo.beatSec * sr);
  const beatPos = Math.round(tempo.beats[i] * sr);
  const si = refineTransientInfo(mono, sr, beatPos, 30, 20);
  let start = si.pos;
  let found = si.found;
  if (start < xf || start + nominal > segLen) { start = beatPos; found = false; }
  let len = loopLengthFromBeats(mono, sr, tempo, i, beats, { pos: start, found });
  if (start + len > segLen) len = nominal;
  return { start: seg.a + start, len, beats, ok: true, drift: len !== nominal };
}

/** Scans everything heard and lists the most loopable bars (Best). */
async function findBest() {
  if (S.busy) return;
  engine.resume();
  setBusy(true, 'Scanning for the best loops…');
  try {
    const hist = await getHistory();
    if (pcmLen(hist) < hist.sr * 4) throw new Error('Need a few more seconds of audio to compare loops.');
    await nextFrame();
    const an = await analyze(hist);
    if (!an.tempo) throw new Error('No steady beat found to line loops up with.');
    await nextFrame();
    let bars = S.bars;
    let beats = Math.max(1, Math.round(bars * 4));
    let found = rankLoops(an.mono, hist.sr, an.tempo, beats, { max: 5, step: bars >= 1 ? 4 : 2 });
    while (!found.length && bars > 0.5) {
      bars /= 2;
      beats = Math.max(1, Math.round(bars * 4));
      found = rankLoops(an.mono, hist.sr, an.tempo, beats, { max: 5, step: bars >= 1 ? 4 : 2 });
    }
    if (!found.length) throw new Error('Not enough audio for a full loop yet — let it play longer.');
    const xf = xfadeSamples(hist.sr);
    S.best = {
      hist, an, beats,
      items: found
        .map((c) => ({ ...c, ...regionAtBeat(hist, an, c.beat, beats) }))
        .filter((r) => r.start >= xf && r.start + r.len <= an.seg.b)
    };
    renderBest();
    if (S.best.items.length) pickBest(0);
  } catch (e) {
    toast(e.message || String(e), true, 4000);
  } finally {
    setBusy(false);
  }
}

function pickBest(idx) {
  const B = S.best;
  const r = B && B.items[idx];
  if (!r) return;
  const loop = makeLoop(B.hist, B.an.key, r.start, r.len, r.beats, { tempoCertain: !!B.an.tempo.certain });
  setLoop(loop, { play: true });
  B.current = idx;
  renderBest();
  addRecent(loop);
  logSample('grab', loop);
}

function renderBest() {
  const B = S.best;
  $('bestWrap').classList.toggle('hidden', !B);
  const list = $('bestList');
  list.textContent = '';
  if (!B) return;
  B.items.forEach((r, i) => {
    const b = document.createElement('button');
    b.className = i === B.current ? 'current' : '';
    const t = document.createElement('span');
    t.className = 'rt';
    const mt = mediaTimeAt(B.hist, r.start);
    t.textContent = mt != null ? fmtTime(mt) : `${Math.round((r.start - B.an.seg.a) / B.hist.sr)} s in`;
    const m = document.createElement('span');
    m.className = 'rm';
    m.textContent = barsLabel(r.beats / 4);
    const bar = document.createElement('span');
    bar.className = 'best-score';
    bar.title = `Loopability ${Math.round(r.score * 100)}%`;
    const fill = document.createElement('i');
    fill.style.width = Math.round(Math.max(0.05, (r.score - 0.5) * 2) * 100) + '%';
    bar.appendChild(fill);
    b.append(t, bar, m);
    b.onclick = () => pickBest(i);
    list.appendChild(b);
  });
}

let loopIdSeq = 0;
function makeLoop(hist, key, start, len, beats, extra = {}) {
  const sr = hist.sr;
  const pcm = cutLoop(hist, start, len, xfadeSamples(sr));
  return {
    id: ++loopIdSeq,
    pcm,
    hist,
    start,
    len,
    beats,
    bpm: (beats * 60) / (pcmLen(pcm) / sr),
    key,
    source: hist.source,
    mediaStart: mediaTimeAt(hist, start),
    mediaEnd: mediaTimeAt(hist, start + len),
    edited: false,
    capturedAt: hist.capturedAt || Date.now(),
    ...extra
  };
}

// ------------------------------------------------------------------ persistence (IndexedDB)
// Loops are saved with a window of their source audio (16-bit, ≤ 60 s, shared between the
// current loop, the undo history and the newest recent loops), so a reopened loop can still
// be re-cut, nudged and lengthened. Older recents keep only the loop itself.
const SRC_MAX_SEC = 60;
const UNDO_KEEP = 10;
let hidSeq = 0;
function newHid() { return 'h' + Date.now().toString(36) + (++hidSeq).toString(36); }

function srcWindow(L) {
  const h = L.hist;
  const n = pcmLen(h);
  const max = Math.round(SRC_MAX_SEC * h.sr);
  if (n <= max) return { a: 0, b: n };
  const a = Math.round(clamp(L.start + L.len / 2 - max / 2, 0, n - max));
  return { a, b: a + max };
}
function srcKeyOf(L) {
  if (!L || !L.hist || !L.hist.hid) return null;
  return `src:${L.hist.hid}:${srcWindow(L).a}`;
}
function toI16(f32, scale) {
  const o = new Int16Array(f32.length);
  for (let i = 0; i < f32.length; i++) { const v = Math.round(f32[i] * scale); o[i] = v > 32767 ? 32767 : v < -32768 ? -32768 : v; }
  return o;
}
const savedSrc = new Set();
async function ensureSrcSaved(L) {
  const key = srcKeyOf(L);
  if (!key || savedSrc.has(key)) return key;
  const h = L.hist;
  const n = pcmLen(h);
  const { a, b } = srcWindow(L);
  let peak = 0;
  for (const c of h.ch) for (let i = a; i < b; i++) { const v = Math.abs(c[i]); if (v > peak) peak = v; }
  const scale = peak > 1 ? 32767 / peak : 32767;
  const brk = h.breaks || [];
  const ok = await idbSet(key, {
    sr: h.sr,
    ch: h.ch.map((c) => toI16(c.subarray(a, b), scale)),
    scale,
    breaks: brk.filter((x) => x > a && x < b).map((x) => x - a),
    sourceStart: Math.max(0, (h.sourceStart || 0) - a),
    offset: (h.offset || 0) + a,
    endMediaTime: h.endMediaTime == null || brk.some((x) => x > b && x < n) ? null : h.endMediaTime - ((n - b) / h.sr) * (h.rate || 1),
    rate: h.rate || 1,
    source: h.source,
    capturedAt: h.capturedAt
  });
  if (ok) savedSrc.add(key);
  return ok ? key : null;
}
async function loadSrc(key) {
  const r = key && (await idbGet(key));
  if (!r || !r.ch) return null;
  const k = 1 / (r.scale || 32767);
  const ch = r.ch.map((c) => { const f = new Float32Array(c.length); for (let i = 0; i < c.length; i++) f[i] = c[i] * k; return f; });
  savedSrc.add(key);
  return { hid: key.split(':')[1], sr: r.sr, ch, breaks: r.breaks || [], sourceStart: r.sourceStart || 0, offset: r.offset || 0, endMediaTime: r.endMediaTime, rate: r.rate || 1, source: r.source, capturedAt: r.capturedAt };
}

function loopRecord(L, srcKey = null) {
  const a = srcKey ? srcWindow(L).a : 0;
  return {
    rid: L.rid || null,
    sr: L.pcm.sr,
    ch: L.pcm.ch,
    beats: L.beats,
    key: L.key,
    tempoCertain: L.tempoCertain,
    source: L.source,
    mediaStart: L.mediaStart,
    mediaEnd: L.mediaEnd,
    capturedAt: L.capturedAt,
    edited: !!L.edited,
    src: srcKey ? { key: srcKey, start: L.start - a, len: L.len } : null,
    savedAt: Date.now()
  };
}

function loopFromRecord(r, hist = null) {
  const pcm = ensureStereo({ sr: r.sr, ch: r.ch });
  const len = pcmLen(pcm);
  const withSrc = !!(hist && r.src && r.src.start >= 0 && r.src.start + r.src.len <= pcmLen(hist));
  return {
    id: ++loopIdSeq,
    rid: r.rid || null,
    pcm,
    hist: withSrc ? hist : null,
    start: withSrc ? r.src.start : 0,
    len: withSrc ? r.src.len : len,
    beats: r.beats,
    bpm: (r.beats * 60) / (len / r.sr),
    key: r.key,
    source: r.source || { title: 'Loop' },
    mediaStart: r.mediaStart,
    mediaEnd: r.mediaEnd,
    edited: withSrc ? !!r.edited : true,
    restored: !withSrc,
    tempoCertain: r.tempoCertain,
    capturedAt: r.capturedAt || Date.now()
  };
}

// loads a saved loop together with its source audio (when it was kept)
const srcCache = new Map();
async function loopFromRecordFull(r) {
  let hist = null;
  if (r && r.src && r.src.key) {
    if (!srcCache.has(r.src.key)) srcCache.set(r.src.key, loadSrc(r.src.key));
    hist = await srcCache.get(r.src.key);
  }
  return loopFromRecord(r, hist);
}

/** Writes everything that is waiting to be saved (before handing over to another window). */
function flushSaves() {
  return Promise.all([saveSettings, saveFx, saveCurrentSoon, saveSeqSoon, saveShotSoon, savePadsSoon].map((f) => Promise.resolve(f.flush()).catch(() => {})));
}

function closeSidePanel() {
  try {
    if (chrome.sidePanel && chrome.sidePanel.close && myWindowId != null) { chrome.sidePanel.close({ windowId: myWindowId }).catch(() => window.close()); return; }
  } catch (e) { /* older Chrome: fall through */ }
  window.close();
}

const saveCurrentSoon = debounce(async () => {
  if (S.loop) idbSet('current', loopRecord(S.loop, await ensureSrcSaved(S.loop))); else idbDel('current');
  saveUndoSoon();
}, 1200);

// undo history survives closing the panel (last UNDO_KEEP steps); each loop is written once
const savedUndo = new Set();
let undoUid = 0;
const saveUndoSoon = debounce(async () => {
  const keep = S.undo.slice(-UNDO_KEEP);
  const index = [];
  for (const snap of keep) {
    const L = snap.loop;
    if (!L) { index.push(null); continue; }
    if (pcmLen(L.pcm) > 60 * L.pcm.sr) continue;
    if (!L.uid) L.uid = 'u' + Date.now().toString(36) + (++undoUid).toString(36);
    if (!savedUndo.has(L.uid)) {
      if (await idbSet('undo:' + L.uid, loopRecord(L, await ensureSrcSaved(L)))) savedUndo.add(L.uid);
    }
    index.push(L.uid);
  }
  await idbSet('undoIndex', index);
  gcSaved(index);
}, 1500);

// deletes saved loops/sources nothing points at any more
async function gcSaved(undoIndex) {
  const live = new Set((undoIndex || []).filter(Boolean).map((u) => 'undo:' + u));
  const srcLive = new Set();
  const add = (L) => { const k = srcKeyOf(L); if (k) srcLive.add(k); };
  if (S.loop) add(S.loop);
  for (const snap of S.undo.slice(-UNDO_KEEP)) if (snap.loop) add(snap.loop);
  for (const r of S.recent.slice(0, RECENT_MEM_MAX)) {
    const m = recentMem.get(r.rid);
    if (m) add(m); else if (r.src) srcLive.add(r.src);
  }
  for (const k of await idbKeys('undo:')) if (!live.has(k)) { idbDel(k); savedUndo.delete(k.slice(5)); }
  for (const k of await idbKeys('src:')) if (!srcLive.has(k)) { idbDel(k); savedSrc.delete(k); srcCache.delete(k); }
}

const saveSeqSoon = debounce(() => {
  const q = engine.seq;
  storeSlot();
  store.set({
    seqState: {
      v: 2, view: S.seq.view, mode: S.seq.mode, style: S.seq.style, bars: S.seq.bars, inst: S.seq.inst, hits: S.seq.hits,
      length: S.seq.length, notes: S.seq.notes, seed: S.seq.seed, octave: S.seq.octave, edited: S.seq.edited,
      kit: S.seq.kit, slot: S.seq.slot, slots: S.seq.slots, chain: S.seq.chain, lane: S.seq.lane, scaleLock: S.seq.scaleLock,
      groove: S.seq.groove, grooveAmt: S.seq.grooveAmt,
      swing: q.swing, humanize: q.humanize, level: q.level, tone: q.tone
    }
  });
}, 500);

const saveShotSoon = debounce(() => {
  const sh = S.shot;
  if (!sh) { idbDel('shot'); return; }
  idbSet('shot', { sr: sh.win.sr, ch: sh.win.ch, a: sh.a, b: sh.b, kind: sh.kind, where: sh.where, root: sh.root, manual: sh.manual, pitched: sh.pitched });
}, 600);

// recent loops: every grab is kept (last RECENT_MAX) so you can go back to it
const recentMem = new Map();

async function addRecent(loop) {
  const rid = 'r' + Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36);
  loop.rid = rid;
  recentMem.set(rid, loop);
  while (recentMem.size > RECENT_MEM_MAX) recentMem.delete(recentMem.keys().next().value);
  const meta = {
    rid,
    t: Date.now(),
    title: (loop.source && loop.source.title) || 'Loop',
    artist: (loop.source && loop.source.artist) || '',
    bpm: Math.round(loop.bpm * 10) / 10,
    key: loop.key ? loop.key.short : '',
    beats: loop.beats,
    src: srcKeyOf(loop)
  };
  S.recent = [meta, ...S.recent.filter((r) => r.rid !== rid)];
  const dropped = S.recent.slice(RECENT_MAX);
  S.recent = S.recent.slice(0, RECENT_MAX);
  renderRecent();
  await idbSet('loop:' + rid, loopRecord(loop, await ensureSrcSaved(loop)));
  for (const d of dropped) { idbDel('loop:' + d.rid); recentMem.delete(d.rid); }
  await idbSet('recentIndex', S.recent);
}

async function openRecent(rid) {
  if (S.busy) return;
  const meta = S.recent.find((r) => r.rid === rid);
  let loop;
  const mem = recentMem.get(rid);
  if (mem) loop = { ...mem, id: ++loopIdSeq };
  else {
    const rec = await idbGet('loop:' + rid);
    if (!rec || !rec.ch) {
      toast('That loop is no longer stored.', true);
      S.recent = S.recent.filter((r) => r.rid !== rid);
      idbSet('recentIndex', S.recent);
      renderRecent();
      return;
    }
    rec.rid = rid;
    loop = await loopFromRecordFull(rec);
  }
  loop.rid = rid;
  setLoop(loop, { play: engine.playing || settings.autoPlay });
  toast(`Loaded “${meta ? meta.title : 'loop'}”`);
}

function renderRecent() {
  const wrap = $('recentWrap');
  const list = $('recentList');
  list.textContent = '';
  const items = S.recent.slice(0, 6);
  wrap.classList.toggle('hidden', !items.length);
  for (const r of items) {
    const b = document.createElement('button');
    b.className = 'recent-item' + (S.loop && S.loop.rid === r.rid ? ' current' : '');
    const t = document.createElement('span');
    t.className = 'rt';
    t.textContent = r.title;
    const m = document.createElement('span');
    m.className = 'rm';
    m.textContent = `${r.bpm} · ${r.key} · ${barsShort(r.beats / 4)}b`;
    b.title = `${r.title}${r.artist ? ' — ' + r.artist : ''} · ${new Date(r.t).toLocaleString()}`;
    b.append(t, m);
    b.onclick = () => openRecent(r.rid);
    list.appendChild(b);
  }
}

async function clearRecent() {
  for (const r of S.recent) idbDel('loop:' + r.rid);
  S.recent = [];
  recentMem.clear();
  await idbSet('recentIndex', []);
  renderRecent();
  toast('Recent loops cleared');
}

// ------------------------------------------------------------------ loop state + history
function snapshot() { return { loop: S.loop, stems: S.stems, slices: S.slices }; }

function pushUndo() {
  S.undo.push(snapshot());
  if (S.undo.length > 30) S.undo.shift();
  S.redo = [];
  saveUndoSoon();
}

/**
 * Makes `loop` the current loop. carry = re-split stems for the edited loop and keep the
 * stem mix (mute/solo/levels) the user had.
 */
function setLoop(loop, { undo = true, keepStems = false, carry = false, play = false } = {}) {
  if (undo) pushUndo();
  const prevStems = S.stems;
  S.loop = loop;
  if (!keepStems) S.stems = null;
  else if (S.stems && loop) S.stems = { ...S.stems, loopId: loop.id }; // same audio, new loop object
  S.slices = null;
  engine.setLoop(loop ? loop.pcm : null, loop ? loop.beats : 4);
  if (keepStems && S.stems) { engine.setStems(S.stems.pcm); applyStemGains(); }
  if (loop) S.lastKey = loop.key;
  if (loop && S.sliceOpen) computeSlices();
  if (loop && play && !engine.playing) engine.play();
  renderAfterLoopChange();
  saveCurrentSoon();
  if (carry && loop && prevStems && !keepStems) setTimeout(() => carryStems(prevStems), 0);
}

function renderAfterLoopChange() {
  // pads and the Kit track follow the loop: re-slice whenever it changes
  if (S.loop) computeSlices();
  else { S.slices = null; engine.setPads({ slices: [] }); }
  if (S.seq.groove) applyGroove();
  renderLoop();
  renderStems();
  renderPads();
  renderRecent();
  renderSeqStatus();
  if (S.activeTab === 'seq') renderSeq();
}

async function carryStems(prev) {
  const ok = await separateStems();
  if (ok && S.stems) {
    S.stems.vol = { ...prev.vol };
    S.stems.mute = { ...prev.mute };
    S.stems.solo = { ...prev.solo };
    applyStemGains();
    renderStems();
  }
}

function restoreSnap(snap) {
  S.loop = snap.loop;
  S.stems = snap.stems;
  S.slices = snap.slices;
  engine.setLoop(S.loop ? S.loop.pcm : null, S.loop ? S.loop.beats : 4);
  if (S.stems) { engine.setStems(S.stems.pcm); applyStemGains(); }
  if (S.loop && S.sliceOpen && !S.slices) computeSlices();
  if (S.loop) S.lastKey = S.loop.key;
  renderAfterLoopChange();
  saveCurrentSoon();
}

function undo() {
  const snap = S.undo.pop();
  if (!snap) { toast('Nothing to undo'); return; }
  S.redo.push(snapshot());
  restoreSnap(snap);
}

function redo() {
  const snap = S.redo.pop();
  if (!snap) { toast('Nothing to redo'); return; }
  S.undo.push(snapshot());
  restoreSnap(snap);
}

function clearLoop() {
  if (!S.loop) return;
  setLoop(null);
  $('banner').classList.add('hidden');
  toast('Loop cleared — Undo brings it back');
}

async function doGrab(mode = 'latest', opts = {}) {
  if (S.busy) return;
  engine.resume();
  setBusy(true, mode === 'random' ? 'Finding a random loop…' : 'Grabbing…');
  try {
    const hist = opts.hist || (await getHistory());
    if (pcmLen(hist) < hist.sr * 1.5) throw new Error('Need a few more seconds of audio — let it play a bit longer.');
    setBusy(true, 'Finding tempo, key & downbeat…');
    await nextFrame();
    const an = await analyze(hist);
    const r = pickRegion(hist, an, S.bars, hist.source.isFile && mode === 'latest' ? 'first' : mode);
    const loop = makeLoop(hist, an.key, r.start, r.len, r.beats, { tempoCertain: !!(an.tempo && an.tempo.certain) });
    setLoop(loop, { play: settings.autoPlay });
    if (!r.ok) toast("Couldn't find a steady beat — looped the whole clip instead.");
    else if (Math.abs(r.bars - S.bars) > 1e-6) toast(`Only enough audio for ${barsLabel(r.bars)} — grabbed that.`);
    else if (r.drift) toast('Tempo drifts in this recording — loop length matched to the real bar.');
    else if (an.key && an.key.certain === false) toast(`Not sure about the key — it could also be ${an.key.alt.name}. Click KEY to switch.`, false, 5500);
    else if (an.tempo && !an.tempo.certain) toast('Not sure about the tempo — tap along with TAP, or try ½ / ×2.', false, 5500);
    if (settings.autoPause && !hist.source.isFile && S.port) {
      try { S.port.postMessage({ type: 'media', action: 'pause' }); } catch (e) { /* ignore */ }
    }
    S.bannerDismissed = null;
    $('banner').classList.add('hidden');
    logSample('grab', loop);
    addRecent(loop);
    if (opts.melody) {
      setBusy(true, 'Separating stems…');
      const ok = await separateStems();
      if (ok && S.stems) {
        S.stems.mute = { drums: true };
        applyStemGains();
        renderStems();
        toast('Melody loop — drums muted (see Stems)');
      }
    }
    if (settings.autoPlay && engine.blocked()) toast('Loop ready — press ▶ to hear it');
  } catch (e) {
    toast(e.message || String(e), true, 4200);
  } finally {
    setBusy(false);
  }
}

function recut(start, len, beats, extra = {}) {
  const L = S.loop;
  if (!L || !L.hist) { toast('This loop has no source audio to re-cut.', true); return; }
  const n = pcmLen(L.hist);
  start = Math.round(clamp(start, 0, n - 64));
  len = Math.round(clamp(len, 64, n - start));
  const loop = makeLoop(L.hist, L.key, start, len, beats, { rid: L.rid, tempoCertain: L.tempoCertain, ...extra });
  setLoop(loop, { play: false, carry: true });
}

function setBars(bars) {
  S.bars = bars;
  settings.bars = bars;
  saveSettings();
  renderBarsChips();
  renderGrabState();
  const L = S.loop;
  if (!L) return;
  if (!L.hist) { toast(`Next grab will be ${barsLabel(bars)}`); return; }
  const beatSmp = L.len / L.beats;
  const beats = Math.max(1, Math.round(bars * 4));
  const len = Math.round(beats * beatSmp);
  const n = pcmLen(L.hist);
  if (len > n) { toast(`Not enough captured audio for ${barsLabel(bars)}.`, true); return; }
  let start = L.start;
  if (start + len > n) {
    const over = start + len - n;
    start -= Math.ceil(over / beatSmp) * beatSmp;
    if (start < 0) start = 0;
  }
  recut(start, len, beats);
}

function nudge(dir) {
  const L = S.loop;
  if (!L || !L.hist) return;
  const beatSmp = L.len / L.beats;
  const n = pcmLen(L.hist);
  const start = L.start + dir * beatSmp;
  if (start < 0 || start + L.len > n) { toast('Reached the edge of the captured audio.'); return; }
  recut(start, L.len, L.beats);
}

function halfDouble(factor) {
  const L = S.loop;
  if (!L) return;
  const beats = L.beats * factor;
  if (beats < 1 || beats > 128) return;
  setLoop({ ...L, id: ++loopIdSeq, beats, bpm: L.bpm * factor, tempoCertain: true }, { keepStems: true, play: false });
  toast(`${fmtBpm(S.loop.bpm)} BPM · ${barsLabel(beats / 4)}`);
}

function setBpmTyped(v) {
  const L = S.loop;
  const bpm = parseFloat(v);
  if (!L) return;
  if (!(bpm >= 40 && bpm <= 250)) { renderLoop(); return; }
  if (Math.abs(bpm - L.bpm) < 0.005) { renderLoop(); return; }
  if (!L.hist) {
    // no source audio: keep the sound, reinterpret how many beats it holds
    const dur = pcmLen(L.pcm) / L.pcm.sr;
    const beats = Math.max(1, Math.round((dur * bpm) / 60));
    setLoop({ ...L, id: ++loopIdSeq, beats, tempoCertain: true }, { keepStems: true, play: false });
    toast(`Counted as ${beats} beats · ${fmtBpm(S.loop.bpm)} BPM. Use Warp to change the speed.`);
    return;
  }
  const len = Math.round(((L.beats * 60) / bpm) * L.hist.sr);
  if (L.start + len > pcmLen(L.hist)) { toast('Not enough captured audio at that tempo.', true); renderLoop(); return; }
  recut(L.start, len, L.beats, { tempoCertain: true });
}

// tap tempo: snaps to a simple multiple of the detected tempo when it's close
let taps = [];
let tapTimer = null;
function tapTempo() {
  const now = performance.now();
  if (taps.length && now - taps[taps.length - 1] > 2000) taps = [];
  taps.push(now);
  if (taps.length > 9) taps.shift();
  const btn = $('bpmTap');
  btn.classList.add('hit');
  setTimeout(() => btn.classList.remove('hit'), 90);
  clearTimeout(tapTimer);
  if (taps.length < 2) { $('bpmInput').value = ''; $('bpmInput').placeholder = 'tap…'; return; }
  let sum = 0;
  for (let i = 1; i < taps.length; i++) sum += taps[i] - taps[i - 1];
  const tapped = 60000 / (sum / (taps.length - 1));
  $('bpmInput').value = tapped.toFixed(1);
  if (taps.length >= 4) tapTimer = setTimeout(() => applyTap(tapped), 1300);
}

function applyTap(tapped) {
  taps = [];
  $('bpmInput').placeholder = '—';
  const L = S.loop;
  if (!L) { renderLoop(); toast(`Tapped ${tapped.toFixed(1)} BPM — grab a loop to use it`); return; }
  let best = null;
  let bestRatio = 1;
  for (const r of [0.5, 2 / 3, 0.75, 1, 4 / 3, 1.5, 2]) {
    const c = L.bpm * r;
    if (Math.abs(c - tapped) / tapped < 0.04 && (best == null || Math.abs(c - tapped) < Math.abs(best - tapped))) { best = c; bestRatio = r; }
  }
  if (best != null && bestRatio === 1) { S.loop = { ...L, tempoCertain: true }; renderLoop(); saveCurrentSoon(); toast(`Tempo confirmed: ${fmtBpm(L.bpm)} BPM`); return; }
  // half / double time: same audio, just counted differently (like the ½ / ×2 buttons)
  if (best != null && (bestRatio === 0.5 || bestRatio === 2)) { halfDouble(bestRatio); return; }
  const target = best != null ? best : Math.round(tapped * 10) / 10;
  setBpmTyped(target);
  if (S.loop && Math.abs(S.loop.bpm - target) < 0.05) toast(`Tempo set to ${fmtBpm(target)} BPM`);
}

function reverseLoop() {
  const L = S.loop;
  if (!L) return;
  setLoop({ ...L, id: ++loopIdSeq, pcm: reversePcm(currentMix()), edited: true }, { play: false, carry: true });
}

function waveSnap(a, b, mode) {
  const L = S.loop;
  if (!L) return { a, b };
  const beatSmp = L.len / L.beats;
  if (S.snap) {
    if (mode === 'move') {
      const k = Math.round((a - L.start) / beatSmp);
      a = L.start + k * beatSmp;
      b = a + L.len;
    } else if (mode === 'start') {
      const nb = Math.max(1, Math.round((b - a) / beatSmp));
      a = b - nb * beatSmp;
    } else {
      const nb = Math.max(1, Math.round((b - a) / beatSmp));
      b = a + nb * beatSmp;
    }
  } else {
    const m = histMono(L.hist);
    if (mode === 'move') {
      a = zeroCrossNear(m, a, 400);
      b = a + L.len;
    } else if (mode === 'start') a = zeroCrossNear(m, a, 400);
    else b = zeroCrossNear(m, b, 400);
  }
  return { a, b };
}

function onWaveCommit({ a, b }) {
  const L = S.loop;
  if (!L) return;
  const beatSmp = L.len / L.beats;
  const beats = S.snap ? Math.max(1, Math.round((b - a) / beatSmp)) : (b - a) / beatSmp;
  recut(a, b - a, beats);
}

// ------------------------------------------------------------------ loop rendering
let wave;
function renderWave() {
  const L = S.loop;
  $('waveEmpty').classList.toggle('hidden', !!L);
  if (!L) {
    wave.clear();
    $('tStart').textContent = '';
    $('tEnd').textContent = '';
    $('loopInfo').textContent = '';
    return;
  }
  const slices = S.sliceOpen && S.slices ? S.slices.points : null;
  wave.hi = S.sliceOpen ? S.padSel : -1;
  const plen = pcmLen(L.pcm);
  const editable = !L.edited && !!L.hist;
  if (!editable) {
    wave.set({ src: L.pcm, viewA: 0, viewB: plen, regA: 0, regB: plen, beat: plen / L.beats, editable: false, slices, showRegion: true });
  } else {
    const n = pcmLen(L.hist);
    let va;
    let vb;
    if (S.zoomOut) { va = 0; vb = n; }
    else {
      const pad = Math.round(L.len * 0.12);
      va = Math.max(0, L.start - pad);
      vb = Math.min(n, L.start + L.len + pad);
    }
    wave.set({ src: L.hist, viewA: va, viewB: vb, regA: L.start, regB: L.start + L.len, beat: L.len / L.beats, editable: true, slices, showRegion: true });
  }
  $('tStart').textContent = L.mediaStart != null && !L.edited ? fmtTime(L.mediaStart) : '';
  $('tEnd').textContent = L.mediaEnd != null && !L.edited ? fmtTime(L.mediaEnd) : '';
  const tag = L.restored ? 'saved' : L.edited ? 'edited' : 'seamless';
  $('loopInfo').textContent = `${(plen / L.pcm.sr).toFixed(2)} s · ${tag}`;
  $('wave').title = editable ? 'Drag the edges to trim · drag inside to move · ← → move by a beat'
    : L.restored ? 'Saved loop — grab again to re-cut from the source' : 'Edited loop — Undo gets the original cut back';
}

function renderBarsChips() {
  for (const b of $('barsChips').querySelectorAll('button')) {
    b.classList.toggle('on', Math.abs(Number(b.dataset.bars) - S.bars) < 1e-6);
  }
}

function renderLoop() {
  const L = S.loop;
  const bpmEl = $('bpmInput');
  if (document.activeElement !== bpmEl && !taps.length) bpmEl.value = L ? fmtBpm(L.bpm) : '';
  const K = L && L.key;
  const keyUnsure = !!(K && K.certain === false);
  $('keyVal').textContent = K ? K.short + (keyUnsure ? '?' : '') : '—';
  $('keyVal').classList.toggle('unsure', keyUnsure);
  $('keyVal').title = !K ? 'Key of the loop'
    : K.userSet ? `${K.name} — set by you. Click to try the next likely key.`
      : keyUnsure ? `Not sure — ${K.name}, but it could also be ${K.alt ? K.alt.name : 'a related key'}. Click to try the next likely key.`
        : `${K.name} (confidence ${(K.confidence * 100).toFixed(0)}%). Click to try related keys.`;
  $('bpmUnsure').classList.toggle('hidden', !(L && L.tempoCertain === false));
  $('loopVal').textContent = L ? barsLabel(L.beats / 4) : '—';
  renderBarsChips();
  renderWave();
  const has = !!L;
  const hasSrc = has && !L.edited && !!L.hist;
  for (const id of ['btnClear', 'toolReverse', 'toolWarp', 'bpmHalf', 'bpmDouble']) $(id).disabled = !has;
  $('nudgeL').disabled = $('nudgeR').disabled = !hasSrc;
  $('toolZoom').disabled = !hasSrc;
  $('btnUndo').disabled = !S.undo.length;
  $('btnRedo').disabled = !S.redo.length;
  const press = (id, on) => { $(id).classList.toggle('on', on); $(id).setAttribute('aria-pressed', String(on)); };
  press('toolSnap', S.snap);
  press('toolZoom', S.zoomOut);
  press('toolWarp', S.warpOpen && has);
  $('warpPanel').classList.toggle('hidden', !(S.warpOpen && has));
  for (const b of $('warpEngine').querySelectorAll('button')) b.classList.toggle('on', b.dataset.engine === S.warpEngine);
  renderStatus();
}

// ------------------------------------------------------------------ warp
async function applyWarp() {
  const L = S.loop;
  if (!L || S.busy) return;
  const target = parseFloat($('warpBpm').value);
  const semis = parseInt($('warpPitch').value, 10) || 0;
  if (!(target >= 40 && target <= 250)) { toast('Enter a target BPM between 40 and 250.', true); return; }
  if (Math.abs(target - L.bpm) < 0.01 && !semis) { toast('Nothing to change.'); return; }
  setBusy(true, 'Warping…');
  await nextFrame();
  try {
    const src = currentMix();
    const outLen = Math.round((pcmLen(src) * L.bpm) / target);
    const pcm = warpLoop(src, outLen, semis, { engine: S.warpEngine, formants: semis !== 0 && $('warpFormants').checked });
    setLoop({ ...L, id: ++loopIdSeq, pcm, bpm: (L.beats * 60) / (outLen / pcm.sr), edited: true }, { play: false, carry: true });
    toast(`Warped to ${fmtBpm(target)} BPM${semis ? `, ${semis > 0 ? '+' : ''}${semis} st` : ''}`);
  } finally {
    setBusy(false);
  }
}

// ------------------------------------------------------------------ slices & pads
function computeSlices() {
  const L = S.loop;
  if (!L) { S.slices = null; engine.setPads({ slices: [] }); return; }
  const n = pcmLen(L.pcm);
  const sr = L.pcm.sr;
  let pts;
  if (S.sliceMode === 'onsets') {
    const mono = toMono(currentMix());
    const sixteenth = n / Math.max(1, L.beats * 4);
    const ons = findOnsets(mono, sr, { minGapSec: Math.max(0.06, (sixteenth / sr) * 0.9), max: 24 });
    pts = [0];
    for (const o of ons) {
      if (o.pos < sr * 0.03 || o.pos > n - sr * 0.03) continue;
      if (o.pos - pts[pts.length - 1] < sixteenth * 0.6) continue;
      pts.push(o.pos);
      if (pts.length >= 16) break;
    }
  } else {
    const k = Number(S.sliceMode) || 16;
    pts = Array.from({ length: k }, (_, i) => Math.round((i * n) / k));
  }
  S.slices = { mode: S.sliceMode, points: pts, loopId: L.id };
  S.padSel = Math.min(S.padSel, pts.length - 1);
  S.kitRoles = null;
  engine.setPads({ slices: pts.map((a, i) => ({ a: a / sr, b: (i + 1 < pts.length ? pts[i + 1] : n) / sr })) });
}

const PAD_DEFAULTS = { pitch: 0, gain: 1, rev: false, atk: 0, rel: 1000, choke: 0, mode: 'oneshot' };
function padParams(i) { return S.padParams[i] || (S.padParams[i] = { ...PAD_DEFAULTS }); }
const savePadsSoon = debounce(() => store.set({ padParams: S.padParams }), 400);

function renderPads() {
  const wrap = $('pads');
  const has = !!(S.loop && S.slices);
  $('padsEmpty').classList.toggle('hidden', !!S.loop);
  for (const id of ['pads', 'padEdit']) $(id).classList.toggle('hidden', !S.loop);
  $('sliceModes').parentElement.classList.toggle('hidden', !S.loop);
  for (const m of $('sliceModes').querySelectorAll('button')) m.classList.toggle('on', m.dataset.mode === S.sliceMode);
  $('padRec').setAttribute('aria-pressed', String(!!S.padRec));
  if (!has) { wrap.textContent = ''; return; }
  const pts = S.slices.points;
  if (wrap.children.length !== 16) {
    wrap.textContent = '';
    for (let i = 0; i < 16; i++) {
      const b = document.createElement('button');
      b.className = 'pad';
      b.dataset.i = String(i);
      b.setAttribute('aria-label', `Pad ${i + 1} (key ${PAD_KEYS[i].toUpperCase()})`);
      const k = document.createElement('span');
      k.className = 'k';
      k.textContent = PAD_KEYS[i].toUpperCase();
      const nn = document.createElement('span');
      nn.className = 'n';
      nn.textContent = String(i + 1);
      const fl = document.createElement('span');
      fl.className = 'flag';
      b.append(k, nn, fl);
      b.style.setProperty('--pc', PAD_COLORS[Math.floor(i / 4) % PAD_COLORS.length]);
      b.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        b.setPointerCapture(e.pointerId);
        selectPad(i);
        triggerPad(i);
      });
      const up = () => engine.releasePad(i);
      b.addEventListener('pointerup', up);
      b.addEventListener('pointercancel', up);
      b.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); if (!e.repeat) { selectPad(i); triggerPad(i); } } });
      b.addEventListener('keyup', (e) => { if (e.key === 'Enter' || e.key === ' ') up(); });
      wrap.appendChild(b);
    }
  }
  [...wrap.children].forEach((b, i) => {
    b.disabled = i >= pts.length;
    b.classList.toggle('sel', i === S.padSel && i < pts.length);
    const p = padParams(i);
    const flags = [];
    if (p.pitch) flags.push((p.pitch > 0 ? '+' : '') + p.pitch);
    if (p.rev) flags.push('R');
    if (p.mode === 'gate') flags.push('G');
    if (p.choke) flags.push('ABC'[p.choke - 1]);
    b.querySelector('.flag').textContent = flags.join(' ');
  });
  renderPadEdit();
}

function renderPadEdit() {
  const i = S.padSel;
  const p = padParams(i);
  const L = S.loop;
  $('padSel').textContent = `Pad ${i + 1}`;
  if (L && S.slices) {
    const pts = S.slices.points;
    const n = pcmLen(L.pcm);
    const a = pts[i] ?? 0;
    const b = i + 1 < pts.length ? pts[i + 1] : n;
    $('padSelInfo').textContent = `${Math.round(((b - a) / L.pcm.sr) * 1000)} ms`;
  } else $('padSelInfo').textContent = '';
  $('padPitch').value = String(p.pitch); $('padPitchV').textContent = (p.pitch > 0 ? '+' : '') + p.pitch;
  $('padGain').value = String(p.gain); $('padGainV').textContent = Math.round(p.gain * 100) + '%';
  $('padAtk').value = String(p.atk); $('padAtkV').textContent = p.atk + ' ms';
  $('padRel').value = String(p.rel); $('padRelV').textContent = p.rel >= 1000 ? 'full' : p.rel + ' ms';
  $('padRev').checked = !!p.rev;
  $('padChoke').value = String(p.choke || 0);
  $('padMode').value = p.mode;
}

function selectPad(i) {
  if (!S.slices || i >= S.slices.points.length) return;
  if (S.padSel === i) return;
  S.padSel = i;
  const pads = $('pads').children;
  for (let k = 0; k < pads.length; k++) pads[k].classList.toggle('sel', k === i);
  renderPadEdit();
  wave.hi = S.sliceOpen ? i : -1;
  wave.draw();
}

function setPadParam(key, value) {
  const p = padParams(S.padSel);
  p[key] = value;
  engine.setPads({ params: S.padParams });
  renderPads();
  savePadsSoon();
}

function triggerPad(i, vel = 1) {
  const L = S.loop;
  if (!L) return;
  if (!S.slices || S.slices.loopId !== L.id) computeSlices();
  const pts = S.slices.points;
  if (i >= pts.length) return;
  engine.hitPad(i, vel);
  const pad = $('pads').children[i];
  if (pad) {
    pad.classList.remove('hit');
    void pad.offsetWidth;
    pad.classList.add('hit');
    setTimeout(() => pad.classList.remove('hit'), 140);
  }
  if (S.padRec) recordPadHit(i, vel);
}

/** Pad playing with Rec on lands in the Kit track, quantized to 16ths (starts playback if needed). */
function recordPadHit(i, vel) {
  if (!engine.playing) {
    engine.setSeq({ enabled: true });
    engine.play();
  }
  const pos = engine.recordPos();
  if (!pos) return;
  const slotIdx = engine.seq.chain ? (S.seq.chainSlots[pos.pat] ?? S.seq.slot) : S.seq.slot;
  if (slotIdx !== S.seq.slot) storeSlot();
  const target = slotIdx === S.seq.slot ? S.seq.kit : (S.seq.slots[slotIdx] || (S.seq.slots[slotIdx] = emptySlot(S.seq.bars))).kit;
  const steps = (slotIdx === S.seq.slot ? S.seq.bars : S.seq.slots[slotIdx].bars) * 16;
  const step = ((pos.step % steps) + steps) % steps;
  if (!target.notes.some((n) => n.step === step && n.pitch === i)) {
    target.notes.push({ step, len: 1, pitch: i, vel: Math.max(0.3, Math.min(1, vel)) });
    target.notes.sort((a, b) => a.step - b.step || a.pitch - b.pitch);
    target.edited = true;
    engine.skipOnce(pos.n, i);
  }
  if (slotIdx !== S.seq.slot) S.seq.slots[slotIdx] = { ...S.seq.slots[slotIdx] };
  syncSeq();
  if (S.activeTab === 'seq' && S.seq.view === 'kit') roll.set({ notes: S.seq.kit.notes, keepRange: true });
}

function chopShuffle() {
  const L = S.loop;
  if (!L || !S.slices) return;
  const pcm = shuffleSlices(currentMix(), S.slices.points);
  setLoop({ ...L, id: ++loopIdSeq, pcm, edited: true }, { play: false, carry: true });
  toast('Chopped! Chop again for another take, or Undo.');
}

function reverseSlices() {
  const L = S.loop;
  if (!L || !S.slices) return;
  const src = currentMix();
  const n = pcmLen(src);
  const pts = S.slices.points;
  const out = makePcm(src.sr, src.ch.length, n);
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = i + 1 < pts.length ? pts[i + 1] : n;
    for (let c = 0; c < src.ch.length; c++) {
      const s = src.ch[c];
      const d = out.ch[c];
      const len = b - a;
      const f = Math.min(Math.round(src.sr * 0.002), len >> 1);
      for (let j = 0; j < len; j++) {
        let g = 1;
        if (j < f) g = j / f; else if (len - 1 - j < f) g = (len - 1 - j) / f;
        d[a + j] = s[b - 1 - j] * g;
      }
    }
  }
  setLoop({ ...L, id: ++loopIdSeq, pcm: out, edited: true }, { play: false, carry: true });
  toast('Every slice reversed.');
}

// ------------------------------------------------------------------ stems
let worker = null;
let wSeq = 0;
const wPending = new Map();

function getWorker() {
  if (!worker) {
    worker = new Worker(new URL('./stems-worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = (e) => {
      const d = e.data;
      const p = wPending.get(d.id);
      if (!p) return;
      if (d.progress != null && !d.done && !d.error) { if (p.onProgress) p.onProgress(d.progress); return; }
      wPending.delete(d.id);
      if (d.error) p.reject(new Error(d.error)); else p.resolve(d);
    };
    worker.onerror = (e) => {
      for (const [, p] of wPending) p.reject(new Error(e.message || 'Stem worker failed'));
      wPending.clear();
      worker = null;
    };
  }
  return worker;
}

function runSeparation(pcm, circular, onProgress) {
  return new Promise((resolve, reject) => {
    const id = ++wSeq;
    wPending.set(id, { resolve, reject, onProgress });
    const st = ensureStereo(pcm);
    getWorker().postMessage({ id, sr: st.sr, l: st.ch[0], r: st.ch[1], circular });
  });
}

function stemGains() {
  const st = S.stems;
  const out = {};
  if (!st) return out;
  const anySolo = STEM_NAMES.some((k) => st.solo[k]);
  for (const k of STEM_NAMES) {
    const v = st.vol[k] ?? 1;
    out[k] = anySolo ? (st.solo[k] ? v : 0) : st.mute[k] ? 0 : v;
  }
  return out;
}

function applyStemGains() {
  if (!S.stems) return;
  engine.setStemGains(stemGains());
}

function currentMix() {
  const L = S.loop;
  if (!L) return null;
  if (!S.stems) return L.pcm;
  const g = stemGains();
  return mixPcms(STEM_NAMES.map((k) => ({ pcm: S.stems.pcm[k], gain: g[k] })), L.pcm.sr, 2, pcmLen(L.pcm));
}

async function separateStems() {
  const L = S.loop;
  if (!L) { toast('Grab a loop first.', true); return false; }
  if (S.stems && S.stems.loopId === L.id) return true;
  if (S.separating) {
    // another split is running (maybe for an older loop): wait, then split this one if needed
    try { await S.separating; } catch (e) { /* ignore */ }
    if (S.loop !== L) return false;
    return separateStems();
  }
  $('stemProgress').classList.remove('hidden');
  $('btnSeparate').disabled = true;
  const setP = (p) => {
    $('stemBar').style.width = (p * 100).toFixed(0) + '%';
    $('stemPct').textContent = (p * 100).toFixed(0) + '%';
  };
  setP(0);
  S.separating = (async () => {
    try {
      const res = await runSeparation(L.pcm, true, setP);
      if (!S.loop || S.loop.id !== L.id) return false;
      const pcm = {};
      for (const k of STEM_NAMES) pcm[k] = { sr: L.pcm.sr, ch: res.stems[k] };
      S.stems = { loopId: L.id, pcm, vol: { drums: 1, bass: 1, vocals: 1, melody: 1 }, mute: {}, solo: {}, mono: !!res.mono };
      engine.setStems(pcm);
      applyStemGains();
      if (res.mono) toast('Mono source — vocals stay inside Melody.');
      return true;
    } catch (e) {
      toast('Stem separation failed: ' + (e.message || e), true);
      return false;
    } finally {
      $('stemProgress').classList.add('hidden');
      S.separating = null;
      renderStems();
      renderLoop();
    }
  })();
  return S.separating;
}

function drawMini(canvas, pcm, color) {
  const dpr = window.devicePixelRatio || 1;
  const W = Math.max(1, Math.round(canvas.clientWidth * dpr));
  const H = Math.max(1, Math.round(canvas.clientHeight * dpr));
  canvas.width = W;
  canvas.height = H;
  const g = canvas.getContext('2d');
  g.clearRect(0, 0, W, H);
  const n = pcmLen(pcm);
  const per = n / W;
  g.fillStyle = color;
  g.beginPath();
  for (let x = 0; x < W; x++) {
    const a = Math.floor(x * per);
    const b = Math.min(n, Math.floor((x + 1) * per));
    let mx = 0;
    const stride = Math.max(1, Math.floor((b - a) / 64));
    for (const c of pcm.ch) for (let i = a; i < b; i += stride) { const v = Math.abs(c[i]); if (v > mx) mx = v; }
    const h = Math.max(1, mx * H);
    g.rect(x, (H - h) / 2, 1, h);
  }
  g.fill();
}

function renderStems() {
  const rows = $('stemRows');
  rows.textContent = '';
  const has = !!S.stems && !!S.loop && S.stems.loopId === S.loop.id;
  $('stemEmpty').classList.toggle('hidden', !!S.loop);
  $('btnSeparate').classList.toggle('hidden', !S.loop || has);
  $('btnSeparate').disabled = !S.loop || has || !!S.separating;
  setLabel($('btnSeparate'), S.separating ? 'Separating…' : 'Separate stems', 'i-split');
  $('stemActions').classList.toggle('hidden', !has);
  if (!has) return;
  const g = stemGains();
  for (const k of STEM_NAMES) {
    const row = document.createElement('div');
    row.className = 'stem' + (g[k] === 0 ? ' muted-stem' : '');
    row.style.setProperty('--c', STEM_COLOR[k]);
    const name = document.createElement('div');
    name.className = 'name';
    name.textContent = STEM_LABEL[k];
    const cv = document.createElement('canvas');
    const btns = document.createElement('div');
    btns.className = 'btns';
    const m = document.createElement('button');
    m.className = 'm' + (S.stems.mute[k] ? ' on' : '');
    m.textContent = 'M';
    m.title = `Mute ${STEM_LABEL[k]}`;
    m.onclick = () => { S.stems.mute[k] = !S.stems.mute[k]; applyStemGains(); renderStems(); };
    const s = document.createElement('button');
    s.className = 's' + (S.stems.solo[k] ? ' on' : '');
    s.textContent = 'S';
    s.title = `Solo ${STEM_LABEL[k]}`;
    s.onclick = () => { S.stems.solo[k] = !S.stems.solo[k]; applyStemGains(); renderStems(); };
    btns.append(m, s);
    const vol = document.createElement('input');
    vol.type = 'range';
    vol.min = '0';
    vol.max = '1.5';
    vol.step = '0.01';
    vol.value = String(S.stems.vol[k]);
    vol.title = `${STEM_LABEL[k]} level`;
    vol.oninput = () => { S.stems.vol[k] = parseFloat(vol.value); applyStemGains(); };
    const dl = document.createElement('button');
    dl.className = 'dl';
    setLabel(dl, '', 'i-download');
    dl.title = `Export ${STEM_LABEL[k]}`;
    dl.onclick = () => exportStem(k);
    row.append(name, cv, btns, vol, dl);
    rows.appendChild(row);
    const stemPcm = S.stems.pcm[k];
    requestAnimationFrame(() => { if (cv.isConnected) drawMini(cv, stemPcm, STEM_COLOR[k]); });
  }
}

// ------------------------------------------------------------------ one-shot
let shotWave;

function pickHit(pcm, near = null) {
  const mono = toMono(pcm);
  const ons = findOnsets(mono, pcm.sr, { minGapSec: 0.08 });
  if (!ons.length) return Math.floor(Math.random() * Math.max(1, pcmLen(pcm) - pcm.sr * 0.5));
  if (near != null) {
    let best = ons[0];
    for (const o of ons) if (Math.abs(o.pos - near) < Math.abs(best.pos - near)) best = o;
    return best.pos;
  }
  const w = ons.map((o) => o.strength * o.strength + 0.02);
  let r = Math.random() * w.reduce((a, b) => a + b, 0);
  for (let i = 0; i < ons.length; i++) { r -= w[i]; if (r <= 0) return ons[i].pos; }
  return ons[ons.length - 1].pos;
}

async function shotFrom(where) {
  if (S.busy) return;
  engine.resume();
  const kind = S.shotSrc;
  try {
    let src;
    if (where === 'loop') {
      if (!S.loop) throw new Error('Grab a loop first — or use “From track”.');
      src = S.loop.pcm;
      if (kind !== 'full') {
        setBusy(true, 'Separating stems…');
        const ok = await separateStems();
        if (!ok || !S.stems) return;
        src = S.stems.pcm[kind];
      }
      setBusy(true, 'Finding a hit…');
      await nextFrame();
    } else {
      setBusy(true, 'Reading the captured audio…');
      let hist;
      try { hist = await getHistory(); } catch (e) { hist = S.hist; if (!hist) throw e; }
      await nextFrame();
      const sr = hist.sr;
      const pos = pickHit(hist);
      const a = Math.max(0, pos - Math.round(0.3 * sr));
      const b = Math.min(pcmLen(hist), pos + Math.round(1.6 * sr));
      src = slicePcm(hist, a, b);
      if (kind !== 'full') {
        setBusy(true, `Isolating ${SHOT_LABEL[kind].toLowerCase()}…`);
        const res = await runSeparation(src, false);
        src = { sr, ch: res.stems[kind] };
      }
    }
    const sr = src.sr;
    let pos = where === 'loop' ? pickHit(src) : pickHit(src, Math.round(0.3 * sr));
    const wa = Math.max(0, pos - Math.round(0.2 * sr));
    const wb = Math.min(pcmLen(src), pos + Math.round(1.4 * sr));
    const win = slicePcm(src, wa, wb);
    pos -= wa;
    const mono = toMono(win);
    const ons = findOnsets(mono, sr, { minGapSec: 0.08 });
    const next = ons.find((o) => o.pos > pos + 0.08 * sr);
    const a = Math.max(0, pos - Math.round(0.002 * sr));
    let b = next ? next.pos - Math.round(0.004 * sr) : a + Math.round(0.6 * sr);
    b = clamp(b, a + Math.round(0.08 * sr), Math.min(pcmLen(win), a + Math.round(1.0 * sr)));
    if (peakOf(slicePcm(win, a, b)) < 0.005) throw new Error(`The ${SHOT_LABEL[kind].toLowerCase()} part is silent here — try again or pick another source.`);
    S.shot = { win, a, b, kind, where, root: 60, manual: false, pitched: false };
    updateShotCut();
    engine.previewShot();
  } catch (e) {
    toast(e.message || String(e), true);
  } finally {
    setBusy(false);
  }
}

function updateShotCut() {
  const sh = S.shot;
  if (!sh) {
    shotWave.clear();
    $('shotInfo').textContent = 'No one-shot yet';
    $('rootVal').textContent = '—';
    saveShotSoon();
    return;
  }
  const sr = sh.win.sr;
  const cut = slicePcm(sh.win, sh.a, sh.b);
  fadeEdges(cut, Math.round(0.001 * sr), Math.round(0.012 * sr));
  if (!sh.manual) {
    const m = toMono(cut);
    const skip = Math.min(Math.round(0.015 * sr), m.length >> 2);
    const p = detectPitch(m.subarray(skip), sr);
    sh.pitched = p != null;
    sh.root = p != null ? p : 60;
  }
  engine.setShot(cut, sh.root);
  shotWave.set({ src: sh.win, viewA: 0, viewB: pcmLen(sh.win), regA: sh.a, regB: sh.b, editable: true, beat: 0, slices: null, showRegion: true });
  const cents = Math.round((sh.root - Math.round(sh.root)) * 100);
  $('rootVal').textContent = midiName(sh.root) + (cents ? ` ${cents > 0 ? '+' : ''}${cents}¢` : '');
  $('shotInfo').textContent = `${SHOT_LABEL[sh.kind]} · from ${sh.where} · ${((sh.b - sh.a) / sr).toFixed(2)} s · ${sh.pitched || sh.manual ? 'pitched' : 'drum hit (C4)'}`;
  saveShotSoon();
}

function shiftRoot(d) {
  if (!S.shot) return;
  S.shot.root = Math.round(S.shot.root) + d;
  S.shot.manual = true;
  engine.setShotRoot(S.shot.root);
  updateShotCut();
}

// ------------------------------------------------------------------ sequencer
// Two tracks play together: Notes (melody / chords / rhythm on a synth or the one-shot) and
// Kit (the loop's own slices). Pattern slots A–D each hold both; Chain plays them in order.
let roll;

function emptySlot(bars = 2) {
  return {
    bars, mode: S.seq.mode, style: S.seq.style, inst: S.seq.inst, hits: S.seq.hits, length: S.seq.length,
    notes: [], seed: 1, edited: false, kit: { notes: [], style: 'steady', seed: 1, edited: false }
  };
}

function slotHas(sl) { return !!(sl && ((sl.notes && sl.notes.length) || (sl.kit && sl.kit.notes.length))); }

/** Copies the pattern being edited into its slot. */
function storeSlot() {
  const q = S.seq;
  q.slots[q.slot] = {
    bars: q.bars, mode: q.mode, style: q.style, inst: q.inst, hits: q.hits, length: q.length,
    notes: q.notes, seed: q.seed, edited: q.edited, kit: { ...q.kit }
  };
}

function loadSlot(i) {
  storeSlot();
  const q = S.seq;
  q.slot = i;
  const sl = q.slots[i] || emptySlot(q.bars);
  Object.assign(q, {
    bars: sl.bars, mode: sl.mode, style: sl.style, inst: sl.inst, hits: sl.hits ?? q.hits, length: sl.length ?? q.length,
    notes: sl.notes || [], seed: sl.seed || 1, edited: !!sl.edited, kit: { notes: [], style: 'steady', seed: 1, edited: false, ...(sl.kit || {}) }
  });
  syncSeq();
  renderSeq();
}

/** Pushes the patterns to the engine (and the chain, when on). */
function syncSeq() {
  storeSlot();
  const q = S.seq;
  let chain = null;
  q.chainSlots = [];
  if (q.chain) {
    q.chainSlots = q.slots.map((sl, i) => (slotHas(sl) ? i : -1)).filter((i) => i >= 0);
    if (q.chainSlots.length > 1) chain = q.chainSlots.map((i) => ({ notes: q.slots[i].notes, kit: q.slots[i].kit.notes, bars: q.slots[i].bars }));
    else q.chainSlots = [];
  }
  if (q.kit.notes.length || (chain && chain.some((c) => c.kit.length))) ensureSlices();
  engine.setSeq({ notes: q.notes, kit: q.kit.notes, bars: q.bars, inst: q.inst, chain });
  saveSeqSoon();
}

function ensureSlices() {
  if (S.loop && (!S.slices || S.slices.loopId !== S.loop.id)) computeSlices();
}

function seqCenter() {
  const key = currentKey();
  const inst = S.seq.inst;
  if (inst === 'oneshot' && engine.shot && S.shot) return clamp(S.shot.root, 36, 84);
  if (inst === '808') return 36 + key.tonic;
  if (inst === 'pad') return 60;
  return S.seq.mode === 'rhythm' ? 48 + key.tonic : 60 + key.tonic;
}

function kitRoles() {
  ensureSlices();
  if (!S.kitRoles) S.kitRoles = sliceRoles(toMono(currentMix()), S.loop.pcm.sr, S.slices.points);
  return S.kitRoles;
}

/** newSeed: a fresh pattern from Generate / ▶ (it starts playing). false: the same pattern redone
 *  after a setting changed — it never starts playback or un-mutes on its own. */
async function generateSeq(newSeed = true) {
  if (newSeed) engine.resume();
  const q = S.seq;
  if (q.view === 'kit') {
    if (!S.loop) { toast('Grab a loop first — the Kit plays its slices.'); return; }
    if (newSeed) q.kit.seed = (Math.random() * 1e9) | 0;
    q.kit.notes = generateKitPattern({ style: q.kit.style, bars: q.bars, hits: q.hits, seed: q.kit.seed, roles: kitRoles() });
    q.kit.edited = false;
  } else {
    if (q.inst === 'oneshot' && !engine.shot) {
      if (S.loop) await shotFrom('loop');
      if (!engine.shot) {
        q.inst = 'pluck';
        toast('No one-shot yet — using the Pluck synth.');
      }
    }
    if (newSeed) q.seed = (Math.random() * 1e9) | 0;
    const pat = generatePattern({
      mode: q.mode, style: q.style, bars: q.bars, hits: q.hits, length: q.length,
      key: currentKey(), center: seqCenter(), seed: q.seed
    });
    q.notes = pat.notes;
    q.edited = false;
  }
  if (newSeed) engine.setSeq({ enabled: true });
  syncSeq();
  renderSeq();
  if (newSeed && !engine.playing) engine.play();
  renderSeqStatus();
}

let editHintShown = false;
const regenSoon = debounce(() => {
  const q = S.seq;
  const track = q.view === 'kit' ? q.kit : q;
  if (!track.notes.length) return;
  if (track.edited) {
    if (!editHintShown) { toast('Your edits are kept — press Generate to apply.'); editHintShown = true; }
    return;
  }
  generateSeq(false);
}, 160);

/** The pattern's ▶ / ■: ▶ brings the pattern in (starting playback if needed), ■ stops everything. */
function toggleSeq() {
  engine.resume();
  if (engine.playing && engine.seq.enabled && engine.tl.count) {
    engine.stopAll();
  } else {
    if (!engine.tl.count) { generateSeq(true); return; }
    engine.setSeq({ enabled: true });
    if (!engine.playing) engine.play();
  }
  renderSeqStatus();
}

/** Mute: keep the pattern but leave it out of playback (the loop keeps going). */
function toggleSeqMute() {
  if (!engine.tl.count) { toast('Generate or draw a pattern first.'); return; }
  engine.setSeq({ enabled: !engine.seq.enabled });
  if (engine.seq.enabled && !engine.playing) engine.play();
  if (!engine.seq.enabled && engine.playing && !engine.loopAB) engine.stopAll();
  renderSeqStatus();
}

function renderSeqStatus() {
  const key = currentKey();
  const playing = engine.playing && engine.seq.enabled && engine.tl.count;
  $('seqStatus').textContent = playing ? 'playing' : '';
  const muted = !!(engine.tl.count && !engine.seq.enabled);
  const mb = $('seqMute');
  mb.setAttribute('aria-pressed', String(muted));
  mb.classList.toggle('on', muted);
  mb.title = muted ? 'Pattern muted — click to bring it back' : 'Mute the pattern (the loop keeps playing)';
  setIcon($('seqPlay'), playing ? 'i-stop' : 'i-play');
  $('seqPlay').classList.toggle('playing', !!playing);
  $('seqPlay').setAttribute('aria-label', playing ? 'Stop pattern' : 'Play pattern');
  const kit = S.seq.view === 'kit';
  $('seqContext').textContent = kit
    ? (S.loop ? `Kit · ${S.slices ? S.slices.points.length : 16} slices of your loop` : 'Kit plays your loop’s slices — grab a loop first')
    : S.loop
      ? `In ${key.name}${key.certain === false ? ' (unsure — click KEY to change)' : ''} · ${fmtBpm(S.loop.bpm)} BPM`
      : 'No loop yet — A minor, 120 BPM';
}

function renderSeqChips() {
  const q = S.seq;
  const kit = q.view === 'kit';
  for (const b of $('seqModes').querySelectorAll('button')) b.classList.toggle('on', kit ? b.dataset.mode === 'drums' : b.dataset.mode === q.mode);
  const style = kit ? q.kit.style : q.style;
  for (const b of $('seqStyles').querySelectorAll('button')) b.classList.toggle('on', b.dataset.style === style);
  for (const b of $('seqBars').querySelectorAll('button')) b.classList.toggle('on', Number(b.dataset.bars) === q.bars);
  for (const b of $('seqInst').querySelectorAll('button')) b.classList.toggle('on', b.dataset.inst === q.inst);
  $('seqInst').classList.toggle('hidden', kit);
  $('octVal').textContent = (q.octave > 0 ? '+' : '') + q.octave;
  $('octDown').parentElement.classList.toggle('hidden', kit);
  $('scaleLock').classList.toggle('hidden', kit);
  $('scaleLock').classList.toggle('on', q.scaleLock);
  $('scaleLock').setAttribute('aria-pressed', String(q.scaleLock));
  for (const b of $('laneMode').querySelectorAll('button')) b.classList.toggle('on', b.dataset.lane === q.lane);
  [...$('patSlots').querySelectorAll('button')].forEach((b, i) => {
    b.classList.toggle('on', i === q.slot);
    b.classList.toggle('has', slotHas(i === q.slot ? q : q.slots[i]));
    b.setAttribute('aria-pressed', String(i === q.slot));
  });
  $('patChain').classList.toggle('on', q.chain);
  $('patChain').setAttribute('aria-pressed', String(q.chain));
  setLabel($('seqGen'), kit ? 'Generate beat' : 'Generate', 'i-dice');
}

function renderSeqSliders() {
  const q = engine.seq;
  const set = (id, v) => { $(id).value = String(Math.round(v)); $(id + 'V').textContent = Math.round(v) + '%'; };
  set('sSwing', (q.swing / 0.66) * 100);
  set('sHits', S.seq.hits * 100);
  set('sLength', S.seq.length * 100);
  set('sHuman', q.humanize * 100);
  set('sLevel', q.level * 100);
  set('sGroove', S.seq.grooveAmt * 100);
  $('grooveOn').checked = !!S.seq.groove;
  $('sSwing').closest('label').classList.toggle('dim', !!S.seq.groove);
}

/** Shows the track being edited in the roll. */
function renderSeq() {
  const q = S.seq;
  const key = currentKey();
  const kit = q.view === 'kit';
  roll.set({
    notes: kit ? q.kit.notes : q.notes, steps: q.bars * 16, tonic: key.tonic, mode: key.mode,
    kit, kitCount: S.slices ? S.slices.points.length : 16, lane: q.lane, scaleLock: q.scaleLock
  });
  renderSeqChips();
  renderSeqStatus();
}

/** The loop's groove (timing + accents per 16th), cached per loop. */
function applyGroove(announce = false) {
  const q = S.seq;
  if (!q.groove) { engine.setSeq({ groove: null, grooveAmt: 0 }); return; }
  const L = S.loop;
  if (!L) { engine.setSeq({ groove: null, grooveAmt: 0 }); if (announce) toast('Grab a loop first — the groove comes from its hits.'); return; }
  if (!S.grooveCache || S.grooveCache.id !== L.id) S.grooveCache = { id: L.id, g: extractGroove(toMono(currentMix()), L.pcm.sr, L.beats) };
  const g = S.grooveCache.g;
  if (!g) {
    engine.setSeq({ groove: null, grooveAmt: 0 });
    if (announce) toast('Not enough clear hits in this loop to take a groove from.');
    return;
  }
  engine.setSeq({ groove: g, grooveAmt: q.grooveAmt });
  if (announce) toast(`Groove from your loop: ${g.swing > 0.04 ? `swing ${Math.round(g.swing * 100)}%` : 'straight'} · ${g.hits} hits`);
}

function audition(pitch) {
  if (S.seq.view === 'kit') { triggerPad(pitch); return; }
  engine.audition(pitch);
}

/** Notes + kit for export: the current slot, or the whole chain laid end to end. */
function patternForExport() {
  const q = S.seq;
  storeSlot();
  const list = q.chain && q.chainSlots.length > 1 ? q.chainSlots.map((i) => q.slots[i]) : [q.slots[q.slot]];
  const notes = [];
  const kit = [];
  let off = 0;
  for (const sl of list) {
    for (const n of sl.notes) notes.push({ ...n, step: n.step + off });
    for (const n of sl.kit.notes) kit.push({ ...n, step: n.step + off });
    off += sl.bars * 16;
  }
  return { notes, kit, bars: off / 16 };
}

// ------------------------------------------------------------------ effects
let graph;

function wildLabel(v) {
  const name = v < 0.25 ? 'Subtle' : v < 0.5 ? 'Tasteful' : v < 0.75 ? 'Bold' : 'Wild';
  return `${name} · ${Math.round(v * 100)}%`;
}

const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const r2 = (v) => Math.round(v * 100) / 100;

function randomEffect(fx, k, w) {
  const r = Math.random;
  if (k === 'sat') fx.sat = { on: true, drive: Math.round((1.2 + r() * (2 + 9 * w)) * 10) / 10 };
  if (k === 'delay') {
    fx.delay = {
      on: true,
      wet: r2(0.08 + r() * (0.12 + 0.35 * w)),
      fb: r2(0.15 + r() * (0.25 + 0.4 * w)),
      div: pick(w > 0.5 ? DELAY_DIVS.map((d) => d.id) : ['1/8', '1/8d', '1/4'])
    };
  }
  if (k === 'reverb') fx.reverb = { on: true, wet: r2(0.08 + r() * (0.12 + 0.4 * w)), size: Math.round((0.8 + r() * (1.5 + 3.5 * w)) * 10) / 10 };
  if (k === 'filter') {
    const type = r() < 0.7 ? 'lowpass' : 'highpass';
    const freq = Math.round(type === 'lowpass' ? 600 + r() * 6000 * (1 - w * 0.6) : 120 + r() * (600 + 900 * w));
    const useAuto = r() < 0.25 + 0.6 * w;
    fx.filter = {
      on: true,
      type,
      freq,
      q: r2(0.7 + r() * (2 + 10 * w)),
      auto: {
        preset: useAuto ? pick(AUTO_PRESETS.slice(1).map((p) => p.id)) : 'off',
        bars: pick([1, 2, 4]),
        range: r2(0.6 + r() * (0.4 + 0.8 * w))
      }
    };
  }
}

function rollFx() {
  const w = S.wild;
  const fx = defaultFx();
  fx.enabled = true;
  const keys = ['sat', 'delay', 'reverb', 'filter'].sort(() => Math.random() - 0.5);
  const nOn = Math.min(4, 1 + Math.floor(Math.random() * (1.5 + 2.5 * w)));
  for (const k of keys.slice(0, nOn)) randomEffect(fx, k, w);
  engine.setFx(fx);
  S.presetIdx = -1;
  commitFx();
  const on = fxOnNames(fx);
  toast(`New chain: ${on.join(' → ') || 'clean'}`);
}

function fxOnNames(fx) {
  const out = [];
  if (fx.sat.on) out.push('Saturation');
  if (fx.filter.on) out.push(fx.filter.type === 'lowpass' ? 'Low pass' : 'High pass');
  if (fx.delay.on) out.push('Delay');
  if (fx.reverb.on) out.push('Reverb');
  return out;
}

function commitFx() {
  engine.applyFx();
  renderFx();
  saveFx();
}

function allPresets() {
  return [...BUILTIN_PRESETS, ...S.userPresets];
}

function renderPresetSelect() {
  const sel = $('presetSel');
  sel.textContent = '';
  const custom = document.createElement('option');
  custom.value = '-1';
  custom.textContent = 'Custom chain';
  sel.appendChild(custom);
  const g1 = document.createElement('optgroup');
  g1.label = 'Presets';
  BUILTIN_PRESETS.forEach((p, i) => {
    const o = document.createElement('option');
    o.value = String(i);
    o.textContent = p.name;
    g1.appendChild(o);
  });
  sel.appendChild(g1);
  if (S.userPresets.length) {
    const g2 = document.createElement('optgroup');
    g2.label = 'Your presets';
    S.userPresets.forEach((p, i) => {
      const o = document.createElement('option');
      o.value = String(BUILTIN_PRESETS.length + i);
      o.textContent = p.name;
      g2.appendChild(o);
    });
    sel.appendChild(g2);
  }
  sel.value = String(S.presetIdx);
}

function applyPreset(i) {
  const list = allPresets();
  if (i < 0 || i >= list.length) return;
  S.presetIdx = i;
  engine.setFx(mergeFx(list[i].fx));
  commitFx();
}

function autoPresetName(id) {
  const p = AUTO_PRESETS.find((x) => x.id === id);
  return p ? p.name : 'No sweep';
}

function renderFx() {
  const fx = engine.fx;
  $('fxOn').checked = fx.enabled;
  $('fxSatOn').checked = fx.sat.on;
  $('fxSatDrive').value = String(fx.sat.drive);
  $('fxSatDriveV').textContent = 'Drive ' + Number(fx.sat.drive).toFixed(1);
  $('fxDelOn').checked = fx.delay.on;
  $('fxDelWet').value = String(fx.delay.wet);
  $('fxDelWetV').textContent = 'Wet ' + Math.round(fx.delay.wet * 100) + '%';
  $('fxDelDiv').value = fx.delay.div;
  $('fxDelFb').value = String(fx.delay.fb);
  $('fxRevOn').checked = fx.reverb.on;
  $('fxRevWet').value = String(fx.reverb.wet);
  $('fxRevWetV').textContent = 'Wet ' + Math.round(fx.reverb.wet * 100) + '%';
  $('fxRevSize').value = String(fx.reverb.size);
  $('fxRevSizeV').textContent = Number(fx.reverb.size).toFixed(1) + ' s';
  $('fxFiltOn').checked = fx.filter.on;
  for (const b of $('filterType').querySelectorAll('button')) b.classList.toggle('on', b.dataset.type === fx.filter.type);
  const f = fx.filter;
  $('filterInfo').textContent = f.on
    ? `${f.type === 'lowpass' ? 'LP' : 'HP'} ${f.freq >= 1000 ? (f.freq / 1000).toFixed(1) + 'k' : f.freq}Hz · Q ${Number(f.q).toFixed(1)}${f.auto.preset !== 'off' ? ' · ' + autoPresetName(f.auto.preset) : ''}`
    : 'off · drag the graph to start';
  for (const row of document.querySelectorAll('.fx-row')) {
    const k = row.dataset.fx;
    row.classList.toggle('on', !!fx[k] && fx[k].on);
  }
  const on = fxOnNames(fx);
  $('fxCount').textContent = on.length ? `${on.length} on: ${on.join(', ')}` : '0 on';
  $('autoName').textContent = autoPresetName(f.auto.preset);
  $('autoBars').textContent = `${f.auto.bars} bar${f.auto.bars === 1 ? '' : 's'}`;
  $('autoRange').textContent = `Range ×${Number(f.auto.range).toFixed(1)}`;
  $('wildVal').textContent = wildLabel(S.wild);
  $('presetSel').value = String(S.presetIdx);
  const isUser = S.presetIdx >= BUILTIN_PRESETS.length;
  $('presetDelete').classList.toggle('hidden', !isUser);
}

function fxChanged() {
  S.presetIdx = -1;
  commitFx();
}

// ------------------------------------------------------------------ export
function exportRate(srcSr) {
  return Number(settings.exportRate) || srcSr || (engine.ctx ? engine.ctx.sampleRate : 48000);
}

function sourceTitle() {
  const L = S.loop;
  return (L && L.source && L.source.title) || 'Loopcatcher';
}

function baseName() {
  const L = S.loop;
  const title = safeName(sourceTitle(), 48);
  const bpm = Math.round(engine.bpm() * 10) / 10;
  const key = currentKey().short;
  const bars = L ? barsShort(L.beats / 4) : String(S.seq.bars);
  return safeName(`${title} ${bpm}bpm ${key} ${bars}bar`, 90);
}

function sourceUrl(L) {
  if (!L || !L.source || L.source.isFile) return '';
  const src = L.source;
  if (src.videoId) {
    const t = L.mediaStart != null ? `&t=${Math.floor(L.mediaStart)}s` : '';
    return `https://www.youtube.com/watch?v=${src.videoId}${t}`;
  }
  return src.url || '';
}

function provenance(L) {
  if (!L || !L.source) return 'Made with Loopcatcher';
  const src = L.source;
  const parts = [`Sampled from "${src.title || 'unknown'}"`];
  if (src.artist) parts.push(`by ${src.artist}`);
  const url = sourceUrl(L);
  if (url) parts.push(url);
  if (L.mediaStart != null && L.mediaEnd != null) parts.push(`@ ${fmtTime(L.mediaStart)}-${fmtTime(L.mediaEnd)}`);
  parts.push(`captured ${new Date(L.capturedAt || Date.now()).toISOString().slice(0, 10)} with Loopcatcher`);
  return parts.join(' ');
}

function finalize(pcm) {
  if (!settings.preventClip) return pcm;
  const pk = peakOf(pcm);
  if (pk > 0.999) {
    const g = 0.999 / pk;
    pcm = { sr: pcm.sr, ch: pcm.ch.map((c) => { const o = new Float32Array(c.length); for (let i = 0; i < c.length; i++) o[i] = c[i] * g; return o; }) };
  }
  return pcm;
}

function audioExt() { return settings.exportFormat === 'flac' ? 'flac' : 'wav'; }

/** Encodes audio in the chosen format (WAV keeps loop/tempo chunks; FLAC keeps them as tags). */
function wav(pcm, beats, extra = {}) {
  const key = currentKey();
  const bits = Number(settings.bitDepth) || 24;
  if (audioExt() === 'flac' && !extra.forceWav) {
    return encodeFlac(finalize(pcm), {
      bitDepth: bits === 16 ? 16 : 24,
      title: extra.title || sourceTitle(),
      comment: provenance(S.loop),
      bpm: beats ? engine.bpm() : 0,
      tags: [`KEY=${key.short}`, ...(beats ? [`BEATS=${Math.round(beats)}`] : []), ...(extra.loop !== false && beats ? ['LOOP=1'] : [])]
    });
  }
  return encodeWav(finalize(pcm), {
    bitDepth: bits,
    loop: extra.loop !== false,
    bpm: engine.bpm(),
    beats,
    rootNote: 60 + key.tonic,
    title: extra.title || sourceTitle(),
    comment: provenance(S.loop),
    markers: extra.markers
  });
}

async function resamplePcm(pcm, sr) {
  if (sr === pcm.sr) return pcm;
  const frames = Math.max(1, Math.round((pcmLen(pcm) * sr) / pcm.sr));
  const octx = new OfflineAudioContext(pcm.ch.length, frames, sr);
  const ab = octx.createBuffer(pcm.ch.length, pcmLen(pcm), pcm.sr);
  pcm.ch.forEach((c, i) => ab.copyToChannel(c, i));
  const s = octx.createBufferSource();
  s.buffer = ab;
  s.loop = true;
  s.connect(octx.destination);
  s.start(0);
  const rb = await octx.startRendering();
  const ch = [];
  for (let i = 0; i < rb.numberOfChannels; i++) ch.push(rb.getChannelData(i).slice());
  return { sr, ch };
}

function cycleBeats(baseBeats, withSeq) {
  let b = Math.round(baseBeats);
  if (Math.abs(baseBeats - b) > 1e-6 || b < 1) return null;
  if (engine.autoActive()) b = lcm(b, engine.fx.filter.auto.bars * 4);
  if (withSeq && engine.tl.count) b = lcm(b, engine.tl.total / 4);
  return b <= 64 ? b : null;
}

/** How long the reverb / echo keep ringing (to about -60 dB) after the sound stops. */
function tailSeconds() {
  const fx = engine.fx;
  if (!fx.enabled) return 0;
  let t = 0;
  if (fx.reverb.on && fx.reverb.wet > 0.001) t = Math.max(t, fx.reverb.size + 0.05);
  if (fx.delay.on && fx.delay.wet > 0.001) {
    const div = DELAY_DIVS.find((d) => d.id === fx.delay.div) || DELAY_DIVS[2];
    const repeat = Math.min(3.9, (div.beats * 60) / engine.bpm());
    const dbPerRepeat = -20 * Math.log10(clamp(fx.delay.fb, 0.01, 0.95));
    t = Math.max(t, repeat * (1 + 60 / Math.max(0.4, dbPerRepeat)));
  }
  return Math.min(t, 40);
}

function hasTail() {
  const fx = engine.fx;
  return !!(fx.enabled && ((fx.reverb.on && fx.reverb.wet > 0.001) || (fx.delay.on && fx.delay.wet > 0.001)));
}

/**
 * Cycles to render before the exported one, so the seamless FX loop contains the full
 * steady-state reverb/echo (exactly what you hear when it loops).
 */
function warmFor(cycleSec) {
  const c = Math.max(0.1, cycleSec);
  const tail = Math.max(0.3, tailSeconds());
  const maxCycles = Math.max(1, Math.min(16, Math.floor(60 / c)));
  return clamp(Math.ceil(tail / c), 1, maxCycles);
}

async function renderLoopFx(withSeq) {
  const L = S.loop;
  const sr = exportRate(L.pcm.sr);
  const cb = cycleBeats(L.beats, withSeq);
  const reps = cb ? Math.max(1, Math.round(cb / L.beats)) : 1;
  const cycle = Math.round((pcmLen(L.pcm) * sr) / L.pcm.sr) * reps;
  const warm = cycle * warmFor(cycle / sr);
  const pcm = await engine.renderOffline({ sampleRate: sr, frames: cycle, warmFrames: warm, loop: true, seq: withSeq, fx: true });
  return { pcm, beats: L.beats * reps };
}

/** The loop played once, then the reverb/echo ringing out — padded to whole bars for DAWs. */
async function renderLoopTail(withSeq) {
  const L = S.loop;
  const sr = exportRate(L.pcm.sr);
  const cb = cycleBeats(L.beats, withSeq);
  const reps = cb ? Math.max(1, Math.round(cb / L.beats)) : 1;
  const playFrames = Math.round((pcmLen(L.pcm) * sr) / L.pcm.sr) * reps;
  const barSec = 240 / engine.bpm();
  const maxBars = Math.max(1, Math.floor(32 / barSec));
  const tailBars = clamp(Math.ceil((tailSeconds() + 0.25) / barSec), 1, maxBars);
  const tailFrames = Math.round(tailBars * barSec * sr);
  const pcm = await engine.renderOffline({ sampleRate: sr, frames: playFrames + tailFrames, loop: true, seq: withSeq, fx: true, once: true, playFrames });
  fadeEdges(pcm, 0, Math.round(0.03 * sr));
  return { pcm, beats: L.beats * reps + tailBars * 4, tailBars };
}

async function renderSeqAudio() {
  const sr = exportRate(S.loop ? S.loop.pcm.sr : 0);
  const beats = cycleBeats(engine.tl.total / 4, true) || engine.tl.total / 4;
  const frames = Math.round(((beats * 60) / engine.bpm()) * sr);
  const warm = frames * warmFor(frames / sr);
  const pcm = await engine.renderOffline({ sampleRate: sr, frames, warmFrames: warm, loop: false, seq: true, fx: true });
  return { pcm, beats };
}

function showInFolderAction(id) {
  if (id == null || !hasChrome || !chrome.downloads || !chrome.downloads.show) return null;
  return { label: 'Show in folder', fn: () => { try { chrome.downloads.show(id); } catch (e) { /* ignore */ } } };
}

async function exportStem(k) {
  if (!S.stems || !S.loop) return;
  const L = S.loop;
  const folder = safeFolder(settings.folder);
  const pcm = await resamplePcm(S.stems.pcm[k], exportRate(L.pcm.sr));
  const id = await downloadBlob(wav(pcm, L.beats), `${folder}/${baseName()} - ${STEM_LABEL[k]}.${audioExt()}`);
  toast(`Saved the ${STEM_LABEL[k]} stem`, false, 3000, showInFolderAction(id));
}

function slicePoints(src, L) {
  const n = pcmLen(src);
  const scale = n / pcmLen(L.pcm);
  return S.slices.points.map((p) => Math.round(p * scale));
}

function sliceFiles(src, L, dir, base) {
  const ext = audioExt();
  const n = pcmLen(src);
  const pts = slicePoints(src, L);
  return pts.map((p, i) => {
    const e = i + 1 < pts.length ? pts[i + 1] : n;
    const sl = fadeEdges(slicePcm(src, p, e), 16, Math.round(src.sr * 0.003));
    return [`${dir}/${base} - Slice ${String(i + 1).padStart(2, '0')}.${ext}`, wav(sl, 0, { loop: false, title: `${sourceTitle()} slice ${i + 1}` })];
  });
}

async function exportKind(kind) {
  $('exportMenu').classList.add('hidden');
  if (S.busy) { toast('Busy — try again in a moment.'); return; }
  const L = S.loop;
  const hasSeq = engine.tl.count > 0;
  const folder = safeFolder(settings.folder);
  const base = baseName();
  const ext = audioExt();
  const files = [];
  const needLoop = () => { if (!L) throw new Error('Grab a loop first.'); };
  const needSeq = () => { if (!hasSeq) throw new Error('Generate a sequencer pattern first.'); };
  setBusy(true, 'Rendering…');
  try {
    if (kind === 'loopfx') {
      needLoop();
      const r = await renderLoopFx(false);
      files.push([`${folder}/${base} - Loop (FX).${ext}`, wav(r.pcm, r.beats)]);
    } else if (kind === 'looptail') {
      needLoop();
      if (!hasTail()) throw new Error('Turn on Reverb or Delay first — there is no echo tail to add.');
      setBusy(true, 'Rendering the reverb/echo tail…');
      const r = await renderLoopTail(false);
      files.push([`${folder}/${base} - Loop (FX + tail).${ext}`, wav(r.pcm, r.beats, { loop: false })]);
    } else if (kind === 'loopdry') {
      needLoop();
      const pcm = await resamplePcm(currentMix(), exportRate(L.pcm.sr));
      files.push([`${folder}/${base} - Loop.${ext}`, wav(pcm, L.beats)]);
    } else if (kind === 'slicemarks') {
      needLoop();
      ensureSlices();
      const pcm = await resamplePcm(currentMix(), exportRate(L.pcm.sr));
      const markers = slicePoints(pcm, L).map((pos, i) => ({ pos, label: `Slice ${i + 1}` }));
      // cue markers only exist in WAV
      files.push([`${folder}/${base} - Loop (${markers.length} slices).wav`, wav(pcm, L.beats, { markers, forceWav: true })]);
    } else if (kind === 'mix') {
      needLoop();
      needSeq();
      const r = await renderLoopFx(true);
      files.push([`${folder}/${base} - Full mix.${ext}`, wav(r.pcm, r.beats)]);
    } else if (kind === 'stems') {
      needLoop();
      if (!S.stems || S.stems.loopId !== L.id) {
        setBusy(true, 'Separating stems…');
        const ok = await separateStems();
        if (!ok) return;
        setBusy(true, 'Rendering…');
      }
      for (const k of STEM_NAMES) {
        const pcm = await resamplePcm(S.stems.pcm[k], exportRate(L.pcm.sr));
        files.push([`${folder}/${base}/${base} - ${STEM_LABEL[k]}.${ext}`, wav(pcm, L.beats)]);
      }
    } else if (kind === 'slices') {
      needLoop();
      ensureSlices();
      const src = await resamplePcm(currentMix(), exportRate(L.pcm.sr));
      files.push(...sliceFiles(src, L, `${folder}/${base} slices`, base));
    } else if (kind === 'midi') {
      needSeq();
      files.push(...seqMidiFiles(folder, base));
    } else if (kind === 'seqaudio') {
      needSeq();
      const r = await renderSeqAudio();
      files.push([`${folder}/${base} - Sequencer.${ext}`, wav(r.pcm, r.beats)]);
    } else if (kind === 'everything') {
      if (!L && !hasSeq) throw new Error('Grab a loop or generate a pattern first.');
      const dir = `${folder}/${base}`;
      if (L) {
        const dry = await resamplePcm(currentMix(), exportRate(L.pcm.sr));
        files.push([`${dir}/${base} - Loop.${ext}`, wav(dry, L.beats)]);
        if (engine.fx.enabled && fxOnNames(engine.fx).length) {
          setBusy(true, 'Rendering effects…');
          const r = await renderLoopFx(false);
          files.push([`${dir}/${base} - Loop (FX).${ext}`, wav(r.pcm, r.beats)]);
        }
        if (hasTail()) {
          setBusy(true, 'Rendering the reverb/echo tail…');
          const t = await renderLoopTail(false);
          files.push([`${dir}/${base} - Loop (FX + tail).${ext}`, wav(t.pcm, t.beats, { loop: false })]);
        }
        if (S.stems && S.stems.loopId === L.id) {
          for (const k of STEM_NAMES) {
            const pcm = await resamplePcm(S.stems.pcm[k], exportRate(L.pcm.sr));
            files.push([`${dir}/Stems/${base} - ${STEM_LABEL[k]}.${ext}`, wav(pcm, L.beats)]);
          }
        }
        ensureSlices();
        files.push(...sliceFiles(dry, L, `${dir}/Slices`, base));
      }
      if (hasSeq) {
        files.push(...seqMidiFiles(dir, base));
        setBusy(true, 'Rendering sequencer…');
        const r = await renderSeqAudio();
        files.push([`${dir}/${base} - Sequencer.${ext}`, wav(r.pcm, r.beats)]);
        if (L) {
          const m = await renderLoopFx(true);
          files.push([`${dir}/${base} - Full mix.${ext}`, wav(m.pcm, m.beats)]);
          if (hasTail()) {
            const mt = await renderLoopTail(true);
            files.push([`${dir}/${base} - Full mix (FX + tail).${ext}`, wav(mt.pcm, mt.beats, { loop: false })]);
          }
        }
      }
      files.push([`${dir}/${base} - Sample log.txt`, new Blob([provenanceText()], { type: 'text/plain' })]);
    }
    let out = files;
    if (settings.exportZip && files.length > 1) {
      setBusy(true, 'Packing the .zip…');
      const strip = folder + '/';
      const zip = await makeZip(files.map(([name, blob]) => ({ name: name.startsWith(strip) ? name.slice(strip.length) : name, blob })));
      out = [[`${folder}/${base}.zip`, zip]];
    }
    setBusy(true, `Saving ${out.length} file${out.length === 1 ? '' : 's'}…`);
    let firstId = null;
    for (const [name, blob] of out) {
      const id = await downloadBlob(blob, name);
      if (firstId == null) firstId = id;
    }
    if (L) logSample('export', L, files.map(([n]) => n.split('/').pop()));
    const what = out.length === 1 && files.length > 1 ? `${files.length} files in one .zip` : `${out.length} file${out.length === 1 ? '' : 's'}`;
    toast(`Saved ${what} to Downloads/${folder}`, false, 3500, showInFolderAction(firstId));
  } catch (e) {
    toast(e.message || String(e), true, 4000);
  } finally {
    setBusy(false);
  }
}

/** Notes → one MIDI file; Kit → a second file on GM-style pad notes (C1 = pad 1). */
function seqMidiFiles(dir, base) {
  const key = currentKey();
  const pat = patternForExport();
  const out = [];
  if (pat.notes.length) {
    out.push([`${dir}/${base} - Sequencer.mid`, encodeMidi({
      notes: pat.notes, bpm: engine.bpm(), bars: pat.bars, tonic: key.tonic, mode: key.mode,
      name: `${sourceTitle()} ${S.seq.mode}`, transpose: 12 * engine.seq.octave
    })]);
  }
  if (pat.kit.length) {
    out.push([`${dir}/${base} - Kit.mid`, encodeMidi({
      notes: pat.kit.map((n) => ({ ...n, pitch: 36 + n.pitch })), bpm: engine.bpm(), bars: pat.bars,
      tonic: key.tonic, mode: key.mode, name: `${sourceTitle()} kit`
    })]);
  }
  return out;
}

function provenanceText() {
  const L = S.loop;
  const key = currentKey();
  const lines = ['Loopcatcher — sample log', ''];
  if (L && L.source) {
    lines.push(`Source title : ${L.source.title || ''}`);
    if (L.source.artist) lines.push(`Artist/channel: ${L.source.artist}`);
    const url = sourceUrl(L);
    if (url) lines.push(`Source link  : ${url}`);
    if (L.mediaStart != null) lines.push(`Time range   : ${fmtTime(L.mediaStart)} – ${fmtTime(L.mediaEnd)}`);
    lines.push(`Captured     : ${new Date(L.capturedAt || Date.now()).toString()}`);
  }
  lines.push(`Tempo        : ${fmtBpm(engine.bpm())} BPM`);
  lines.push(`Key          : ${key.name}`);
  if (L) lines.push(`Length       : ${barsLabel(L.beats / 4)}${L.edited ? ' (edited: warp/chop/reverse)' : ''}`);
  const fx = fxOnNames(engine.fx);
  lines.push(`Effects      : ${engine.fx.enabled && fx.length ? fx.join(', ') : 'none'}`);
  if (engine.tl.count) lines.push(`Sequencer    : ${S.seq.notes.length ? `${S.seq.mode}, ${S.seq.style}, ${engine.seq.inst}` : ''}${S.seq.kit.notes.length ? `${S.seq.notes.length ? ' + ' : ''}kit (${S.seq.kit.style})` : ''}, ${engine.tl.total / 16} bars${engine.seq.chain ? ' (chained patterns)' : ''}`);
  lines.push('', 'Clear any samples you release with the rights holder.');
  return lines.join('\n');
}

// ------------------------------------------------------------------ sample log
function logSample(action, L, files = []) {
  if (!L || !L.source) return;
  const entry = {
    t: Date.now(),
    action,
    title: L.source.title || '',
    artist: L.source.artist || '',
    site: L.source.site || '',
    url: sourceUrl(L),
    start: L.mediaStart,
    end: L.mediaEnd,
    bpm: Math.round(L.bpm * 100) / 100,
    key: L.key ? L.key.short : '',
    bars: L.beats / 4,
    files
  };
  S.log.unshift(entry);
  if (S.log.length > 500) S.log.length = 500;
  store.set({ sampleLog: S.log });
  renderLog();
}

function renderLog() {
  const list = $('logList');
  list.textContent = '';
  if (!S.log.length) {
    const e = document.createElement('div');
    e.className = 'note';
    e.textContent = 'Nothing logged yet.';
    list.appendChild(e);
    return;
  }
  for (const it of S.log.slice(0, 100)) {
    const d = document.createElement('div');
    d.className = 'log-item';
    const t = document.createElement('div');
    t.className = 't';
    t.textContent = `${it.action === 'export' ? '⤓' : '⟲'} ${it.title || '(untitled)'}`;
    const m = document.createElement('div');
    m.className = 'm';
    const range = it.start != null ? ` · ${fmtTime(it.start)}–${fmtTime(it.end)}` : '';
    m.textContent = `${new Date(it.t).toLocaleString()} · ${it.artist || it.site || ''}${range} · ${it.bpm} BPM ${it.key} · ${barsLabel(it.bars)}`;
    d.append(t, m);
    if (it.url) {
      const a = document.createElement('a');
      a.textContent = 'Open source';
      a.onclick = () => { if (hasChrome) chrome.tabs.create({ url: it.url }); };
      d.appendChild(a);
    }
    list.appendChild(d);
  }
}

function exportLogCsv() {
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const rows = [['date', 'action', 'title', 'artist', 'site', 'url', 'start', 'end', 'bpm', 'key', 'bars', 'files'].join(',')];
  for (const it of S.log) {
    rows.push([new Date(it.t).toISOString(), it.action, it.title, it.artist, it.site, it.url,
      it.start != null ? it.start.toFixed(2) : '', it.end != null ? it.end.toFixed(2) : '', it.bpm, it.key, it.bars, (it.files || []).join(' | ')].map(esc).join(','));
  }
  // BOM + CRLF: Excel on Windows then reads accents and line ends correctly
  downloadBlob(new Blob(['\uFEFF' + rows.join('\r\n') + '\r\n'], { type: 'text/csv' }), `${safeFolder(settings.folder)}/Loopcatcher sample log.csv`)
    .then((id) => toast('Sample log saved', false, 3000, showInFolderAction(id)));
}

// ------------------------------------------------------------------ settings drawer
function renderSettings() {
  $('setHistory').value = String(settings.historySec);
  $('setXfade').value = String(settings.xfadeMs);
  $('setBits').value = String(settings.bitDepth);
  $('setRate').value = String(settings.exportRate);
  $('setFolder').value = settings.folder;
  $('setAutoPause').checked = !!settings.autoPause;
  $('setAutoPlay').checked = !!settings.autoPlay;
  $('setClip').checked = !!settings.preventClip;
}

function renderExportMenu() {
  for (const b of $('expFormat').querySelectorAll('button')) {
    b.classList.toggle('on', b.dataset.fmt === audioExt());
    b.setAttribute('aria-pressed', String(b.dataset.fmt === audioExt()));
  }
  $('expZip').checked = !!settings.exportZip;
  const L = S.loop;
  const seq = engine.tl.count > 0;
  const need = { loopdry: L, loopfx: L, looptail: L && hasTail(), slicemarks: L, mix: L && seq, stems: L, slices: L, midi: seq, seqaudio: seq, everything: L || seq };
  for (const b of $('exportMenu').querySelectorAll('button[data-export]')) b.disabled = !need[b.dataset.export];
}

// ------------------------------------------------------------------ tabs / transport
function moveInk() {
  const b = $('tabs').querySelector('button.active');
  const ink = $('tabInk');
  if (!b || !ink) return;
  const w = Math.min(b.offsetWidth - 16, Math.max(18, b.scrollWidth * 0.6));
  ink.style.width = w + 'px';
  ink.style.transform = `translateX(${b.offsetLeft + (b.offsetWidth - w) / 2}px)`;
}

function showTab(name) {
  S.activeTab = name;
  for (const b of $('tabs').querySelectorAll('button')) {
    b.classList.toggle('active', b.dataset.tab === name);
    b.setAttribute('aria-selected', String(b.dataset.tab === name));
    b.tabIndex = b.dataset.tab === name ? 0 : -1;
  }
  for (const s of document.querySelectorAll('main .tab')) s.classList.toggle('active', s.id === `tab-${name}`);
  moveInk();
  const wasOpen = S.sliceOpen;
  S.sliceOpen = name === 'pads';
  if (S.sliceOpen && S.loop && !S.slices) computeSlices();
  if (name === 'pads') renderPads();
  if (wasOpen !== S.sliceOpen) renderWave();
  if (name === 'seq') {
    if (S.seq.view === 'kit') ensureSlices();
    renderSeq();
    if (S.shot) updateShotCut(); else shotWave.draw();
  }
  if (name === 'stems') renderStems();
  if (name === 'fx') renderFx();
}

function togglePlay() {
  engine.resume();
  if (engine.playing) { engine.stopAll(); return; }
  if (!engine.loopAB && !engine.hasSeq()) {
    toast('Grab a loop first (or generate a pattern).');
    return;
  }
  engine.play();
}

function renderTransport() {
  const p = engine.playing;
  const b = $('btnPlay');
  setIcon(b, p ? 'i-stop' : 'i-play');
  b.classList.toggle('playing', p);
  b.setAttribute('aria-label', p ? 'Stop' : 'Play');
  renderSeqStatus();
}

// ------------------------------------------------------------------ file loading
async function openFile(file) {
  if (!file || S.busy) return;
  setBusy(true, `Decoding ${file.name}…`);
  try {
    const ctx = engine.ensure();
    const buf = await file.arrayBuffer();
    const ab = await ctx.decodeAudioData(buf);
    let pcm = pcmFromAudioBuffer(ab);
    const max = 180 * pcm.sr;
    if (pcmLen(pcm) > max) { pcm = slicePcm(pcm, 0, max); toast('Using the first 3 minutes of the file.'); }
    S.fileHist = {
      hid: newHid(),
      sr: pcm.sr,
      ch: pcm.ch,
      breaks: [],
      source: { title: file.name.replace(/\.[^.]+$/, ''), artist: 'Local file', url: '', site: 'file', key: `file:${file.name}:${file.size}`, isFile: true },
      endMediaTime: pcmLen(pcm) / pcm.sr,
      rate: 1,
      capturedAt: Date.now()
    };
    S.hist = S.fileHist;
    setBusy(false);
    await doGrab('latest', { hist: S.fileHist });
  } catch (e) {
    toast('Could not open that file: ' + (e.message || e), true);
  } finally {
    setBusy(false);
  }
}

// ------------------------------------------------------------------ animation loop
let lastPhase = -1;
let liveStrip = null;
let lastStep = -2;
let lastSlot = -2;
function frame() {
  const ph = engine.loopPhase();
  if (ph !== lastPhase) {
    wave.playhead = ph;
    if (!wave.anim) wave.draw();
    lastPhase = ph;
  }
  if (liveStrip && liveStrip.wants()) liveStrip.draw();
  if (S.activeTab === 'seq') {
    const pos = engine.seq.enabled ? engine.seqPos() : null;
    const slotPlaying = pos ? (engine.seq.chain ? S.seq.chainSlots[pos.pat] : S.seq.slot) : -1;
    const st = pos && slotPlaying === S.seq.slot ? pos.step : null;
    const q = st == null ? null : Math.floor(st * 4) / 4;
    if (q !== lastStep) { roll.playStep = q; roll.draw(); lastStep = q; }
    if (slotPlaying !== lastSlot) {
      [...$('patSlots').querySelectorAll('button')].forEach((b, i) => b.classList.toggle('playing', i === slotPlaying));
      lastSlot = slotPlaying;
    }
  }
  if (S.activeTab === 'fx') {
    // the spectrum moves only while something plays (and fades for a moment after)
    const now = performance.now();
    if (engine.playing) lastPlayingAt = now;
    const c = graph.c;
    const sig = JSON.stringify(engine.fx.filter) + engine.fx.enabled + c.clientWidth + 'x' + c.clientHeight + (document.activeElement === c);
    if (sig !== lastGraphSig || now - lastPlayingAt < 1200) { graph.draw(); lastGraphSig = sig; }
  }
  requestAnimationFrame(frame);
}
let lastGraphSig = '';
let lastPlayingAt = 0;

// ------------------------------------------------------------------ wiring
function bind() {
  // header
  $('power').addEventListener('change', () => {
    S.power = $('power').checked;
    settings.power = S.power;
    saveSettings();
    engine.resume();
    if (S.power && S.tab && capturable(S.tab.url) && !conns.has(S.tab.id)) connect(S.tab, false);
    sendListen();
    renderStatus();
  });
  $('btnPlay').onclick = togglePlay;
  $('btnExport').onclick = (e) => { e.stopPropagation(); renderExportMenu(); $('exportMenu').classList.toggle('hidden'); };
  for (const b of $('exportMenu').querySelectorAll('button[data-export]')) b.onclick = () => exportKind(b.dataset.export);
  for (const b of $('expFormat').querySelectorAll('button')) {
    b.onclick = (e) => { e.stopPropagation(); settings.exportFormat = b.dataset.fmt; saveSettings(); renderExportMenu(); };
  }
  $('expZip').onchange = () => { settings.exportZip = $('expZip').checked; saveSettings(); };
  document.addEventListener('click', (e) => {
    const m = $('exportMenu');
    if (!m.classList.contains('hidden') && !m.contains(e.target)) m.classList.add('hidden');
  });
  $('btnSettings').onclick = () => { renderSettings(); renderLog(); renderSites(); $('settings').classList.remove('hidden'); };
  $('btnAllow').onclick = requestSite;
  $('btnTabAudio').onclick = toggleTabAudio;
  $('settingsClose').onclick = () => $('settings').classList.add('hidden');
  $('btnHelp').onclick = () => $('helpDrawer').classList.remove('hidden');
  $('helpClose').onclick = () => $('helpDrawer').classList.add('hidden');

  // tabs
  const tabBtns = [...$('tabs').querySelectorAll('button')];
  for (const b of tabBtns) {
    b.onclick = () => showTab(b.dataset.tab);
    b.id = 'tabbtn-' + b.dataset.tab;
    b.setAttribute('aria-controls', 'tab-' + b.dataset.tab);
    b.tabIndex = b.classList.contains('active') ? 0 : -1;
    const panel = $('tab-' + b.dataset.tab);
    if (panel) panel.setAttribute('aria-labelledby', b.id);
  }
  // tab list: ←/→ (and Home/End) move between tabs, as in any tablist
  $('tabs').addEventListener('keydown', (e) => {
    const i = tabBtns.indexOf(document.activeElement);
    if (i < 0) return;
    let j = -1;
    if (e.key === 'ArrowRight') j = (i + 1) % tabBtns.length;
    else if (e.key === 'ArrowLeft') j = (i - 1 + tabBtns.length) % tabBtns.length;
    else if (e.key === 'Home') j = 0;
    else if (e.key === 'End') j = tabBtns.length - 1;
    if (j < 0) return;
    e.preventDefault();
    tabBtns[j].focus();
    showTab(tabBtns[j].dataset.tab);
  });
  // sheets and drawers: focus moves in when one opens and back to its button when it closes
  for (const id of ['settings', 'helpDrawer', 'exportMenu']) {
    const el = $(id);
    let opener = null;
    new MutationObserver(() => {
      const open = !el.classList.contains('hidden');
      if (open && !el.contains(document.activeElement)) {
        opener = document.activeElement;
        const first = el.querySelector('button:not([disabled]), input, select, [tabindex="0"]');
        if (first) first.focus({ preventScroll: true });
      } else if (!open && opener) {
        if (el.contains(document.activeElement) || document.activeElement === document.body) opener.focus({ preventScroll: true });
        opener = null;
      }
    }).observe(el, { attributes: true, attributeFilter: ['class'] });
  }

  // banner
  $('bannerKeep').onclick = () => {
    S.bannerDismissed = $('banner').dataset.key || null;
    $('banner').classList.add('hidden');
  };
  $('bannerFresh').onclick = () => {
    S.bannerDismissed = $('banner').dataset.key || null;
    $('banner').classList.add('hidden');
    engine.stopAll();
    setLoop(null);
    S.shot = null;
    engine.setShot(null);
    updateShotCut();
    toast('Fresh start — grab a loop from the new track');
  };

  // loop tab
  $('btnGrab').onclick = () => doGrab('latest');
  $('btnRandom').onclick = () => doGrab('random');
  $('btnMelody').onclick = () => doGrab('latest', { melody: true });
  for (const b of $('barsChips').querySelectorAll('button')) b.onclick = () => setBars(Number(b.dataset.bars));
  $('btnUndo').onclick = undo;
  $('btnRedo').onclick = redo;
  $('btnClear').onclick = clearLoop;
  $('btnOpenFile').onclick = () => $('fileInput').click();
  $('fileInput').onchange = () => { const f = $('fileInput').files[0]; $('fileInput').value = ''; openFile(f); };
  $('bpmInput').addEventListener('change', () => { if (!taps.length) setBpmTyped($('bpmInput').value); });
  $('bpmInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('bpmInput').blur(); });
  $('bpmTap').onclick = (e) => { e.preventDefault(); tapTempo(); };
  // KEY: step through the likely keys — detected, runner-up, relative major/minor
  $('keyVal').onclick = () => {
    const L = S.loop;
    if (!L || !L.key) return;
    const k = L.key;
    const base = k.detected || k;
    const cands = [];
    const add = (tonic, mode) => { if (!cands.some((c) => c.tonic === tonic && c.mode === mode)) cands.push({ tonic, mode }); };
    add(base.tonic, base.mode);
    if (base.alt) add(base.alt.tonic, base.alt.mode);
    add(base.mode === 'minor' ? (base.tonic + 3) % 12 : (base.tonic + 9) % 12, base.mode === 'minor' ? 'major' : 'minor');
    const idx = cands.findIndex((c) => c.tonic === k.tonic && c.mode === k.mode);
    const next = cands[(idx + 1) % cands.length];
    const backToDetected = next.tonic === base.tonic && next.mode === base.mode;
    const key = backToDetected ? base : {
      tonic: next.tonic, mode: next.mode, name: keyName(next.tonic, next.mode), short: keyShort(next.tonic, next.mode),
      confidence: base.confidence, certain: true, userSet: true, detected: base
    };
    S.loop = { ...L, key };
    S.lastKey = key;
    renderLoop();
    renderSeqStatus();
    saveCurrentSoon();
    if (S.activeTab === 'seq') roll.set({ tonic: key.tonic, mode: key.mode, keepRange: true });
    toast(backToDetected ? `Back to the detected key: ${key.name}` : `Key set to ${key.name}`);
  };
  $('keyVal').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('keyVal').click(); } });
  $('bpmHalf').onclick = () => halfDouble(0.5);
  $('bpmDouble').onclick = () => halfDouble(2);
  $('loopVol').oninput = () => { const v = parseFloat($('loopVol').value); engine.setLoopLevel(v); $('loopVolV').textContent = Math.round(v * 100) + '%'; };
  $('toolSnap').onclick = () => { S.snap = !S.snap; renderLoop(); toast(S.snap ? 'Snap on — edges stay on the beat' : 'Snap off — free trimming'); };
  $('toolZoom').onclick = () => { S.zoomOut = !S.zoomOut; renderLoop(); };
  $('nudgeL').onclick = () => nudge(-1);
  $('nudgeR').onclick = () => nudge(1);
  $('toolReverse').onclick = reverseLoop;
  $('toolWarp').onclick = () => {
    S.warpOpen = !S.warpOpen;
    if (S.warpOpen && S.loop) { $('warpBpm').value = fmtBpm(S.loop.bpm); $('warpPitch').value = '0'; $('warpPitchVal').textContent = '0 st'; }
    renderLoop();
  };
  $('warpClose').onclick = () => { S.warpOpen = false; renderLoop(); };
  $('warpApply').onclick = applyWarp;
  $('warpPitch').oninput = () => { const v = parseInt($('warpPitch').value, 10); $('warpPitchVal').textContent = `${v > 0 ? '+' : ''}${v} st`; };
  for (const b of $('warpEngine').querySelectorAll('button')) b.onclick = () => { S.warpEngine = b.dataset.engine; renderLoop(); };
  for (const b of $('sliceModes').querySelectorAll('button')) {
    b.onclick = () => { S.sliceMode = b.dataset.mode; computeSlices(); renderPads(); renderWave(); };
  }
  $('sliceChop').onclick = chopShuffle;
  $('sliceReverse').onclick = reverseSlices;
  $('sliceExport').onclick = () => exportKind('slices');

  // stems tab
  $('btnSeparate').onclick = () => separateStems();
  $('btnStemReset').onclick = () => {
    if (!S.stems) return;
    S.stems.mute = {};
    S.stems.solo = {};
    S.stems.vol = { drums: 1, bass: 1, vocals: 1, melody: 1 };
    applyStemGains();
    renderStems();
  };
  $('btnStemExport').onclick = () => exportKind('stems');

  // one-shot
  for (const b of $('shotSrcChips').querySelectorAll('button')) {
    b.onclick = () => {
      S.shotSrc = b.dataset.src;
      for (const x of $('shotSrcChips').querySelectorAll('button')) x.classList.toggle('on', x === b);
    };
  }
  $('shotFromLoop').onclick = () => shotFrom('loop');
  $('shotFromTrack').onclick = () => shotFrom('track');
  $('shotPlay').onclick = () => { if (!engine.shot) toast('Pick a one-shot first.'); else engine.previewShot(); };
  $('rootDown').onclick = () => shiftRoot(-1);
  $('rootUp').onclick = () => shiftRoot(1);

  // sequencer
  const styles = $('seqStyles');
  for (const [id, label] of STYLE_LABELS) {
    const b = document.createElement('button');
    b.dataset.style = id;
    b.textContent = label;
    b.onclick = () => {
      const q = S.seq;
      const track = q.view === 'kit' ? q.kit : q;
      track.style = id;
      renderSeqChips();
      saveSeqSoon();
      if (track.notes.length) generateSeq(false);
    };
    styles.appendChild(b);
  }
  for (const b of $('seqModes').querySelectorAll('button')) {
    b.onclick = () => {
      const q = S.seq;
      if (b.dataset.mode === 'drums') {
        q.view = 'kit';
        if (S.loop) ensureSlices();
        renderSeq();
        saveSeqSoon();
        return;
      }
      const wasKit = q.view === 'kit';
      q.view = 'notes';
      const changed = q.mode !== b.dataset.mode;
      q.mode = b.dataset.mode;
      renderSeq();
      saveSeqSoon();
      if (changed && !wasKit && q.notes.length) generateSeq(false);
    };
  }
  for (const b of $('seqBars').querySelectorAll('button')) {
    b.onclick = () => {
      const q = S.seq;
      q.bars = Number(b.dataset.bars);
      const steps = q.bars * 16;
      for (const track of [q, q.kit]) {
        if (track.notes.length && !track.edited) continue; // regenerated below
        track.notes = track.notes.filter((n) => n.step < steps).map((n) => ({ ...n, len: Math.min(n.len, steps - n.step) }));
      }
      syncSeq();
      renderSeq();
      const regenNotes = q.notes.length && !q.edited;
      const regenKit = q.kit.notes.length && !q.kit.edited && S.loop;
      if (regenNotes || regenKit) {
        const view = q.view;
        (async () => {
          if (regenNotes) { q.view = 'notes'; await generateSeq(false); }
          if (regenKit) { q.view = 'kit'; await generateSeq(false); }
          q.view = view;
          renderSeq();
        })();
      }
    };
  }
  for (const b of $('seqInst').querySelectorAll('button')) {
    b.onclick = async () => {
      S.seq.inst = b.dataset.inst;
      renderSeqChips();
      if (S.seq.inst === 'oneshot' && !engine.shot && S.loop) await shotFrom('loop');
      engine.setSeq({ inst: S.seq.inst });
      saveSeqSoon();
      if (S.seq.notes.length && !S.seq.edited) generateSeq(false);
    };
  }
  $('seqGen').onclick = () => generateSeq(true);
  $('seqPlay').onclick = toggleSeq;
  $('seqMute').onclick = toggleSeqMute;
  $('seqClear').onclick = () => {
    const q = S.seq;
    if (q.view === 'kit') { q.kit.notes = []; q.kit.edited = false; } else { q.notes = []; q.edited = false; }
    syncSeq();
    renderSeq();
    if (!engine.loopAB && engine.playing && !engine.tl.count) engine.stopAll();
    renderSeqStatus();
  };
  for (const b of $('rollTools').querySelectorAll('button')) {
    b.onclick = () => {
      roll.tool = b.dataset.tool;
      for (const x of $('rollTools').querySelectorAll('button')) x.classList.toggle('on', x === b);
    };
  }
  for (const b of $('laneMode').querySelectorAll('button')) {
    b.onclick = () => { S.seq.lane = b.dataset.lane; roll.set({ lane: S.seq.lane, keepRange: true }); renderSeqChips(); saveSeqSoon(); };
  }
  $('scaleLock').onclick = () => {
    S.seq.scaleLock = !S.seq.scaleLock;
    roll.scaleLock = S.seq.scaleLock;
    renderSeqChips();
    saveSeqSoon();
  };
  [...$('patSlots').querySelectorAll('button')].forEach((b, i) => {
    b.onclick = () => { if (i !== S.seq.slot) loadSlot(i); };
  });
  $('patChain').onclick = () => {
    S.seq.chain = !S.seq.chain;
    syncSeq();
    renderSeqChips();
    if (S.seq.chain && S.seq.chainSlots.length < 2) toast('Fill two or more slots (A–D) to chain them.');
  };
  $('octDown').onclick = () => { S.seq.octave = Math.max(-2, S.seq.octave - 1); engine.setSeq({ octave: S.seq.octave }); renderSeqChips(); saveSeqSoon(); };
  $('octUp').onclick = () => { S.seq.octave = Math.min(2, S.seq.octave + 1); engine.setSeq({ octave: S.seq.octave }); renderSeqChips(); saveSeqSoon(); };
  const slider = (id, fn) => {
    const el = $(id);
    const out = $(id + 'V');
    el.addEventListener('input', () => { out.textContent = el.value + '%'; fn(Number(el.value) / 100); saveSeqSoon(); });
  };
  slider('sSwing', (v) => engine.setSeq({ swing: v * 0.66 }));
  slider('sHits', (v) => { S.seq.hits = v; regenSoon(); });
  slider('sLength', (v) => { S.seq.length = v; regenSoon(); });
  slider('sHuman', (v) => engine.setSeq({ humanize: v }));
  slider('sLevel', (v) => engine.setSeq({ level: v }));
  slider('sGroove', (v) => { S.seq.grooveAmt = v; if (S.seq.groove) engine.setSeq({ grooveAmt: v }); });
  $('grooveOn').onchange = () => {
    S.seq.groove = $('grooveOn').checked;
    applyGroove(true);
    if (S.seq.groove && !engine.seq.groove) { S.seq.groove = false; $('grooveOn').checked = false; }
    renderSeqSliders();
    saveSeqSoon();
  };

  // pads
  $('padPitch').oninput = () => setPadParam('pitch', parseInt($('padPitch').value, 10));
  $('padGain').oninput = () => setPadParam('gain', parseFloat($('padGain').value));
  $('padAtk').oninput = () => setPadParam('atk', parseInt($('padAtk').value, 10));
  $('padRel').oninput = () => setPadParam('rel', parseInt($('padRel').value, 10));
  $('padRev').onchange = () => setPadParam('rev', $('padRev').checked);
  $('padChoke').onchange = () => setPadParam('choke', parseInt($('padChoke').value, 10));
  $('padMode').onchange = () => setPadParam('mode', $('padMode').value);
  for (const id of ['padPitch', 'padGain', 'padAtk', 'padRel']) $(id).addEventListener('change', () => triggerPad(S.padSel));
  $('padRec').onclick = () => {
    S.padRec = !S.padRec;
    $('padRec').setAttribute('aria-pressed', String(S.padRec));
    if (S.padRec) {
      ensureSlices();
      toast(engine.playing ? 'Recording pads into the Kit track' : 'Recording — play a pad to start');
    }
  };

  // best loops
  $('btnBest').onclick = findBest;
  $('bestClose').onclick = () => { S.best = null; $('bestWrap').classList.add('hidden'); };
  $('seqExportMidi').onclick = () => exportKind('midi');
  $('seqExportWav').onclick = () => exportKind('seqaudio');

  // effects
  const sel = $('fxDelDiv');
  for (const d of DELAY_DIVS) {
    const o = document.createElement('option');
    o.value = d.id;
    o.textContent = d.id.replace('d', ' dotted');
    sel.appendChild(o);
  }
  $('fxRoll').onclick = () => { engine.resume(); rollFx(); };
  $('fxOn').onchange = () => { engine.fx.enabled = $('fxOn').checked; commitFx(); };
  $('fxClear').onclick = () => { engine.setFx(defaultFx()); S.presetIdx = 0; commitFx(); };
  $('fxSatOn').onchange = () => { engine.fx.sat.on = $('fxSatOn').checked; fxChanged(); };
  $('fxSatDrive').oninput = () => { engine.fx.sat.drive = parseFloat($('fxSatDrive').value); engine.fx.sat.on = true; fxChanged(); };
  $('fxDelOn').onchange = () => { engine.fx.delay.on = $('fxDelOn').checked; fxChanged(); };
  $('fxDelWet').oninput = () => { engine.fx.delay.wet = parseFloat($('fxDelWet').value); engine.fx.delay.on = true; fxChanged(); };
  $('fxDelDiv').onchange = () => { engine.fx.delay.div = $('fxDelDiv').value; fxChanged(); };
  $('fxDelFb').oninput = () => { engine.fx.delay.fb = parseFloat($('fxDelFb').value); fxChanged(); };
  $('fxRevOn').onchange = () => { engine.fx.reverb.on = $('fxRevOn').checked; fxChanged(); };
  $('fxRevWet').oninput = () => { engine.fx.reverb.wet = parseFloat($('fxRevWet').value); engine.fx.reverb.on = true; fxChanged(); };
  $('fxRevSize').oninput = () => { $('fxRevSizeV').textContent = parseFloat($('fxRevSize').value).toFixed(1) + ' s'; };
  $('fxRevSize').onchange = () => { engine.fx.reverb.size = parseFloat($('fxRevSize').value); fxChanged(); };
  $('fxFiltOn').onchange = () => { engine.fx.filter.on = $('fxFiltOn').checked; fxChanged(); };
  for (const b of $('filterType').querySelectorAll('button')) {
    b.onclick = () => {
      const f = engine.fx.filter;
      if (f.type !== b.dataset.type) {
        f.type = b.dataset.type;
        f.freq = f.type === 'highpass' ? Math.min(f.freq, 1200) : Math.max(f.freq, 400);
      }
      f.on = true;
      fxChanged();
    };
  }
  for (const b of document.querySelectorAll('.dice')) {
    b.onclick = () => { randomEffect(engine.fx, b.dataset.dice, S.wild); engine.setFx(engine.fx); fxChanged(); };
  }
  const cycleAuto = (d) => {
    const f = engine.fx.filter;
    const i = AUTO_PRESETS.findIndex((p) => p.id === f.auto.preset);
    f.auto.preset = AUTO_PRESETS[(i + d + AUTO_PRESETS.length) % AUTO_PRESETS.length].id;
    if (f.auto.preset !== 'off') f.on = true;
    fxChanged();
  };
  $('autoPrev').onclick = () => cycleAuto(-1);
  $('autoNext').onclick = () => cycleAuto(1);
  $('autoBars').onclick = () => {
    const opts = [1, 2, 4, 8];
    const f = engine.fx.filter;
    f.auto.bars = opts[(opts.indexOf(f.auto.bars) + 1) % opts.length];
    fxChanged();
  };
  $('autoRange').onclick = () => {
    const opts = [0.5, 1, 1.5, 2];
    const f = engine.fx.filter;
    const i = opts.findIndex((v) => Math.abs(v - f.auto.range) < 0.01);
    f.auto.range = opts[(i + 1) % opts.length];
    fxChanged();
  };
  $('presetSel').onchange = () => {
    const i = Number($('presetSel').value);
    if (i >= 0) applyPreset(i); else { S.presetIdx = -1; renderFx(); }
  };
  $('presetPrev').onclick = () => { const n = allPresets().length; applyPreset(((S.presetIdx < 0 ? 0 : S.presetIdx) - 1 + n) % n); };
  $('presetNext').onclick = () => { const n = allPresets().length; applyPreset((S.presetIdx + 1) % n); };
  $('presetSave').onclick = () => { $('presetSaveRow').classList.toggle('hidden'); $('presetName').focus(); };
  $('presetSaveOk').onclick = () => {
    const name = $('presetName').value.trim().slice(0, 40);
    if (!name) { toast('Give the preset a name.', true); return; }
    S.userPresets.push({ name, fx: cloneFx(engine.fx) });
    store.set({ userPresets: S.userPresets });
    S.presetIdx = BUILTIN_PRESETS.length + S.userPresets.length - 1;
    renderPresetSelect();
    renderFx();
    $('presetName').value = '';
    $('presetSaveRow').classList.add('hidden');
    toast(`Saved preset “${name}”`);
  };
  $('presetName').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('presetSaveOk').click(); });
  $('presetDelete').onclick = () => {
    const ui = S.presetIdx - BUILTIN_PRESETS.length;
    if (ui < 0 || ui >= S.userPresets.length) return;
    const [gone] = S.userPresets.splice(ui, 1);
    store.set({ userPresets: S.userPresets });
    S.presetIdx = -1;
    renderPresetSelect();
    renderFx();
    toast(`Deleted “${gone.name}”`);
  };

  // settings drawer
  $('setHistory').onchange = () => { settings.historySec = Number($('setHistory').value); saveSettings(); sendListen(); };
  $('setXfade').onchange = () => { settings.xfadeMs = Number($('setXfade').value); saveSettings(); };
  $('setBits').onchange = () => { settings.bitDepth = Number($('setBits').value); saveSettings(); };
  $('setRate').onchange = () => { settings.exportRate = Number($('setRate').value); saveSettings(); };
  $('setFolder').onchange = () => { settings.folder = safeFolder($('setFolder').value); $('setFolder').value = settings.folder; saveSettings(); };
  $('setAutoPause').onchange = () => { settings.autoPause = $('setAutoPause').checked; saveSettings(); };
  $('setAutoPlay').onchange = () => { settings.autoPlay = $('setAutoPlay').checked; saveSettings(); };
  $('setClip').onchange = () => { settings.preventClip = $('setClip').checked; saveSettings(); };
  $('btnPopout').onclick = async () => {
    if (!hasChrome) return;
    if (!S.tab) { toast('No tab to attach to.', true); return; }
    // move, don't copy: two Loopcatchers would play over each other
    engine.stopAll();
    await flushSaves();
    await chrome.tabs.create({ url: chrome.runtime.getURL(`panel/panel.html?tab=${S.tab.id}`) });
    if (fixedTab == null) closeSidePanel();
  };
  $('logExport').onclick = exportLogCsv;
  $('logClear').onclick = () => { S.log = []; store.set({ sampleLog: [] }); renderLog(); };
  $('recentClear').onclick = clearRecent;

  // keyboard
  document.addEventListener('keydown', (e) => {
    const t = e.target;
    if (e.key === 'Escape') {
      for (const id of ['settings', 'helpDrawer', 'exportMenu']) $(id).classList.add('hidden');
      return;
    }
    if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA')) return;
    if ((e.metaKey || e.ctrlKey) && !e.altKey) {
      const k = e.key.toLowerCase();
      if (k === 'z' || (k === 'y' && !e.shiftKey)) { // Ctrl+Y: redo on Windows
        e.preventDefault();
        if (k === 'y' || e.shiftKey) redo(); else undo();
      }
      return;
    }
    if (e.altKey) return;
    if (e.code === 'Space') { e.preventDefault(); if (!e.repeat) togglePlay(); return; }
    if (padKeysLive()) {
      const i = PAD_CODES.indexOf(e.code);
      if (i >= 0) { e.preventDefault(); if (!e.repeat) { selectPad(i); triggerPad(i); } return; }
    }
    if (e.key.toLowerCase() === 'g' && !e.repeat) doGrab('latest');
  });
  document.addEventListener('keyup', (e) => {
    const i = PAD_CODES.indexOf(e.code);
    if (i >= 0) engine.releasePad(i);
  });
  // closing the window must not lose the last second of edits
  window.addEventListener('pagehide', () => { flushSaves(); });

  // drag & drop audio files
  document.addEventListener('dragover', (e) => { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) e.preventDefault(); });
  document.addEventListener('drop', (e) => {
    const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) { e.preventDefault(); openFile(f); }
  });

  // first gesture unlocks audio
  document.addEventListener('pointerdown', () => { if (engine.blocked()) engine.ctx.resume().catch(() => {}); }, true);

  window.addEventListener('resize', moveInk);
}

function padKeysLive() {
  return !!(S.loop && (S.activeTab === 'pads' || (S.activeTab === 'seq' && S.seq.view === 'kit')));
}

// ------------------------------------------------------------------ restore saved work
async function restoreWork(saved) {
  // sequencer settings + pattern
  if (saved.seqState && typeof saved.seqState === 'object') {
    const q = saved.seqState;
    const arr = (x) => (Array.isArray(x) ? x : []);
    Object.assign(S.seq, {
      view: q.view === 'kit' ? 'kit' : 'notes',
      mode: q.mode || S.seq.mode, style: q.style || S.seq.style, bars: q.bars || S.seq.bars,
      inst: q.inst || S.seq.inst, hits: q.hits ?? S.seq.hits, length: q.length ?? S.seq.length,
      notes: arr(q.notes), seed: q.seed || 1, octave: q.octave || 0, edited: !!q.edited,
      kit: q.kit && typeof q.kit === 'object' ? { notes: arr(q.kit.notes), style: q.kit.style || 'steady', seed: q.kit.seed || 1, edited: !!q.kit.edited } : S.seq.kit,
      slot: [0, 1, 2, 3].includes(q.slot) ? q.slot : 0,
      slots: Array.isArray(q.slots) && q.slots.length === 4 ? q.slots.map((x) => (x && typeof x === 'object' ? { ...x, notes: arr(x.notes), kit: { notes: [], style: 'steady', seed: 1, edited: false, ...(x.kit || {}), notes: arr(x.kit && x.kit.notes) } } : null)) : [null, null, null, null],
      chain: !!q.chain, lane: q.lane === 'prob' ? 'prob' : 'vel', scaleLock: q.scaleLock !== false,
      groove: !!q.groove, grooveAmt: q.grooveAmt ?? 1
    });
    engine.setSeq({
      octave: S.seq.octave, enabled: false,
      swing: q.swing ?? engine.seq.swing, humanize: q.humanize ?? engine.seq.humanize,
      level: q.level ?? engine.seq.level, tone: q.tone || engine.seq.tone
    });
  }
  const [index, current, shot] = await Promise.all([idbGet('recentIndex'), idbGet('current'), idbGet('shot')]);
  if (Array.isArray(index)) S.recent = index;
  if (shot && shot.ch) {
    S.shot = { win: ensureStereo({ sr: shot.sr, ch: shot.ch }), a: shot.a, b: shot.b, kind: shot.kind || 'full', where: shot.where || 'loop', root: shot.root ?? 60, manual: !!shot.manual, pitched: !!shot.pitched };
  }
  const undoIndex = await idbGet('undoIndex');
  if (Array.isArray(undoIndex)) {
    for (const uid of undoIndex) {
      if (!uid) { S.undo.push({ loop: null, stems: null, slices: null }); continue; }
      const rec = await idbGet('undo:' + uid);
      if (!rec || !rec.ch) continue;
      const L = await loopFromRecordFull(rec);
      L.uid = uid;
      savedUndo.add(uid);
      S.undo.push({ loop: L, stems: null, slices: null });
    }
  }
  let ok = false;
  if (current && current.ch) {
    const loop = await loopFromRecordFull(current);
    S.loop = loop;
    S.lastKey = loop.key;
    engine.setLoop(loop.pcm, loop.beats);
    ok = true;
  }
  if (Array.isArray(saved.padParams)) S.padParams = saved.padParams.map((p) => ({ ...PAD_DEFAULTS, ...(p || {}) }));
  engine.setPads({ params: S.padParams });
  syncSeq();
  applyGroove();
  return ok;
}

// ------------------------------------------------------------------ init
/**
 * An unpacked copy whose files were updated keeps running the old version until it is reloaded
 * (Chrome caches the manifest, background and page scripts). Offer to finish the update.
 */
async function checkUpdate() {
  let disk = '';
  try {
    const r = await fetch(chrome.runtime.getURL('manifest.json'), { cache: 'no-store' });
    disk = (await r.json()).version || '';
  } catch (e) { return; }
  const running = chrome.runtime.getManifest().version;
  if (!disk || disk === running) return;
  const b = $('btnUpdate');
  b.title = `Chrome is still running Loopcatcher ${running}. Reload it to finish updating to ${disk}.`;
  b.classList.remove('hidden');
  b.onclick = () => {
    toast('Reloading Loopcatcher — click its icon again in a moment', false, 4000);
    setTimeout(() => chrome.runtime.reload(), 900);
  };
}

async function init() {
  const saved = await store.get(['settings', 'fx', 'wild', 'userPresets', 'sampleLog', 'seqState', 'padParams']);
  settings = { ...DEFAULTS, ...(saved.settings || {}) };
  if (saved.fx) engine.fx = mergeFx(saved.fx);
  S.wild = typeof saved.wild === 'number' ? saved.wild : 0.38;
  S.userPresets = Array.isArray(saved.userPresets) ? saved.userPresets : [];
  S.log = Array.isArray(saved.sampleLog) ? saved.sampleLog : [];
  S.power = settings.power !== false;
  S.bars = [0.5, 1, 2, 4, 8, 16].includes(settings.bars) ? settings.bars : 2;
  S.presetIdx = saved.fx ? -1 : 0;
  $('power').checked = S.power;
  engine.masterLevel = settings.master;

  wave = new WaveView($('wave'), { onCommit: onWaveCommit, snap: waveSnap });
  shotWave = new WaveView($('shotWave'), {
    onCommit: ({ a, b }) => { if (S.shot) { S.shot.a = a; S.shot.b = b; updateShotCut(); engine.previewShot(); } },
    minLenSec: 0.02,
    colors: { wave: '#bdbdbd', played: '#bdbdbd', region: 'rgba(242, 165, 65, 0.08)', handle: '#f2a541' }
  });
  liveStrip = new LiveStrip($('liveWave'), { seconds: 12 });
  roll = new PianoRoll($('roll'), $('vel'), {
    onChange: (notes) => {
      if (S.seq.view === 'kit') { S.seq.kit.notes = notes; S.seq.kit.edited = true; } else { S.seq.notes = notes; S.seq.edited = true; }
      engine.setSeq({ enabled: true });
      syncSeq();
      renderSeqChips();
      renderSeqStatus();
    },
    onAudition: audition
  });
  graph = new FilterGraph($('filterGraph'), engine, {
    onChange: (patch) => {
      Object.assign(engine.fx.filter, patch);
      if (!engine.fx.enabled) engine.fx.enabled = true;
      fxChanged();
    }
  });
  new Knob($('knobMaster'), {
    value: settings.master, def: 0.85, label: 'Master volume',
    onChange: (v) => { engine.setMaster(v); settings.master = v; saveSettings(); }
  });
  new Knob($('knobWild'), {
    value: S.wild, def: 0.38, label: 'Wildness',
    onChange: (v) => { S.wild = v; $('wildVal').textContent = wildLabel(v); saveFx(); }
  });

  bind();
  engine.on(renderTransport);
  engine.on(syncTabMonitor);
  setupAudioBus();

  let restored = false;
  try { restored = await restoreWork(saved); } catch (e) { console.warn('restore failed', e); }

  renderPresetSelect();
  renderFx();
  renderLoop();
  renderPads();
  renderSeqChips();
  renderSeqSliders();
  renderSeqStatus();
  renderStems();
  renderRecent();
  renderStatus();
  if (S.shot) updateShotCut();
  if (restored) toast('Restored your last loop — press ▶ to play', false, 3500);

  if (IS_MAC) { // the help and tooltips are written for Windows / Linux keys
    $('undoKeys').innerHTML = '<kbd>⌘Z</kbd> <kbd>⇧⌘Z</kbd>';
    $('btnUndo').title = 'Undo (⌘Z)';
    $('btnRedo').title = 'Redo (⇧⌘Z)';
  }
  if (hasChrome) {
    checkUpdate();
    try { const w = await chrome.windows.getCurrent(); myWindowId = w.id; } catch (e) { /* ignore */ }
    if (chrome.permissions && chrome.permissions.onAdded) {
      chrome.permissions.onAdded.addListener(() => {
        if (!$('settings').classList.contains('hidden')) renderSites();
        if (S.needAllow) afterAllow();
      });
      chrome.permissions.onRemoved.addListener(() => { if (!$('settings').classList.contains('hidden')) renderSites(); });
    }
    chrome.tabs.onActivated.addListener((info) => {
      if (fixedTab != null) return;
      if (myWindowId == null || info.windowId === myWindowId) bindTab();
    });
    chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
      if (!S.tab || tabId !== S.tab.id) return;
      S.tab = tab;
      if (info.url) {
        S.needAllow = null;
        if (!capturable(tab.url)) setTab(tab);
        else if (!conns.has(tabId)) { S.retries = 0; S.connectError = ''; connect(tab, false); }
      } else if (info.status === 'complete' && !conns.has(tabId) && capturable(tab.url)) {
        S.retries = 0;
        connect(tab, false);
      }
      renderStatus();
    });
    chrome.tabs.onRemoved.addListener((tabId) => {
      const c = conns.get(tabId);
      if (c) conns.delete(tabId);
      if (!S.tab || tabId !== S.tab.id) return;
      if (fixedTab != null) { S.port = null; S.status = null; S.tab = null; renderStatus(); } else bindTab();
    });
    let myTabId = null; // set when running in a full tab
    if (fixedTab != null) { try { const t = await chrome.tabs.getCurrent(); myTabId = t && t.id; } catch (e) { /* ignore */ } }
    // icon clicks and shortcuts reach every Loopcatcher window: only answer the ones meant for this one
    const mine = (m) => (fixedTab != null
      ? m.tabId === fixedTab || m.tabId === myTabId
      : m.windowId == null || myWindowId == null || m.windowId === myWindowId);
    chrome.runtime.onMessage.addListener((m) => {
      if (!m || !mine(m)) return;
      if (m.type === 'command' && m.command === 'grab') doGrab('latest');
      if (m.type === 'activate' && m.tabId !== myTabId) activateTab(m.tabId);
    });
    await bindTab();
  }
  requestAnimationFrame(frame);

  // handle for debugging / automated tests
  window.__lc = {
    S, engine, conns, roll: () => roll, settings: () => settings, doGrab, separateStems, generateSeq, shotFrom, exportKind,
    rollFx, applyPreset, setBars, showTab, openFile, undo, redo, tapTempo, applyTap, openRecent,
    renderLoopFx, renderLoopTail, tailSeconds, warmFor,
    findBest, pickBest, triggerPad, selectPad, setPadParam, loadSlot, syncSeq, applyGroove, renderSites,
    toggleTabAudio, tabcap: () => tabcap,
    bindTabId: async (id) => setTab(await chrome.tabs.get(id))
  };
}

init();
