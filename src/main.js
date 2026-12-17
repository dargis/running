// Running : contrôleur de l'application (écrans, enregistrement, navigation vélo, bilan).
import { initI18n, setLanguage, getLanguage, getLanguages, onLanguageChange, t } from './i18n.js';
import { Tracker, SPORTS, T, LAT, LON, DIST, F_MOVING } from './core/tracker.js';
import { analyze, EFFORTS } from './core/analysis.js';
import { Navigator, maneuverIcon, instruction } from './core/nav.js';
import { simplifyIdx, haversine, cumulative } from './core/geo.js';
import { loopPath, gridPath, simulate, repeatPath, outAndBack } from './core/sim.js';
import { hrMaxFromAge, hrZone } from './core/energy.js';
import { estimateSteps } from './core/steps.js';
import { isDaylight } from './core/sun.js';
import * as store from './services/store.js';
import * as net from './services/net.js';
import * as sensors from './services/sensors.js';
import { toGpx } from './services/gpx.js';
import { icon, hydrateIcons } from './ui/icons.js';
import { say, vibrate, beep, unlockAudio, configureFeedback } from './ui/feedback.js';
import * as M from './ui/map.js';
import { lineChart, barChart, trackThumb } from './ui/charts.js';
import { fmtDuration, fmtKm, fmtPace, fmtSpeed, fmtInt, fmtNum, fmtDist, fmtDate, fmtTime } from './ui/format.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const app = $('#app');
const params = new URLSearchParams(location.search);
const SIM = params.has('sim');
const SIM_RATE = +(params.get('rate') || 1);
const DEFAULT_CENTER = [45.5270, -73.5690]; // Montréal (repli si aucune position)

const S = {
  settings: store.loadSettings(),
  sport: 'run',
  screen: 'home',
  pos: null,               // dernière position connue {lat, lon, accuracy, t}
  previewStop: null,
  rec: null,               // enregistrement en cours
  dest: null, routes: [], routeSel: 0, profiles: {},
  planMap: null, rideMap: null, recMap: null, sumMap: null,
  current: null,           // activité affichée dans le bilan
  hr: null, hrDevice: null,
  weather: null,
};

// ====================================================================== démarrage
async function boot() {
  await initI18n();
  S.sport = S.settings.sport || 'run';
  applyTheme();
  configureFeedback({ voice: S.settings.voice, haptics: S.settings.haptics, language: getLanguage() });
  buildLangPicker();
  hydrateIcons();
  bindEvents();
  setSport(S.sport, false);
  await renderHome();
  document.body.classList.add('ready');
  onLanguageChange(() => { configureFeedback({ language: getLanguage() }); buildLangPicker(); rerender(); });
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
  matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', applyTheme);
  previewGps();
  setTimeout(maybeAskInstall, 1500);
  const live = await store.loadLive();
  if (live?.tracker) showResume(live);
  if (params.get('demo')) openDemo(params.get('demo'));
  // partage reçu (Android : « Partager » depuis Google Maps vers Running)
  const shared = [params.get('title'), params.get('text'), params.get('url')].filter(Boolean).join('\n');
  if (shared && !S.rec) {
    history.replaceState(null, '', location.pathname);
    if (S.sport === 'run') setSport('bike', false);
    await openPlan();
    useShared(shared);
  }
}

function applyTheme() {
  const pref = S.settings.theme;
  let theme = pref;
  if (pref === 'system') theme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  else if (pref === 'sun') {
    const [lat, lon] = S.pos ? [S.pos.lat, S.pos.lon] : DEFAULT_CENTER;
    theme = isDaylight(Date.now(), lat, lon) ? 'light' : 'dark';
  }
  const before = document.documentElement.dataset.theme;
  document.documentElement.dataset.theme = theme;
  $('#meta-theme').setAttribute('content', theme === 'light' ? '#f4f5fb' : theme === 'dark' ? '#0e1120' : '#000000');
  // les cartes déjà ouvertes changent de style avec l'application
  if (before && before !== theme) for (const m of [S.planMap, S.rideMap, S.recMap, S.sumMap]) if (m) M.setTheme(m, mapTheme());
}
// thème « Soleil » : on revérifie chaque minute (le lever ou le coucher peut survenir pendant une sortie)
setInterval(() => { if (S.settings?.theme === 'sun') applyTheme(); }, 60000);
const mapTheme = () => (document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');

function buildLangPicker() {
  const sel = $('#lang-select');
  sel.innerHTML = getLanguages().map((l) => `<option value="${l.code}" ${l.code === getLanguage() ? 'selected' : ''}>${l.name}</option>`).join('');
  $('#lang-short').textContent = getLanguage().toUpperCase();
}

function show(screen) {
  S.screen = screen;
  app.dataset.screen = screen;
  window.scrollTo(0, 0);
  setTimeout(() => { for (const m of [S.planMap, S.rideMap, S.recMap, S.sumMap]) m?.resize(); }, 60);
}

function rerender() {
  if (S.screen === 'home') renderHome();
  if (S.screen === 'summary' && S.current) renderSummary(S.current);
  if (S.screen === 'history') renderHistory();
  if (S.screen === 'record' || S.screen === 'ride') { buildRecordUI(); updateLive(); }
}

let toastTimer = null;
function toast(msg, ms = 2600) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), ms);
}

// ====================================================================== événements
function bindEvents() {
  document.addEventListener('click', (e) => {
    const helpEl = e.target.closest('[data-help]');
    const a = e.target.closest('[data-action]');
    if (a) { onAction(a.dataset.action, a, e); return; }
    if (helpEl && (S.screen === 'record' || S.screen === 'ride' || S.screen === 'summary')) openFiche(helpEl.dataset.help);
  });
  $('#sports').addEventListener('click', (e) => {
    const b = e.target.closest('.sport');
    if (b) setSport(b.dataset.sport, true);
  });
  $('#lang-select').addEventListener('change', (e) => setLanguage(e.target.value));
  $('#scrim').addEventListener('click', closeSheet);
  // mode poche : appui long pour sortir
  let holdT = null;
  const pocket = $('#pocket');
  pocket.addEventListener('pointerdown', () => { holdT = setTimeout(() => { pocket.hidden = true; vibrate(30); }, 900); });
  for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) pocket.addEventListener(ev, () => clearTimeout(holdT));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && S.rec) { S.rec.hiddenAt = Date.now(); saveLiveNow(); }
    if (document.visibilityState === 'visible' && S.rec) onBackToForeground();
  });
  window.addEventListener('beforeunload', () => { if (S.rec) saveLiveNow(); });
  // recherche d'adresse
  let searchT = null, searchCtl = null;
  setupSheetDrag();
  $('#search-clear').onclick = () => { clearDest(); $('#plan-search').focus(); };
  // coller : on lit le texte brut (le champ supprimerait les retours à la ligne entre nom et adresse)
  $('#plan-search').addEventListener('paste', (e) => {
    const txt = e.clipboardData?.getData('text') || '';
    if (/https?:\/\//.test(txt) || /\n/.test(txt.trim())) { e.preventDefault(); useShared(txt); }
  });
  $('#plan-search').addEventListener('input', (e) => {
    clearTimeout(searchT);
    $('#search-clear').hidden = !e.target.value && !S.dest;
    const q = e.target.value.trim();
    // lien ou texte collé depuis Google Maps / Plans
    if (/https?:\/\//.test(q) || /\n/.test(e.target.value)) { useShared(e.target.value); return; }
    if (q.length < 3) { $('#search-results').hidden = true; return; }
    searchT = setTimeout(async () => {
      searchCtl?.abort(); searchCtl = new AbortController();
      try {
        const c = S.planMap?.getCenter();
        const near = S.pos ? [S.pos.lat, S.pos.lon] : c ? [c.lat, c.lng] : DEFAULT_CENTER;
        const res = await net.geocode(q, { near, lang: getLanguage(), signal: searchCtl.signal });
        renderSearch(res);
      } catch (err) { if (err.name !== 'AbortError') renderSearch([], true); }
    }, 350);
  });
  $('#plan-search').addEventListener('keydown', (e) => { if (e.key === 'Escape') { $('#search-results').hidden = true; e.target.blur(); } });
}

function onAction(action, el, e) {
  switch (action) {
    case 'home': goHome(); break;
    case 'start': startFlow(); break;
    case 'plan': openPlan(); break;
    case 'open-settings': openSettings(); break;
    case 'open-history': openHistory(); break;
    case 'open-learn': openLearn(); break;
    case 'open-last': if (S.lastId) openActivity(S.lastId); break;
    case 'demo': openDemoMenu(); break;
    case 'resume-live': resumeLive(); break;
    case 'pause': pauseRec(); break;
    case 'resume': resumeRec(); break;
    case 'finish': confirmFinish(); break;
    case 'toggle-voice': case 'ride-voice': toggleVoice(); break;
    case 'toggle-map': toggleRecMap(); break;
    case 'pocket': openPocket(); break;
    case 'ride-overview': rideOverview(); break;
    case 'ride-recenter': S.follow = true; $('#ride-recenter').hidden = true; followCamera(true); break;
    case 'close-summary': S.fromHistory ? openHistory() : goHome(); break;
    case 'sum-menu': openSummaryMenu(); break;
    case 'close-sheet': closeSheet(); break;
    default: break;
  }
}

function setSport(sport, save = true) {
  S.sport = sport;
  app.dataset.sport = sport;
  for (const b of $$('.sport')) b.setAttribute('aria-checked', String(b.dataset.sport === sport));
  $('#plan-btn').hidden = sport === 'run';
  $('#start-label').textContent = sport === 'bike' ? t('home.freeRide') : t('home.start');
  $('#start-hint').textContent = t(`home.hint.${sport}`);
  if (save) { S.settings.sport = sport; store.saveSettings(S.settings); vibrate(8); }
}

// ====================================================================== accueil
async function renderHome() {
  setSport(S.sport, false);
  updateGpsPill();
  const acts = await store.listActivities();
  // semaine en cours (lundi → dimanche)
  const now = new Date();
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7)).getTime();
  const week = acts.filter((a) => a.start >= monday && !a.demo);
  const sum = (k) => week.reduce((s, a) => s + (a.stats[k] || 0), 0);
  $('#week-totals').innerHTML = `
    <div class="wt"><b>${fmtKm(sum('distance'), 1)}</b><span>km</span></div>
    <div class="wt"><b>${sum('moving') < 60 ? '0 min' : fmtDuration(sum('moving'), { long: true })}</b><span>${t('home.moving')}</span></div>
    <div class="wt"><b>${week.length}</b><span>${t('home.outings', { count: week.length })}</span></div>`;
  const weeks = weeklyTotals(acts.filter((a) => !a.demo), 8);
  requestAnimationFrame(() => barChart($('#week-chart'), weeks.map((w, i) => ({ label: w.label, value: w.dist / 1000, highlight: i === weeks.length - 1 })), { height: 96, fmt: (v) => fmtNum(v, v < 10 ? 1 : 0) }));
  const last = acts[0];
  const lc = $('#last-card');
  if (last) {
    S.lastId = last.id;
    lc.hidden = false;
    lc.innerHTML = `<span class="thumb-wrap">${trackThumb(last.preview, { color: `var(--${last.sport})` })}</span>
      <span class="card-text"><span class="card-kicker">${t('home.last')}</span><span class="card-title">${actName(last)}</span>
      <span class="card-meta">${fmtKm(last.stats.distance)} km · ${fmtDuration(last.stats.moving)} · ${fmtDate(last.start, { weekday: 'short', day: 'numeric', month: 'short' })}</span></span>
      <span class="chev">${icon('chevron')}</span>`;
  } else lc.hidden = true;
  loadWeather();
}

function weeklyTotals(acts, n) {
  const out = [];
  const now = new Date();
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7));
  for (let k = n - 1; k >= 0; k--) {
    const a = new Date(monday); a.setDate(a.getDate() - 7 * k);
    const b = new Date(a); b.setDate(b.getDate() + 7);
    const list = acts.filter((x) => x.start >= a.getTime() && x.start < b.getTime());
    out.push({ label: fmtDate(a, { day: 'numeric', month: 'numeric' }).replace(/\/$/, ''), dist: list.reduce((s, x) => s + x.stats.distance, 0), time: list.reduce((s, x) => s + x.stats.moving, 0), count: list.length });
  }
  return out;
}

function actName(a) {
  if (a.name) return a.name;
  const h = new Date(a.start).getHours();
  const part = h < 5 ? 'night' : h < 12 ? 'morning' : h < 14 ? 'noon' : h < 18 ? 'afternoon' : h < 22 ? 'evening' : 'night';
  return t(`name.${a.sport}.${part}`);
}

function gpsQuality(acc) {
  if (acc == null) return 'wait';
  return acc <= 12 ? 'good' : acc <= 30 ? 'fair' : 'poor';
}
function updateGpsPill() {
  const q = S.gpsError ? 'off' : gpsQuality(S.pos?.accuracy);
  for (const pill of [$('#gps-pill'), $('#rec-gps')]) pill.dataset.q = q;
  const txt = S.gpsError ? t(`gps.${S.gpsError}`) : S.pos ? t(`gps.${q}`, { m: Math.round(S.pos.accuracy) }) : t('gps.wait');
  $('#gps-text').textContent = txt;
  $('#rec-gps .gps-label').textContent = S.pos ? `±${Math.round(S.pos.accuracy)} m` : '…';
}

/** GPS en aperçu sur l'accueil (précision avant de partir), seulement si l'accès est déjà permis. */
async function previewGps() {
  if (SIM) { S.pos = { lat: DEFAULT_CENTER[0], lon: DEFAULT_CENTER[1], accuracy: 5, t: Date.now() }; updateGpsPill(); return; }
  try {
    const st = await navigator.permissions?.query({ name: 'geolocation' });
    if (st && st.state === 'granted') startPreview();
    else { S.gpsError = st?.state === 'denied' ? 'denied' : 'tap'; updateGpsPill(); }
  } catch { S.gpsError = 'tap'; updateGpsPill(); }
}
function startPreview() {
  if (S.previewStop) return;
  S.gpsError = null;
  S.previewStop = sensors.watchPosition((f) => {
    S.pos = { lat: f.lat, lon: f.lon, accuracy: f.accuracy, t: f.t, heading: f.heading, speed: f.speed };
    updateGpsPill();
    if (S.screen === 'plan') updatePlanMe();
    if (!S.weather) loadWeather();
  }, (err) => { S.gpsError = err.code === 1 ? 'denied' : 'error'; updateGpsPill(); });
  // économise la batterie : l'aperçu s'arrête après 3 minutes sur l'accueil
  clearTimeout(S.previewTimer);
  S.previewTimer = setTimeout(() => { if (!S.rec && S.screen === 'home') stopPreview(); }, 180000);
}
function stopPreview() { S.previewStop?.(); S.previewStop = null; }

async function loadWeather() {
  if (!S.pos || (S.weather && Date.now() - S.weather.at < 1800000)) { renderWeather(); return; }
  try {
    const w = await net.weather(S.pos.lat, S.pos.lon);
    S.weather = { ...w, at: Date.now() };
  } catch { /* hors ligne */ }
  renderWeather();
}
function renderWeather() {
  const el = $('#weather');
  if (!S.weather) { el.hidden = true; return; }
  const w = S.weather;
  el.hidden = false;
  el.innerHTML = `${fmtInt(w.temp)}°${Math.abs(w.feels - w.temp) >= 3 ? ` <small>(${t('weather.feels', { v: fmtInt(w.feels) })})</small>` : ''} · ${icon('wind')}${fmtInt(w.wind)} km/h ${windArrow(w.windDir)}`;
}
const DIRS = ['N', 'NE', 'E', 'SE', 'S', 'SO', 'O', 'NO'];
const DIRS_EN = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const windArrow = (deg) => (getLanguage() === 'fr' ? DIRS : DIRS_EN)[Math.round(deg / 45) % 8];

// ====================================================================== enregistrement
async function startFlow() {
  unlockAudio();
  sensors.requestMotion().then((ok) => { S.motionOk = ok; });
  store.persist();
  if (!SIM) {
    startPreview();
    if (S.gpsError === 'denied') { openGpsHelp(); return; }
  }
  await countdown();
  beginRecording({ sport: S.sport });
}

function countdown() {
  const n = S.settings.countdown || 0;
  if (!n || SIM) return Promise.resolve();
  const el = $('#countdown');
  el.hidden = false;
  return new Promise((resolve) => {
    let k = n;
    const step = () => {
      if (k === 0) { el.hidden = true; beep(1320, 0.25); vibrate(120); resolve(); return; }
      el.innerHTML = `<span>${k}</span>`;
      beep(880); vibrate(20);
      k--;
      setTimeout(step, 900);
    };
    step();
  });
}

function beginRecording({ sport, route = null, dest = null, restore = null }) {
  stopPreview();
  const tr = restore ? Tracker.restore(restore.tracker) : new Tracker({
    sport, weight: S.settings.weight, bikeWeight: S.settings.bikeWeight, autoPause: S.settings.autoPause[sport],
  });
  if (!restore) tr.start(Date.now());
  S.rec = {
    tracker: tr, sport, route, dest,
    steps: restore?.steps || 0, stepsBase: restore?.steps || 0, stepsSensor: false,
    voice: S.settings.voice, lastSave: 0, hrSum: restore?.hrSum || 0, hrN: restore?.hrN || 0, hrMax: restore?.hrMax || 0,
    nextVoice: restore?.nextVoice || S.settings.voiceEvery[sport],
    nav: route ? new Navigator(route) : null,
    rerouting: false, lastReroute: 0, followUntil: 0,
  };
  S.follow = true;
  app.dataset.sport = sport;
  // capteurs
  if (SIM) startSimFeed(sport, route);
  else S.rec.stopGps = sensors.watchPosition(onFix, (err) => { S.gpsError = err.code === 1 ? 'denied' : 'error'; updateGpsPill(); });
  if (sport !== 'bike') {
    S.rec.stepsCtl = sensors.startSteps((n) => { S.rec.steps = S.rec.stepsBase + n; S.rec.stepsSensor = true; });
  }
  if (S.settings.keepAwake) sensors.keepAwake(true);
  S.rec.timer = setInterval(onTick, 1000);
  buildRecordUI();
  // vélo, ou marche/course avec destination : écran carte avec guidage
  const onMap = sport === 'bike' || !!route;
  S.rec.onMap = onMap;
  app.dataset.onmap = String(onMap);
  show(onMap ? 'ride' : 'record');
  if (onMap) setupRideMap();
  if (!restore) say(t(`voice.start.${sport}`), { urgent: true });
  updateLive();
  saveLiveNow();
}

function fillGapLater(i) {
  const rec = S.rec, tr = rec.tracker;
  const a = tr.points[i - 1], b = tr.points[i];
  if (!a || b[4] - a[4] < 120) return; // petit trou : la ligne droite suffit
  const pa = [a[LAT], a[LON]], pb = [b[LAT], b[LON]];
  net.reroute(pa, pb, { sport: rec.sport }).then((r) => {
    if (S.rec !== rec) return;
    const idx = tr.points.indexOf(b);
    const extra = tr.fillGap(idx, r.coords);
    if (extra > 0) { updateLive(); saveLiveNow(); }
  }).catch(() => { /* hors ligne : on garde la ligne droite */ });
}

/** Revenu à l'écran pendant un enregistrement : on relance le GPS (iOS l'interrompt parfois en arrière-plan). */
function onBackToForeground() {
  const rec = S.rec;
  if (!rec || SIM || rec.tracker.state === 'finished') return;
  rec.stopGps?.();
  rec.stopGps = sensors.watchPosition(onFix, (err) => { S.gpsError = err.code === 1 ? 'denied' : 'error'; updateGpsPill(); });
  onTick();
  const hiddenFor = rec.hiddenAt ? Date.now() - rec.hiddenAt : 0;
  rec.hiddenAt = null;
  if (hiddenFor > 20000 && rec.tracker.state === 'recording') toast(t('rec.backFill', { d: fmtDuration(hiddenFor / 1000) }), 4000);
}

function startSimFeed(sport, route) {
  const c = S.pos ? [S.pos.lat, S.pos.lon] : DEFAULT_CENTER;
  let fixes;
  if (route) {
    const cum = cumulative(route.coords);
    const total = cum[cum.length - 1];
    const stops = [];
    for (let at = 700; at < total - 300; at += 900 + (at % 700)) stops.push({ at, duration: 25 });
    fixes = simulate(route.coords, { speed: sport === 'bike' ? 6.5 : sport === 'run' ? 3 : 1.4, stops, seed: 3 });
  } else if (sport === 'bike') fixes = simulate(gridPath(c[0], c[1], 40, 220, 9), { speed: 7, stops: [{ at: 900, duration: 30 }, { at: 2400, duration: 45 }, { at: 4100, duration: 20 }], seed: 5 });
  else fixes = simulate(repeatPath(loopPath(c[0], c[1], 1400), 3), { speed: sport === 'run' ? 3.1 : 1.45, seed: 2 });
  S.rec.stopGps = sensors.watchSimulated(fixes, onFix, { rate: SIM_RATE });
  // le temps simulé avance plus vite : on recale l'horloge du tracker sur celle des points
  S.rec.simClock = true;
}

function onFix(f) {
  const rec = S.rec;
  if (!rec) return;
  S.pos = { lat: f.lat, lon: f.lon, accuracy: f.accuracy, t: f.t, heading: f.heading, speed: f.speed };
  S.gpsError = null;
  const tr = rec.tracker;
  tr.setHeartRate(S.hr);
  if (rec.simClock) tr.tick(f.t);
  const before = tr.points.length;
  const events = tr.addFix(f);
  // Retour après un passage en arrière-plan : on reconstitue le chemin parcouru pendant le trou.
  const lp = tr.points[tr.points.length - 1];
  if (tr.points.length > before && lp && lp[6] & 2 /* F_GAP */ && !SIM) fillGapLater(tr.points.length - 1);
  for (const ev of events) if (ev.type === 'split') onSplit(ev.split);
  if (S.hr) { rec.hrSum += S.hr; rec.hrN++; rec.hrMax = Math.max(rec.hrMax, S.hr); }
  if (rec.nav) onNavFix(f);
  else if (rec.sport === 'bike') followCamera();
  if (S.recMap && !$('#rec-map').hidden) M.drawLive(S.recMap, tr.points.map((p) => [p[LAT], p[LON]]));
  if (rec.simClock) updateLive();
}

function onTick() {
  const rec = S.rec;
  if (!rec) return;
  if (!rec.simClock) rec.tracker.tick(Date.now());
  updateLive();
  if (Date.now() - rec.lastSave > 15000) saveLiveNow();
  // pas : capteur muet après 12 s → estimation par la foulée
  if (rec.sport !== 'bike' && !rec.stepsSensor && rec.tracker.elapsed > 12) rec.stepsEstimated = true;
}

function liveSteps() {
  const rec = S.rec;
  if (rec.sport === 'bike') return null;
  if (rec.stepsSensor) return rec.steps;
  return estimateSteps(rec.tracker.distance, rec.sport, S.settings.height, rec.tracker.avgMovingSpeed, rec.tracker.movingTime);
}

function onSplit(split) {
  const rec = S.rec;
  const tr = rec.tracker;
  const el = $('#lastsplit');
  if (rec.sport !== 'bike') {
    el.hidden = false;
    el.innerHTML = `<span>${t('rec.lastKm', { n: split.index })}</span><b>${fmtDuration(split.moving)} /km</b>`;
    el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash');
  }
  vibrate([60, 80, 60]);
  if (tr.distance >= rec.nextVoice) {
    rec.nextVoice += S.settings.voiceEvery[rec.sport];
    const km = fmtNum(tr.distance / 1000, tr.distance % 1000 < 50 ? 0 : 1);
    if (rec.sport === 'bike') say(t('voice.splitBike', { km, avg: fmtSpeed(tr.avgMovingSpeed), time: spokenDuration(tr.clock) }));
    else say(t('voice.split', { km, time: spokenDuration(tr.clock), pace: spokenDuration(split.moving) }));
  }
}
function spokenDuration(sec) {
  sec = Math.round(sec);
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return [h && t('voice.h', { count: h }), m && t('voice.min', { count: m }), (!h && s) && t('voice.s', { count: s })].filter(Boolean).join(' ');
}

// ---------------------------------------------------------------------- interface en direct
function buildRecordUI() {
  const rec = S.rec;
  if (!rec) return;
  const sport = rec.sport;
  $('#rec-sport').innerHTML = `${icon(sport)}${t(`sport.${sport}`)}`;
  $('#voice-btn').classList.toggle('off', !rec.voice);
  $('#ride-voice').classList.toggle('on', rec.voice);
  $('#voice-btn').dataset.icon = rec.voice ? 'volume' : 'mute';
  $('#ride-voice').dataset.icon = rec.voice ? 'volume' : 'mute';
  hydrateIcons(app);
  if (sport !== 'bike') {
    const walk = sport === 'walk';
    const tiles = [
      { id: 'dist', label: t('m.distance'), ico: 'route', unit: 'km', wide: true, accent: true, help: 'distance' },
      { id: 'pace', label: walk ? t('m.speed') : t('m.pace'), ico: 'speed', unit: walk ? 'km/h' : '/km', help: walk ? 'speed' : 'pace' },
      { id: 'avg', label: walk ? t('m.avgSpeed') : t('m.avgPace'), ico: 'clock', unit: walk ? 'km/h' : '/km', help: walk ? 'movingAvg' : 'pace' },
      { id: 'kcal', label: t('m.energy'), ico: 'flame', unit: 'kcal', help: 'energy' },
      { id: 'steps', label: t('m.steps'), ico: 'steps', unit: '', help: 'cadence' },
      { id: 'gain', label: t('m.gain'), ico: 'mountain', unit: 'm', help: 'gain' },
    ];
    if (S.hr != null) tiles.push({ id: 'hr', label: t('m.hr'), ico: 'heart', unit: 'bpm', wide: true, help: 'hr' });
    $('#metrics').innerHTML = tiles.map((x) => `<button class="metric ${x.wide ? 'wide' : ''} ${x.accent ? 'accent' : ''}" data-help="${x.help}">
      <span class="metric-l">${icon(x.ico)}${x.label}</span><span class="metric-v" id="mv-${x.id}">–<small>${x.unit}</small></span>
      <span class="metric-s" id="ms-${x.id}"></span><span class="q">${icon('help')}</span></button>`).join('');
  }
  renderControls();
}

function renderControls() {
  const rec = S.rec;
  if (!rec) return;
  const paused = rec.tracker.state === 'paused';
  const html = paused
    ? `<button class="round small stop" data-action="finish">${icon('stop')}<span class="round-label">${t('rec.finish')}</span></button>
       <button class="round resume" data-action="resume">${icon('play')}<span class="round-label">${t('rec.resume')}</span></button>`
    : `<button class="round" data-action="pause">${icon('pause')}<span class="round-label">${t('rec.pause')}</span></button>`;
  $('#rec-controls').innerHTML = html;
  $('#ride-controls').innerHTML = paused ? html : `${html}<button class="round small stop" data-action="finish">${icon('stop')}</button>`;
  const st = $('#rec-state');
  st.className = 'rec-state' + (paused ? ' paused' : '');
}

function updateLive() {
  const rec = S.rec;
  if (!rec) return;
  const tr = rec.tracker;
  const sport = rec.sport;
  updateGpsPill();
  const paused = tr.state === 'paused';
  const st = $('#rec-state');
  if (paused) st.textContent = t('rec.paused');
  else if (!tr.points.length) st.textContent = t('rec.waitingGps');
  else if (!tr.moving) { st.textContent = tr.autoPause ? t('rec.autoPaused') : t('rec.stopped'); st.classList.add('stopped'); }
  else { st.textContent = ''; st.classList.remove('stopped'); }
  const set = (id, v, unit) => { const el = $(`#mv-${id}`); if (el) el.innerHTML = `${v}<small>${unit}</small>`; };
  const sub = (id, v) => { const el = $(`#ms-${id}`); if (el) el.textContent = v; };
  if (!rec.onMap) {
    $('#rec-clock').textContent = fmtDuration(tr.clock);
    $('#rec-clock-sub').textContent = tr.autoPause ? t('rec.clockMoving', { total: fmtDuration(tr.elapsed) }) : t('rec.clockActive', { moving: fmtDuration(tr.movingTime) });
    set('dist', fmtKm(tr.distance), 'km');
    const walk = sport === 'walk';
    if (walk) { set('pace', fmtSpeed(tr.speed), 'km/h'); sub('pace', `${fmtPace(tr.speed)} /km`); set('avg', fmtSpeed(tr.avgMovingSpeed), 'km/h'); sub('avg', `${fmtPace(tr.avgMovingSpeed)} /km`); }
    else { set('pace', fmtPace(tr.speed), '/km'); sub('pace', `${fmtSpeed(tr.speed)} km/h`); set('avg', fmtPace(tr.avgMovingSpeed), '/km'); sub('avg', `${fmtSpeed(tr.avgMovingSpeed)} km/h`); }
    set('kcal', fmtInt(tr.kcal), 'kcal');
    sub('kcal', tr.movingTime > 60 ? t('rec.kcalRate', { v: fmtInt((tr.kcal / tr.activeTime) * 3600) }) : '');
    const steps = liveSteps();
    set('steps', fmtInt(steps), '');
    const cad = rec.stepsCtl?.detector.cadence(performance.now());
    sub('steps', rec.stepsSensor ? (cad ? t('rec.cadence', { v: fmtInt(cad) }) : '') : t('rec.estimated'));
    set('gain', fmtInt(tr.gain), 'm');
    sub('gain', tr.loss ? `−${fmtInt(tr.loss)} m` : '');
    if (S.hr != null) {
      const max = S.settings.hrMax || hrMaxFromAge(S.settings.age);
      const z = hrZone(S.hr, max);
      set('hr', fmtInt(S.hr), 'bpm');
      sub('hr', t('rec.zone', { z, name: t(`zones.z${z}`) }));
    }
    $('#pocket-clock').textContent = fmtDuration(tr.clock);
    $('#pocket-dist').textContent = `${fmtKm(tr.distance)} km`;
  } else {
    // course avec destination : allure (min/km) ; marche et vélo : km/h
    const pace = sport === 'run';
    const v = (x, d) => (pace ? fmtPace(x) : fmtSpeed(x, d));
    $('#ride-speed').textContent = v(tr.speed, 0);
    $('#ride-speed-unit').textContent = pace ? '/km' : 'km/h';
    $('#ride-avg-moving').textContent = v(tr.avgMovingSpeed);
    $('#ride-avg-eff').textContent = v(tr.avgEffectiveSpeed);
    $('#ride-dist').textContent = fmtKm(tr.distance, 1);
    $('#ride-time').textContent = fmtDuration(tr.clock);
    $('#ride-stops').textContent = `${tr.stopCount}${tr.stoppedTime >= 30 && tr.distance > 0 ? ` · ${fmtDuration(tr.stoppedTime)}` : ''}`;
    $('#ride-gain').textContent = `${fmtInt(tr.gain)} m`;
    const panel = $('#ride-panel');
    if (panel) app.style.setProperty('--panel-h', `${panel.offsetHeight}px`);
  }
  const hrPill = $('#rec-hr');
  hrPill.hidden = S.hr == null;
  if (S.hr != null) hrPill.querySelector('b').textContent = S.hr;
}

function pauseRec() {
  const rec = S.rec;
  rec.tracker.pause(rec.simClock ? rec.tracker.lastTick : Date.now());
  vibrate([40, 60, 40]);
  say(t('voice.paused'));
  renderControls(); updateLive(); saveLiveNow();
}
function resumeRec() {
  const rec = S.rec;
  rec.tracker.resume(rec.simClock ? rec.tracker.lastTick : Date.now());
  vibrate(60);
  say(t('voice.resumed'));
  renderControls(); updateLive();
}
function toggleVoice() {
  if (!S.rec) return;
  S.rec.voice = !S.rec.voice;
  configureFeedback({ voice: S.rec.voice });
  toast(S.rec.voice ? t('rec.voiceOn') : t('rec.voiceOff'));
  buildRecordUI(); updateLive();
}
function openPocket() {
  $('#pocket').hidden = false;
  updateLive();
  toast(t('rec.pocketHint'));
}
async function toggleRecMap() {
  const box = $('#rec-map');
  box.hidden = !box.hidden;
  if (!box.hidden) {
    if (!S.recMap) {
      const c = S.pos ? [S.pos.lon, S.pos.lat] : [DEFAULT_CENTER[1], DEFAULT_CENTER[0]];
      S.recMap = await M.createMap(box, { theme: mapTheme(), center: c, zoom: 15 });
    }
    S.recMap.resize();
    const pts = S.rec.tracker.points.map((p) => [p[LAT], p[LON]]);
    M.drawLive(S.recMap, pts);
    if (pts.length > 1) M.fitTo(S.recMap, pts, 30);
  }
}

// ---------------------------------------------------------------------- reprise après fermeture
function saveLiveNow() {
  const rec = S.rec;
  if (!rec) return;
  rec.lastSave = Date.now();
  store.saveLive({
    tracker: rec.tracker.snapshot(), sport: rec.sport, route: rec.route, dest: rec.dest, steps: liveSteps() || 0,
    hrSum: rec.hrSum, hrN: rec.hrN, hrMax: rec.hrMax, nextVoice: rec.nextVoice, saved: Date.now(),
  });
}
function showResume(live) {
  const c = $('#resume-card');
  c.hidden = false;
  const tr = live.tracker;
  $('#resume-title').textContent = t('home.resumeTitle', { sport: t(`sport.${live.sport}`) });
  $('#resume-meta').textContent = `${fmtKm(tr.distance)} km · ${fmtDuration(tr.movingTime)} · ${fmtTime(tr.startTime)}`;
  S.pendingLive = live;
}
async function resumeLive() {
  const live = S.pendingLive || (await store.loadLive());
  if (!live) return;
  $('#resume-card').hidden = true;
  unlockAudio();
  sensors.requestMotion();
  beginRecording({ sport: live.sport, route: live.route, dest: live.dest, restore: live });
  toast(t('rec.resumed'));
}

// ---------------------------------------------------------------------- fin
function confirmFinish() {
  const tr = S.rec.tracker;
  openSheet(`
    <div class="sheet-head"><h2>${t('finish.title')}</h2></div>
    <p class="muted">${t('finish.text', { dist: fmtKm(tr.distance), time: fmtDuration(tr.clock) })}</p>
    <div class="sheet-actions">
      <button class="btn btn-primary btn-wide" id="fin-save">${icon('check')}${t('finish.save')}</button>
      <button class="btn btn-ghost btn-wide" data-action="close-sheet">${t('finish.continue')}</button>
      <button class="btn btn-danger btn-wide" id="fin-discard">${icon('trash')}${t('finish.discard')}</button>
    </div>`);
  $('#fin-save').onclick = () => { closeSheet(); finishRecording(true); };
  $('#fin-discard').onclick = () => {
    if ($('#fin-discard').dataset.sure) { closeSheet(); finishRecording(false); }
    else { $('#fin-discard').dataset.sure = '1'; $('#fin-discard').lastChild.textContent = t('finish.discardSure'); }
  };
}

async function finishRecording(keep) {
  const rec = S.rec;
  if (!rec) return;
  const tr = rec.tracker;
  tr.stop(rec.simClock ? tr.lastTick : Date.now());
  clearInterval(rec.timer);
  rec.stopGps?.();
  rec.stepsCtl?.stop();
  sensors.keepAwake(false);
  const steps = liveSteps();
  S.rec = null;
  await store.clearLive();
  $('#pocket').hidden = true;
  configureFeedback({ voice: S.settings.voice });
  if (!keep || tr.points.length < 2 || tr.distance < 20) {
    if (keep) toast(t('finish.tooShort'));
    goHome();
    return;
  }
  say(t('voice.finished', { km: fmtNum(tr.distance / 1000, 2), time: spokenDuration(tr.clock) }), { urgent: true });
  const act = buildActivity({ sport: rec.sport, tracker: tr, steps, stepsEstimated: !rec.stepsSensor, hrAvg: rec.hrN ? Math.round(rec.hrSum / rec.hrN) : null, hrMax: rec.hrMax || null, route: rec.route, dest: rec.dest });
  await saveWithRecords(act);
  openActivity(act.id, { fresh: true });
}

function buildActivity({ sport, tracker, steps, stepsEstimated, hrAvg, hrMax, route, dest, demo = false }) {
  const points = tracker.points;
  const coords = points.map((p) => [p[LAT], p[LON]]);
  const keep = simplifyIdx(coords, 12);
  const step = Math.max(1, Math.ceil(keep.length / 80));
  const preview = keep.filter((_, i) => i % step === 0 || i === keep.length - 1).map((i) => [+coords[i][0].toFixed(5), +coords[i][1].toFixed(5)]);
  return {
    id: `a${tracker.startTime}`,
    sport, start: tracker.startTime, end: tracker.endTime,
    stats: tracker.summary(),
    points, steps, stepsEstimated, hrAvg, hrMax,
    preview,
    route: route ? { distance: route.distance, coords: route.coords.filter((_, i) => i % 3 === 0) } : null,
    dest: dest || null,
    demo,
  };
}

/** Enregistre l'activité et met à jour les records personnels. */
async function saveWithRecords(act) {
  const an = analyze(act);
  const recs = store.load('records', {});
  const sr = (recs[act.sport] ||= {});
  act.prs = [];
  if (!act.demo) {
    for (const [d, time] of Object.entries(an.efforts)) {
      if (!sr[d] || time < sr[d].time) { if (sr[d]) act.prs.push(+d); sr[d] = { time, id: act.id, date: act.start }; }
    }
    if (!sr.longest || act.stats.distance > sr.longest.distance) { if (sr.longest) act.prs.push('longest'); sr.longest = { distance: act.stats.distance, id: act.id, date: act.start }; }
    store.save('records', recs);
  }
  await store.saveActivity(act);
}

function goHome() {
  closeSheet();
  show('home');
  S.fromHistory = false;
  renderHome();
}

// ====================================================================== vélo : planification
async function openPlan() {
  unlockAudio();
  if (!SIM) startPreview();
  show('plan');
  $('#search-results').hidden = true;
  renderPlanSheet();
  if (!S.planMap) {
    const c = S.pos ? [S.pos.lon, S.pos.lat] : [DEFAULT_CENTER[1], DEFAULT_CENTER[0]];
    S.planMap = await M.createMap($('#plan-map'), { theme: mapTheme(), center: c, zoom: 13.5 });
    // lieux d'intérêt : un toucher en fait la destination (écouteur posé avant celui de la carte)
    M.addPois(S.planMap, (poi) => { $('#plan-search').value = poi.name; setDest(poi); });
    S.planMap.on('click', (e) => {
      if (e.poiHandled) return;
      const ll = e.lngLat;
      // toucher un itinéraire proposé le sélectionne, sinon on fixe la destination
      const hit = S.routes.length ? S.planMap.queryRenderedFeatures(e.point, { layers: ['routes', 'routes-casing'].filter((l) => S.planMap.getLayer(l)) }) : [];
      if (hit.length) { selectRoute(hit[0].properties.i); return; }
      setDest({ lat: ll.lat, lon: ll.lng, name: t('plan.pinned') });
    });
  }
  S.planMap.resize();
  updatePlanMe();
}
let planMe = null;
function updatePlanMe() {
  if (!S.planMap || !S.pos) return;
  planMe ||= M.userMarker(S.planMap);
  planMe.set(S.pos.lat, S.pos.lon, null, S.pos.accuracy / M.metersPerPixel(S.planMap, S.pos.lat) * 2);
  if (!S.planCentered) { S.planCentered = true; S.planMap.jumpTo({ center: [S.pos.lon, S.pos.lat], zoom: 14 }); }
}
function renderSearch(res, failed = false) {
  const ul = $('#search-results');
  ul.hidden = false;
  if (failed) { ul.innerHTML = `<li class="muted" style="padding:10px">${t('plan.offline')}</li>`; return; }
  if (!res.length) { ul.innerHTML = `<li class="muted" style="padding:10px">${t('plan.noResult')}</li>`; return; }
  ul.innerHTML = res.map((r, i) => {
    const d = S.pos ? ` · ${fmtDist(haversine(S.pos.lat, S.pos.lon, r.lat, r.lon))}` : '';
    return `<li><button data-i="${i}"><b>${escapeHtml(r.name)}</b><small>${escapeHtml(r.detail)}${d}</small></button></li>`;
  }).join('');
  ul.onclick = (e) => {
    const b = e.target.closest('button[data-i]');
    if (!b) return;
    const r = res[+b.dataset.i];
    ul.hidden = true;
    $('#plan-search').value = r.name;
    $('#plan-search').blur();
    setDest(r);
  };
}
const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function clearDest() {
  S.dest = null; S.routes = [];
  if (S.planMap) { M.clearRoutes(S.planMap); M.setDestination(S.planMap, null); }
  $('#plan-search').value = '';
  $('#search-results').hidden = true;
  $('#search-clear').hidden = true;
  renderPlanSheet();
}

/** Lieu partagé (lien ou texte de Google Maps / Plans) : coordonnées directes, sinon recherche de l'adresse. */
async function useShared(text) {
  const sh = net.parseShared(text);
  if (!sh) { renderPlanSheet(t('plan.shareNoPlace')); return; }
  $('#plan-search').value = sh.name || sh.query || '';
  $('#plan-search').blur();
  if (sh.lat != null) { setDest({ name: sh.name || t('plan.pinned'), detail: '', lat: sh.lat, lon: sh.lon }); return; }
  try {
    const c = S.planMap?.getCenter();
    const near = S.pos ? [S.pos.lat, S.pos.lon] : c ? [c.lat, c.lng] : DEFAULT_CENTER;
    let res = await net.geocode(sh.query, { near, lang: getLanguage() });
    if (!res.length && sh.name && sh.name !== sh.query) res = await net.geocode(sh.name, { near, lang: getLanguage() });
    if (!res.length) { renderPlanSheet(t('plan.noResult')); return; }
    setDest({ ...res[0], name: sh.name || res[0].name, detail: res[0].detail });
  } catch { renderPlanSheet(t('plan.offline')); }
}

async function setDest(d) {
  $('#search-clear').hidden = false;
  S.dest = d;
  if (d.name && d.name !== t('plan.pinned')) store.addRecentDest({ name: d.name, detail: d.detail || '', lat: d.lat, lon: d.lon });
  S.routes = []; S.routeSel = 0; S.profiles = {};
  M.setDestination(S.planMap, [d.lat, d.lon]);
  if (!S.pos) {
    try { const p = await sensors.currentPosition(); S.pos = p; } catch { renderPlanSheet(t('plan.needGps')); return; }
  }
  renderPlanSheet(null, true);
  try {
    const routes = await net.routesFor(S.sport, [S.pos.lat, S.pos.lon], [d.lat, d.lon]);
    S.routes = routes;
    S.sheetState = 'peek';
    M.drawRoutes(S.planMap, routes, 0);
    M.fitTo(S.planMap, routes.flatMap((r) => r.coords), { top: 80, bottom: Math.round(innerHeight * 0.32), left: 30, right: 30 }, true);
    renderPlanSheet();
    // profils d'altitude (en parallèle, facultatifs)
    routes.forEach((r, i) => net.routeProfile(r.coords, 80).then((p) => { S.profiles[i] = p; renderPlanSheet(); }).catch(() => {}));
    if (S.weather == null) loadWeather().then(() => renderPlanSheet());
  } catch (e) {
    renderPlanSheet(t(e.message === 'no-route' ? (S.sport === 'bike' ? 'plan.noRoute' : 'plan.noRouteFoot') : 'plan.offline'));
  }
}

function selectRoute(i) {
  S.routeSel = i;
  M.drawRoutes(S.planMap, S.routes, i);
  renderPlanSheet();
  vibrate(8);
}

// ---------------------------------------------------------------- panneau glissant
// Deux positions : « peek » (Démarrer + itinéraire choisi visibles, la carte dégagée) et « open » (tout).
function sheetPeekHeight() {
  const sheet = $('#plan-sheet');
  const card = sheet.querySelector('.route-card[aria-checked="true"]') || sheet.querySelector('.route-card');
  if (!card) return sheet.offsetHeight;
  // carte et panneau bougent ensemble : la différence ne dépend pas du décalage en cours
  return Math.min(sheet.offsetHeight, card.getBoundingClientRect().bottom - sheet.getBoundingClientRect().top + 14);
}
function setSheetState(state) {
  const sheet = $('#plan-sheet');
  if (!S.routes.length) state = 'open';
  S.sheetState = state;
  const off = state === 'peek' ? Math.max(0, sheet.offsetHeight - sheetPeekHeight()) : 0;
  sheet.style.setProperty('--sheet-off', `${off}px`);
  sheet.classList.toggle('collapsed', off > 0);
  if (state === 'open') $('#plan-body').scrollTop = 0;
  const more = $('#plan-more');
  if (more) more.textContent = state === 'open' ? t('plan.less') : t('plan.more', { n: S.routes.length });
}
// Glisser le panneau : au doigt (événements tactiles, plus fiables sur iPhone) et à la souris.
// Replié : on le glisse de n'importe où. Ouvert : par la poignée, le titre, ou en tirant vers le bas
// la liste quand elle est déjà tout en haut (comme les panneaux d'Apple Plans).
function setupSheetDrag() {
  const sheet = $('#plan-sheet'), body = $('#plan-body');
  let d = null; // geste en cours
  const cur = () => parseFloat(sheet.style.getPropertyValue('--sheet-off')) || 0;
  const begin = (y, target) => {
    if (!S.routes.length || target.closest('input, a')) return;
    d = { y0: y, off0: cur(), t0: performance.now(), last: y, dragging: false,
      fromHandle: !!target.closest('#plan-grip, .sheet-head') && !target.closest('#plan-clear'),
      onButton: !!target.closest('button') };
  };
  const moveTo = (y, ev) => {
    if (!d) return;
    const dy = y - d.y0;
    if (!d.dragging) {
      if (Math.abs(dy) < 6) return;
      const collapsed = sheet.classList.contains('collapsed');
      // ouvert, sur la liste : on fait défiler, sauf si on tire vers le bas depuis le haut de la liste
      if (!collapsed && !d.fromHandle && !(dy > 0 && body.scrollTop <= 0)) { d = null; return; }
      d.dragging = true; d.y0 = y; d.off0 = cur();
      sheet.classList.add('dragging');
    }
    ev?.cancelable && ev.preventDefault();
    const max = Math.max(0, sheet.offsetHeight - 70);
    sheet.style.setProperty('--sheet-off', `${Math.max(0, Math.min(max, d.off0 + (y - d.y0)))}px`);
    d.last = y;
  };
  const finish = (target) => {
    if (!d) return;
    const g = d; d = null;
    sheet.classList.remove('dragging');
    if (g.dragging) { sheet.dataset.justDragged = '1'; setTimeout(() => delete sheet.dataset.justDragged, 350); }
    if (!g.dragging) {
      // simple toucher de la poignée : ouvre ou replie
      if (target?.closest?.('#plan-grip')) setSheetState(S.sheetState === 'open' ? 'peek' : 'open');
      return;
    }
    const dy = g.last - g.y0, v = dy / Math.max(1, performance.now() - g.t0);
    const peekOff = Math.max(0, sheet.offsetHeight - sheetPeekHeight());
    const now = cur();
    // vers le haut → ouvert ; vers le bas → replié ; lent : la position la plus proche
    const state = v < -0.25 ? 'open' : v > 0.25 ? 'peek' : now < peekOff / 2 ? 'open' : 'peek';
    setSheetState(state);
  };
  sheet.addEventListener('touchstart', (e) => begin(e.touches[0].clientY, e.target), { passive: true });
  sheet.addEventListener('touchmove', (e) => moveTo(e.touches[0].clientY, e), { passive: false });
  sheet.addEventListener('touchend', (e) => finish(e.target));
  sheet.addEventListener('touchcancel', () => finish(null));
  // souris (ordinateur)
  sheet.addEventListener('mousedown', (e) => {
    begin(e.clientY, e.target);
    const mm = (ev) => moveTo(ev.clientY, ev);
    const mu = (ev) => { removeEventListener('mousemove', mm); removeEventListener('mouseup', mu); finish(ev.target); };
    addEventListener('mousemove', mm); addEventListener('mouseup', mu);
  });
  // un glissement ne doit pas déclencher le bouton sous le doigt
  sheet.addEventListener('click', (e) => { if (sheet.dataset.justDragged) { e.stopPropagation(); e.preventDefault(); } }, true);
  $('#plan-grip').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSheetState(S.sheetState === 'open' ? 'peek' : 'open'); } });
}

function renderPlanSheet(error = null, loading = false) {
  const body = $('#plan-body');
  if (error || loading || !S.dest || !S.routes.length) { const sh = $('#plan-sheet'); sh.style.setProperty('--sheet-off', '0px'); sh.classList.remove('collapsed'); }
  if (error) { body.innerHTML = `<p class="plan-hint">${error}</p>`; return; }
  if (!S.dest) {
    const bike = S.sport === 'bike';
    const recent = store.loadRecentDest();
    body.innerHTML = `<p class="plan-hint">${t(bike ? 'plan.hint' : 'plan.hintFoot')}</p>
      ${recent.length ? `<h3 class="plan-sub">${t('plan.recent')}</h3><div class="recent-list">${recent.map((r, i) => `<button class="recent-item" data-i="${i}">${icon('pin')}<span><b>${escapeHtml(r.name)}</b>${r.detail ? `<small>${escapeHtml(r.detail)}</small>` : ''}</span></button>`).join('')}</div>` : ''}
      ${navigator.clipboard?.readText ? `<button class="btn btn-ghost btn-wide" id="plan-paste">${icon('pin')}${t('plan.paste')}</button>` : ''}
      <button class="btn btn-ghost btn-wide" data-action="start">${icon('play')}${t(bike ? 'home.freeRide' : 'plan.freeFoot')}</button>`;
    const pb = $('#plan-paste');
    if (pb) pb.onclick = async () => {
      try { const txt = await navigator.clipboard.readText(); if (txt.trim()) useShared(txt); else renderPlanSheet(t('plan.pasteEmpty')); }
      catch { renderPlanSheet(t('plan.pasteEmpty')); }
    };
    body.querySelectorAll('.recent-item').forEach((b) => { b.onclick = () => { const r = recent[+b.dataset.i]; $('#plan-search').value = r.name; setDest(r); }; });
    hydrateIcons(body);
    return;
  }
  if (loading || !S.routes.length) { body.innerHTML = `<p class="plan-hint">${t('plan.computing', { name: escapeHtml(S.dest.name) })}</p>`; return; }
  const w = S.sport === 'bike' ? S.weather : null;
  const cards = S.routes.map((r, i) => {
    const p = S.profiles[i];
    const head = w && w.wind >= 8 ? net.headwindShare(r.coords, w.windDir) : null;
    const tag = i === 0 ? t(r.source === 'brouter' ? 'plan.recommended' : 'plan.fastest') : p && S.routes.every((_, k) => !S.profiles[k] || S.profiles[k].gain >= p.gain) ? t('plan.flattest') : t('plan.alt', { n: i });
    return `<button class="route-card" role="radio" aria-checked="${i === S.routeSel}" data-i="${i}">
      <b>${fmtDuration(r.duration, { long: true })}</b>
      <span class="rc-sub"><span>${fmtDist(r.distance)}</span>${p ? `<span>↗ ${fmtInt(p.gain)} m</span>` : ''}${head != null ? `<span>${icon('wind')} ${Math.round(head * 100)} %</span>` : ''}${r.pushing > 50 ? `<span>${icon('walk')} ${fmtDist(r.pushing)}</span>` : ''}</span>
      ${r.source === 'brouter' && S.sport === 'bike' ? `<span class="rc-share">${t('plan.bikeShare', { v: Math.round(r.bikeShare * 100) })}</span>` : ''}
      <span class="rc-tag">${tag}</span></button>`;
  }).join('');
  const p = S.profiles[S.routeSel];
  // Le bouton Démarrer vient tout de suite, puis l'itinéraire choisi ; on glisse vers le haut pour voir les autres.
  body.innerHTML = `
    <div class="sheet-head"><h2 style="font-size:18px">${escapeHtml(S.dest.name)}</h2><button class="icon-btn" id="plan-clear">${icon('close')}</button></div>
    ${(() => { const l = net.mapsLinks(S.dest); return `<div class="maps-links"><a href="${l.google}" target="_blank" rel="noopener">${icon('external')}Google Maps</a><a href="${l.apple}" target="_blank" rel="noopener">${icon('external')}${t('plan.appleMaps')}</a></div>`; })()}
    <button class="btn btn-go" id="plan-go">${icon('navarrow')}${t('plan.go')}</button>
    <div class="routes" role="radiogroup">${cards}</div>
    ${S.routes.length > 1 ? `<button class="plan-more" id="plan-more">${t('plan.more', { n: S.routes.length })}</button>` : ''}
    ${w && w.wind >= 8 ? `<p class="wind-note">${icon('wind')}${t('plan.windNote', { v: fmtInt(w.wind), dir: windArrow(w.windDir) })}</p>` : ''}
    <div class="profile" id="plan-profile"></div>`;
  const more = $('#plan-more');
  if (more) more.onclick = () => setSheetState(S.sheetState === 'open' ? 'peek' : 'open');
  body.querySelectorAll('.route-card').forEach((b) => { b.onclick = () => selectRoute(+b.dataset.i); });
  $('#plan-clear').onclick = clearDest;
  $('#plan-go').onclick = startNavigation;
  requestAnimationFrame(() => setSheetState(S.sheetState || 'peek'));
  if (p) requestAnimationFrame(() => lineChart($('#plan-profile'), { x: p.d, y: p.alt, color: '#13a87e', height: 96, fmtX: (v) => `${fmtNum(v / 1000, v < 10000 ? 1 : 0)} km`, fmtY: (v) => `${fmtInt(v)} m`, minSpan: 20, label: t('m.alt') }));
}

async function startNavigation() {
  const route = S.routes[S.routeSel];
  if (!route) return;
  unlockAudio();
  await countdown();
  beginRecording({ sport: S.sport, route, dest: S.dest });
}

// ====================================================================== vélo : carte en route
async function setupRideMap() {
  const rec = S.rec;
  if (!S.rideMap) {
    const c = S.pos ? [S.pos.lon, S.pos.lat] : [DEFAULT_CENTER[1], DEFAULT_CENTER[0]];
    S.rideMap = await M.createMap($('#ride-map'), { theme: mapTheme(), center: c, zoom: 16 });
    const stopFollow = () => { if (S.rec && S.follow) { S.follow = false; $('#ride-recenter').hidden = false; } };
    S.rideMap.on('dragstart', stopFollow);
    S.rideMap.on('zoomstart', (e) => { if (e.originalEvent) stopFollow(); });
    S.rideMap.on('rotatestart', (e) => { if (e.originalEvent) stopFollow(); });
  }
  S.rideMe ||= M.userMarker(S.rideMap);
  S.rideMap.resize();
  $('#nav-banner').hidden = !rec?.nav;
  $('#nav-then').hidden = true;
  $('#ride-eta').hidden = !rec?.nav;
  if (rec?.nav) {
    M.drawNavRoute(S.rideMap, rec.route.coords, 0);
    M.setDestination(S.rideMap, rec.dest ? [rec.dest.lat, rec.dest.lon] : rec.route.coords.at(-1));
    const first = rec.route.steps[0];
    renderBanner({ step: rec.route.steps[1] || first, toNext: rec.nav.stepAlong[1] || 0, after: rec.route.steps[2], remaining: rec.nav.total, offRoute: false });
  } else {
    M.drawNavRoute(S.rideMap, [], 0);
  }
  followCamera(true);
}

function followCamera(force = false) {
  const map = S.rideMap;
  if (!map || !S.pos || !S.rec) return;
  const tr = S.rec.tracker;
  const heading = tr.heading ?? S.pos.heading;
  S.rideMe?.set(S.pos.lat, S.pos.lon, tr.speed > 1.5 ? heading : null, S.pos.accuracy / M.metersPerPixel(map, S.pos.lat) * 2);
  if (!S.rec.nav) M.drawLive(map, tr.points.map((p) => [p[LAT], p[LON]]));
  if (!S.follow && !force) return;
  const speed = tr.speed || 0;
  const zoom = speed > 9 ? 16 : speed > 6 ? 16.5 : 17;
  const pitch = S.settings.navPitch ? 50 : 0;
  // la position est placée dans le tiers bas de la carte, au-dessus du panneau
  const panelH = $('#ride-panel').offsetHeight || 220;
  map.easeTo({
    center: [S.pos.lon, S.pos.lat], zoom, pitch: speed > 1.5 || S.rec.nav ? pitch : 0,
    bearing: speed > 1.5 && heading != null ? heading : map.getBearing(),
    padding: { top: 120, bottom: panelH + 40, left: 0, right: 0 },
    duration: force ? 600 : 950, easing: (x) => x,
  });
}

function rideOverview() {
  if (!S.rideMap || !S.rec) return;
  S.follow = false;
  $('#ride-recenter').hidden = false;
  const pts = S.rec.nav ? S.rec.route.coords : S.rec.tracker.points.map((p) => [p[LAT], p[LON]]);
  if (S.pos) pts.push([S.pos.lat, S.pos.lon]);
  S.rideMap.easeTo({ pitch: 0, bearing: 0, duration: 300 });
  setTimeout(() => M.fitTo(S.rideMap, pts, { top: 110, bottom: ($('#ride-panel').offsetHeight || 220) + 30, left: 40, right: 40 }, true), 320);
}

function onNavFix(f) {
  const rec = S.rec;
  const u = rec.nav.update(f.lat, f.lon);
  if (!u) return;
  M.drawNavRoute(S.rideMap, rec.route.coords, rec.nav.hint);
  renderBanner(u);
  followCamera();
  const tr = rec.tracker;
  // annonces vocales des manœuvres
  if (!u.arrived && !u.offRoute) {
    const which = rec.nav.shouldAnnounce(u.stepIndex, u.toNext, tr.speed || 5);
    if (which && rec.voice && S.settings.navVoice) {
      const ins = instruction(u.step);
      const txt = t(ins.key, ins.params);
      say(which === 'near' ? txt : t('nav.inDist', { dist: spokenDist(u.toNext), instr: lowerFirst(txt) }), { urgent: which === 'near' });
      if (which === 'near') vibrate([80, 60, 80]);
    }
  }
  if (u.arrived && !rec.arrivedSaid) {
    rec.arrivedSaid = true;
    say(t('nav.arrived'), { urgent: true });
    vibrate([100, 80, 100, 80, 200]);
    toast(t('nav.arrived'), 4000);
  }
  // recalcul si on s'écarte
  if (u.offRoute && !u.arrived && !rec.rerouting && Date.now() - rec.lastReroute > 20000 && navigator.onLine !== false) {
    rec.rerouting = true;
    rec.lastReroute = Date.now();
    toast(t('nav.rerouting'));
    say(t('nav.rerouting'));
    const dest = rec.dest ? [rec.dest.lat, rec.dest.lon] : rec.route.coords.at(-1);
    net.reroute([f.lat, f.lon], dest, { heading: tr.heading, sport: rec.sport }).then((r) => {
      if (!S.rec) return;
      rec.route = r;
      rec.nav.setRoute(r);
      M.drawNavRoute(S.rideMap, r.coords, 0);
    }).catch(() => {}).finally(() => { rec.rerouting = false; });
  }
}
const lowerFirst = (s) => (getLanguage() === 'fr' ? s.charAt(0).toLowerCase() + s.slice(1) : s.charAt(0).toLowerCase() + s.slice(1));
function spokenDist(m) {
  if (m >= 1000) return t('voice.km', { v: fmtNum(m / 1000, 1) });
  return t('voice.m', { v: Math.round(m / 50) * 50 || Math.round(m / 10) * 10 });
}

function renderBanner(u) {
  const ins = instruction(u.step);
  $('#nav-banner').hidden = false;
  $('#nav-banner').classList.toggle('off', !!u.offRoute);
  $('#nav-man').innerHTML = icon(u.offRoute ? 'loop' : maneuverIcon(u.step));
  $('#nav-dist').textContent = u.offRoute ? t('nav.offRoute') : fmtDist(u.toNext);
  $('#nav-instr').textContent = u.offRoute ? t('nav.backOnRoute') : t(ins.key, ins.params);
  const then = $('#nav-then');
  if (u.after && u.toNext < 400 && !u.offRoute && u.after.type !== 'arrive') {
    const ai = instruction(u.after);
    then.hidden = false;
    then.innerHTML = `${t('nav.then')} ${icon(maneuverIcon(u.after))}`;
    then.title = t(ai.key, ai.params);
  } else then.hidden = true;
  const tr = S.rec.tracker;
  const v = tr.avgMovingSpeed > 2 ? tr.avgMovingSpeed : (S.rec.route.distance / S.rec.route.duration) || 4.5;
  const eta = Date.now() + (u.remaining / v) * 1000;
  $('#ride-eta').hidden = false;
  $('#ride-eta').innerHTML = `<span>${fmtDist(u.remaining)} · ${fmtDuration(u.remaining / v, { long: true })}</span><span>${t('nav.eta')} <b>${fmtTime(eta)}</b></span>`;
}

// ====================================================================== bilan
async function openActivity(id, { fresh = false, fromHistory = false } = {}) {
  const act = await store.getActivity(id);
  if (!act) return;
  S.fromHistory = fromHistory;
  S.current = act;
  show('summary');
  renderSummary(act, fresh);
  // altitude corrigée par le modèle de terrain (une seule fois par activité)
  if (!act.demAlts && !act.demTried && navigator.onLine !== false) {
    act.demTried = true;
    net.correctTrackElevation(act.points).then(async (alts) => {
      if (!alts) return;
      act.demAlts = alts.map((a) => Math.round(a * 10) / 10);
      await store.saveActivity(act);
      if (S.current?.id === act.id && S.screen === 'summary') renderSummary(act);
    }).catch(() => store.saveActivity(act));
  }
}

function renderSummary(act, fresh = false) {
  const an = analyze(act);
  S.an = an;
  const st = act.stats;
  const sport = act.sport;
  app.dataset.sport = sport;
  $('#sum-title').textContent = actName(act);
  $('#sum-sub').textContent = `${fmtDate(act.start)} · ${fmtTime(act.start)}`;
  const foot = sport !== 'bike';
  const coords = act.points.map((p) => [p[LAT], p[LON]]);
  const hasHr = act.points.some((p) => p[7]);
  const modes = [['speed', foot ? t('sum.modePace') : t('sum.modeSpeed')], ['alt', t('sum.modeAlt')], ['passes', t('sum.modePasses')]];
  if (hasHr) modes.push(['hr', t('sum.modeHr')]);
  S.colorMode ||= 'speed';
  if (!modes.some((m) => m[0] === S.colorMode)) S.colorMode = 'speed';
  const prs = act.prs || [];
  const alts = act.demAlts && act.demAlts.length === act.points.length;
  const kcalTile = `<div class="hero-tile" data-help="energy"><span>${icon('flame')}${t('m.energy')}</span><b>${fmtInt(st.kcal)}<small>kcal</small></b></div>`;
  const heroes = foot ? `
      <div class="hero-tile" data-help="distance"><span>${icon('route')}${t('m.distance')}</span><b>${fmtKm(st.distance)}<small>km</small></b></div>
      <div class="hero-tile" data-help="clock"><span>${icon('clock')}${t('m.moving')}</span><b>${fmtDuration(st.moving)}</b></div>
      <div class="hero-tile" data-help="pace"><span>${icon('speed')}${t('m.avgPace')}</span><b>${fmtPace(st.distance / st.moving)}<small>/km</small></b></div>
      ${kcalTile}
      <div class="hero-tile" data-help="gain"><span>${icon('mountain')}${t('m.gain')}</span><b>${fmtInt(an.elevation.gain)}<small>m</small></b></div>
      <div class="hero-tile" data-help="cadence"><span>${icon('steps')}${t('m.steps')}</span><b>${fmtInt(act.steps)}</b></div>`
    : `
      <div class="hero-tile" data-help="distance"><span>${icon('route')}${t('m.distance')}</span><b>${fmtKm(st.distance, 1)}<small>km</small></b></div>
      <div class="hero-tile" data-help="clock"><span>${icon('clock')}${t('m.moving')}</span><b>${fmtDuration(st.moving)}</b></div>
      <div class="hero-tile" data-help="maxSpeed"><span>${icon('speed')}${t('m.maxSpeed')}</span><b>${fmtSpeed(st.maxSpeed)}<small>km/h</small></b></div>
      ${kcalTile}
      <div class="hero-tile" data-help="gain"><span>${icon('mountain')}${t('m.gain')}</span><b>${fmtInt(an.elevation.gain)}<small>m</small></b></div>
      <div class="hero-tile" data-help="power"><span>${icon('bolt') || icon('flame')}${t('m.power')}</span><b>${fmtInt(st.avgPower)}<small>W</small></b></div>`;
  const maxSp = Math.max(st.distance / st.moving, 0.1);
  const speeds = `
    <h3 class="section-title">${t('sum.speeds')}</h3>
    <div class="card speeds">
      ${[['movingAvg', st.distance / st.moving], ['activeAvg', st.distance / (st.active || st.elapsed)], ['effectiveAvg', st.distance / st.elapsed]].map(([k, v]) => `
        <div class="speed-row" data-help="${k === 'activeAvg' ? 'effectiveAvg' : k}"><span class="sr-l">${t(`sum.${k}`)}</span><span class="sr-v">${foot ? `${fmtPace(v)} /km` : `${fmtSpeed(v)} km/h`}</span>
        <span class="bar"><i style="width:${Math.min(100, (v / maxSp) * 100)}%"></i></span><span class="sr-d">${t(`sum.${k}Desc`)}</span></div>`).join('')}
      <div class="time-split" aria-hidden="true">
        <i style="flex:${st.moving};background:var(--sport)"></i><i style="flex:${st.stopped};background:var(--warn)"></i><i style="flex:${st.paused};background:var(--ink3)"></i>
      </div>
      <div class="time-legend">
        <span><i style="background:var(--sport)"></i>${t('sum.legMoving', { v: fmtDuration(st.moving) })}</span>
        <span><i style="background:var(--warn)"></i>${t('sum.legStops', { v: fmtDuration(st.stopped), count: st.stopCount })}</span>
        ${st.paused > 1 ? `<span><i style="background:var(--ink3)"></i>${t('sum.legPaused', { v: fmtDuration(st.paused) })}</span>` : ''}
      </div>
    </div>`;
  const effortsHtml = Object.keys(an.efforts).length ? `
    <h3 class="section-title">${t('sum.efforts')}</h3>
    <div class="efforts">${Object.entries(an.efforts).map(([d, time]) => `
      <div class="effort ${prs.includes(+d) ? 'pr' : ''}"><span>${effortLabel(+d)}${prs.includes(+d) ? ` · ${t('sum.pr')}` : ''}</span><b>${fmtDuration(time)}</b><span>${foot ? `${fmtPace(+d / time)} /km` : `${fmtSpeed(+d / time)} km/h`}</span></div>`).join('')}
    </div>` : '';
  const splitStep = foot ? 1000 : 5000;
  const full = an.splits.filter((s) => !s.partial);
  const bestI = full.length > 1 ? full.reduce((b, s, i) => (s.moving < full[b].moving ? i : b), 0) : -1;
  const worstI = full.length > 2 ? full.reduce((b, s, i) => (s.moving > full[b].moving ? i : b), 0) : -1;
  const maxPace = Math.max(...an.splits.map((s) => s.distance / s.moving));
  const splitsHtml = an.splits.length > 1 ? `
    <h3 class="section-title">${foot ? t('sum.splitsKm') : t('sum.splits5')}</h3>
    <div class="card"><table class="splits"><thead><tr><th>${foot ? 'km' : 'km'}</th><th>${foot ? t('m.pace') : t('m.speed')}</th><th></th><th>${t('m.gainShort')}</th></tr></thead><tbody>
    ${an.splits.map((s, i) => {
      const sp = s.distance / s.moving;
      const label = s.partial ? fmtNum((i * splitStep + s.distance) / 1000, 1) : fmtInt(((i + 1) * splitStep) / 1000);
      return `<tr class="${i === bestI ? 'best' : i === worstI ? 'worst' : ''}"><td>${label}</td><td>${foot ? fmtPace(sp) : fmtSpeed(sp)}</td>
        <td class="bar-cell"><div class="sbar" style="width:${Math.max(8, (sp / maxPace) * 100)}%"></div></td><td class="muted-c">${s.gain >= 1 ? `+${fmtInt(s.gain)}` : '–'}</td></tr>`;
    }).join('')}</tbody></table></div>` : '';
  const lapsHtml = an.laps.length >= 2 ? `
    <h3 class="section-title">${t('sum.laps', { count: an.laps.filter((l) => !l.partial).length })}</h3>
    <div class="card"><table class="splits"><thead><tr><th>#</th><th>${t('m.distance')}</th><th>${t('m.time')}</th><th>${foot ? t('m.pace') : t('m.speed')}</th></tr></thead><tbody>
    ${an.laps.map((l) => `<tr><td>${l.index}${l.partial ? '*' : ''}</td><td>${fmtKm(l.distance)} km</td><td>${fmtDuration(l.time)}</td><td>${foot ? fmtPace(l.distance / l.time) : fmtSpeed(l.distance / l.time)}</td></tr>`).join('')}
    </tbody></table></div>` : '';
  const insightsHtml = an.insights.length ? `
    <h3 class="section-title">${t('sum.insights')}</h3>
    ${an.insights.map((i) => `<div class="insight ${i.tone}"><span class="ins-ico">${icon(i.tone === 'good' ? 'trophy' : i.tone === 'tip' ? 'cap' : i.tone === 'warn' ? 'info' : 'sparkle')}</span>
      <p><b>${t(`insight.${i.key}.title`, i.params)}</b>${t(`insight.${i.key}.text`, i.params)}</p></div>`).join('')}` : '';
  const prBanner = prs.length ? `<div class="insight good"><span class="ins-ico">${icon('trophy')}</span><p><b>${t('sum.newRecords', { count: prs.length })}</b>${prs.map((p) => (p === 'longest' ? t('sum.longest') : effortLabel(p))).join(' · ')}</p></div>` : '';

  $('#sum-body').innerHTML = `
    ${act.demo ? `<div class="insight"><span class="ins-ico">${icon('sparkle')}</span><p><b>${t('demo.badge')}</b>${t('demo.text')}</p></div>` : ''}
    ${prBanner}
    <div class="sum-map" id="sum-map">
      <div class="map-modes"><div class="segmented" role="radiogroup" id="color-modes">
        ${modes.map(([k, l]) => `<button role="radio" data-mode="${k}" aria-checked="${S.colorMode === k}">${l}</button>`).join('')}
      </div></div>
    </div>
    <div class="legend" id="legend"></div>
    <div class="hero">${heroes}</div>
    ${speeds}
    ${insightsHtml}
    <h3 class="section-title">${t('sum.charts')}</h3>
    <div class="card"><div class="chart-head"><b>${foot ? t('m.pace') : t('m.speed')}</b><span>${t('sum.scrub')}</span></div><div id="chart-speed"></div></div>
    <div class="card"><div class="chart-head"><b>${t('m.alt')}</b><span>${alts ? t('sum.demOk') : ''}</span></div><div id="chart-alt"></div></div>
    ${hasHr ? `<div class="card"><div class="chart-head"><b>${t('m.hr')}</b><span>${act.hrAvg ? t('sum.hrAvg', { v: act.hrAvg, max: act.hrMax }) : ''}</span></div><div id="chart-hr"></div></div>` : ''}
    ${splitsHtml}
    ${lapsHtml}
    ${effortsHtml}
    <div class="sum-actions">
      <button class="btn btn-ghost" id="sum-gpx">${icon('download')}GPX</button>
      <button class="btn btn-ghost" id="sum-share">${icon('share')}${t('sum.share')}</button>
      <button class="btn btn-danger" id="sum-del">${icon('trash')}${t('sum.delete')}</button>
    </div>`;
  hydrateIcons($('#sum-body'));
  $('#color-modes').onclick = (e) => {
    const b = e.target.closest('[data-mode]');
    if (!b) return;
    S.colorMode = b.dataset.mode;
    $$('#color-modes button').forEach((x) => x.setAttribute('aria-checked', String(x === b)));
    paintTrack(act, an, coords);
  };
  $('#sum-gpx').onclick = () => exportGpx(act);
  $('#sum-share').onclick = () => shareActivity(act, an);
  $('#sum-del').onclick = () => deleteAct(act);
  // carte (recréée car son conteneur vient d'être reconstruit)
  S.sumMap?.remove(); S.sumMap = null;
  M.createMap($('#sum-map'), { theme: mapTheme(), center: [coords[0][1], coords[0][0]], zoom: 14 }).then((map) => {
    if (S.current !== act) { map.remove(); return; }
    S.sumMap = map;
    M.fitTo(map, coords, { top: 30, bottom: 70, left: 30, right: 30 });
    paintTrack(act, an, coords);
  }).catch(() => {
    // Sans WebGL (vieux appareil, mode économie) : tracé simple en SVG.
    const box = $('#sum-map');
    if (S.current !== act || !box) return;
    box.querySelector('.maplibregl-canvas-container, .maplibregl-control-container')?.remove();
    box.insertAdjacentHTML('afterbegin', `<div class="map-fallback">${trackThumb(coords, { w: 320, h: 200, color: 'var(--sport)' })}</div>`);
  });
  // graphiques
  requestAnimationFrame(() => {
    const se = an.series;
    const fmtX = (v) => `${fmtNum(v / 1000, se.dist.at(-1) < 10000 ? 1 : 0)} km`;
    const scrub = (i) => { if (!S.sumMap) return; if (i == null) M.setCursor(S.sumMap, null); else { const p = nearestPoint(act.points, se.dist[i]); M.setCursor(S.sumMap, [p[LAT], p[LON]]); } };
    const avg = st.distance / st.moving;
    if (foot) {
      const pace = se.speed.map((v) => (v > 0.5 ? 1000 / v : null));
      lineChart($('#chart-speed'), { x: se.dist, y: pace, color: 'var(--sport)', invert: true, fmtX, fmtY: (v) => fmtDuration(v), onScrub: scrub, avg: 1000 / avg, minSpan: 30, label: t('m.pace') });
    } else {
      lineChart($('#chart-speed'), { x: se.dist, y: se.speed.map((v) => v * 3.6), color: 'var(--sport)', fmtX, fmtY: (v) => fmtInt(v), onScrub: scrub, avg: avg * 3.6, yMin: 0, label: t('m.speed') });
    }
    lineChart($('#chart-alt'), { x: se.dist, y: se.alt, color: '#13a87e', fmtX, fmtY: (v) => `${fmtInt(v)} m`, onScrub: scrub, minSpan: 15, label: t('m.alt') });
    if (hasHr) lineChart($('#chart-hr'), { x: se.dist, y: se.hr, color: '#e5484d', fmtX, fmtY: (v) => fmtInt(v), onScrub: scrub, minSpan: 20, label: t('m.hr') });
  });
  if (fresh && prs.length) { vibrate([60, 60, 60, 60, 200]); setTimeout(() => toast(t('sum.newRecords', { count: prs.length })), 600); }
}

function smoothArr(v, half) {
  const out = new Array(v.length);
  for (let i = 0; i < v.length; i++) {
    let sum = 0, n = 0;
    for (let j = Math.max(0, i - half); j <= Math.min(v.length - 1, i + half); j++) if (v[j] != null) { sum += v[j]; n++; }
    out[i] = n ? sum / n : null;
  }
  return out;
}
function nearestPoint(points, dist) {
  let lo = 0, hi = points.length - 1;
  while (lo < hi) { const m = (lo + hi) >> 1; if (points[m][DIST] < dist) lo = m + 1; else hi = m; }
  return points[lo];
}

function effortLabel(d) {
  if (d === 21097.5) return t('sum.half');
  if (d === 42195) return t('sum.marathon');
  return `${fmtNum(d / 1000, 0)} km`;
}

function paintTrack(act, an, coords) {
  const map = S.sumMap;
  if (!map) return;
  const mode = S.colorMode;
  const alts = act.demAlts && act.demAlts.length === act.points.length ? act.demAlts : null;
  let values;
  if (mode === 'passes') values = Array.from(an.passes);
  else if (mode === 'alt') values = (alts || act.points.map((p) => p[3]));
  else if (mode === 'hr') values = act.points.map((p) => p[7]);
  else values = smoothArr(act.points.map((p) => ((p[6] & F_MOVING) ? p[5] : null)), 10);
  const hrMax = S.settings.hrMax || hrMaxFromAge(S.settings.age);
  const { colors, legend } = M.colorize(values, mode, (v) => hrZone(v, hrMax));
  M.drawTrack(map, coords, colors);
  const lg = $('#legend');
  if (!legend) { lg.innerHTML = ''; return; }
  const foot = act.sport !== 'bike';
  if (legend.type === 'passes') {
    const max = Math.min(5, legend.max);
    lg.innerHTML = `${t('sum.passesLegend')} ${Array.from({ length: max }, (_, i) => `<span class="sw"><i style="background:${M.PASS_COLORS[i]}"></i>${i + 1 === 5 ? '5+' : i + 1}×</span>`).join('')}
      ${an.laps.length >= 2 ? `<span class="sw">· ${t('sum.lapsShort', { count: an.laps.filter((l) => !l.partial).length })}</span>` : ''}`;
  } else if (legend.type === 'hr') {
    lg.innerHTML = M.HR_COLORS.slice(1).map((c, i) => `<span class="sw"><i style="background:${c}"></i>Z${i + 1}</span>`).join('');
  } else {
    const grad = `linear-gradient(90deg, ${legend.palette.join(',')})`;
    const f = legend.type === 'alt' ? (v) => `${fmtInt(v)} m` : foot ? (v) => fmtPace(v) : (v) => `${fmtSpeed(v, 0)}`;
    const [a, b] = legend.type === 'speed' && foot ? [f(legend.lo), f(legend.hi)] : [f(legend.lo), f(legend.hi)];
    lg.innerHTML = `<span>${a}</span><span class="grad" style="background:${grad}"></span><span>${b}${legend.type === 'speed' && !foot ? ' km/h' : legend.type === 'speed' ? ' /km' : ''}</span>`;
  }
}

function openSummaryMenu() {
  const act = S.current;
  if (!act) return;
  openSheet(`
    <div class="sheet-head"><h2>${actName(act)}</h2><button class="icon-btn" data-action="close-sheet">${icon('close')}</button></div>
    <button class="menu-item" id="m-rename">${icon('edit') || icon('book')}${t('sum.rename')}</button>
    <button class="menu-item" id="m-gpx">${icon('download')}${t('sum.exportGpx')}</button>
    <button class="menu-item" id="m-share">${icon('share')}${t('sum.share')}</button>
    <button class="menu-item danger" id="m-del">${icon('trash')}${t('sum.delete')}</button>`);
  $('#m-gpx').onclick = () => { closeSheet(); exportGpx(act); };
  $('#m-share').onclick = () => { closeSheet(); shareActivity(act, S.an); };
  $('#m-del').onclick = () => { closeSheet(); deleteAct(act); };
  $('#m-rename').onclick = async () => {
    const name = prompt(t('sum.rename'), actName(act));
    if (name != null) { act.name = name.trim() || null; await store.saveActivity(act); closeSheet(); renderSummary(act); }
  };
}

function download(blob, filename) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
const fileBase = (act) => `running-${act.sport}-${new Date(act.start).toISOString().slice(0, 16).replace(/[T:]/g, '-')}`;
function exportGpx(act) {
  download(new Blob([toGpx(act, actName(act))], { type: 'application/gpx+xml' }), `${fileBase(act)}.gpx`);
  toast(t('sum.gpxDone'));
}
async function shareActivity(act, an) {
  const st = act.stats;
  const foot = act.sport !== 'bike';
  const text = t('sum.shareText', {
    name: actName(act), dist: fmtKm(st.distance), time: fmtDuration(st.moving),
    speed: foot ? `${fmtPace(st.distance / st.moving)} /km` : `${fmtSpeed(st.distance / st.moving)} km/h`, gain: fmtInt(an?.elevation.gain || st.gain),
  });
  const file = new File([toGpx(act, actName(act))], `${fileBase(act)}.gpx`, { type: 'application/gpx+xml' });
  try {
    if (navigator.canShare?.({ files: [file] })) await navigator.share({ text, files: [file], title: actName(act) });
    else if (navigator.share) await navigator.share({ text, title: actName(act) });
    else { await navigator.clipboard.writeText(text); toast(t('sum.copied')); }
  } catch { /* partage annulé */ }
}
function deleteAct(act) {
  openSheet(`
    <div class="sheet-head"><h2>${t('sum.deleteTitle')}</h2></div>
    <p class="muted">${t('sum.deleteText')}</p>
    <div class="sheet-actions row">
      <button class="btn btn-ghost" data-action="close-sheet">${t('common.cancel')}</button>
      <button class="btn btn-danger" id="del-yes">${icon('trash')}${t('sum.delete')}</button>
    </div>`);
  $('#del-yes').onclick = async () => {
    await store.deleteActivity(act.id);
    const recs = store.load('records', {});
    for (const sp of Object.values(recs)) for (const k of Object.keys(sp)) if (sp[k].id === act.id) delete sp[k];
    store.save('records', recs);
    closeSheet();
    toast(t('sum.deleted'));
    S.current = null;
    S.fromHistory ? openHistory() : goHome();
  };
}

// ====================================================================== historique
async function openHistory() {
  closeSheet();
  show('history');
  renderHistory();
}
async function renderHistory() {
  const acts = await store.listActivities();
  const body = $('#hist-body');
  if (!acts.length) {
    body.innerHTML = `<div class="card empty">${icon('route')}<p>${t('history.empty')}</p><button class="btn btn-primary" data-action="demo">${icon('sparkle')}${t('home.demoTitle')}</button></div>`;
    return;
  }
  const real = acts.filter((a) => !a.demo);
  const weeks = weeklyTotals(real, 12);
  const year = new Date().getFullYear();
  const ytd = real.filter((a) => new Date(a.start).getFullYear() === year);
  const bySport = (sp) => ytd.filter((a) => a.sport === sp).reduce((s, a) => s + a.stats.distance, 0);
  const recs = store.load('records', {});
  const recHtml = ['run', 'walk', 'bike'].flatMap((sp) => {
    const r = recs[sp];
    if (!r) return [];
    const out = [];
    for (const d of EFFORTS[sp]) if (r[d]) out.push(`<div class="effort"><span>${t(`sport.${sp}`)} · ${effortLabel(d)}</span><b>${fmtDuration(r[d].time)}</b><span>${fmtDate(r[d].date, { day: 'numeric', month: 'short', year: 'numeric' })}</span></div>`);
    if (r.longest) out.push(`<div class="effort"><span>${t(`sport.${sp}`)} · ${t('sum.longest')}</span><b>${fmtKm(r.longest.distance, 1)} km</b><span>${fmtDate(r.longest.date, { day: 'numeric', month: 'short', year: 'numeric' })}</span></div>`);
    return out;
  }).join('');
  body.innerHTML = `
    <div class="card">
      <div class="card-head"><span class="card-kicker">${t('history.weeks')}</span><span class="card-meta">km</span></div>
      <div id="hist-weeks"></div>
      <div class="week-totals">
        <div class="wt"><b>${fmtKm(bySport('run'), 0)}</b><span>${t('sport.run')} · ${year}</span></div>
        <div class="wt"><b>${fmtKm(bySport('walk'), 0)}</b><span>${t('sport.walk')} · ${year}</span></div>
        <div class="wt"><b>${fmtKm(bySport('bike'), 0)}</b><span>${t('sport.bike')} · ${year}</span></div>
      </div>
    </div>
    ${recHtml ? `<h3 class="section-title">${t('history.records')}</h3><div class="records">${recHtml}</div>` : ''}
    <h3 class="section-title">${t('history.all', { count: acts.length })}</h3>
    ${acts.map((a) => `
      <button class="card hist-item" data-id="${a.id}">
        <span class="thumb-wrap">${trackThumb(a.preview, { color: `var(--${a.sport})` })}<span class="sp ${a.sport}">${icon(a.sport)}</span></span>
        <span class="hist-text"><b>${escapeHtml(actName(a))}${a.demo ? ` <small>(${t('demo.short')})</small>` : ''}</b><small>${fmtDate(a.start, { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' })} · ${fmtTime(a.start)}</small>
          <span class="hist-stats"><span>${fmtKm(a.stats.distance)} km</span><span>${fmtDuration(a.stats.moving)}</span><span>${a.sport === 'bike' ? `${fmtSpeed(a.stats.distance / a.stats.moving)} km/h` : `${fmtPace(a.stats.distance / a.stats.moving)} /km`}</span></span></span>
        ${(a.prs || []).length ? `<span class="badge-pr">${icon('trophy')}${a.prs.length}</span>` : ''}
      </button>`).join('')}`;
  body.onclick = (e) => { const b = e.target.closest('.hist-item'); if (b) openActivity(b.dataset.id, { fromHistory: true }); };
  requestAnimationFrame(() => barChart($('#hist-weeks'), weeks.map((w, i) => ({ label: i % 2 === weeks.length % 2 ? w.label : '', value: w.dist / 1000, highlight: i === weeks.length - 1 })), { height: 120, fmt: (v) => fmtNum(v, v < 10 ? 1 : 0) }));
}

// ====================================================================== démonstration
function openDemoMenu() {
  openSheet(`
    <div class="sheet-head"><h2>${t('demo.title')}</h2><button class="icon-btn" data-action="close-sheet">${icon('close')}</button></div>
    <p class="muted">${t('demo.intro')}</p>
    <button class="menu-item" id="d-run">${icon('run')}${t('demo.run')}</button>
    <button class="menu-item" id="d-walk">${icon('walk')}${t('demo.walk')}</button>
    <button class="menu-item" id="d-bike">${icon('bike')}${t('demo.bike')}</button>
    <p class="muted" style="margin-top:12px">${t('demo.live')}</p>
    <button class="menu-item" id="d-live">${icon('play')}${t('demo.liveBtn')}</button>`);
  $('#d-run').onclick = () => openDemo('run');
  $('#d-walk').onclick = () => openDemo('walk');
  $('#d-bike').onclick = () => openDemo('bike');
  $('#d-live').onclick = () => { location.href = `${location.pathname}?sim=1&rate=8`; };
}
async function openDemo(kind) {
  closeSheet();
  const c = S.pos ? [S.pos.lat, S.pos.lon] : DEFAULT_CENTER;
  const y = new Date(Date.now() - 86400000);
  const t0 = new Date(y.getFullYear(), y.getMonth(), y.getDate(), kind === 'bike' ? 17 : 7, 30).getTime();
  let fixes;
  if (kind === 'bike') fixes = simulate(gridPath(c[0], c[1], 60, 230, 12), { speed: 7.2, stops: [1200, 2900, 4300, 6100, 8800, 10400].map((at, i) => ({ at, duration: 20 + i * 9 })), seed: 21, t0, hills: 18 });
  else if (kind === 'walk') {
    const line = gridPath(c[0], c[1], 9, 200, 4);
    fixes = simulate(outAndBack(line), { speed: 1.45, seed: 8, t0, hills: 6 });
  } else fixes = simulate(repeatPath(loopPath(c[0], c[1], 1650), 4), { speed: 3.2, seed: 12, t0, hills: 12, jitter: 0.18 });
  const tr = new Tracker({ sport: kind, weight: S.settings.weight, bikeWeight: S.settings.bikeWeight });
  tr.start(fixes[0].t - 1000);
  // un peu d'accélération en fin de course : split négatif
  for (const f of fixes) { tr.tick(f.t); tr.addFix(f); }
  tr.stop(fixes.at(-1).t + 1000);
  const act = buildActivity({ sport: kind, tracker: tr, steps: kind === 'bike' ? null : estimateSteps(tr.distance, kind, S.settings.height, tr.avgMovingSpeed, tr.movingTime), stepsEstimated: true, demo: true });
  act.id = `demo-${kind}`;
  await saveWithRecords(act);
  openActivity(act.id, { fresh: true });
}

// ====================================================================== feuilles
function openSheet(html) {
  const sheet = $('#sheet'), scrim = $('#scrim');
  $('#sheet-body').innerHTML = html;
  hydrateIcons(sheet);
  sheet.hidden = false; scrim.hidden = false;
  requestAnimationFrame(() => { sheet.classList.add('open'); scrim.classList.add('open'); });
}
function closeSheet() {
  const sheet = $('#sheet'), scrim = $('#scrim');
  if (sheet.hidden) return;
  sheet.classList.remove('open'); scrim.classList.remove('open');
  setTimeout(() => { sheet.hidden = true; scrim.hidden = true; }, 280);
}

function openGpsHelp() {
  openSheet(`<div class="sheet-head"><h2>${t('gps.helpTitle')}</h2></div><p class="muted">${t('gps.helpText')}</p>
    <div class="sheet-actions"><button class="btn btn-primary btn-wide" data-action="close-sheet">${t('common.ok')}</button></div>`);
}

// ---------------------------------------------------------------------- apprendre
const FICHES = ['distance', 'clock', 'pace', 'speed', 'movingAvg', 'effectiveAvg', 'stops', 'energy', 'cadence', 'gain', 'hr', 'power', 'maxSpeed', 'passes', 'gps', 'splits'];
function openLearn() {
  openSheet(`
    <div class="sheet-head"><h2>${icon('cap')} ${t('learn.title')}</h2><button class="icon-btn" data-action="close-sheet">${icon('close')}</button></div>
    <p class="muted">${t('learn.intro')}</p>
    <div class="learn-list">${FICHES.map((k) => `<button class="learn-item" data-f="${k}"><span class="li-ico">${icon(ficheIcon(k))}</span><span><b>${t(`learn.${k}.title`)}</b><small>${t(`learn.${k}.short`)}</small></span></button>`).join('')}</div>`);
  $('#sheet-body').querySelectorAll('[data-f]').forEach((b) => { b.onclick = () => openFiche(b.dataset.f, true); });
}
function ficheIcon(k) {
  return { distance: 'route', clock: 'clock', pace: 'speed', speed: 'speed', movingAvg: 'bike', effectiveAvg: 'clock', stops: 'stop', energy: 'flame', cadence: 'steps', gain: 'mountain', hr: 'heart', power: 'flame', maxSpeed: 'speed', passes: 'loop', gps: 'satellite', splits: 'chart' }[k] || 'info';
}
function openFiche(k, fromList = false) {
  if (!FICHES.includes(k)) return;
  const hrMax = S.settings.hrMax || hrMaxFromAge(S.settings.age);
  const zones = k === 'hr' ? `<div class="zones">${[1, 2, 3, 4, 5].map((z) => `<div><i style="background:${M.HR_COLORS[z]}"></i><span><b>Z${z}</b> ${t(`zones.z${z}`)} · ${t(`zones.d${z}`)}</span><span>${Math.round(hrMax * (0.4 + z * 0.1))}–${Math.round(hrMax * (0.5 + z * 0.1))}</span></div>`).join('')}</div>` : '';
  openSheet(`
    <div class="sheet-head">${fromList ? `<button class="icon-btn" id="f-back">${icon('back')}</button>` : ''}<h2 style="flex:1">${t(`learn.${k}.title`)}</h2><button class="icon-btn" data-action="close-sheet">${icon('close')}</button></div>
    <dl class="fiche">
      <dt>${t('learn.what')}</dt><dd>${t(`learn.${k}.what`)}</dd>
      <dt>${t('learn.how')}</dt><dd>${t(`learn.${k}.how`)}${zones}</dd>
      <dt>${t('learn.use')}</dt><dd>${t(`learn.${k}.use`)}</dd>
    </dl>`);
  $('#f-back')?.addEventListener('click', openLearn);
}

// ---------------------------------------------------------------------- réglages
// ====================================================================== installation
// Dans un onglet de navigateur, Running perd l'écran plein, l'icône et une partie du hors-ligne.
// On propose donc l'installation dès la première visite (au plus 3 fois, espacées de 3 jours).
let installEvt = null;
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; });
addEventListener('appinstalled', () => { installEvt = null; store.saveInstallAsk({ count: 99, last: Date.now() }); });
const isStandalone = () => navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

function maybeAskInstall() {
  if (isStandalone() || SIM || params.get('demo') || S.rec || S.screen !== 'home') return;
  const a = store.loadInstallAsk();
  if (a.count >= 3 || Date.now() - a.last < 3 * 86400000) return;
  store.saveInstallAsk({ count: a.count + 1, last: Date.now() });
  openInstall();
}

function openInstall() {
  const ios = isIOS();
  const steps = ios
    ? `<ol class="install-steps">
        <li><span class="install-ico">${icon('iosshare')}</span><span>${t('install.ios1')}</span></li>
        <li><span class="install-ico">${icon('addsquare')}</span><span>${t('install.ios2')}</span></li>
        <li><span class="install-ico">${icon('install')}</span><span>${t('install.ios3')}</span></li>
      </ol>`
    : installEvt ? '' : `<p class="install-text">${t('install.other')}</p>`;
  openSheet(`
    <div class="sheet-head"><h2>${t('install.title')}</h2><button class="icon-btn" data-action="close-sheet">${icon('close')}</button></div>
    <div class="install-hero"><img src="icons/icon.svg" alt="" width="64" height="64"><p class="install-text">${t('install.why')}</p></div>
    ${steps}
    <div class="sheet-actions">
      ${installEvt ? `<button class="btn btn-go btn-wide" id="install-go">${icon('install')}${t('install.go')}</button>` : `<button class="btn btn-primary btn-wide" data-action="close-sheet">${t('install.ok')}</button>`}
      <button class="btn btn-ghost btn-wide" data-action="close-sheet">${t('install.later')}</button>
    </div>`);
  const go = $('#install-go');
  if (go) go.onclick = async () => {
    const e = installEvt; installEvt = null;
    closeSheet();
    try { await e.prompt(); } catch { /* refus ou navigateur sans invite */ }
  };
}

function openSettings() {
  const s = S.settings;
  const sw = (id, on, label, small = '') => `<label class="switch-row"><span class="switch-text">${label}${small ? `<small>${small}</small>` : ''}</span><input type="checkbox" class="switch" id="${id}" ${on ? 'checked' : ''}></label>`;
  const num = (id, v, label, unit, min, max, small = '') => `<label class="field-row"><span class="switch-text">${label}${small ? `<small>${small}</small>` : ''}</span><span><input class="num-input" type="number" inputmode="numeric" id="${id}" value="${v ?? ''}" min="${min}" max="${max}" placeholder="${unit === 'bpm' ? fmtInt(hrMaxFromAge(s.age)) : ''}"> ${unit}</span></label>`;
  openSheet(`
    <div class="sheet-head"><h2>${t('settings.title')}</h2><button class="icon-btn" data-action="close-sheet">${icon('close')}</button></div>
    ${isStandalone() ? '' : `<button class="menu-item install-item" id="set-install">${icon('install')}${t('install.menu')}</button>`}
    <div class="group"><h3>${t('settings.theme')}</h3>
      <div class="segmented" id="set-theme">${['system', 'sun', 'light', 'dark', 'contrast'].map((k) => `<button data-v="${k}" aria-checked="${s.theme === k}">${t(`settings.themes.${k}`)}</button>`).join('')}</div>
      <p class="set-hint">${t('settings.themeHint')}</p></div>
    <div class="group"><h3>${t('settings.profile')}</h3>
      ${num('set-weight', s.weight, t('settings.weight'), 'kg', 30, 200, t('settings.weightHelp'))}
      ${num('set-height', s.height, t('settings.height'), 'cm', 120, 220, t('settings.heightHelp'))}
      ${num('set-age', s.age, t('settings.age'), t('settings.years'), 10, 99)}
      ${num('set-hrmax', s.hrMax, t('settings.hrMax'), 'bpm', 120, 230, t('settings.hrMaxHelp'))}
      ${num('set-bikew', s.bikeWeight, t('settings.bikeWeight'), 'kg', 5, 40)}
    </div>
    <div class="group"><h3>${t('settings.recording')}</h3>
      ${sw('set-ap-run', s.autoPause.run, t('settings.autoPauseRun'), t('settings.autoPauseHelp'))}
      ${sw('set-ap-walk', s.autoPause.walk, t('settings.autoPauseWalk'))}
      ${sw('set-ap-bike', s.autoPause.bike, t('settings.autoPauseBike'))}
      ${sw('set-awake', s.keepAwake, t('settings.keepAwake'), t('settings.keepAwakeHelp'))}
      ${sw('set-countdown', s.countdown > 0, t('settings.countdown'))}
    </div>
    <div class="group"><h3>${t('settings.feedback')}</h3>
      ${sw('set-voice', s.voice, t('settings.voice'), t('settings.voiceHelp'))}
      ${sw('set-navvoice', s.navVoice, t('settings.navVoice'))}
      ${sw('set-haptics', s.haptics, t('settings.haptics'))}
      ${sw('set-pitch', s.navPitch, t('settings.navPitch'))}
    </div>
    <div class="group"><h3>${t('settings.sensors')}</h3>
      ${sensors.bluetoothSupported() ? `<button class="menu-item" id="set-hr">${icon('bluetooth')}${S.hrDevice ? t('settings.hrConnected', { name: escapeHtml(S.hrDevice.name) }) : t('settings.hrConnect')}</button>` : `<p class="muted">${t('settings.hrUnsupported')}</p>`}
    </div>
    <div class="group"><h3>${t('settings.data')}</h3>
      <button class="menu-item" id="set-export">${icon('download')}${t('settings.export')}</button>
      <button class="menu-item" id="set-import">${icon('route')}${t('settings.import')}</button>
      <button class="menu-item danger" id="set-wipe">${icon('trash')}${t('settings.wipe')}</button>
    </div>
    <p class="about">${t('settings.about')}</p>`);
  const si = $('#set-install');
  if (si) si.onclick = () => { closeSheet(); setTimeout(openInstall, 300); };
  $('#set-theme').onclick = (e) => {
    const b = e.target.closest('[data-v]'); if (!b) return;
    s.theme = b.dataset.v; $$('#set-theme button').forEach((x) => x.setAttribute('aria-checked', String(x === b)));
    store.saveSettings(s); applyTheme();
  };
  const bindNum = (id, key, min, max, nullable = false) => {
    $(`#${id}`).onchange = (e) => {
      const v = parseFloat(e.target.value);
      s[key] = Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : nullable ? null : s[key];
      store.saveSettings(s);
    };
  };
  bindNum('set-weight', 'weight', 30, 200); bindNum('set-height', 'height', 120, 220); bindNum('set-age', 'age', 10, 99);
  bindNum('set-hrmax', 'hrMax', 120, 230, true); bindNum('set-bikew', 'bikeWeight', 5, 40);
  const bindSw = (id, fn) => { $(`#${id}`).onchange = (e) => { fn(e.target.checked); store.saveSettings(s); }; };
  bindSw('set-ap-run', (v) => { s.autoPause.run = v; });
  bindSw('set-ap-walk', (v) => { s.autoPause.walk = v; });
  bindSw('set-ap-bike', (v) => { s.autoPause.bike = v; });
  bindSw('set-awake', (v) => { s.keepAwake = v; });
  bindSw('set-countdown', (v) => { s.countdown = v ? 3 : 0; });
  bindSw('set-voice', (v) => { s.voice = v; configureFeedback({ voice: v }); if (v) { unlockAudio(); say(t('settings.voiceTest'), { force: true }); } });
  bindSw('set-navvoice', (v) => { s.navVoice = v; });
  bindSw('set-haptics', (v) => { s.haptics = v; configureFeedback({ haptics: v }); });
  bindSw('set-pitch', (v) => { s.navPitch = v; });
  $('#set-hr')?.addEventListener('click', connectHr);
  $('#set-export').onclick = exportAll;
  $('#set-import').onclick = importAll;
  $('#set-wipe').onclick = (e) => {
    const b = e.currentTarget;
    if (!b.dataset.sure) { b.dataset.sure = '1'; b.lastChild.textContent = t('settings.wipeSure'); return; }
    wipeAll();
  };
}

async function connectHr() {
  if (S.hrDevice) { S.hrDevice.disconnect(); S.hrDevice = null; S.hr = null; closeSheet(); return; }
  try {
    S.hrDevice = await sensors.connectHeartRate((bpm) => { S.hr = bpm; if (S.rec && !$(`#mv-hr`) && S.rec.sport !== 'bike') buildRecordUI(); }, () => { S.hr = null; S.hrDevice = null; toast(t('settings.hrLost')); });
    toast(t('settings.hrConnected', { name: S.hrDevice.name }));
    closeSheet();
  } catch { toast(t('settings.hrFailed')); }
}

async function exportAll() {
  const list = await store.listActivities();
  const full = [];
  for (const a of list) full.push(await store.getActivity(a.id));
  const blob = new Blob([JSON.stringify({ app: 'running', version: 1, exported: Date.now(), settings: S.settings, records: store.load('records', {}), activities: full })], { type: 'application/json' });
  download(blob, `running-sauvegarde-${store.dateKey()}.json`);
}
function importAll() {
  const inp = document.createElement('input');
  inp.type = 'file'; inp.accept = '.json,application/json';
  inp.onchange = async () => {
    try {
      const data = JSON.parse(await inp.files[0].text());
      if (data.app !== 'running') throw new Error('format');
      for (const a of data.activities || []) await store.saveActivity(a);
      if (data.records) store.save('records', data.records);
      toast(t('settings.imported', { count: (data.activities || []).length }));
      closeSheet(); renderHome();
    } catch { toast(t('settings.importFailed')); }
  };
  inp.click();
}
async function wipeAll() {
  const list = await store.listActivities();
  for (const a of list) await store.deleteActivity(a.id);
  store.remove('records');
  closeSheet();
  toast(t('settings.wiped'));
  renderHome();
}

boot();
