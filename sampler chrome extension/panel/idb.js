// Tiny IndexedDB key/value store (extension origin) used to keep your work when the panel closes.
const DB_NAME = 'loopcatcher';
const STORE = 'kv';
let dbPromise = null;

function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE); };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    }).catch((e) => { dbPromise = null; throw e; });
  }
  return dbPromise;
}

function run(mode, fn) {
  return openDb().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const req = fn(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(req ? req.result : undefined);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  }));
}

export async function idbGet(key) {
  try { return await run('readonly', (s) => s.get(key)); } catch (e) { console.warn('idb get', key, e); return undefined; }
}

export async function idbSet(key, value) {
  try { await run('readwrite', (s) => s.put(value, key)); return true; } catch (e) { console.warn('idb set', key, e); return false; }
}

export async function idbDel(key) {
  try { await run('readwrite', (s) => s.delete(key)); return true; } catch (e) { console.warn('idb del', key, e); return false; }
}

export async function idbKeys(prefix = '') {
  try {
    const keys = await run('readonly', (s) => s.getAllKeys());
    return (keys || []).filter((k) => typeof k === 'string' && k.startsWith(prefix));
  } catch (e) { console.warn('idb keys', e); return []; }
}
