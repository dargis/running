// Copie MapLibre GL (carte vectorielle) de node_modules vers vendor/ : l'application reste 100 % statique.
import { copyFileSync, mkdirSync } from 'node:fs';
const root = new URL('..', import.meta.url).pathname;
const src = root + 'node_modules/maplibre-gl/dist/';
const dst = root + 'vendor/maplibre/';
mkdirSync(dst, { recursive: true });
for (const f of ['maplibre-gl.mjs', 'maplibre-gl-worker.mjs', 'maplibre-gl.css']) copyFileSync(src + f, dst + f);
copyFileSync(root + 'node_modules/maplibre-gl/LICENSE.txt', dst + 'LICENSE.txt');
console.log('MapLibre copié dans vendor/maplibre/');
