// Enregistreur d'activité : transforme le flux GPS brut en mesures fiables.
//
// Chaîne de traitement d'un point GPS :
//   1. rejet si la précision annoncée est mauvaise (> maxAccuracy) ;
//   2. rejet des sauts impossibles (vitesse implicite > maxSpeed du sport) ;
//   3. lissage de Kalman ;
//   4. détection « en mouvement / arrêté » avec hystérésis (évite la distance fantôme à l'arrêt) ;
//   5. cumul de la distance, du temps en mouvement, des arrêts, du dénivelé et de l'énergie.
//
// Le module est pur : aucune dépendance au navigateur (testé sous Node).

import { haversine, bearing } from './geo.js';
import { KalmanLatLon, Ema, ElevationCounter } from './filters.js';
import { kcalPerSec, restKcalPerSec, bikePower } from './energy.js';

export const SPORTS = {
  walk: { q: 2.5, maxSpeed: 4.5, on: 0.6, off: 0.35, minStop: 5, split: 1000, maxAccuracy: 30 },
  run: { q: 4, maxSpeed: 9, on: 0.9, off: 0.5, minStop: 4, split: 1000, maxAccuracy: 30 },
  bike: { q: 8, maxSpeed: 25, on: 1.4, off: 0.9, minStop: 4, split: 5000, maxAccuracy: 35 },
};

// Indices d'un point enregistré (tableau compact).
export const T = 0, LAT = 1, LON = 2, ALT = 3, DIST = 4, SPD = 5, FLAGS = 6, HR = 7;
export const F_MOVING = 1, F_GAP = 2, F_RESUME = 4;

const GAP_MS = 15000; // au-delà, un trou dans le flux GPS (écran éteint, tunnel)

export class Tracker {
  constructor({ sport = 'run', weight = 75, bikeWeight = 12, autoPause = true } = {}) {
    this.sport = sport;
    this.cfg = SPORTS[sport];
    this.weight = weight;
    this.bikeWeight = bikeWeight;
    this.autoPause = autoPause;
    this.kalman = new KalmanLatLon(this.cfg.q);
    this.speedEma = new Ema(2);
    this.altEma = new Ema(6);
    this.elev = new ElevationCounter(4);
    this.state = 'idle';
    this.points = [];
    this.splits = [];
    this.stops = [];        // [{t, duration}]
    this.pauses = [];       // [{t, duration}] pauses manuelles
    this.events = [];
    this.startTime = null;
    this.endTime = null;
    this.distance = 0;
    this.movingTime = 0;    // s
    this.stoppedTime = 0;   // s (arrêts pendant l'enregistrement, hors pauses manuelles)
    this.pausedTime = 0;    // s (pauses manuelles)
    this.kcal = 0;
    this.moving = false;
    this.stillSince = null;
    this.stopStart = null;
    this.last = null;       // dernier point accepté {t, lat, lon, alt}
    this.lastRawT = null;
    this.rejects = 0;
    this.gpsAccuracy = null;
    this.position = null;   // dernière position connue (même imprécise), pour l'affichage
    this.heading = null;
    this.speed = 0;
    this.hr = null;
    this.maxSpeed = 0;
    this.nextSplit = this.cfg.split;
    this.splitRef = { t: 0, moving: 0, dist: 0, gain: 0 };
    this.pendingResume = false;
    this.workSum = 0;       // J (vélo, puissance estimée)
    this.lastTick = null;
  }

  // ------------------------------------------------------------------ cycle de vie
  start(t) {
    this.state = 'recording';
    this.startTime = t;
    this.lastTick = t;
    this.stillSince = t;
    this.stopStart = null;
    this.emit('start', t);
  }
  pause(t) {
    if (this.state !== 'recording') return;
    this.tick(t);
    this.closeStop(t);
    this.state = 'paused';
    this.pauseStart = t;
    this.moving = false;
    this.emit('pause', t);
  }
  resume(t) {
    if (this.state !== 'paused') return;
    const d = (t - this.pauseStart) / 1000;
    this.pausedTime += d;
    this.pauses.push({ t: this.pauseStart, duration: d });
    this.state = 'recording';
    this.lastTick = t;
    this.stillSince = t;
    this.pendingResume = true;
    this.speedEma.reset();
    this.emit('resume', t);
  }
  stop(t) {
    if (this.state === 'paused') this.resume(t);
    this.tick(t);
    this.closeStop(t);
    this.state = 'finished';
    this.endTime = t;
    this.emit('stop', t);
  }
  emit(type, t, data = {}) { this.events.push({ type, t, ...data }); return { type, t, ...data }; }

  // ------------------------------------------------------------------ temps
  get elapsed() { // s, porte à porte (pauses comprises)
    if (this.startTime == null) return 0;
    const end = this.endTime ?? this.lastTick ?? this.startTime;
    return Math.max(0, (end - this.startTime) / 1000);
  }
  get activeTime() { // s, hors pauses manuelles
    let p = this.pausedTime;
    if (this.state === 'paused' && this.lastTick != null) p += Math.max(0, (this.lastTick - this.pauseStart) / 1000);
    return Math.max(0, this.elapsed - p);
  }
  /** Chrono principal : temps en mouvement si la pause auto est active, sinon temps actif. */
  get clock() { return this.autoPause ? this.movingTime : this.activeTime; }
  get avgMovingSpeed() { return this.movingTime > 0 ? this.distance / this.movingTime : 0; }
  get avgEffectiveSpeed() { return this.elapsed > 0 ? this.distance / this.elapsed : 0; }
  get avgActiveSpeed() { return this.activeTime > 0 ? this.distance / this.activeTime : 0; }
  get stopCount() { return this.stops.length + (this.stopStart != null && this.stopDuration(this.lastTick) >= this.cfg.minStop ? 1 : 0); }
  get totalStopTime() { return this.stoppedTime; }
  get gain() { return this.elev.gain; }
  get loss() { return this.elev.loss; }
  get avgPower() { return this.movingTime > 0 ? this.workSum / this.movingTime : 0; }

  stopDuration(t) { return this.stopStart == null ? 0 : (t - this.stopStart) / 1000; }
  closeStop(t) {
    if (this.stopStart == null) return;
    const d = this.stopDuration(t);
    if (d >= this.cfg.minStop && this.distance > 0) this.stops.push({ t: this.stopStart, duration: d });
    this.stopStart = null;
  }

  /** Appelé chaque seconde : fait avancer les temps même sans nouveau point GPS. */
  tick(t) {
    if (this.state !== 'recording') { this.lastTick = t; return; }
    const dt = Math.max(0, (t - (this.lastTick ?? t)) / 1000);
    this.lastTick = t;
    // Sans point GPS récent, on considère qu'on est arrêté au bout de quelques secondes.
    if (this.last && t - this.last.t > 6000 && t - this.last.t < GAP_MS && this.moving) this.setMoving(false, t - 6000 + 1);
    if (!this.moving) {
      this.stoppedTime += dt;
      this.kcal += restKcalPerSec(this.weight) * dt;
      if (this.stopStart == null) this.stopStart = t - dt * 1000;
    }
  }

  setMoving(m, t) {
    if (m === this.moving) return;
    this.moving = m;
    if (m) { this.closeStop(t); this.emit('moving', t); }
    else { this.stopStart = t; this.emit('stopped', t); }
  }

  setHeartRate(bpm) { this.hr = bpm; }

  // ------------------------------------------------------------------ points GPS
  /**
   * fix = { t, lat, lon, accuracy, altitude?, altitudeAccuracy?, speed?, heading? }
   * Renvoie la liste des événements produits (split, etc.).
   */
  addFix(fix) {
    const out = [];
    this.gpsAccuracy = fix.accuracy;
    this.position = { lat: fix.lat, lon: fix.lon, accuracy: fix.accuracy, t: fix.t };
    if (this.state !== 'recording') return out;
    const cfg = this.cfg;
    if (fix.accuracy != null && fix.accuracy > cfg.maxAccuracy) return out;

    // Saut impossible ?
    if (this.last) {
      const dRaw = haversine(this.last.rawLat, this.last.rawLon, fix.lat, fix.lon);
      const dtRaw = (fix.t - this.last.t) / 1000;
      if (dtRaw <= 0) return out;
      const slack = (fix.accuracy || 10) + (this.last.acc || 10);
      if (dRaw - slack > cfg.maxSpeed * dtRaw && dtRaw < GAP_MS / 1000) {
        this.rejects++;
        if (this.rejects < 6) return out;
        this.kalman.reset(); // nouvelle position confirmée (sortie de tunnel…)
      }
    }
    this.rejects = 0;

    const k = this.kalman.process(fix.lat, fix.lon, fix.accuracy, fix.t);
    let alt = null;
    if (fix.altitude != null && Number.isFinite(fix.altitude) && (fix.altitudeAccuracy == null || fix.altitudeAccuracy < 25)) {
      alt = this.altEma.push(fix.altitude, fix.t);
      this.elev.push(alt);
    }

    let flags = 0;
    if (!this.last) {
      this.last = { t: fix.t, lat: k.lat, lon: k.lon, rawLat: fix.lat, rawLon: fix.lon, acc: fix.accuracy, alt };
      this.points.push([fix.t, k.lat, k.lon, alt, 0, 0, F_RESUME, this.hr]);
      return out;
    }

    const prev = this.last;
    const dt = (fix.t - (this.lastT ?? prev.t)) / 1000;
    const dtAnchor = (fix.t - prev.t) / 1000;
    const d = haversine(prev.lat, prev.lon, k.lat, k.lon);
    const gap = dt * 1000 >= GAP_MS;
    this.lastT = fix.t;
    if (gap) flags |= F_GAP;
    if (this.pendingResume) { flags |= F_RESUME; this.pendingResume = false; }

    // Vitesse : celle du téléphone (effet Doppler, précise) si disponible, sinon dérivée de la position.
    const derived = dtAnchor > 0 ? d / dtAnchor : 0;
    const rawSpeed = fix.speed != null && Number.isFinite(fix.speed) && fix.speed >= 0 && !gap ? fix.speed : derived;
    const speed = gap ? derived : this.speedEma.push(rawSpeed, fix.t);

    // Mouvement avec hystérésis.
    let moving = this.moving;
    if (speed >= cfg.on) { moving = true; this.stillSince = null; }
    else if (speed < cfg.off) {
      if (this.stillSince == null) this.stillSince = fix.t;
      if ((fix.t - this.stillSince) / 1000 >= 3 || gap) moving = false;
    }
    const stopAt = this.stillSince ?? fix.t;
    // À l'arrêt, on garde l'ancre fixe : la dérive du GPS n'ajoute pas de distance.
    const counted = (moving || this.moving) && !(flags & F_RESUME);
    if (moving !== this.moving) {
      if (!moving && !gap) { // le temps d'attente de confirmation était déjà un arrêt
        const held = Math.max(0, Math.min(this.movingTime, (fix.t - stopAt) / 1000 - dt));
        this.movingTime -= held; this.stoppedTime += held;
      }
      this.setMoving(moving, moving ? fix.t : stopAt);
    }

    // Pas minimal : sous quelques mètres, on attend le point suivant (le zigzag du bruit n'ajoute rien).
    const minStep = this.sport === 'bike' ? 5 : 4;
    if (counted && d < minStep && !gap && !(flags & F_RESUME)) {
      const tdt = dt;
      this.movingTime += tdt;
      this.kcal += kcalPerSec(this.sport, speed, 0, this.weight, this.bikeWeight) * tdt;
      if (this.sport === 'bike') this.workSum += bikePower(speed, 0, this.weight, this.bikeWeight) * tdt;
      this.speed = moving ? speed : 0;
      return out;
    }
    if (counted) {
      const grade = alt != null && prev.alt != null && d > 2 ? (alt - prev.alt) / d : 0;
      this.distance += d;
      if (!gap) {
        this.movingTime += dt;
        this.kcal += kcalPerSec(this.sport, speed, grade, this.weight, this.bikeWeight) * dt;
        if (this.sport === 'bike') this.workSum += bikePower(speed, grade, this.weight, this.bikeWeight) * dt;
      } else if (derived >= cfg.on && derived <= cfg.maxSpeed) {
        // Trou dans le flux : on relie en ligne droite et on compte le temps si la vitesse est plausible.
        this.movingTime += dt;
        this.kcal += kcalPerSec(this.sport, derived, grade, this.weight, this.bikeWeight) * dt;
      }
      if (speed > this.maxSpeed && !gap && speed <= cfg.maxSpeed) this.maxSpeed = speed;
      if (d > 1) this.heading = bearing(prev.lat, prev.lon, k.lat, k.lon);
      flags |= F_MOVING;
      this.last = { t: fix.t, lat: k.lat, lon: k.lon, rawLat: fix.lat, rawLon: fix.lon, acc: fix.accuracy, alt };
    } else {
      this.last = { ...prev, t: fix.t, rawLat: fix.lat, rawLon: fix.lon, acc: fix.accuracy, alt: alt ?? prev.alt };
    }
    this.speed = moving ? speed : 0;
    this.points.push([fix.t, counted ? k.lat : prev.lat, counted ? k.lon : prev.lon, alt, this.distance, this.speed, flags, this.hr]);

    // Fractionnement (kilomètre, ou 5 km à vélo).
    while (this.distance >= this.nextSplit) {
      const s = {
        index: this.splits.length + 1,
        distance: this.nextSplit,
        moving: this.movingTime - this.splitRef.moving,
        elapsed: (fix.t - (this.splitRef.t || this.startTime)) / 1000,
        gain: this.elev.gain - this.splitRef.gain,
      };
      this.splits.push(s);
      this.splitRef = { t: fix.t, moving: this.movingTime, dist: this.nextSplit, gain: this.elev.gain };
      this.nextSplit += cfg.split;
      out.push(this.emit('split', fix.t, { split: s }));
    }
    return out;
  }

  /** Résumé sérialisable de l'activité terminée. */
  summary() {
    return {
      sport: this.sport,
      start: this.startTime,
      end: this.endTime ?? this.lastTick,
      distance: this.distance,
      elapsed: this.elapsed,
      active: this.activeTime,
      moving: this.movingTime,
      stopped: this.stoppedTime,
      paused: this.pausedTime,
      stopCount: this.stops.length,
      kcal: this.kcal,
      gain: this.elev.gain,
      loss: this.elev.loss,
      maxSpeed: this.maxSpeed,
      avgPower: this.avgPower,
    };
  }

  /** État complet (reprise après fermeture accidentelle). */
  /**
   * Comble un trou du flux GPS (application en arrière-plan) par le chemin réellement possible :
   * `coords` va du point i-1 au point i en suivant rues et sentiers. On insère les points
   * intermédiaires et on ajoute à la distance l'écart avec la ligne droite comptée jusque-là.
   */
  fillGap(i, coords) {
    const a = this.points[i - 1], b = this.points[i];
    if (!a || !b || coords.length < 3) return 0;
    let len = 0;
    for (let k = 1; k < coords.length; k++) len += haversine(coords[k - 1][0], coords[k - 1][1], coords[k][0], coords[k][1]);
    const straight = b[4] - a[4];
    if (straight <= 0 || len <= straight || len > straight * 3) return 0;
    const extra = len - straight;
    const ins = [];
    let acc = 0;
    for (let k = 1; k < coords.length - 1; k++) {
      acc += haversine(coords[k - 1][0], coords[k - 1][1], coords[k][0], coords[k][1]);
      const f = acc / len;
      ins.push([Math.round(a[0] + (b[0] - a[0]) * f), coords[k][0], coords[k][1], null, a[4] + acc, b[5], 1, null]);
    }
    for (let k = i; k < this.points.length; k++) this.points[k][4] += extra;
    this.points.splice(i, 0, ...ins);
    this.distance += extra;
    return extra;
  }

  snapshot() {
    const { kalman, speedEma, altEma, elev, cfg, ...rest } = this;
    return JSON.parse(JSON.stringify({ ...rest, elev: { gain: elev.gain, loss: elev.loss, ref: elev.ref } }));
  }
  static restore(snap) {
    const tr = new Tracker({ sport: snap.sport, weight: snap.weight, bikeWeight: snap.bikeWeight, autoPause: snap.autoPause });
    const { elev, ...rest } = snap;
    Object.assign(tr, rest);
    tr.elev.gain = elev.gain; tr.elev.loss = elev.loss; tr.elev.ref = elev.ref;
    tr.pendingResume = true; // le prochain point ne relie pas un éventuel trou
    tr.moving = false;
    return tr;
  }
}
