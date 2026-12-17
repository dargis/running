// Service worker : l'application fonctionne hors ligne ; les tuiles de carte déjà vues restent disponibles.
const VERSION = 'running-v1.4.1';
const TILES = 'running-tiles-v1';
const ASSETS = [
  './', 'index.html', 'manifest.webmanifest', 'manifest.fr.webmanifest', 'src/styles.css', 'src/main.js', 'src/i18n.js',
  'src/core/geo.js', 'src/core/filters.js', 'src/core/energy.js', 'src/core/tracker.js', 'src/core/analysis.js', 'src/core/nav.js', 'src/core/steps.js', 'src/core/sim.js', 'src/core/sun.js',
  'src/services/store.js', 'src/services/net.js', 'src/services/sensors.js', 'src/services/gpx.js',
  'src/ui/icons.js', 'src/ui/feedback.js', 'src/ui/map.js', 'src/ui/charts.js', 'src/ui/format.js',
  'locales/index.json', 'locales/en.json', 'locales/fr.json',
  'vendor/maplibre/maplibre-gl.js', 'vendor/maplibre/maplibre-gl.css',
  'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-180.png',
];
const TILE_HOSTS = ['tiles.openfreemap.org', 'tile.openstreetmap.org'];
const MAX_TILES = 3000;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION && k !== TILES).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
async function trimTiles() {
  const c = await caches.open(TILES);
  const keys = await c.keys();
  for (let i = 0; i < keys.length - MAX_TILES; i++) await c.delete(keys[i]);
}
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  // Tuiles et styles de carte : cache d'abord (rapide, hors ligne), mis à jour en arrière-plan.
  if (TILE_HOSTS.includes(url.hostname)) {
    e.respondWith(caches.open(TILES).then(async (c) => {
      const hit = await c.match(e.request);
      const net = fetch(e.request).then((res) => { if (res.ok) { c.put(e.request, res.clone()); trimTiles(); } return res; }).catch(() => hit);
      return hit || net;
    }));
    return;
  }
  if (url.origin !== location.origin) return;
  // Application : réseau d'abord (mises à jour immédiates), cache en secours (hors ligne).
  // cache: 'no-cache' : toujours revalider auprès du serveur (évite une vieille version gardée par le navigateur).
  e.respondWith(
    fetch(e.request, { cache: 'no-cache' }).then((res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`); // erreur passagère : on sert la copie gardée
      const copy = res.clone();
      caches.open(VERSION).then((c) => c.put(e.request, copy));
      return res;
    }).catch(async () => (await caches.match(e.request, { ignoreSearch: true })) || (await caches.match('index.html')) || fetch(e.request))
  );
});
