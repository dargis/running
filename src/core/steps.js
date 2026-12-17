// Podomètre par accéléromètre : détection des pics de la norme de l'accélération.
//
// Le téléphone ne donne pas accès à son podomètre aux applications web ; on compte donc les pas
// nous-mêmes : chaque pas produit un pic d'accélération verticale. Filtre passe-bas, seuil adaptatif
// (moyenne + k × écart-type récent) et intervalle minimal entre deux pas (250 ms, soit 240 pas/min max).

export class StepDetector {
  constructor({ minInterval = 250, maxInterval = 2000, k = 0.6, minDelta = 0.9 } = {}) {
    Object.assign(this, { minInterval, maxInterval, k, minDelta });
    this.steps = 0;
    this.lp = null;
    this.prev = null;
    this.rising = false;
    this.lastStep = -Infinity;
    this.win = [];
    this.recent = []; // instants des derniers pas (cadence)
  }
  /** Ajoute une mesure (m/s², norme incluant la gravité) ; renvoie true si un pas est détecté. */
  push(mag, t) {
    this.lp = this.lp == null ? mag : this.lp + 0.35 * (mag - this.lp);
    const v = this.lp;
    this.win.push(v);
    if (this.win.length > 50) this.win.shift();
    let step = false;
    if (this.prev != null) {
      if (v > this.prev) this.rising = true;
      else if (this.rising && v < this.prev) {
        // sommet en `prev`
        this.rising = false;
        const m = this.win.reduce((s, x) => s + x, 0) / this.win.length;
        const sd = Math.sqrt(this.win.reduce((s, x) => s + (x - m) ** 2, 0) / this.win.length);
        const peak = this.prev;
        if (peak > m + Math.max(this.k * sd, this.minDelta / 2) && peak - m > this.minDelta * 0.5 && t - this.lastStep >= this.minInterval) {
          this.steps++;
          this.lastStep = t;
          this.recent.push(t);
          if (this.recent.length > 20) this.recent.shift();
          step = true;
        }
      }
    }
    this.prev = v;
    return step;
  }
  /** Cadence (pas/min) sur les 10 dernières secondes. */
  cadence(now) {
    const r = this.recent.filter((t) => now - t < 10000);
    if (r.length < 4) return 0;
    return ((r.length - 1) / ((r[r.length - 1] - r[0]) / 1000)) * 60;
  }
}

/**
 * Estimation des pas sans capteur. Marche : distance / foulée (0,415 × taille).
 * Course : cadence typique selon la vitesse (≈ 150 à 190 pas/min) × temps en mouvement.
 */
export function estimateSteps(distance, sport, heightCm = 175, speed = 0, movingTime = 0) {
  const h = heightCm / 100;
  if (sport === 'walk' || !movingTime) return Math.round(distance / (sport === 'walk' ? 0.415 * h : 0.65 * h));
  const kmh = speed * 3.6;
  const cadence = Math.max(150, Math.min(190, 140 + 2.6 * kmh));
  return Math.round((cadence * movingTime) / 60);
}
