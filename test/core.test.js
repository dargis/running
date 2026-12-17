import test from 'node:test';
import assert from 'node:assert/strict';
import { haversine, destination, snapToLine, cumulative, simplifyIdx, resample } from '../src/core/geo.js';
import { Tracker, SPORTS } from '../src/core/tracker.js';
import { analyze, computePasses, computeLaps, bestEffort, computeSplits } from '../src/core/analysis.js';
import { loopPath, gridPath, simulate, repeatPath, outAndBack } from '../src/core/sim.js';
import { footKcalPerSec, bikePower, hrZone } from '../src/core/energy.js';
import { StepDetector, estimateSteps } from '../src/core/steps.js';

const C = [45.527, -73.569];
const run = (sport, fixes, opts = {}) => {
  const tr = new Tracker({ sport, weight: 75, ...opts });
  tr.start(fixes[0].t - 1000);
  for (const f of fixes) { tr.tick(f.t); tr.addFix(f); }
  tr.stop(fixes[fixes.length - 1].t + 1000);
  return tr;
};

test('géo : distances et destination', () => {
  const d = haversine(45.5, -73.5, 45.51, -73.5);
  assert.ok(Math.abs(d - 1112) < 3, d);
  const p = destination(45.5, -73.5, 90, 1000);
  assert.ok(Math.abs(haversine(45.5, -73.5, p[0], p[1]) - 1000) < 0.5);
});

test('géo : accroche à une ligne, simplification, rééchantillonnage', () => {
  const line = [C, destination(...C, 90, 500), destination(...destination(...C, 90, 500), 0, 500)];
  const cum = cumulative(line);
  const off = destination(...destination(...C, 90, 250), 0, 20);
  const s = snapToLine(off[0], off[1], line, cum);
  assert.ok(Math.abs(s.d - 20) < 1 && Math.abs(s.along - 250) < 2, JSON.stringify(s));
  const dense = resample(line, 50).map((p) => [p[0], p[1]]);
  assert.ok(simplifyIdx(dense, 2).length <= 4);
});

test('tracker : distance juste sur une boucle bruitée (course)', () => {
  const path = repeatPath(loopPath(...C, 1600), 3);
  const fixes = simulate(path, { speed: 3.2, accuracy: 8, seed: 11 });
  const tr = run('run', fixes);
  const truth = cumulative(path).at(-1);
  const err = Math.abs(tr.distance - truth) / truth;
  assert.ok(err < 0.03, `erreur ${(err * 100).toFixed(1)} % (${tr.distance.toFixed(0)} vs ${truth.toFixed(0)})`);
  assert.ok(Math.abs(tr.movingTime - truth / 3.2) / (truth / 3.2) < 0.06, `moving ${tr.movingTime}`);
  assert.ok(tr.kcal > 300 && tr.kcal < 600, `kcal ${tr.kcal}`);
  assert.equal(tr.splits.length, Math.floor(tr.distance / 1000));
});

test('tracker : pas de distance fantôme à l\'arrêt', () => {
  const t0 = Date.UTC(2026, 0, 1);
  const fixes = [];
  let s = 1;
  const r = () => (s = (s * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 300; i++) {
    const p = destination(...C, r() * 360, r() * 12);
    fixes.push({ t: t0 + i * 1000, lat: p[0], lon: p[1], accuracy: 12, speed: r() * 0.3 });
  }
  const tr = run('bike', fixes);
  assert.ok(tr.distance < 25, `distance fantôme ${tr.distance}`);
  assert.ok(tr.movingTime < 15, `moving ${tr.movingTime}`);
});

test('tracker : vélo avec feux → trois vitesses moyennes cohérentes', () => {
  const path = gridPath(...C, 40, 200, 5);
  const stops = [1000, 2300, 3700, 5200, 6100].map((at) => ({ at, duration: 40 }));
  const fixes = simulate(path, { speed: 7, stops, seed: 4 });
  const tr = run('bike', fixes);
  assert.equal(tr.stops.length, 5, JSON.stringify(tr.stops));
  assert.ok(tr.stoppedTime > 170 && tr.stoppedTime < 230, `stopped ${tr.stoppedTime}`);
  assert.ok(Math.abs(tr.avgMovingSpeed - 7) < 0.5, `moving avg ${tr.avgMovingSpeed}`);
  assert.ok(tr.avgEffectiveSpeed < tr.avgMovingSpeed * 0.95, 'effective < moving');
  assert.ok(tr.avgPower > 60 && tr.avgPower < 250, `power ${tr.avgPower}`);
});

test('tracker : rejet des sauts et des points imprécis', () => {
  const path = loopPath(...C, 2000);
  const fixes = simulate(path, { speed: 3, seed: 2 });
  fixes[100] = { ...fixes[100], lat: fixes[100].lat + 0.01 };      // saut de 1 km
  fixes[200] = { ...fixes[200], accuracy: 120, lat: fixes[200].lat + 0.002 }; // point imprécis
  const tr = run('run', fixes);
  const truth = cumulative(path).at(-1);
  assert.ok(Math.abs(tr.distance - truth) / truth < 0.03, `${tr.distance} vs ${truth}`);
});

test('tracker : pause manuelle et reprise', () => {
  const path = loopPath(...C, 2000);
  const fixes = simulate(path, { speed: 3, seed: 9 });
  const tr = new Tracker({ sport: 'run' });
  tr.start(fixes[0].t);
  fixes.forEach((f, i) => {
    if (i === 200) tr.pause(f.t);
    if (i === 260) tr.resume(f.t);
    tr.tick(f.t); tr.addFix(f);
  });
  tr.stop(fixes.at(-1).t);
  assert.ok(Math.abs(tr.pausedTime - 60) < 1.5, `paused ${tr.pausedTime}`);
  assert.ok(tr.activeTime < tr.elapsed - 55);
  const back = Tracker.restore(tr.snapshot());
  assert.equal(back.distance, tr.distance);
});

test('analyse : passages répétés et tours', () => {
  const path = repeatPath(loopPath(...C, 1200), 3);
  const tr = run('run', simulate(path, { speed: 3, seed: 5 }));
  const passes = computePasses(tr.points);
  const third = Array.from(passes.slice(Math.floor(passes.length * 0.75), Math.floor(passes.length * 0.95)));
  const share3 = third.filter((v) => v === 3).length / third.length;
  assert.ok(share3 > 0.85, `part à 3 passages ${share3}`);
  const laps = computeLaps(tr.points);
  assert.equal(laps.filter((l) => !l.partial).length, 3, JSON.stringify(laps.map((l) => l.distance)));
});

test('analyse : aller-retour = deux passages, pas de tour', () => {
  const line = [C, destination(...C, 45, 1500)];
  const tr = run('walk', simulate(outAndBack(resample(line, 40).map((p) => [p[0], p[1]])), { speed: 1.4, seed: 3 }));
  const passes = computePasses(tr.points);
  const frac2 = passes.filter((v) => v === 2).length / passes.length;
  assert.ok(frac2 > 0.35, `part repassée ${frac2}`);
});

test('analyse : fractions, meilleurs efforts, conseils', () => {
  const path = repeatPath(loopPath(...C, 2500), 3);
  const tr = run('run', simulate(path, { speed: 3.3, seed: 8 }));
  const act = { sport: 'run', points: tr.points, stats: tr.summary(), steps: 0 };
  const an = analyze(act);
  assert.equal(an.splits.filter((s) => !s.partial).length, Math.floor(tr.distance / 1000));
  const sum = an.splits.reduce((s, x) => s + x.distance, 0);
  assert.ok(Math.abs(sum - tr.distance) < 5);
  const k1 = an.efforts[1000];
  assert.ok(k1 > 250 && k1 < 340, `1 km ${k1}`);
  assert.ok(bestEffort(tr.points, 5000) >= k1 * 5 * 0.9);
  assert.ok(Array.isArray(an.insights));
  assert.ok(an.series.dist.length > 50);
});

test('énergie : ordres de grandeur', () => {
  const kmh10 = footKcalPerSec(10 / 3.6, 0, 70, 'run') * 3600;
  assert.ok(kmh10 > 650 && kmh10 < 850, `course 10 km/h : ${kmh10} kcal/h`);
  const p = bikePower(25 / 3.6, 0, 75);
  assert.ok(p > 110 && p < 190, `vélo 25 km/h : ${p} W`);
  assert.equal(hrZone(150, 190), 3);
});

test('podomètre : compte les pas d\'un signal de marche', () => {
  const det = new StepDetector();
  let t = 0;
  for (let i = 0; i < 60 * 50; i++) { // 60 s à 50 Hz, 1,8 pas/s
    t = i * 20;
    const mag = 9.81 + 2.5 * Math.sin(2 * Math.PI * 1.8 * (t / 1000)) + (Math.sin(i * 12.9898) * 0.3);
    det.push(mag, t);
  }
  assert.ok(Math.abs(det.steps - 108) <= 4, `pas ${det.steps}`);
  assert.ok(Math.abs(det.cadence(t) - 108) < 6, `cadence ${det.cadence(t)}`);
  assert.ok(Math.abs(estimateSteps(1000, 'walk', 175) - 1377) < 5);
});

import { parseOsrm } from '../src/services/net.js';
import { Navigator, instruction } from '../src/core/nav.js';
test('itinéraire OSRM : étapes filtrées et guidage', () => {
  const pts = [C, destination(...C, 90, 400), destination(...destination(...C, 90, 400), 0, 300)];
  const ll = pts.map(([a, b]) => [b, a]);
  const json = { code: 'Ok', routes: [{ distance: 700, duration: 140, geometry: { coordinates: ll }, legs: [{ steps: [
    { maneuver: { type: 'depart', location: ll[0] }, name: 'Rue A', distance: 400, duration: 80, mode: 'cycling' },
    { maneuver: { type: 'notification', modifier: 'straight', location: ll[1] }, name: 'Rue A', distance: 0, duration: 0, mode: 'pushing bike' },
    { maneuver: { type: 'turn', modifier: 'left', location: ll[1] }, name: 'Rue B', distance: 300, duration: 60, mode: 'cycling' },
    { maneuver: { type: 'arrive', location: ll[2] }, name: 'Rue B', distance: 0, duration: 0, mode: 'cycling' },
  ] }] }] };
  const [r] = parseOsrm(json);
  assert.equal(r.steps.length, 3);
  const nav = new Navigator(r);
  const p = destination(...C, 90, 250);
  const u = nav.update(p[0], p[1]);
  assert.equal(u.step.modifier, 'left');
  assert.ok(Math.abs(u.toNext - 150) < 5, u.toNext);
  assert.equal(instruction(u.step).key, 'nav.turn_left_on');
  const off = destination(...p, 0, 80);
  nav.update(off[0], off[1]); nav.update(off[0], off[1]);
  assert.equal(nav.update(off[0], off[1]).offRoute, true);
});

test('fillGap : le trou est comblé par le chemin réel', async () => {
  const { Tracker } = await import('../src/core/tracker.js');
  const tr = new Tracker({ sport: 'walk', weight: 70 });
  tr.start(0);
  // marche régulière vers l'est, puis trou de 10 min, reprise 600 m plus loin
  let t = 0, lon = -73.57;
  for (let i = 0; i < 30; i++) { tr.addFix({ t, lat: 45.5, lon, accuracy: 5, speed: 1.4 }); t += 1000; lon += 1.4 / 78000; }
  t += 600000; lon += 600 / 78000;
  tr.addFix({ t, lat: 45.5, lon, accuracy: 5, speed: 1.4 });
  const i = tr.points.length - 1;
  const a = tr.points[i - 1], b = tr.points[i];
  const before = tr.distance;
  // chemin réel : un détour en L (environ 600 m + 2 × 150 m)
  const mid1 = [45.5 + 150 / 111000, a[2]], mid2 = [45.5 + 150 / 111000, b[2]];
  const extra = tr.fillGap(i, [[a[1], a[2]], mid1, mid2, [b[1], b[2]]]);
  assert.ok(extra > 250 && extra < 350, `extra ${extra}`);
  assert.ok(Math.abs(tr.distance - before - extra) < 1e-6);
  assert.equal(tr.points.at(-1)[4], tr.distance);
  for (let k = 1; k < tr.points.length; k++) assert.ok(tr.points[k][4] >= tr.points[k - 1][4] - 1e-6);
});
