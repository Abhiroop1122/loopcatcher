// Minimal Chrome DevTools Protocol client over --remote-debugging-pipe.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, rmSync, cpSync } from 'node:fs';

export async function launch({ chromePath, userDataDir, downloadDir, headless = true, extraArgs = [] }) {
  mkdirSync(`${userDataDir}/Default`, { recursive: true });
  writeFileSync(`${userDataDir}/Default/Preferences`, JSON.stringify({
    download: { default_directory: downloadDir, prompt_for_download: false, directory_upgrade: true },
    profile: { content_settings: { exceptions: { automatic_downloads: { '*,*': { setting: 1 } } } } }
  }));
  const args = [
    '--remote-debugging-pipe', '--enable-unsafe-extension-debugging',
    `--user-data-dir=${userDataDir}`, '--no-first-run', '--no-default-browser-check',
    '--autoplay-policy=no-user-gesture-required', '--disable-features=DialMediaRouteProvider',
    '--window-size=1400,1000', ...(headless ? ['--headless=new'] : []), ...extraArgs, 'about:blank'
  ];
  const proc = spawn(chromePath, args, { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] });
  let stderr = '';
  proc.stderr.on('data', (d) => { stderr += d.toString(); if (stderr.length > 20000) stderr = stderr.slice(-10000); });
  const out = proc.stdio[3];
  const inp = proc.stdio[4];
  let nextId = 0;
  const pend = new Map();
  const listeners = new Set();
  let buf = '';
  inp.on('data', (d) => {
    buf += d.toString('utf8');
    let i;
    while ((i = buf.indexOf('\0')) >= 0) {
      const raw = buf.slice(0, i);
      buf = buf.slice(i + 1);
      let msg;
      try { msg = JSON.parse(raw); } catch { continue; }
      if (msg.id && pend.has(msg.id)) {
        const p = pend.get(msg.id); pend.delete(msg.id);
        if (msg.error) p.rej(new Error(`${p.method}: ${msg.error.message} ${msg.error.data || ''}`)); else p.res(msg.result);
      } else for (const l of listeners) l(msg);
    }
  });
  const send = (method, params = {}, sessionId) => new Promise((res, rej) => {
    const id = ++nextId;
    pend.set(id, { res, rej, method });
    out.write(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }) + '\0');
    setTimeout(() => { if (pend.has(id)) { pend.delete(id); rej(new Error(`${method}: timeout`)); } }, 60000);
  });
  return { proc, send, on: (fn) => listeners.add(fn), stderr: () => stderr, close: () => { try { proc.kill('SIGTERM'); } catch {} } };
}

export async function evalIn(cdp, sessionId, expression, { awaitPromise = true, timeout = 60000 } = {}) {
  const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true, timeout }, sessionId);
  if (r.exceptionDetails) throw new Error('eval: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
  return r.result.value;
}

/**
 * Copies the extension for a test profile. Loopcatcher asks for site access per site at run time;
 * a test can't click Chrome's permission prompt, so the copy lists the test sites as already
 * allowed (the same state as after the user pressed Allow). Pass origins: [] for a copy with no access.
 */
export function prepExt(EXT, dest, { origins = ['http://127.0.0.1/*'], permissions = [] } = {}) {
  rmSync(dest, { recursive: true, force: true });
  cpSync(EXT, dest, { recursive: true });
  const p = `${dest}/manifest.json`;
  const m = JSON.parse(readFileSync(p, 'utf8'));
  if (origins.length) m.host_permissions = origins;
  if (permissions.length) m.permissions = [...new Set([...m.permissions, ...permissions])];
  writeFileSync(p, JSON.stringify(m, null, 2));
  return dest;
}
