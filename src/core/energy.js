// Dépense énergétique (kcal) et puissance estimée.
//
// Marche et course : équations métaboliques de l'ACSM (consommation d'oxygène selon la vitesse et la pente).
//   marche : VO2 = 0,1·v + 1,8·v·pente + 3,5   (ml/kg/min, v en m/min)
//   course : VO2 = 0,2·v + 0,9·v·pente + 3,5
//   1 litre d'O2 ≈ 5 kcal.
// Vélo : modèle physique (roulement + air + gravité) → puissance mécanique,
//   puis rendement musculaire ≈ 24 % pour passer à l'énergie dépensée.

const G = 9.81;

/** kcal par seconde en marche ou course. speed m/s, grade = dénivelé/distance. */
export function footKcalPerSec(speed, grade, weight, sport) {
  const vm = Math.max(0, speed) * 60;
  const g = Math.max(0, Math.min(0.3, grade || 0));
  const running = sport === 'run' ? speed > 1.6 : speed > 2.3;
  const vo2 = running ? 0.2 * vm + 0.9 * vm * g + 3.5 : 0.1 * vm + 1.8 * vm * g + 3.5;
  return (vo2 * weight * 5) / 1000 / 60;
}

/** Puissance mécanique estimée à vélo (W). */
export function bikePower(speed, grade, weight, bikeWeight = 12, { crr = 0.005, cda = 0.4, rho = 1.2, accel = 0 } = {}) {
  const m = weight + bikeWeight;
  const g = Math.max(-0.3, Math.min(0.3, grade || 0));
  const v = Math.max(0, speed);
  const p = (m * G * v * (crr * Math.cos(Math.atan(g)) + Math.sin(Math.atan(g))) + 0.5 * rho * cda * v ** 3 + m * v * accel) / 0.97;
  return Math.max(0, p);
}

/** kcal par seconde à vélo (puissance / rendement de 24 % + métabolisme de repos). */
export function bikeKcalPerSec(speed, grade, weight, bikeWeight) {
  const p = bikePower(speed, grade, weight, bikeWeight);
  return p / (0.24 * 4184) + weight / 3600;
}

/** kcal par seconde à l'arrêt (≈ 1,3 MET). */
export const restKcalPerSec = (weight) => (1.3 * weight) / 3600;

export function kcalPerSec(sport, speed, grade, weight, bikeWeight) {
  return sport === 'bike' ? bikeKcalPerSec(speed, grade, weight, bikeWeight) : footKcalPerSec(speed, grade, weight, sport);
}

/** Fréquence cardiaque max estimée (Tanaka : 208 − 0,7 × âge) et zones (en % de la FC max). */
export const hrMaxFromAge = (age) => Math.round(208 - 0.7 * age);
export const HR_ZONES = [0.5, 0.6, 0.7, 0.8, 0.9, 1.0];
export function hrZone(hr, hrMax) {
  if (!hr || !hrMax) return 0;
  const p = hr / hrMax;
  for (let z = 1; z < HR_ZONES.length; z++) if (p < HR_ZONES[z]) return p < HR_ZONES[0] ? 0 : z;
  return 5;
}
