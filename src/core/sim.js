// Simulateur de GPS : sert aux tests, à la démonstration et à « Essayer sans sortir ».
// Produit des points réalistes (bruit de précision, arrêts aux feux, collines) le long d'un tracé.

import { destination, cumulative, haversine, bearing } from './geo.js';

/** Générateur pseudo-aléatoire reproductible (mulberry32). */
export function rng(seed = 1) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const gauss = (r) => Math.sqrt(-2 * Math.log(r() || 1e-9)) * Math.cos(2 * Math.PI * r());

/** Boucle douce (forme de parc) de périmètre ~`perimeter` m autour d'un centre. */
export function loopPath(lat, lon, perimeter = 1600, n = 120) {
  const out = [];
  const rx = perimeter / (2 * Math.PI) * 1.25, ry = perimeter / (2 * Math.PI) * 0.75;
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * 2 * Math.PI;
    const wob = 1 + 0.08 * Math.sin(3 * a);
    const x = rx * Math.cos(a) * wob, y = ry * Math.sin(a) * wob;
    const p = destination(lat, lon, 90, x);
    out.push(destination(p[0], p[1], 0, y));
  }
  return out;
}

/** Tracé urbain en escalier (rues à angle droit) de `blocks` pâtés de `block` m. */
export function gridPath(lat, lon, blocks = 30, block = 180, seed = 3) {
  const r = rng(seed);
  const out = [[lat, lon]];
  let cur = [lat, lon];
  let dir = r() < 0.5 ? 0 : 90;
  for (let i = 0; i < blocks; i++) {
    if (r() < 0.35) dir = dir === 0 ? 90 : 0;
    cur = destination(cur[0], cur[1], dir, block);
    out.push(cur);
  }
  return out;
}

/**
 * Produit des points GPS le long de `path` à la vitesse `speed` (m/s).
 * options : stops [{at: m, duration: s}], hz (fréquence), accuracy (m), hills (amplitude m), seed, t0.
 */
export function simulate(path, { speed = 3, stops = [], hz = 1, accuracy = 6, hills = 15, seed = 7, t0 = Date.UTC(2026, 11, 14, 13, 0, 0), jitter = 0.12, baseAlt = 40 } = {}) {
  const r = rng(seed);
  const cum = cumulative(path);
  const total = cum[cum.length - 1];
  const fixes = [];
  let d = 0, t = t0, j = 0, ex = 0, ey = 0;
  const pending = stops.slice().sort((a, b) => a.at - b.at);
  const dt = 1 / hz;
  let v = speed;
  while (d < total) {
    if (pending.length && d >= pending[0].at) {
      const s = pending.shift();
      for (let k = 0; k < s.duration * hz; k++) { t += dt * 1000; fixes.push(fixAt(d)); }
      continue;
    }
    v += (speed - v) * 0.2 + gauss(r) * speed * jitter * 0.3;
    v = Math.max(speed * 0.5, Math.min(speed * 1.5, v));
    d = Math.min(total, d + v * dt);
    t += dt * 1000;
    fixes.push(fixAt(d, v));
  }
  return fixes;

  function fixAt(dist, sp = 0) {
    while (j < path.length - 2 && cum[j + 1] < dist) j++;
    const seg = cum[j + 1] - cum[j] || 1;
    const f = Math.min(1, Math.max(0, (dist - cum[j]) / seg));
    const lat = path[j][0] + f * (path[j + 1][0] - path[j][0]);
    const lon = path[j][1] + f * (path[j + 1][1] - path[j][1]);
    const acc = Math.max(3, accuracy + gauss(r) * 1.5);
    // bruit corrélé (le GPS dérive lentement plutôt que de sauter au hasard)
    ex = 0.85 * ex + gauss(r) * acc * 0.18; ey = 0.85 * ey + gauss(r) * acc * 0.18;
    const n0 = destination(lat, lon, 90, ex);
    const n = destination(n0[0], n0[1], 0, ey);
    const alt = baseAlt + hills * Math.sin(dist / 700) + hills * 0.4 * Math.sin(dist / 230) + gauss(r) * 1.2;
    return { t, lat: n[0], lon: n[1], accuracy: acc, altitude: alt, altitudeAccuracy: 5, speed: sp ? Math.max(0, sp + gauss(r) * 0.2) : 0.05 * r(), heading: null };
  }
}

/** Répète un tracé `laps` fois (boucle). */
export const repeatPath = (path, laps) => Array.from({ length: laps }, (_, i) => (i ? path.slice(1) : path)).flat();

/** Aller-retour. */
export const outAndBack = (path) => [...path, ...path.slice(0, -1).reverse()];

export { haversine, bearing };
