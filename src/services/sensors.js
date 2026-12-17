// Capteurs du téléphone : GPS, verrou d'écran, accéléromètre (pas), ceinture cardio Bluetooth.
import { StepDetector } from '../core/steps.js';

// ------------------------------------------------------------------ GPS
/** Suivi de position. onFix({t, lat, lon, accuracy, altitude, altitudeAccuracy, speed, heading}). */
export function watchPosition(onFix, onError) {
  if (!('geolocation' in navigator)) { onError?.({ code: 'unsupported' }); return () => {}; }
  const id = navigator.geolocation.watchPosition(
    (pos) => {
      const c = pos.coords;
      onFix({
        t: pos.timestamp || Date.now(), lat: c.latitude, lon: c.longitude, accuracy: c.accuracy,
        altitude: c.altitude, altitudeAccuracy: c.altitudeAccuracy, speed: c.speed, heading: c.heading,
      });
    },
    (err) => onError?.(err),
    { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 },
  );
  return () => navigator.geolocation.clearWatch(id);
}

export function currentPosition(timeout = 10000) {
  return new Promise((resolve, reject) => {
    if (!('geolocation' in navigator)) return reject(new Error('unsupported'));
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lon: p.coords.longitude, accuracy: p.coords.accuracy, t: p.timestamp }),
      reject, { enableHighAccuracy: true, timeout, maximumAge: 60000 },
    );
  });
}

/** GPS simulé : rejoue une liste de points à la vitesse `rate` (×). */
export function watchSimulated(fixes, onFix, { rate = 1 } = {}) {
  let i = 0, stopped = false;
  const t0 = Date.now(), f0 = fixes[0]?.t || 0;
  const loop = () => {
    if (stopped) return;
    const now = Date.now();
    while (i < fixes.length && (fixes[i].t - f0) / rate <= now - t0) {
      const f = fixes[i++];
      onFix({ ...f, t: t0 + (f.t - f0) }); // horodatage simulé (temps accéléré)
    }
    if (i < fixes.length) setTimeout(loop, 200);
  };
  loop();
  return () => { stopped = true; };
}

// ------------------------------------------------------------------ écran allumé
let sentinel = null;
let wantAwake = false;
export async function keepAwake(on) {
  wantAwake = on;
  try {
    if (on && !sentinel && 'wakeLock' in navigator && document.visibilityState === 'visible') {
      sentinel = await navigator.wakeLock.request('screen');
      sentinel.addEventListener('release', () => { sentinel = null; });
    } else if (!on && sentinel) { await sentinel.release(); sentinel = null; }
  } catch { sentinel = null; }
  return !!sentinel;
}
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => { if (wantAwake && document.visibilityState === 'visible') keepAwake(true); });
}
export const wakeLockSupported = () => typeof navigator !== 'undefined' && 'wakeLock' in navigator;

// ------------------------------------------------------------------ pas (accéléromètre)
/** Demande l'accès au mouvement (obligatoire sur iOS, à faire pendant un geste de l'utilisateur). */
export async function requestMotion() {
  try {
    if (typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function') {
      return (await DeviceMotionEvent.requestPermission()) === 'granted';
    }
    return typeof DeviceMotionEvent !== 'undefined';
  } catch { return false; }
}

export function startSteps(onStep) {
  const det = new StepDetector();
  let got = false;
  const handler = (e) => {
    const a = e.accelerationIncludingGravity;
    if (!a || a.x == null) return;
    got = true;
    const mag = Math.hypot(a.x, a.y, a.z);
    if (det.push(mag, e.timeStamp || performance.now())) onStep(det.steps, det);
  };
  window.addEventListener('devicemotion', handler);
  return { stop: () => window.removeEventListener('devicemotion', handler), detector: det, active: () => got };
}

// ------------------------------------------------------------------ cardio Bluetooth
export const bluetoothSupported = () => typeof navigator !== 'undefined' && !!navigator.bluetooth;

/** Connecte une ceinture cardio standard (service Heart Rate 0x180D). onHr(bpm). */
export async function connectHeartRate(onHr, onDisconnect) {
  const device = await navigator.bluetooth.requestDevice({ filters: [{ services: ['heart_rate'] }] });
  device.addEventListener('gattserverdisconnected', () => onDisconnect?.());
  const server = await device.gatt.connect();
  const service = await server.getPrimaryService('heart_rate');
  const ch = await service.getCharacteristic('heart_rate_measurement');
  ch.addEventListener('characteristicvaluechanged', (e) => {
    const v = e.target.value;
    const flags = v.getUint8(0);
    const bpm = flags & 1 ? v.getUint16(1, true) : v.getUint8(1);
    onHr(bpm);
  });
  await ch.startNotifications();
  return { name: device.name || 'HR', disconnect: () => device.gatt.connected && device.gatt.disconnect() };
}
