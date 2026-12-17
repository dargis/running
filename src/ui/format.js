// Mise en forme des mesures selon la langue.
import { getLanguage } from '../i18n.js';

const nf = (opts) => new Intl.NumberFormat(getLanguage(), opts);

/** 3725 s → « 1:02:05 », 305 → « 5:05 ». */
export function fmtDuration(sec, { long = false } = {}) {
  if (sec == null || !Number.isFinite(sec)) return '--:--';
  sec = Math.max(0, Math.round(sec));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  if (long) {
    if (h) return `${h} h ${String(m).padStart(2, '0')}`;
    if (m) return `${m} min ${String(s).padStart(2, '0')}`;
    return `${s} s`;
  }
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}
/** Distance en km (2 décimales sous 100 km). */
export const fmtKm = (m, digits) => nf({ minimumFractionDigits: digits ?? (m < 100000 ? 2 : 1), maximumFractionDigits: digits ?? (m < 100000 ? 2 : 1) }).format((m || 0) / 1000);
/** Allure (min/km) à partir d'une vitesse en m/s. */
export function fmtPace(speed) {
  if (!speed || speed < 0.3) return '--:--';
  const s = 1000 / speed;
  if (s > 3600) return '--:--';
  return fmtDuration(s);
}
export const fmtSpeed = (speed, digits = 1) => nf({ minimumFractionDigits: digits, maximumFractionDigits: digits }).format(Math.max(0, (speed || 0) * 3.6));
export const fmtInt = (n) => nf({ maximumFractionDigits: 0 }).format(Math.round(n || 0));
export const fmtNum = (n, d = 1) => nf({ minimumFractionDigits: d, maximumFractionDigits: d }).format(n || 0);
export const fmtDist = (m) => (m < 1000 ? `${fmtInt(Math.round(m / 10) * 10)} m` : `${fmtKm(m, m < 10000 ? 1 : 0)} km`);
export const fmtDate = (t, opts = { weekday: 'long', day: 'numeric', month: 'long' }) => new Intl.DateTimeFormat(getLanguage(), opts).format(new Date(t));
export const fmtTime = (t) => new Intl.DateTimeFormat(getLanguage(), { hour: '2-digit', minute: '2-digit' }).format(new Date(t));
