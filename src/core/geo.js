// Géométrie terrestre : distances, caps, projections, simplification.
// Toutes les fonctions sont pures (testées sous Node).

export const R = 6371008.8; // rayon moyen de la Terre (m)
const rad = (d) => (d * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;

/** Distance du grand cercle entre deux points (m). */
export function haversine(lat1, lon1, lat2, lon2) {
  const dLat = rad(lat2 - lat1);
  const dLon = rad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Cap initial de 1 vers 2, en degrés [0, 360). */
export function bearing(lat1, lon1, lat2, lon2) {
  const y = Math.sin(rad(lon2 - lon1)) * Math.cos(rad(lat2));
  const x = Math.cos(rad(lat1)) * Math.sin(rad(lat2)) - Math.sin(rad(lat1)) * Math.cos(rad(lat2)) * Math.cos(rad(lon2 - lon1));
  return (deg(Math.atan2(y, x)) + 360) % 360;
}

/** Point situé à `dist` mètres dans la direction `brg` (degrés). */
export function destination(lat, lon, brg, dist) {
  const d = dist / R, b = rad(brg), p1 = rad(lat), l1 = rad(lon);
  const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(b));
  const l2 = l1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
  return [deg(p2), ((deg(l2) + 540) % 360) - 180];
}

/** Projection locale équirectangulaire (m) autour d'une origine : suffisante à l'échelle d'une sortie. */
export function localProjector(lat0, lon0) {
  const kx = (Math.PI / 180) * R * Math.cos(rad(lat0));
  const ky = (Math.PI / 180) * R;
  return {
    toXY: (lat, lon) => [(lon - lon0) * kx, (lat - lat0) * ky],
    toLatLon: (x, y) => [lat0 + y / ky, lon0 + x / kx],
  };
}

/** Plus courte distance d'un point à un segment [a,b] dans le plan, et paramètre t∈[0,1] du projeté. */
export function pointSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  const x = ax + t * dx, y = ay + t * dy;
  return { d: Math.hypot(px - x, py - y), t, x, y };
}

/** Longueurs cumulées le long d'une polyligne [[lat,lon],…] (m). */
export function cumulative(coords) {
  const out = new Float64Array(coords.length);
  for (let i = 1; i < coords.length; i++) {
    out[i] = out[i - 1] + haversine(coords[i - 1][0], coords[i - 1][1], coords[i][0], coords[i][1]);
  }
  return out;
}

/**
 * Accroche un point à une polyligne. Cherche autour de `hint` (indice du segment précédent) puis partout.
 * Renvoie { d: écart (m), index: segment, along: distance parcourue le long de la ligne (m), lat, lon }.
 */
export function snapToLine(lat, lon, coords, cum, hint = 0, window = 60) {
  if (coords.length < 2) return null;
  const proj = localProjector(lat, lon);
  let best = null;
  const scan = (from, to) => {
    for (let i = Math.max(0, from); i < Math.min(coords.length - 1, to); i++) {
      const [ax, ay] = proj.toXY(coords[i][0], coords[i][1]);
      const [bx, by] = proj.toXY(coords[i + 1][0], coords[i + 1][1]);
      const r = pointSegment(0, 0, ax, ay, bx, by);
      if (!best || r.d < best.d) {
        const seg = cum[i + 1] - cum[i];
        const [la, lo] = proj.toLatLon(r.x, r.y);
        best = { d: r.d, index: i, along: cum[i] + r.t * seg, lat: la, lon: lo };
      }
    }
  };
  scan(hint - 5, hint + window);
  if (!best || best.d > 50) scan(0, coords.length);
  return best;
}

/** Simplification Douglas-Peucker (tolérance en m) ; renvoie les indices conservés. */
export function simplifyIdx(coords, tol = 5) {
  const n = coords.length;
  if (n < 3) return [...Array(n).keys()];
  const proj = localProjector(coords[0][0], coords[0][1]);
  const xy = coords.map((c) => proj.toXY(c[0], c[1]));
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let maxD = 0, idx = -1;
    for (let i = a + 1; i < b; i++) {
      const d = pointSegment(xy[i][0], xy[i][1], xy[a][0], xy[a][1], xy[b][0], xy[b][1]).d;
      if (d > maxD) { maxD = d; idx = i; }
    }
    if (maxD > tol && idx > 0) { keep[idx] = 1; stack.push([a, idx], [idx, b]); }
  }
  const out = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(i);
  return out;
}

/** Échantillonne `n` points régulièrement espacés le long d'une polyligne. */
export function resample(coords, n) {
  const cum = cumulative(coords);
  const total = cum[cum.length - 1];
  const out = [];
  let j = 0;
  for (let k = 0; k < n; k++) {
    const target = n === 1 ? 0 : (total * k) / (n - 1);
    while (j < coords.length - 2 && cum[j + 1] < target) j++;
    const seg = cum[j + 1] - cum[j] || 1;
    const t = Math.max(0, Math.min(1, (target - cum[j]) / seg));
    out.push([coords[j][0] + t * (coords[j + 1][0] - coords[j][0]), coords[j][1] + t * (coords[j + 1][1] - coords[j][1]), target]);
  }
  return out;
}

/** Boîte englobante [[minLon,minLat],[maxLon,maxLat]] d'une liste [[lat,lon],…]. */
export function bounds(coords) {
  let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
  for (const [lat, lon] of coords) {
    if (lon < a) a = lon; if (lat < b) b = lat;
    if (lon > c) c = lon; if (lat > d) d = lat;
  }
  return [[a, b], [c, d]];
}

/** Différence d'angle signée la plus courte (degrés, -180..180). */
export const angleDiff = (a, b) => ((b - a + 540) % 360) - 180;
