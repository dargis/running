// Export GPX 1.1 (compatible Strava, Garmin, Komoot…) et import d'une trace GPX.
import { T, LAT, LON, ALT, HR, F_RESUME } from '../core/tracker.js';

const esc = (s) => String(s).replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));
const TYPE = { walk: 'walking', run: 'running', bike: 'cycling' };

export function toGpx(act, name) {
  const alts = act.demAlts && act.demAlts.length === act.points.length ? act.demAlts : null;
  const segs = [];
  let cur = [];
  act.points.forEach((p, i) => {
    if ((p[6] & F_RESUME) && cur.length) { segs.push(cur); cur = []; }
    const ele = alts ? alts[i] : p[ALT];
    const hr = p[HR];
    cur.push(`<trkpt lat="${p[LAT].toFixed(7)}" lon="${p[LON].toFixed(7)}">${ele != null ? `<ele>${ele.toFixed(1)}</ele>` : ''}<time>${new Date(p[T]).toISOString()}</time>${hr ? `<extensions><gpxtpx:TrackPointExtension><gpxtpx:hr>${hr}</gpxtpx:hr></gpxtpx:TrackPointExtension></extensions>` : ''}</trkpt>`);
  });
  if (cur.length) segs.push(cur);
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Running" xmlns="http://www.topografix.com/GPX/1/1" xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v1">
<metadata><name>${esc(name)}</name><time>${new Date(act.start).toISOString()}</time></metadata>
<trk><name>${esc(name)}</name><type>${TYPE[act.sport] || act.sport}</type>
${segs.map((s) => `<trkseg>\n${s.join('\n')}\n</trkseg>`).join('\n')}
</trk>
</gpx>
`;
}

/** Lit une trace GPX (trkpt ou rtept) → [[lat, lon]]. */
export function parseGpxCoords(text) {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  const pts = [...doc.querySelectorAll('trkpt, rtept')];
  return pts.map((p) => [parseFloat(p.getAttribute('lat')), parseFloat(p.getAttribute('lon'))]).filter((c) => Number.isFinite(c[0]) && Number.isFinite(c[1]));
}
