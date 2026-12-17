// Services en ligne gratuits et sans clé :
//  - itinéraires : BRouter (brouter.de), qui privilégie pistes cyclables et sentiers ;
//    repli OSRM (FOSSGIS) si BRouter ne répond pas ;
//  - recherche d'adresses : Photon (Komoot), repli Nominatim ;
//  - altitude : modèle de terrain Open-Meteo (Copernicus 90 m) ;
//  - météo : Open-Meteo.
// Politique d'usage : une requête par action de l'utilisateur, jamais en rafale.

import { destination, haversine, bearing, cumulative, resample } from '../core/geo.js';

const OSRM = 'https://routing.openstreetmap.de/routed-bike/route/v1/driving/';
const OSRM_FOOT = 'https://routing.openstreetmap.de/routed-foot/route/v1/driving/';
const BROUTER = 'https://brouter.de/brouter';
// Profils BRouter : « safety » évite la circulation et préfère les pistes cyclables ;
// « hiking-mountain » préfère sentiers, parcs et rues piétonnes.
const BR_PROFILE = { bike: 'safety', walk: 'hiking-mountain', run: 'hiking-mountain' };
// Vitesse de référence pour estimer la durée à pied (m/s).
const FOOT_SPEED = { walk: 1.35, run: 2.8 };
const PHOTON = 'https://photon.komoot.io/api/';
const NOMINATIM = 'https://nominatim.openstreetmap.org/search';
const ELEV = 'https://api.open-meteo.com/v1/elevation';
const WEATHER = 'https://api.open-meteo.com/v1/forecast';

async function getJSON(url, { timeout = 12000, signal } = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeout);
  signal?.addEventListener('abort', () => ctl.abort());
  try {
    const res = await fetch(url, { signal: ctl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally { clearTimeout(timer); }
}

// ------------------------------------------------------------------ itinéraires
/** Convertit une réponse OSRM en itinéraires {coords:[[lat,lon]], distance, duration, steps}. */
export function parseOsrm(json) {
  if (!json || json.code !== 'Ok') return [];
  return json.routes.map((r) => {
    const coords = r.geometry.coordinates.map(([lon, lat]) => [lat, lon]);
    const steps = [];
    let pushing = 0;
    for (const leg of r.legs) for (const s of leg.steps) {
      if (s.mode === 'pushing bike') pushing += s.distance;
      // étapes sans manœuvre réelle (simple changement de nom ou de mode, tout droit) : non annoncées
      const t = s.maneuver.type, m = s.maneuver.modifier || 'straight';
      if (t === 'notification' || ((t === 'new name' || t === 'continue') && m === 'straight')) continue;
      steps.push({
        type: s.maneuver.type,
        modifier: s.maneuver.modifier || '',
        name: s.name || s.ref || '',
        exit: s.maneuver.exit,
        location: [s.maneuver.location[1], s.maneuver.location[0]],
        distance: s.distance,
        duration: s.duration,
        mode: s.mode,
      });
    }
    return { coords, distance: r.distance, duration: r.duration, steps, pushing };
  });
}

// Consignes BRouter (voicehints) : [indexPoint, commande, sortie, distanceSuivante, angle].
const BR_CMD = {
  2: ['turn', 'left'], 3: ['turn', 'slight left'], 4: ['turn', 'sharp left'],
  5: ['turn', 'right'], 6: ['turn', 'slight right'], 7: ['turn', 'sharp right'],
  8: ['fork', 'slight left'], 9: ['fork', 'slight right'],
  10: ['turn', 'uturn'], 11: ['turn', 'uturn'], 12: ['turn', 'uturn'],
  14: ['roundabout', 'right'], 15: ['roundabout', 'left'],
  17: ['turn', 'slight left'], 18: ['turn', 'slight right'],
};
const isBikeWay = (tags) => /highway=cycleway|cycleway(:\w+)?=(track|lane|opposite_lane|opposite_track|shared_busway)|bicycle=designated|highway=path[^]*bicycle=(yes|designated)/.test(tags);
// Trottoirs et passages piétons exclus : on compte les vrais sentiers, parcs et rues piétonnes.
const isFootWay = (tags) => /highway=(path|pedestrian|track|steps|living_street|bridleway)/.test(tags)
  || (/highway=footway/.test(tags) && !/footway=(sidewalk|crossing)/.test(tags));

/** Itinéraire BRouter (GeoJSON) → même forme que parseOsrm. */
export function parseBrouter(json, sport = 'bike') {
  const f = json?.features?.[0];
  if (!f) return null;
  const pr = f.properties || {};
  const coords = f.geometry.coordinates.map(([lon, lat]) => [lat, lon]);
  const cum = cumulative(coords);
  const distance = +pr['track-length'] || cum.at(-1);
  // part de l'itinéraire sur pistes cyclables / sentiers, et à pousser le vélo
  let bikeWays = 0, footWays = 0, pushing = 0;
  const msgs = pr.messages || [];
  const di = msgs[0]?.indexOf('Distance') ?? 3, ti = msgs[0]?.indexOf('WayTags') ?? 9;
  for (const row of msgs.slice(1)) {
    const d = +row[di] || 0, tags = String(row[ti] || '');
    if (isBikeWay(tags)) bikeWays += d;
    if (isFootWay(tags)) footWays += d;
    if (/highway=(footway|pedestrian|steps)/.test(tags) && !/bicycle=(yes|designated)/.test(tags)) pushing += d;
  }
  const steps = [];
  for (const h of pr.voicehints || []) {
    const c = BR_CMD[h[1]];
    if (!c || !coords[h[0]]) continue;
    // à pied, les légers changements de direction (trottoirs, traverses) ne sont pas annoncés
    if (sport !== 'bike' && (c[0] === 'fork' || c[1].startsWith('slight'))) continue;
    steps.push({ type: c[0], modifier: c[1], name: '', exit: h[2] || undefined, location: coords[h[0]], distance: h[3], duration: 0 });
  }
  const firstIdx = (pr.voicehints || []).find((h) => BR_CMD[h[1]])?.[0] ?? coords.length - 1;
  steps.unshift({ type: 'depart', modifier: '', name: '', location: coords[0], distance: cum[firstIdx] || 0, duration: 0 });
  steps.push({ type: 'arrive', modifier: '', name: '', location: coords.at(-1), distance: 0, duration: 0 });
  // BRouter suppose un cycliste rapide ; en ville on vise environ 16 km/h en moyenne
  const duration = sport === 'bike' ? Math.max(+pr['total-time'] || 0, distance / 4.4) : distance / FOOT_SPEED[sport];
  return {
    coords, distance, duration, steps, source: 'brouter',
    pushing: sport === 'bike' ? pushing : 0,
    bikeShare: distance ? bikeWays / distance : 0,
    footShare: distance ? footWays / distance : 0,
  };
}

async function brouter(from, to, sport, alt, { signal } = {}) {
  const q = `${from[1].toFixed(6)},${from[0].toFixed(6)}|${to[1].toFixed(6)},${to[0].toFixed(6)}`;
  const url = `${BROUTER}?lonlats=${q}&profile=${BR_PROFILE[sport]}&alternativeidx=${alt}&format=geojson&timode=3`;
  return parseBrouter(await getJSON(url, { signal, timeout: 15000 }), sport);
}

/**
 * Jusqu'à 3 itinéraires (vélo : pistes cyclables d'abord ; à pied : sentiers et parcs d'abord).
 * BRouter en priorité ; si le service ne répond pas, repli sur OSRM.
 */
export async function routesFor(sport, from, to, { signal } = {}) {
  const res = await Promise.allSettled([0, 1, 2].map((i) => brouter(from, to, sport, i, { signal })));
  const ok = res.map((r) => (r.status === 'fulfilled' ? r.value : null));
  if (ok[0]) {
    const routes = [{ ...ok[0], kind: 'best' }];
    for (const r of ok.slice(1)) if (r && r.distance < ok[0].distance * 1.5 && routes.every((x) => overlap(x, r) < 0.85)) routes.push({ ...r, kind: 'alt' });
    return routes;
  }
  if (sport === 'bike') return bikeRoutes(from, to, { signal });
  const r = await footRoute([from, to], { signal });
  if (!r) throw new Error('no-route');
  return [{ ...r, duration: r.distance / FOOT_SPEED[sport], kind: 'best' }];
}

/** Recouvrement (0..1) de deux itinéraires : part des points de b à moins de 25 m de a. */
export function overlap(a, b) {
  const sa = resample(a.coords, 80), sb = resample(b.coords, 80);
  let near = 0;
  for (const p of sb) if (sa.some((q) => haversine(p[0], p[1], q[0], q[1]) < 35)) near++;
  return near / sb.length;
}

/**
 * Jusqu'à 3 itinéraires vélo distincts. OSRM en fournit souvent 1 ou 2 ; on complète en passant
 * par un point décalé de part et d'autre de la ligne droite, puis on écarte les doublons.
 */
export async function bikeRoutes(from, to, { signal } = {}) {
  const q = (pts) => pts.map(([lat, lon]) => `${lon.toFixed(6)},${lat.toFixed(6)}`).join(';');
  const opts = '?alternatives=3&steps=true&geometries=geojson&overview=full';
  const main = parseOsrm(await getJSON(OSRM + q([from, to]) + opts, { signal }));
  if (!main.length) throw new Error('no-route');
  const routes = main.map((r, i) => ({ ...r, kind: i === 0 ? 'best' : 'alt' }));
  if (routes.length < 3) {
    const d = haversine(from[0], from[1], to[0], to[1]);
    const brg = bearing(from[0], from[1], to[0], to[1]);
    const mid = destination(from[0], from[1], brg, d / 2);
    for (const side of [90, -90]) {
      if (routes.length >= 3) break;
      const via = destination(mid[0], mid[1], brg + side, Math.min(3000, Math.max(250, d * 0.18)));
      try {
        const [r] = parseOsrm(await getJSON(OSRM + q([from, via, to]) + '?steps=true&geometries=geojson&overview=full', { signal }));
        if (r && r.distance < routes[0].distance * 1.45 && routes.every((x) => overlap(x, r) < 0.8)) routes.push({ ...r, kind: 'alt' });
      } catch { /* alternative facultative */ }
    }
  }
  return routes;
}

/** Itinéraire unique (recalcul en route). */
export async function reroute(from, to, { signal, heading, sport = 'bike' } = {}) {
  try {
    const r = await brouter(from, to, sport, 0, { signal });
    if (r) return { ...r, kind: 'best' };
  } catch (e) { if (e.name === 'AbortError') throw e; }
  if (sport !== 'bike') {
    const r = await footRoute([from, to], { signal });
    if (!r) throw new Error('no-route');
    return { ...r, duration: r.distance / FOOT_SPEED[sport], kind: 'best' };
  }
  const q = `${from[1].toFixed(6)},${from[0].toFixed(6)};${to[1].toFixed(6)},${to[0].toFixed(6)}`;
  const bearings = heading != null ? `&bearings=${Math.round(heading)},60;` : '';
  const [r] = parseOsrm(await getJSON(OSRM + q + '?steps=true&geometries=geojson&overview=full' + bearings, { signal }));
  if (!r) throw new Error('no-route');
  return { ...r, kind: 'best' };
}

/** Itinéraire à pied (boucle de course planifiée, facultatif). */
export async function footRoute(points, { signal } = {}) {
  const q = points.map(([lat, lon]) => `${lon.toFixed(6)},${lat.toFixed(6)}`).join(';');
  const [r] = parseOsrm(await getJSON(OSRM_FOOT + q + '?steps=true&geometries=geojson&overview=full', { signal }));
  return r;
}

// ------------------------------------------------------------------ adresses
/**
 * Recherche d'adresses et de lieux, AUTOUR de `near` [lat, lon] : on se déplace à pied ou à vélo,
 * donc on cherche d'abord dans un rayon d'environ 50 km, puis 300 km, et on trie par distance.
 */
export async function geocode(text, { near, lang = 'fr', signal } = {}) {
  const fromPhoton = (json) => json.features.map((f) => {
    const p = f.properties;
    const line2 = [p.street && (p.housenumber ? `${p.housenumber} ${p.street}` : p.street), p.city || p.town || p.village || p.district, p.state].filter(Boolean);
    return { name: p.name || line2.shift() || text, detail: line2.filter((x) => x !== p.name).join(', '), lat: f.geometry.coordinates[1], lon: f.geometry.coordinates[0] };
  });
  const box = (r) => [near[1] - r / Math.cos(near[0] * Math.PI / 180), near[0] - r, near[1] + r / Math.cos(near[0] * Math.PI / 180), near[0] + r].map((v) => v.toFixed(4)).join(',');
  const photon = (extra) => {
    const params = new URLSearchParams({ q: text, limit: '10', ...extra });
    if (['de', 'en', 'fr'].includes(lang)) params.set('lang', lang);
    if (near) { params.set('lat', near[0].toFixed(4)); params.set('lon', near[1].toFixed(4)); params.set('location_bias_scale', '0.1'); params.set('zoom', '12'); }
    return getJSON(`${PHOTON}?${params}`, { signal, timeout: 8000 }).then(fromPhoton);
  };
  const byDist = (list) => {
    if (!near) return list;
    for (const r of list) r.dist = haversine(near[0], near[1], r.lat, r.lon);
    return list.sort((x, y) => x.dist - y.dist);
  };
  // une même rue revient en plusieurs tronçons : on n'en garde qu'un
  const dedupe = (list) => list.filter((r, i) => list.findIndex((o) => o.name === r.name && o.detail === r.detail && haversine(o.lat, o.lon, r.lat, r.lon) < 2000) === i);
  try {
    if (!near) return await photon({});
    let res = await photon({ bbox: box(0.45) });        // ~50 km
    if (res.length < 3) res = res.concat(await photon({ bbox: box(2.7) })); // ~300 km
    if (!res.length) res = await photon({});            // rien autour : on élargit au monde
    return dedupe(byDist(res)).slice(0, 8);
  } catch (e) {
    if (signal?.aborted) throw e;
    const p2 = new URLSearchParams({ q: text, format: 'jsonv2', limit: '8', 'accept-language': lang });
    if (near) { p2.set('viewbox', box(0.45)); p2.set('bounded', '1'); }
    const json = await getJSON(`${NOMINATIM}?${p2}`, { signal });
    return byDist(json.map((r) => ({ name: r.name || r.display_name.split(',')[0], detail: r.display_name.split(',').slice(1, 4).join(',').trim(), lat: +r.lat, lon: +r.lon })));
  }
}

// ------------------------------------------------------------------ lieux partagés
/**
 * Comprend un lieu partagé depuis Google Maps ou Plans (Apple) : lien seul, ou texte « Nom / adresse / lien ».
 * Renvoie { lat, lon, name } si le lien contient des coordonnées, sinon { query, name } à chercher.
 */
export function parseShared(text) {
  const raw = String(text || '').trim();
  const urlM = raw.match(/https?:\/\/\S+/);
  const lines = raw.replace(/https?:\/\/\S+/g, '').split(/\n|\r/).map((l) => l.trim()).filter(Boolean);
  let name = lines[0] || '';
  if (urlM) {
    let u = null;
    try { u = new URL(urlM[0]); } catch { /* lien illisible */ }
    if (u) {
      const num = '(-?\\d+(?:\\.\\d+)?)';
      const pair = (str) => { const m = new RegExp(`^${num},\\s*${num}$`).exec(str || ''); return m ? [+m[1], +m[2]] : null; };
      const q = u.searchParams;
      // Plans (Apple) : ll=, coordinate=, sll= ; nom dans q= ou name=
      let c = pair(q.get('ll')) || pair(q.get('coordinate')) || pair(q.get('sll'));
      if (!name) name = q.get('name') || q.get('q') || '';
      // Google : !3dLAT!4dLON (lieu exact), /@LAT,LON, ?q=LAT,LON, query=LAT,LON
      const d34 = /!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/.exec(u.href);
      if (!c && d34) c = [+d34[1], +d34[2]];
      const at = /@(-?\d+\.\d+),(-?\d+\.\d+)/.exec(u.pathname);
      if (!c && at) c = [+at[1], +at[2]];
      if (!c) c = pair(q.get('q')) || pair(q.get('query')) || pair(q.get('daddr')) || pair(q.get('destination'));
      const placeName = /\/place\/([^/@]+)/.exec(u.pathname);
      if (!name && placeName) name = decodeURIComponent(placeName[1].replace(/\+/g, ' '));
      if (c && Math.abs(c[0]) <= 90 && Math.abs(c[1]) <= 180) return { lat: c[0], lon: c[1], name: name || '' };
      if (!lines.length) {
        const qq = q.get('q') || q.get('query') || q.get('address') || q.get('daddr');
        if (qq) return { query: qq, name: qq };
      }
    }
  }
  if (!lines.length) return null;
  // texte partagé sans coordonnées : nom + adresse ; on cherche l'adresse (plus fiable que le nom)
  const query = lines.length > 1 ? lines.slice(1).join(', ') : lines[0];
  return { query, name };
}

/** Lien pour voir un lieu dans Google Maps ou Plans (détails, avis, horaires). */
export function mapsLinks(d) {
  const label = [d.name, d.detail].filter(Boolean).join(', ');
  return {
    google: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(label || `${d.lat},${d.lon}`)}`,
    apple: `https://maps.apple.com/?q=${encodeURIComponent(d.name || '')}&ll=${d.lat.toFixed(6)},${d.lon.toFixed(6)}`,
  };
}

// ------------------------------------------------------------------ altitude
/** Altitudes du modèle de terrain pour une liste [[lat,lon]] (par lots de 100). */
export async function elevations(coords, { signal } = {}) {
  const out = [];
  for (let i = 0; i < coords.length; i += 100) {
    const chunk = coords.slice(i, i + 100);
    const lat = chunk.map((c) => c[0].toFixed(5)).join(',');
    const lon = chunk.map((c) => c[1].toFixed(5)).join(',');
    const json = await getJSON(`${ELEV}?latitude=${lat}&longitude=${lon}`, { signal });
    out.push(...json.elevation);
  }
  return out;
}

/** Profil d'altitude d'un itinéraire : n échantillons {d, alt}, montée et descente totales. */
export async function routeProfile(coords, n = 100, { signal } = {}) {
  const samples = resample(coords, n);
  const alts = await elevations(samples.map((s) => [s[0], s[1]]), { signal });
  let gain = 0, loss = 0;
  for (let i = 1; i < alts.length; i++) {
    const d = alts[i] - alts[i - 1];
    if (d > 0) gain += d; else loss -= d;
  }
  return { d: samples.map((s) => s[2]), alt: alts, gain, loss };
}

/**
 * Altitudes corrigées d'une trace enregistrée : on interroge le modèle de terrain sur ≤ 300 points
 * régulièrement espacés, puis on interpole pour chaque point de la trace.
 */
export async function correctTrackElevation(points, { latI = 1, lonI = 2, distI = 4, signal } = {}) {
  if (points.length < 2) return null;
  const total = points[points.length - 1][distI];
  const n = Math.max(2, Math.min(300, Math.round(total / 15)));
  const idx = [];
  for (let k = 0; k < n; k++) {
    const target = (total * k) / (n - 1);
    let lo = 0, hi = points.length - 1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (points[m][distI] < target) lo = m + 1; else hi = m; }
    idx.push(lo);
  }
  const alts = await elevations(idx.map((i) => [points[i][latI], points[i][lonI]]), { signal });
  const out = new Array(points.length);
  let k = 0;
  for (let i = 0; i < points.length; i++) {
    while (k < idx.length - 2 && idx[k + 1] <= i) k++;
    const a = idx[k], b = idx[k + 1];
    const f = b === a ? 0 : (points[i][distI] - points[a][distI]) / ((points[b][distI] - points[a][distI]) || 1);
    out[i] = alts[k] + Math.max(0, Math.min(1, f)) * (alts[k + 1] - alts[k]);
  }
  return out;
}

// ------------------------------------------------------------------ météo
export async function weather(lat, lon, { signal } = {}) {
  const url = `${WEATHER}?latitude=${lat.toFixed(3)}&longitude=${lon.toFixed(3)}&current=temperature_2m,apparent_temperature,wind_speed_10m,wind_direction_10m,weather_code,precipitation&wind_speed_unit=kmh`;
  const json = await getJSON(url, { signal, timeout: 8000 });
  const c = json.current;
  return { temp: c.temperature_2m, feels: c.apparent_temperature, wind: c.wind_speed_10m, windDir: c.wind_direction_10m, code: c.weather_code, rain: c.precipitation };
}

/** Part d'un itinéraire face au vent (0..1) : utile pour choisir entre deux alternatives. */
export function headwindShare(coords, windFrom) {
  const cum = cumulative(coords);
  let head = 0;
  for (let i = 1; i < coords.length; i++) {
    const b = bearing(coords[i - 1][0], coords[i - 1][1], coords[i][0], coords[i][1]);
    const diff = Math.abs(((b - windFrom + 540) % 360) - 180);
    if (diff < 60) head += cum[i] - cum[i - 1];
  }
  return cum[cum.length - 1] ? head / cum[cum.length - 1] : 0;
}
