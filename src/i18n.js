// Internationalisation sans dépendance.
//
// - Un fichier JSON par langue dans /locales (clés hiérarchiques), déclaré dans locales/index.json.
// - t(key, params) : interpolation {name}, pluriels via Intl.PluralRules ({ "one": …, "other": … }).
// - Repli : langue active → anglais → clé elle-même (avertissement en console).
// - Langue : ?lang=xx > choix mémorisé > langues du navigateur > anglais.

export const FALLBACK = 'en';
const STORE_KEY = 'running:lang';

let index = [];            // [{code, name, dir}]
const dicts = {};          // code -> dictionnaire
let lang = FALLBACK;
const listeners = new Set();

// ---------------------------------------------------------------- Résolution (fonctions pures, testées)
/** Première langue supportée parmi une liste de préférences (« fr-CA » → « fr »). */
export function detectLanguage(preferred = [], supported = []) {
  for (const p of preferred) {
    if (!p) continue;
    const lc = String(p).toLowerCase();
    if (supported.includes(lc)) return lc;
    const base = lc.split(/[-_]/)[0];
    if (supported.includes(base)) return base;
  }
  return null;
}
/** Choix final de la langue. */
export function resolveLanguage({ url = null, stored = null, preferred = [], supported = [] }) {
  const norm = (x) => (x ? detectLanguage([x], supported) : null);
  return norm(url) || norm(stored) || detectLanguage(preferred, supported) || (supported.includes(FALLBACK) ? FALLBACK : supported[0]);
}

// ---------------------------------------------------------------- Chargement
async function fetchJSON(path) {
  const inline = globalThis.__RUNNING_LOCALES__;
  if (inline) return inline[path];
  // l'hébergeur répond parfois une erreur passagère (503) : on réessaie avant d'abandonner
  const url = new URL(`../locales/${path}.json`, import.meta.url);
  for (let i = 0; ; i++) {
    try {
      const res = await fetch(url);
      if (res.ok) return await res.json();
      if (i >= 2) throw new Error(`locale ${path}: ${res.status}`);
    } catch (e) { if (i >= 2) throw e; }
    await new Promise((r) => setTimeout(r, 400 * (i + 1)));
  }
}
async function ensure(code) {
  if (!dicts[code]) dicts[code] = await fetchJSON(code);
  return dicts[code];
}
/** Pour les tests (Node) : injecte des dictionnaires sans fetch. */
export function registerLocale(code, dict, meta = null) {
  dicts[code] = dict;
  if (meta && !index.some((l) => l.code === code)) index.push(meta);
}

export async function initI18n() {
  index = await fetchJSON('index');
  const supported = index.map((l) => l.code);
  let stored = null, url = null;
  try { stored = localStorage.getItem(STORE_KEY); } catch { /* stockage indisponible */ }
  try { url = new URLSearchParams(location.search).get('lang'); } catch { /* hors navigateur */ }
  const code = resolveLanguage({ url, stored, preferred: navigator.languages || [navigator.language], supported });
  await ensure(FALLBACK);
  await setLanguage(code, { persist: !!detectLanguage([url], supported), silent: true });
  return code;
}

export async function setLanguage(code, { persist = true, silent = false } = {}) {
  await ensure(code);
  lang = code;
  pluralRules = new Intl.PluralRules(code);
  if (persist) { try { localStorage.setItem(STORE_KEY, code); } catch { /* ignore */ } }
  if (typeof document !== 'undefined') {
    const meta = index.find((l) => l.code === code);
    document.documentElement.lang = code;
    document.documentElement.dir = meta?.dir || 'ltr';
    applyDom(document);
  }
  if (!silent) for (const fn of listeners) fn(code);
}
export const getLanguage = () => lang;
export const getLanguages = () => index.slice();
export const onLanguageChange = (fn) => listeners.add(fn);

// ---------------------------------------------------------------- Traduction
let pluralRules = new Intl.PluralRules(FALLBACK);
const warned = new Set();

function lookup(dict, key) {
  let v = dict;
  for (const part of key.split('.')) { if (v == null) return undefined; v = v[part]; }
  return v;
}
export function has(key) { return lookup(dicts[lang] || {}, key) !== undefined || lookup(dicts[FALLBACK] || {}, key) !== undefined; }

/** Met en forme un paramètre typé selon la langue courante. */
function fmtParam(v) {
  if (v == null) return '';
  if (typeof v === 'number') return new Intl.NumberFormat(lang).format(v);
  if (typeof v !== 'object') return String(v);
  if (Array.isArray(v)) return listFormat(v.map(fmtParam));
  if ('$t' in v) return t(v.$t, v.p || {});
  return String(v);
}
function listFormat(items) {
  if (items.length <= 1) return items.join('');
  try { return new Intl.ListFormat(lang, { style: 'long', type: 'conjunction' }).format(items); }
  catch { return items.join(', '); }
}

/**
 * Traduit une clé. `params.count` choisit la forme plurielle si la valeur est un objet.
 * @param {string} key
 * @param {Object} [params]
 */
export function t(key, params = {}) {
  let v = lookup(dicts[lang] || {}, key);
  if (v === undefined) v = lookup(dicts[FALLBACK] || {}, key);
  if (v === undefined) {
    if (!warned.has(key)) { warned.add(key); console.warn(`[i18n] missing key: ${key}`); }
    return key;
  }
  if (v && typeof v === 'object') {
    const n = Number(params.count ?? 0);
    v = (n === 0 && v.zero) || v[pluralRules.select(n)] || v.other || '';
  }
  return String(v).replace(/\{(\w+)\}/g, (m, k) => (k in params ? fmtParam(params[k]) : m));
}
/** Traduit un message produit par le moteur : { k, p }. */
export const tm = (msg) => (msg ? t(msg.k, msg.p) : '');

export const fmtNumber = (n, opts) => new Intl.NumberFormat(lang, opts).format(n);
export const fmtDate = (d, opts) => new Intl.DateTimeFormat(lang, opts).format(d);

// ---------------------------------------------------------------- DOM
/**
 * Applique les traductions aux éléments marqués :
 * data-i18n (texte), data-i18n-aria (aria-label), data-i18n-title, data-i18n-placeholder,
 * data-i18n-content (attribut content des <meta>).
 */
export function applyDom(root) {
  for (const el of root.querySelectorAll('[data-i18n]')) {
    // Conserve une icône SVG éventuelle en tête de l'élément.
    const svg = el.querySelector(':scope > svg');
    el.textContent = t(el.dataset.i18n);
    if (svg) el.prepend(svg);
  }
  for (const [attr, name] of [['i18nAria', 'aria-label'], ['i18nTitle', 'title'], ['i18nPlaceholder', 'placeholder'], ['i18nContent', 'content']]) {
    for (const el of root.querySelectorAll(`[data-${name === 'aria-label' ? 'i18n-aria' : name === 'title' ? 'i18n-title' : name === 'content' ? 'i18n-content' : 'i18n-placeholder'}]`)) {
      el.setAttribute(name, t(el.dataset[attr]));
    }
  }
  if (root === document) {
    document.title = t('app.title');
    const mf = document.querySelector('link[rel="manifest"]');
    if (mf) mf.setAttribute('href', lang === FALLBACK ? 'manifest.webmanifest' : `manifest.${lang}.webmanifest`);
  }
}
