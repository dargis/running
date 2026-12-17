// Filtres de signal pour le GPS.

/**
 * Filtre de Kalman simple sur la position (latitude, longitude), dont la variance de mesure
 * vient de la précision annoncée par le téléphone. q = vitesse de variation attendue (m/s) :
 * plus elle est faible, plus la trace est lissée.
 */
export class KalmanLatLon {
  constructor(q = 3) { this.q = q; this.reset(); }
  reset() { this.variance = -1; this.lat = 0; this.lon = 0; this.t = 0; }
  process(lat, lon, accuracy, t) {
    const acc = Math.max(accuracy || 10, 1);
    if (this.variance < 0) {
      this.lat = lat; this.lon = lon; this.t = t; this.variance = acc * acc;
    } else {
      const dt = Math.max(0, (t - this.t) / 1000);
      if (dt > 0) { this.variance += dt * this.q * this.q; this.t = t; }
      const k = this.variance / (this.variance + acc * acc);
      this.lat += k * (lat - this.lat);
      this.lon += k * (lon - this.lon);
      this.variance = (1 - k) * this.variance;
    }
    return { lat: this.lat, lon: this.lon, sigma: Math.sqrt(this.variance) };
  }
}

/** Moyenne mobile exponentielle dépendante du temps (constante de temps tau en s). */
export class Ema {
  constructor(tau) { this.tau = tau; this.v = null; this.t = 0; }
  push(x, t) {
    if (this.v == null) { this.v = x; this.t = t; return x; }
    const dt = Math.max(0, (t - this.t) / 1000);
    const a = 1 - Math.exp(-dt / this.tau);
    this.v += a * (x - this.v); this.t = t;
    return this.v;
  }
  reset() { this.v = null; }
}

/**
 * Cumul du dénivelé avec hystérésis : une montée n'est comptée que lorsqu'elle dépasse `threshold` m
 * depuis le dernier creux (idem pour la descente). Élimine le bruit d'altitude du GPS.
 */
export class ElevationCounter {
  constructor(threshold = 4) { this.th = threshold; this.gain = 0; this.loss = 0; this.ref = null; this.dir = 0; }
  push(alt) {
    if (alt == null || !Number.isFinite(alt)) return;
    if (this.ref == null) { this.ref = alt; return; }
    const d = alt - this.ref;
    if (d >= this.th) { this.gain += d; this.ref = alt; }
    else if (d <= -this.th) { this.loss -= d; this.ref = alt; }
  }
}

/** Gain et perte de dénivelé d'une série d'altitudes. */
export function elevationTotals(alts, threshold = 4) {
  const c = new ElevationCounter(threshold);
  for (const a of alts) c.push(a);
  return { gain: c.gain, loss: c.loss };
}

/** Lissage par moyenne centrée (fenêtre en nombre de points), en ignorant les valeurs nulles. */
export function smooth(values, half = 3) {
  const out = new Array(values.length);
  for (let i = 0; i < values.length; i++) {
    let s = 0, n = 0;
    for (let j = Math.max(0, i - half); j <= Math.min(values.length - 1, i + half); j++) {
      if (values[j] != null && Number.isFinite(values[j])) { s += values[j]; n++; }
    }
    out[i] = n ? s / n : null;
  }
  return out;
}
