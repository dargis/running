// Persistance locale : réglages (localStorage) et activités (IndexedDB).
// Aucune donnée ne quitte le téléphone.

const PREFIX = 'running:';
const memory = new Map();
let ls = null;
try { ls = window.localStorage; ls.setItem(PREFIX + 'probe', '1'); ls.removeItem(PREFIX + 'probe'); } catch { ls = null; }

export function load(key, fallback = null) {
  try {
    const raw = ls ? ls.getItem(PREFIX + key) : memory.get(key);
    return raw == null ? fallback : JSON.parse(raw);
  } catch { return fallback; }
}
export function save(key, value) {
  const raw = JSON.stringify(value);
  try { if (ls) ls.setItem(PREFIX + key, raw); else memory.set(key, raw); } catch { memory.set(key, raw); }
}
export function remove(key) {
  try { if (ls) ls.removeItem(PREFIX + key); } catch { /* ignore */ }
  memory.delete(key);
}

export const DEFAULT_SETTINGS = {
  theme: 'system',        // system (suit le téléphone) | sun (lever/coucher du soleil) | light | dark | contrast
  sport: 'run',
  weight: 75,             // kg
  height: 175,            // cm
  age: 40,
  hrMax: null,            // null = estimée à partir de l'âge
  bikeWeight: 12,
  autoPause: { walk: true, run: true, bike: true },
  voice: true,
  voiceEvery: { walk: 1000, run: 1000, bike: 5000 },
  haptics: true,
  keepAwake: true,
  pocketDim: true,
  countdown: 3,
  navVoice: true,
  mapStyle: 'auto',       // auto | light | dark
  navPitch: true,
};
export function loadSettings() {
  const s = load('settings', {});
  if (s.theme === 'auto') s.theme = 'system'; // ancien nom
  return { ...DEFAULT_SETTINGS, ...s, autoPause: { ...DEFAULT_SETTINGS.autoPause, ...(s.autoPause || {}) }, voiceEvery: { ...DEFAULT_SETTINGS.voiceEvery, ...(s.voiceEvery || {}) } };
}
export const saveSettings = (s) => save('settings', s);
// destinations récentes (6 au plus, la plus récente d'abord)
export const loadRecentDest = () => load('recentDest', []);
export function addRecentDest(d) {
  const list = loadRecentDest().filter((r) => r.name !== d.name);
  save('recentDest', [d, ...list].slice(0, 6));
}
export const loadInstallAsk = () => ({ count: 0, last: 0, ...load('installAsk', {}) });
export const saveInstallAsk = (v) => save('installAsk', v);

// ------------------------------------------------------------------ IndexedDB
const DB_NAME = 'running';
let dbp = null;
function db() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('no-idb'));
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const d = req.result;
      const acts = d.createObjectStore('activities', { keyPath: 'id' });
      acts.createIndex('start', 'start');
      d.createObjectStore('live', { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}
function tx(store, mode, fn) {
  return db().then((d) => new Promise((resolve, reject) => {
    const t = d.transaction(store, mode);
    const s = t.objectStore(store);
    let result;
    Promise.resolve(fn(s)).then((r) => { result = r; });
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  }));
}
const req2p = (req) => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });

// Repli mémoire si IndexedDB est indisponible (navigation privée de certains navigateurs).
const memActs = new Map();
let memLive = null;

export async function saveActivity(act) {
  try { await tx('activities', 'readwrite', (s) => s.put(act)); } catch { memActs.set(act.id, act); }
}
export async function getActivity(id) {
  try { return await tx('activities', 'readonly', (s) => req2p(s.get(id))); } catch { return memActs.get(id) || null; }
}
export async function deleteActivity(id) {
  try { await tx('activities', 'readwrite', (s) => s.delete(id)); } catch { memActs.delete(id); }
}
/** Toutes les activités, sans les points (liste légère), plus récentes d'abord. */
export async function listActivities() {
  let all;
  try { all = await tx('activities', 'readonly', (s) => req2p(s.getAll())); } catch { all = [...memActs.values()]; }
  return all.map(({ points, demAlts, ...rest }) => ({ ...rest, preview: rest.preview || null })).sort((a, b) => b.start - a.start);
}

export async function saveLive(state) {
  try { await tx('live', 'readwrite', (s) => s.put({ id: 'current', ...state })); } catch { memLive = state; }
}
export async function loadLive() {
  try { return (await tx('live', 'readonly', (s) => req2p(s.get('current')))) || null; } catch { return memLive; }
}
export async function clearLive() {
  try { await tx('live', 'readwrite', (s) => s.delete('current')); } catch { memLive = null; }
}

/** Demande au navigateur de ne pas effacer les données (stockage persistant). */
export async function persist() {
  try { if (navigator.storage?.persist && !(await navigator.storage.persisted())) await navigator.storage.persist(); } catch { /* ignore */ }
}

export function dateKey(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
