// Analyse d'une activité terminée : découpage, passages répétés, tours, meilleurs efforts, conseils.
// Pur et testable sous Node.

import { haversine, localProjector } from './geo.js';
import { smooth, elevationTotals } from './filters.js';
import { T, LAT, LON, ALT, DIST, SPD, FLAGS, HR, F_MOVING, F_GAP } from './tracker.js';

/** Fractionnement par tranche de `step` mètres à partir des points. */
export function computeSplits(points, step = 1000, alts = null) {
  const out = [];
  if (points.length < 2) return out;
  let refI = 0, next = step, movingAcc = 0, gainAcc = 0, lastAlt = alts ? alts[0] : points[0][ALT];
  let refAlt = lastAlt;
  for (let i = 1; i < points.length; i++) {
    const p = points[i], q = points[i - 1];
    const dt = (p[T] - q[T]) / 1000;
    if (p[FLAGS] & F_MOVING) movingAcc += dt;
    const a = alts ? alts[i] : p[ALT];
    if (a != null && refAlt != null) {
      if (a - refAlt >= 3) { gainAcc += a - refAlt; refAlt = a; } else if (refAlt - a >= 3) refAlt = a;
    } else if (a != null) refAlt = a;
    while (p[DIST] >= next) {
      // interpolation du temps de passage exact au kilomètre
      const span = p[DIST] - q[DIST] || 1;
      const f = (next - q[DIST]) / span;
      const tCross = q[T] + f * (p[T] - q[T]);
      const over = (1 - f) * dt;
      const moving = movingAcc - ((p[FLAGS] & F_MOVING) ? over : 0);
      out.push({ index: out.length + 1, distance: step, moving, elapsed: (tCross - points[refI][T]) / 1000, gain: gainAcc, partial: false, tEnd: tCross });
      movingAcc = (p[FLAGS] & F_MOVING) ? over : 0;
      gainAcc = 0;
      refI = i;
      next += step;
    }
  }
  const last = points[points.length - 1];
  const rest = last[DIST] - (next - step);
  if (rest > 1) out.push({ index: out.length + 1, distance: rest, moving: movingAcc, elapsed: (last[T] - points[refI][T]) / 1000, gain: gainAcc, partial: true });
  return out;
}

/**
 * Passages : pour chaque point, combien de fois on est déjà passé à cet endroit (1 = première fois).
 * Un passage antérieur compte s'il est à moins de `radius` m et à plus de `minSep` m en arrière sur la trace.
 */
export function computePasses(points, { radius = 18, minSep = 120 } = {}) {
  const n = points.length;
  const passes = new Uint8Array(n).fill(1);
  if (n < 3) return passes;
  const proj = localProjector(points[0][LAT], points[0][LON]);
  const cell = radius;
  const grid = new Map();
  const xy = points.map((p) => proj.toXY(p[LAT], p[LON]));
  const key = (cx, cy) => cx * 100003 + cy;
  for (let i = 0; i < n; i++) {
    const [x, y] = xy[i];
    const cx = Math.floor(x / cell), cy = Math.floor(y / cell);
    const near = [];
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      const bucket = grid.get(key(cx + dx, cy + dy));
      if (!bucket) continue;
      for (const j of bucket) {
        if (points[i][DIST] - points[j][DIST] < minSep) continue;
        if (Math.hypot(xy[j][0] - x, xy[j][1] - y) <= radius) near.push(points[j][DIST]);
      }
    }
    if (near.length) {
      near.sort((a, b) => a - b);
      let groups = 1;
      for (let k = 1; k < near.length; k++) if (near[k] - near[k - 1] > minSep / 2) groups++;
      passes[i] = Math.min(255, 1 + groups);
    }
    const k = key(cx, cy);
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k).push(i);
  }
  return passes;
}

/**
 * Tours : retours au point de départ (ou à un point de passage répété) après s'en être éloigné.
 * Renvoie la liste des tours {index, startI, endI, distance, time} ; vide si le parcours n'est pas une boucle répétée.
 */
export function computeLaps(points, { radius = 30, minLap = 300 } = {}) {
  if (points.length < 10) return [];
  const s = points[0];
  const laps = [];
  let away = false, lapStart = 0;
  for (let i = 1; i < points.length; i++) {
    const d = haversine(s[LAT], s[LON], points[i][LAT], points[i][LON]);
    if (!away && d > radius * 2) away = true;
    if (away && d <= radius && points[i][DIST] - points[lapStart][DIST] >= minLap) {
      // point le plus proche du départ dans le voisinage immédiat
      let best = i, bestD = d;
      for (let j = i + 1; j < Math.min(points.length, i + 15); j++) {
        const dj = haversine(s[LAT], s[LON], points[j][LAT], points[j][LON]);
        if (dj < bestD) { best = j; bestD = dj; }
      }
      laps.push(lapOf(points, laps.length + 1, lapStart, best));
      lapStart = best; away = false; i = best;
    }
  }
  if (laps.length === 0) return [];
  const last = points.length - 1;
  if (points[last][DIST] - points[lapStart][DIST] > 50) laps.push({ ...lapOf(points, laps.length + 1, lapStart, last), partial: true });
  return laps;
}
function lapOf(points, index, a, b) {
  return { index, startI: a, endI: b, distance: points[b][DIST] - points[a][DIST], time: (points[b][T] - points[a][T]) / 1000 };
}

/** Meilleur temps sur une distance donnée (fenêtre glissante), ou null. */
export function bestEffort(points, dist) {
  if (!points.length || points[points.length - 1][DIST] < dist) return null;
  let best = Infinity, j = 0;
  for (let i = 0; i < points.length; i++) {
    while (j < points.length && points[j][DIST] - points[i][DIST] < dist) j++;
    if (j >= points.length) break;
    const p = points[j], q = points[j - 1];
    const span = p[DIST] - q[DIST] || 1;
    const f = (points[i][DIST] + dist - q[DIST]) / span;
    const tEnd = q[T] + f * (p[T] - q[T]);
    const time = (tEnd - points[i][T]) / 1000;
    if (time > 0 && time < best) best = time;
  }
  return Number.isFinite(best) ? best : null;
}

export const EFFORTS = {
  walk: [1000, 5000, 10000],
  run: [1000, 5000, 10000, 21097.5, 42195],
  bike: [5000, 10000, 20000, 40000, 100000],
};

/** Séries pour les graphiques (x = distance en m), allégées à ~maxN points. */
export function chartSeries(points, alts = null, maxN = 400, zeroStops = false) {
  const n = points.length;
  const stride = Math.max(1, Math.floor(n / maxN));
  const speeds = smooth(points.map((p) => ((p[FLAGS] & F_MOVING) ? p[SPD] : (zeroStops ? 0 : null))), Math.max(6, Math.round(stride * 2)));
  const altsS = smooth((alts || points.map((p) => p[ALT])), 3);
  const hr = points.map((p) => p[HR] ?? null);
  const out = { dist: [], speed: [], alt: [], hr: [], t: [] };
  for (let i = 0; i < n; i += stride) {
    out.dist.push(points[i][DIST]);
    out.speed.push(speeds[i]);
    out.alt.push(altsS[i]);
    out.hr.push(hr[i]);
    out.t.push(points[i][T]);
  }
  return out;
}

/** Valeurs par point pour colorier la trace. */
export function colorValues(points, mode, { alts = null, passes = null } = {}) {
  if (mode === 'passes') return passes ? Array.from(passes) : Array.from(computePasses(points));
  if (mode === 'alt') return smooth(alts || points.map((p) => p[ALT]), 3);
  if (mode === 'hr') return points.map((p) => p[HR] ?? null);
  return smooth(points.map((p) => ((p[FLAGS] & F_MOVING) ? p[SPD] : 0)), 4);
}

/** Totaux de dénivelé à partir d'altitudes corrigées (modèle de terrain) ou GPS. */
export function elevation(points, alts = null) {
  const a = alts || points.map((p) => p[ALT]);
  const valid = a.filter((x) => x != null && Number.isFinite(x));
  if (!valid.length) return { gain: 0, loss: 0, min: null, max: null };
  const { gain, loss } = elevationTotals(smooth(a, 2), alts ? 2 : 4);
  return { gain, loss, min: Math.min(...valid), max: Math.max(...valid) };
}

/** Coefficient de variation (régularité des fractions). */
export function variation(values) {
  if (values.length < 2) return 0;
  const m = values.reduce((s, v) => s + v, 0) / values.length;
  const sd = Math.sqrt(values.reduce((s, v) => s + (v - m) ** 2, 0) / values.length);
  return m ? sd / m : 0;
}

/**
 * Conseils pédagogiques tirés des données : renvoie des clés de traduction et leurs paramètres.
 * L'interface les affiche sous forme de cartes « Ce que dit ta sortie ».
 */
export function insights(act, an) {
  const out = [];
  const full = an.splits.filter((s) => !s.partial);
  if (full.length >= 3) {
    const half = Math.floor(full.length / 2);
    const first = full.slice(0, half).reduce((s, x) => s + x.moving, 0) / half;
    const second = full.slice(-half).reduce((s, x) => s + x.moving, 0) / half;
    if (second < first * 0.985) out.push({ key: 'negativeSplit', tone: 'good', params: { pct: Math.round((1 - second / first) * 100) } });
    else if (second > first * 1.06) out.push({ key: 'positiveSplit', tone: 'tip', params: { pct: Math.round((second / first - 1) * 100) } });
    const cv = variation(full.map((s) => s.moving));
    if (cv < 0.04) out.push({ key: 'steady', tone: 'good', params: { cv: (cv * 100).toFixed(1) } });
  }
  if (act.sport === 'bike' && act.stats.stopped > 60) {
    const lost = act.stats.elapsed > 0 ? act.stats.stopped / act.stats.elapsed : 0;
    out.push({ key: 'stopsCost', tone: 'info', params: { count: act.stats.stopCount, pct: Math.round(lost * 100) } });
  }
  if (an.laps.length >= 2) out.push({ key: 'laps', tone: 'info', params: { count: an.laps.filter((l) => !l.partial).length } });
  if (act.steps && !act.stepsEstimated && act.stats.moving > 120 && act.sport !== 'bike') {
    const cad = act.steps / (act.stats.moving / 60);
    if (act.sport === 'run' && cad < 160) out.push({ key: 'cadenceLow', tone: 'tip', params: { cad: Math.round(cad) } });
    if (act.sport === 'run' && cad >= 170) out.push({ key: 'cadenceGood', tone: 'good', params: { cad: Math.round(cad) } });
    if (act.sport === 'walk' && cad >= 100) out.push({ key: 'briskWalk', tone: 'good', params: { cad: Math.round(cad) } });
  }
  if (an.elevation.gain > 0 && act.stats.distance > 0) {
    const perKm = an.elevation.gain / (act.stats.distance / 1000);
    if (perKm >= 15) out.push({ key: 'hilly', tone: 'info', params: { m: Math.round(perKm) } });
  }
  if (act.gapCount > 0) out.push({ key: 'gaps', tone: 'warn', params: { count: act.gapCount } });
  return out;
}

/** Analyse complète. */
export function analyze(act) {
  const pts = act.points;
  const alts = act.demAlts && act.demAlts.length === pts.length ? act.demAlts : null;
  const step = act.sport === 'bike' ? 5000 : 1000;
  const an = {
    splits: computeSplits(pts, step, alts),
    kmSplits: act.sport === 'bike' ? computeSplits(pts, 1000, alts) : null,
    passes: computePasses(pts),
    laps: computeLaps(pts),
    series: chartSeries(pts, alts, 400, act.sport === 'bike'),
    elevation: elevation(pts, alts),
    efforts: {},
  };
  for (const d of EFFORTS[act.sport] || []) {
    const b = bestEffort(pts, d);
    if (b) an.efforts[d] = b;
  }
  an.maxPasses = an.passes.reduce((m, v) => Math.max(m, v), 1);
  an.gapCount = pts.filter((p) => p[FLAGS] & F_GAP).length;
  an.insights = insights({ ...act, gapCount: an.gapCount }, an);
  return an;
}
