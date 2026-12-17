// Cartes (MapLibre GL + tuiles vectorielles OpenFreeMap, gratuites et sans clé).
// MapLibre est chargé à la demande : l'écran d'effort n'en a pas besoin.

let libP = null;
export function loadMapLib() {
  if (!libP) {
    const css = document.createElement('link');
    css.rel = 'stylesheet';
    css.href = new URL('../../vendor/maplibre/maplibre-gl.css', import.meta.url).href;
    document.head.appendChild(css);
    // Version UMD (MapLibre 5) : la plus compatible avec Safari sur iPhone.
    libP = new Promise((resolve, reject) => {
      if (window.maplibregl) return resolve(window.maplibregl);
      const s = document.createElement('script');
      s.src = new URL('../../vendor/maplibre/maplibre-gl.js', import.meta.url).href;
      s.onload = () => (window.maplibregl ? resolve(window.maplibregl) : reject(new Error('maplibre')));
      s.onerror = () => { libP = null; reject(new Error('maplibre')); };
      document.head.appendChild(s);
    });
  }
  return libP;
}

const DEBUG = typeof location !== "undefined" && /[?&]debug\b/.test(location.search);
/** Affiche dans la boîte de la carte pourquoi elle ne s'affiche pas (au lieu d'un carré vide). */
function mapProblem(container, err) {
  if (!container) return;
  let el = container.querySelector('.map-problem');
  if (!el) { el = document.createElement('div'); el.className = 'map-problem'; container.appendChild(el); }
  const c = document.createElement('canvas');
  const gl = c.getContext('webgl2') ? 'WebGL2' : c.getContext('webgl') ? 'WebGL1' : 'no WebGL';
  el.textContent = `Carte indisponible / Map unavailable — ${String(err?.message || err).slice(0, 160)} [${gl}]`;
}

// ------------------------------------------------------------------ thème sombre gris
// Le style « dark » d'OpenFreeMap est presque noir. On part du style clair Positron
// et on inverse sa luminosité : fond gris ardoise, routes plus foncées, textes clairs.
function parseColor(str) {
  let m = /^#([0-9a-f]{3,8})$/i.exec(str);
  if (m) {
    let h = m[1];
    if (h.length <= 4) h = [...h].map((c) => c + c).join('');
    const n = (i) => parseInt(h.slice(i, i + 2), 16) / 255;
    return rgbToHsl(n(0), n(2), n(4), h.length === 8 ? n(6) : 1);
  }
  m = /^rgba?\(([^)]+)\)$/i.exec(str);
  if (m) { const v = m[1].split(/[ ,/]+/).map(parseFloat); return rgbToHsl(v[0] / 255, v[1] / 255, v[2] / 255, v[3] ?? 1); }
  m = /^hsla?\(([^)]+)\)$/i.exec(str);
  if (m) { const v = m[1].split(/[ ,/]+/).map(parseFloat); return [v[0], v[1] / 100, v[2] / 100, v[3] ?? 1]; }
  return null;
}
function rgbToHsl(r, g, b, a) {
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2;
  if (max === min) return [0, 0, l, a];
  const d = max - min, sat = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, sat, l, a];
}
const hsl = ([h, sat, l, a]) => `hsla(${h.toFixed(0)}, ${(sat * 100).toFixed(0)}%, ${(l * 100).toFixed(0)}%, ${a})`;
/** Clair → gris : très clair (fond, routes) devient gris moyen/foncé, foncé (textes) devient clair. */
export function toGrey(str, kind) {
  const c = typeof str === 'string' && parseColor(str.trim());
  if (!c) return str;
  let [h, sat, l, a] = c;
  if (kind === 'text') l = 0.9 - l * 0.3;
  else if (kind === 'halo') l = 0.2;
  else if (kind === 'water') { l = 0.2; sat = Math.max(sat, 0.25); h = 205; }
  else if (kind === 'road') l = 0.15 + (1 - l) * 0.6;
  else l = Math.min(0.5, 0.32 + (1 - l) * 0.6);
  if (kind === 'area') { h = 220; sat = 0.08; }
  return hsl([h, Math.min(sat, 0.35), Math.max(0, Math.min(1, l)), a]);
}
function mapColors(v, kind) {
  if (typeof v === 'string') return toGrey(v, kind);
  if (Array.isArray(v)) return v.map((x) => mapColors(x, kind));
  if (v && typeof v === 'object') { const o = {}; for (const k in v) o[k] = mapColors(v[k], kind); return o; }
  return v;
}
let greyP = null;
async function greyStyle() {
  if (!greyP) {
    greyP = fetch(STYLES.soft).then((r) => r.json()).then((st) => {
      for (const ly of st.layers || []) {
        const p = ly.paint;
        if (!p) continue;
        const road = /road|street|highway|bridge|tunnel|path|rail|aeroway/i.test(ly.id) && ly.type === 'line';
        for (const k of Object.keys(p)) {
          if (!/color/.test(k)) continue;
          const kind = k === 'text-color' ? 'text' : k === 'text-halo-color' ? 'halo' : /water/i.test(ly.id) ? 'water' : road ? 'road' : 'area';
          p[k] = mapColors(p[k], kind);
        }
      }
      return st;
    }).catch(() => STYLES.dark);
  }
  const st = await greyP;
  return typeof st === 'string' ? st : structuredClone(st);
}

const STYLES = {
  light: 'https://tiles.openfreemap.org/styles/liberty',
  soft: 'https://tiles.openfreemap.org/styles/positron',
  dark: 'https://tiles.openfreemap.org/styles/dark',
};
// Repli si les tuiles vectorielles sont indisponibles : tuiles raster OpenStreetMap.
const RASTER = {
  version: 8,
  sources: { osm: { type: 'raster', tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'], tileSize: 256, maxzoom: 19, attribution: '© OpenStreetMap' } },
  layers: [{ id: 'osm', type: 'raster', source: 'osm' }],
};

export async function createMap(container, { theme = 'light', center = [-73.569, 45.527], zoom = 13, interactive = true, soft = false } = {}) {
  let ml, map;
  const style = theme === 'dark' ? await greyStyle() : soft ? STYLES.soft : STYLES.light;
  try {
    ml = await loadMapLib();
    map = new ml.Map({
      container, style, center, zoom, interactive, attributionControl: { compact: true },
      pitchWithRotate: interactive, dragRotate: interactive, fadeDuration: 150, maxPitch: 70,
    });
  } catch (err) {
    mapProblem(container, err);
    throw err;
  }
  map.on('webglcontextlost', () => mapProblem(container, new Error('WebGL context lost')));
  map._ml = ml;
  map._theme = theme; map._soft = soft;
  // couches à remettre après chaque changement de fond de carte (lieux d'intérêt…)
  map._hooks = [];
  map.on('style.load', () => { for (const f of map._hooks) { try { f(); } catch { /* style incomplet */ } } });
  // sources du fond de carte : tout le reste (tracés, itinéraires) est à nous et survit aux changements de thème
  map.once('load', () => { map._baseSources = new Set(Object.keys(map.getStyle().sources || {})); });
  let fellBack = false;
  map.on('error', (e) => {
    const msg = String(e?.error?.message || '');
    if (DEBUG) mapProblem(container, e?.error || new Error(msg));
    if (!fellBack && !map.isStyleLoaded() && /style|Failed to fetch|NetworkError|404/i.test(msg)) {
      fellBack = true;
      map.setStyle(theme === 'dark' && !msg.includes('positron') ? STYLES.soft : RASTER);
    }
  });
  await new Promise((resolve) => { if (map.loaded()) resolve(); else { map.once('load', resolve); setTimeout(resolve, 8000); } });
  return map;
}

/** Change le fond de carte (clair/sombre) en gardant tracés, itinéraires et marqueurs. */
export async function setTheme(map, theme) {
  if (!map || map._theme === theme) return;
  map._theme = theme;
  const style = theme === 'dark' ? await greyStyle() : map._soft ? STYLES.soft : STYLES.light;
  const base = map._baseSources || new Set();
  map.setStyle(style, {
    transformStyle: (prev, next) => {
      if (!prev) return next;
      map._baseSources = new Set(Object.keys(next.sources || {}));
      const mine = Object.fromEntries(Object.entries(prev.sources).filter(([k]) => !base.has(k)));
      const layers = prev.layers.filter((l) => l.source && mine[l.source]);
      return { ...next, sources: { ...next.sources, ...mine }, layers: [...next.layers, ...layers] };
    },
  });
}

// ------------------------------------------------------------------ lieux d'intérêt
// Tirés des tuiles OpenMapTiles déjà chargées (aucun service de plus) : attraits touristiques,
// parcs, cafés, services vélo. Un toucher sur un lieu en fait la destination.
const POI_GROUPS = {
  culture: { color: '#e8590c', classes: ['attraction', 'museum', 'monument', 'castle', 'theatre', 'art_gallery', 'zoo', 'aquarium', 'viewpoint', 'place_of_worship', 'library', 'cinema', 'music'] },
  nature: { color: '#2f9e44', classes: ['park', 'garden', 'nature_reserve', 'picnic_site', 'beach', 'campsite', 'swimming', 'playground'] },
  food: { color: '#c2255c', classes: ['cafe', 'ice_cream', 'bakery', 'restaurant', 'fast_food', 'bar', 'pub', 'beer'] },
  bike: { color: '#3b5bdb', classes: ['bicycle', 'bicycle_rental', 'bicycle_parking', 'drinking_water'] },
};
const POI_CLASSES = Object.values(POI_GROUPS).flatMap((g) => g.classes);
const poiColor = ['match', ['get', 'class'], ...Object.values(POI_GROUPS).flatMap((g) => [g.classes, g.color]), '#868e96'];
const poiName = ['coalesce', ['get', 'name:fr'], ['get', 'name:latin'], ['get', 'name']];
const POI_LAYERS = ['pois', 'pois-label'];

export function addPois(map, onPick) {
  const add = () => {
    const st = map.getStyle();
    const src = Object.keys(st.sources || {}).find((k) => st.sources[k].type === 'vector');
    if (!src || map.getLayer('pois')) return;
    // on masque les icônes d'origine du style : nos pastilles sont plus lisibles et touchables
    for (const l of st.layers) if (l['source-layer'] === 'poi') map.setLayoutProperty(l.id, 'visibility', 'none');
    const filter = ['all', ['in', ['get', 'class'], ['literal', POI_CLASSES]], ['has', 'name'],
      ['<=', ['coalesce', ['get', 'rank'], 30], ['step', ['zoom'], 4, 14, 12, 15, 25, 16, 99]]];
    const dark = map._theme === 'dark';
    map.addLayer({ id: 'pois', type: 'circle', source: src, 'source-layer': 'poi', minzoom: 12.5, filter,
      paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 13, 4.5, 17, 7.5], 'circle-color': poiColor,
        'circle-stroke-width': 2, 'circle-stroke-color': dark ? '#1f232b' : '#ffffff' } });
    map.addLayer({ id: 'pois-label', type: 'symbol', source: src, 'source-layer': 'poi', minzoom: 14, filter,
      layout: { 'text-field': poiName, 'text-font': ['Noto Sans Regular'], 'text-size': 12, 'text-offset': [0, 0.9], 'text-anchor': 'top', 'text-max-width': 9, 'text-optional': true },
      paint: { 'text-color': poiColor, 'text-halo-color': dark ? '#1f232b' : '#ffffff', 'text-halo-width': 1.6 } });
  };
  map._hooks.push(add);
  if (map.isStyleLoaded()) add();
  map.on('click', (e) => {
    const layers = POI_LAYERS.filter((l) => map.getLayer(l));
    if (!layers.length) return;
    const p = e.point, r = 14;
    const f = map.queryRenderedFeatures([[p.x - r, p.y - r], [p.x + r, p.y + r]], { layers })[0];
    if (!f) return;
    e.poiHandled = true;
    const pr = f.properties;
    const [lon, lat] = f.geometry.coordinates;
    onPick({ name: pr['name:fr'] || pr['name:latin'] || pr.name, detail: '', lat, lon });
  });
}

/** Ajoute ou remplace une source GeoJSON. */
export function setSource(map, id, data) {
  const src = map.getSource(id);
  if (src) src.setData(data); else map.addSource(id, { type: 'geojson', data, lineMetrics: true });
}
function addLayerOnce(map, layer, before) {
  if (!map.getLayer(layer.id)) map.addLayer(layer, before && map.getLayer(before) ? before : undefined);
}
export function whenStyle(map, fn) {
  if (!map) return; // carte pas encore créée : le prochain point GPS redessinera
  if (map.isStyleLoaded()) fn(); else map.once('styledata', () => whenStyle(map, fn));
}

// ------------------------------------------------------------------ palettes
const SPEED = ['#3b4cc0', '#5977e3', '#7b9ff9', '#9ebeff', '#c0d4f5', '#f2cbb7', '#f7a889', '#ee8468', '#d65244', '#b40426'];
const ALT = ['#1a9850', '#66bd63', '#a6d96a', '#d9ef8b', '#fee08b', '#fdae61', '#f46d43', '#d73027', '#a50026', '#67001f'];
export const PASS_COLORS = ['#4a63f0', '#ff9f1c', '#e5484d', '#9b4dca', '#2b2d42'];
export const HR_COLORS = ['#9aa0b8', '#4a90e2', '#2fbf71', '#f5b301', '#f07c1c', '#e5484d'];
export const SPEED_PALETTE = SPEED, ALT_PALETTE = ALT;

/** Couleur de chaque point selon le mode et les valeurs ; renvoie {colors, legend}. */
export function colorize(values, mode, hrZoneOf = null) {
  if (mode === 'passes') {
    return { colors: values.map((v) => PASS_COLORS[Math.min(PASS_COLORS.length - 1, Math.max(0, v - 1))]), legend: { type: 'passes', max: Math.max(1, ...values) } };
  }
  if (mode === 'hr' && hrZoneOf) return { colors: values.map((v) => HR_COLORS[hrZoneOf(v)]), legend: { type: 'hr' } };
  const pal = mode === 'alt' ? ALT : SPEED;
  const valid = values.filter((v) => v != null && Number.isFinite(v) && (mode !== 'speed' || v > 0.2)).sort((a, b) => a - b);
  if (!valid.length) return { colors: values.map(() => PASS_COLORS[0]), legend: null };
  const lo = valid[Math.floor(valid.length * 0.05)], hi = valid[Math.floor(valid.length * 0.95)];
  const span = hi - lo || 1;
  const colors = values.map((v) => {
    if (v == null || !Number.isFinite(v)) return '#9aa0b8';
    const k = Math.round(((Math.max(lo, Math.min(hi, v)) - lo) / span) * (pal.length - 1));
    return pal[k];
  });
  return { colors, legend: { type: mode, lo, hi, palette: pal } };
}

/** Segments colorés (une LineString par plage de couleur identique). */
export function coloredFeatures(coords, colors) {
  const feats = [];
  let start = 0;
  for (let i = 1; i <= coords.length; i++) {
    if (i === coords.length || colors[i] !== colors[start]) {
      const seg = coords.slice(start, Math.min(coords.length, i + 1));
      if (seg.length >= 2) feats.push({ type: 'Feature', properties: { color: colors[start] }, geometry: { type: 'LineString', coordinates: seg.map(([lat, lon]) => [lon, lat]) } });
      start = i;
    }
  }
  return { type: 'FeatureCollection', features: feats };
}

/** Trace colorée + départ/arrivée. */
export function drawTrack(map, coords, colors, { width = 5 } = {}) {
  whenStyle(map, () => {
    setSource(map, 'track', coloredFeatures(coords, colors));
    addLayerOnce(map, { id: 'track-casing', type: 'line', source: 'track', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#ffffff', 'line-width': width + 3, 'line-opacity': 0.9 } });
    addLayerOnce(map, { id: 'track', type: 'line', source: 'track', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': ['get', 'color'], 'line-width': width } });
    if (coords.length) {
      const pt = (c, kind) => ({ type: 'Feature', properties: { kind }, geometry: { type: 'Point', coordinates: [c[1], c[0]] } });
      setSource(map, 'ends', { type: 'FeatureCollection', features: [pt(coords[0], 'start'), pt(coords[coords.length - 1], 'end')] });
      addLayerOnce(map, { id: 'ends', type: 'circle', source: 'ends', paint: { 'circle-radius': 7, 'circle-color': ['match', ['get', 'kind'], 'start', '#1e9e6a', '#e5484d'], 'circle-stroke-width': 3, 'circle-stroke-color': '#fff' } });
    }
  });
}

/** Marqueur du point survolé sur un graphique. */
export function setCursor(map, coord) {
  whenStyle(map, () => {
    const data = { type: 'FeatureCollection', features: coord ? [{ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [coord[1], coord[0]] } }] : [] };
    setSource(map, 'cursor', data);
    addLayerOnce(map, { id: 'cursor', type: 'circle', source: 'cursor', paint: { 'circle-radius': 8, 'circle-color': '#1b2036', 'circle-stroke-width': 3, 'circle-stroke-color': '#fff' } });
  });
}

/** Itinéraires proposés ; l'itinéraire choisi est dessus et en couleur. */
export function drawRoutes(map, routes, selected = 0) {
  whenStyle(map, () => {
    const feats = routes.map((r, i) => ({ type: 'Feature', properties: { i, sel: i === selected ? 1 : 0 }, geometry: { type: 'LineString', coordinates: r.coords.map(([a, b]) => [b, a]) } }));
    feats.sort((a, b) => a.properties.sel - b.properties.sel);
    setSource(map, 'routes', { type: 'FeatureCollection', features: feats });
    addLayerOnce(map, { id: 'routes-casing', type: 'line', source: 'routes', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': ['case', ['==', ['get', 'sel'], 1], '#1d3fbf', '#8d93ab'], 'line-width': ['case', ['==', ['get', 'sel'], 1], 10, 8] } });
    addLayerOnce(map, { id: 'routes', type: 'line', source: 'routes', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': ['case', ['==', ['get', 'sel'], 1], '#4a7bff', '#c9cede'], 'line-width': ['case', ['==', ['get', 'sel'], 1], 6, 5] } });
  });
}
export function clearRoutes(map) { if (map.getSource('routes')) setSource(map, 'routes', { type: 'FeatureCollection', features: [] }); }

/** Itinéraire de navigation : partie restante en bleu, partie faite en gris. */
export function drawNavRoute(map, coords, doneIndex = 0) {
  whenStyle(map, () => {
    const line = (c) => ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: c.map(([a, b]) => [b, a]) } });
    setSource(map, 'nav-done', line(coords.slice(0, Math.max(2, doneIndex + 2))));
    setSource(map, 'nav-todo', line(coords.slice(Math.max(0, doneIndex))));
    addLayerOnce(map, { id: 'nav-done', type: 'line', source: 'nav-done', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#9aa0b8', 'line-width': 7, 'line-opacity': 0.7 } });
    addLayerOnce(map, { id: 'nav-todo-casing', type: 'line', source: 'nav-todo', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#1d3fbf', 'line-width': 12 } });
    addLayerOnce(map, { id: 'nav-todo', type: 'line', source: 'nav-todo', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#4a7bff', 'line-width': 8 } });
  });
}

/** Trace parcourue pendant la sortie (vélo libre ou carte facultative en course). */
export function drawLive(map, coords) {
  whenStyle(map, () => {
    setSource(map, 'live', { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: coords.map(([a, b]) => [b, a]) } });
    addLayerOnce(map, { id: 'live', type: 'line', source: 'live', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#ff6b3d', 'line-width': 5 } });
  });
}

/** Marqueur de destination. */
export function setDestination(map, coord) {
  whenStyle(map, () => {
    setSource(map, 'dest', { type: 'FeatureCollection', features: coord ? [{ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [coord[1], coord[0]] } }] : [] });
    addLayerOnce(map, { id: 'dest', type: 'circle', source: 'dest', paint: { 'circle-radius': 9, 'circle-color': '#e5484d', 'circle-stroke-width': 3, 'circle-stroke-color': '#fff' } });
  });
}

/** Flèche de position (élément HTML qui tourne avec le cap). */
export function userMarker(map) {
  const el = document.createElement('div');
  el.className = 'me-marker';
  el.innerHTML = '<div class="me-halo"></div><div class="me-dot"><svg viewBox="0 0 24 24"><path d="M12 3l6.5 17L12 16.2 5.5 20z" fill="currentColor"/></svg></div>';
  const m = new map._ml.Marker({ element: el, rotationAlignment: 'map', pitchAlignment: 'map' });
  let added = false;
  return {
    set(lat, lon, heading, accuracyPx) {
      m.setLngLat([lon, lat]);
      if (heading != null) { el.classList.add('has-heading'); m.setRotation(heading); }
      if (accuracyPx != null) el.style.setProperty('--acc', `${Math.max(18, Math.min(160, accuracyPx))}px`);
      if (!added) { m.addTo(map); added = true; }
    },
    remove() { m.remove(); added = false; },
  };
}

export function fitTo(map, coords, padding = 40, animate = false) {
  if (!coords.length) return;
  let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
  for (const [lat, lon] of coords) { a = Math.min(a, lon); b = Math.min(b, lat); c = Math.max(c, lon); d = Math.max(d, lat); }
  if (a === c && b === d) { map.jumpTo({ center: [a, b], zoom: 16 }); return; }
  map.fitBounds([[a, b], [c, d]], { padding, animate, maxZoom: 17 });
}

/** Mètres par pixel à la latitude et au zoom courants. */
export const metersPerPixel = (map, lat) => (40075016.686 * Math.cos((lat * Math.PI) / 180)) / (512 * 2 ** map.getZoom());
