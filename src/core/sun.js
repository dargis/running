// Lever et coucher du soleil (algorithme de la NOAA, précision d'environ une minute).
// Sert au thème « Soleil » : clair le jour, sombre la nuit, selon l'endroit où l'on est.

const rad = Math.PI / 180;

/**
 * Heures de lever et de coucher (en ms epoch) pour le jour de `date` à (lat, lon).
 * Renvoie { rise, set } ; en été polaire rise = -Infinity, en nuit polaire rise = set = null.
 */
export function sunTimes(date, lat, lon) {
  const d0 = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  const n = Math.ceil(d0 / 86400000 + 2440587.5 - 2451545.0 + 0.0008); // jours depuis J2000 (midi)
  const jStar = n - lon / 360;
  const M = (357.5291 + 0.98560028 * jStar) % 360;
  const C = 1.9148 * Math.sin(M * rad) + 0.02 * Math.sin(2 * M * rad) + 0.0003 * Math.sin(3 * M * rad);
  const L = (M + C + 180 + 102.9372) % 360;
  const jTransit = 2451545.0 + jStar + 0.0053 * Math.sin(M * rad) - 0.0069 * Math.sin(2 * L * rad);
  const decl = Math.asin(Math.sin(L * rad) * Math.sin(23.4397 * rad));
  const cosH = (Math.sin(-0.833 * rad) - Math.sin(lat * rad) * Math.sin(decl)) / (Math.cos(lat * rad) * Math.cos(decl));
  if (cosH < -1) return { rise: -Infinity, set: Infinity };
  if (cosH > 1) return { rise: null, set: null };
  const H = Math.acos(cosH) / rad;
  const toMs = (j) => (j - 2440587.5) * 86400000;
  return { rise: toMs(jTransit - H / 360), set: toMs(jTransit + H / 360) };
}

/**
 * Fait-il assez clair dehors ? `margin` (ms) prolonge le jour avant le lever et après le coucher :
 * le ciel est déjà clair environ une heure avant le lever et le reste une heure après le coucher.
 */
export function isDaylight(now, lat, lon, margin = 3600000) {
  const { rise, set } = sunTimes(new Date(now), lat, lon);
  if (rise == null) return false;
  return now >= rise - margin && now < set + margin;
}
