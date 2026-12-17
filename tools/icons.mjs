// Génère les icônes PNG à partir de icons/icon.svg (Chrome sans tête).
import { chromium } from 'playwright-core';
import { readFileSync } from 'node:fs';
const svg = readFileSync(new URL('../icons/icon.svg', import.meta.url), 'utf8');
const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome' });
const page = await browser.newPage();
for (const [size, name, pad] of [[192, 'icon-192.png', 0], [512, 'icon-512.png', 0], [180, 'icon-180.png', 0], [512, 'icon-maskable-512.png', 0.12]]) {
  await page.setViewportSize({ width: size, height: size });
  const inner = Math.round(size * (1 - pad * 2));
  const bg = pad ? '#5b5ff3' : 'transparent';
  const s = pad ? svg.replace('rx="112"', 'rx="0"') : svg;
  await page.setContent(`<body style="margin:0;background:${bg};display:grid;place-items:center;height:${size}px">${s.replace('<svg ', `<svg width="${inner}" height="${inner}" `)}</body>`);
  await page.screenshot({ path: new URL(`../icons/${name}`, import.meta.url).pathname, omitBackground: !pad });
}
await browser.close();
console.log('icônes générées');
