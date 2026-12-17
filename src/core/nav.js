// Guidage pas à pas sur un itinéraire : prochaine manœuvre, distance restante, écart à l'itinéraire.

import { cumulative, snapToLine, haversine } from './geo.js';

export class Navigator {
  constructor(route, { offRoute = 40, offCount = 3 } = {}) {
    this.offRouteDist = offRoute;
    this.offCount = offCount;
    this.setRoute(route);
  }
  setRoute(route) {
    this.route = route;
    this.cum = cumulative(route.coords);
    this.total = this.cum[this.cum.length - 1];
    // position de chaque manœuvre le long de la ligne
    let hint = 0;
    this.stepAlong = route.steps.map((s) => {
      const snap = snapToLine(s.location[0], s.location[1], route.coords, this.cum, hint, 400);
      hint = snap ? snap.index : hint;
      return snap ? snap.along : 0;
    });
    this.hint = 0;
    this.along = 0;
    this.misses = 0;
    this.announced = new Set();
    this.arrived = false;
  }
  /**
   * Met à jour avec une position. Renvoie
   * { along, remaining, offRoute, deviation, step, nextStep, toNext, arrived, snapped:[lat,lon] }.
   */
  update(lat, lon) {
    const s = snapToLine(lat, lon, this.route.coords, this.cum, this.hint);
    if (!s) return null;
    this.hint = s.index;
    // On n'autorise pas de grands retours en arrière (boucles de l'itinéraire).
    if (s.along >= this.along - 30 || s.d < 15) this.along = s.along;
    this.misses = s.d > this.offRouteDist ? this.misses + 1 : 0;
    const remaining = Math.max(0, this.total - this.along);
    let i = this.stepAlong.findIndex((a, k) => k > 0 && a > this.along + 5);
    if (i < 0) i = this.stepAlong.length - 1;
    const step = this.route.steps[i];
    const toNext = Math.max(0, this.stepAlong[i] - this.along);
    const end = this.route.coords[this.route.coords.length - 1];
    if (!this.arrived && (remaining < 25 || haversine(lat, lon, end[0], end[1]) < 20)) this.arrived = true;
    return {
      along: this.along,
      remaining,
      deviation: s.d,
      offRoute: this.misses >= this.offCount,
      stepIndex: i,
      step,
      after: this.route.steps[i + 1] || null,
      toNext,
      arrived: this.arrived,
      snapped: [s.lat, s.lon],
      progress: this.total ? this.along / this.total : 0,
    };
  }
  /** Annonce vocale à faire ? (une seule fois par seuil et par manœuvre) */
  shouldAnnounce(stepIndex, toNext, speed = 5) {
    const far = Math.max(150, speed * 20);
    const near = Math.max(30, speed * 6);
    for (const [key, th] of [['near', near], ['far', far]]) {
      const id = `${stepIndex}:${key}`;
      if (toNext <= th && !this.announced.has(id)) {
        this.announced.add(id);
        if (key === 'far') this.announced.add(`${stepIndex}:far`);
        if (key === 'near') this.announced.add(`${stepIndex}:far`);
        return key;
      }
    }
    return null;
  }
}

/** Icône de manœuvre (nom d'icône) à partir du type et du modificateur OSRM. */
export function maneuverIcon(step) {
  if (!step) return 'straight';
  const { type, modifier } = step;
  if (type === 'arrive') return 'flag';
  if (type === 'depart') return 'straight';
  if (type === 'roundabout' || type === 'rotary' || type === 'roundabout turn') return 'roundabout';
  switch (modifier) {
    case 'left': return 'left';
    case 'right': return 'right';
    case 'slight left': return 'slight-left';
    case 'slight right': return 'slight-right';
    case 'sharp left': return 'sharp-left';
    case 'sharp right': return 'sharp-right';
    case 'uturn': return 'uturn';
    default: return 'straight';
  }
}

/** Clé de traduction et paramètres de l'instruction d'une manœuvre. */
export function instruction(step) {
  if (!step) return { key: 'nav.continue', params: {} };
  const name = step.name || '';
  const mod = (step.modifier || 'straight').replace(' ', '_');
  const p = { name, exit: step.exit || 1 };
  switch (step.type) {
    case 'depart': return { key: name ? 'nav.departOn' : 'nav.depart', params: p };
    case 'arrive': return { key: 'nav.arrive', params: p };
    case 'roundabout': case 'rotary': case 'roundabout turn': return { key: name ? 'nav.roundaboutOn' : 'nav.roundabout', params: p };
    case 'continue': case 'new name': return { key: mod === 'straight' || mod === 'uturn' ? (name ? 'nav.continueOn' : 'nav.continue') : (name ? `nav.turn_${mod}_on` : `nav.turn_${mod}`), params: p };
    case 'merge': case 'on ramp': case 'off ramp': case 'fork': case 'end of road': case 'turn': default:
      if (mod === 'straight') return { key: name ? 'nav.continueOn' : 'nav.continue', params: p };
      return { key: name ? `nav.turn_${mod}_on` : `nav.turn_${mod}`, params: p };
  }
}
