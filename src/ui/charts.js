// Graphiques SVG légers (aucune dépendance) : courbe avec aire, profil d'altitude, barres.
// Le doigt glisse sur une courbe pour lire une valeur ; onScrub(i) permet de montrer l'endroit sur la carte.

const NS = 'http://www.w3.org/2000/svg';
const el = (tag, attrs = {}) => { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); return e; };

function niceTicks(lo, hi, n = 4) {
  const span = hi - lo || 1;
  const step0 = span / n;
  const mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= step0) || step0;
  const out = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(+v.toFixed(6));
  return out;
}

/**
 * Courbe d'une série en fonction de x.
 * opts: { x, y, color, fill, height, fmtX, fmtY, invert (allure : plus bas = plus vite), onScrub, label, yMin }
 */
export function lineChart(container, opts) {
  const { x, y, color = 'var(--accent)', height = 150, fmtX = (v) => v, fmtY = (v) => v, invert = false, onScrub, label = '' } = opts;
  container.innerHTML = '';
  container.classList.add('chart');
  const W = container.clientWidth || 340, H = height;
  const pad = { l: 40, r: 8, t: 10, b: 22 };
  const pts = [];
  for (let i = 0; i < x.length; i++) if (y[i] != null && Number.isFinite(y[i])) pts.push([x[i], y[i], i]);
  if (pts.length < 2) { container.innerHTML = '<p class="chart-empty">—</p>'; return; }
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]).sort((a, b) => a - b);
  const x0 = Math.min(...xs), x1 = Math.max(...xs);
  let y0 = opts.yMin ?? ys[Math.floor(ys.length * 0.02)], y1 = ys[Math.ceil(ys.length * 0.98) - 1];
  if (y1 - y0 < (opts.minSpan || 1e-6)) { const m = (y0 + y1) / 2; y0 = m - (opts.minSpan || 1) / 2; y1 = m + (opts.minSpan || 1) / 2; }
  const ticks = niceTicks(y0, y1, 3);
  y0 = Math.min(y0, ticks[0] ?? y0); y1 = Math.max(y1, ticks.at(-1) ?? y1);
  const sx = (v) => pad.l + ((v - x0) / (x1 - x0 || 1)) * (W - pad.l - pad.r);
  const syRaw = (v) => pad.t + (1 - (Math.max(y0, Math.min(y1, v)) - y0) / (y1 - y0 || 1)) * (H - pad.t - pad.b);
  const sy = invert ? (v) => H - pad.b - (syRaw(v) - pad.t) : syRaw;
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', 'aria-label': label });
  const g = el('g');
  for (const t of ticks) {
    const yy = sy(t);
    g.appendChild(el('line', { x1: pad.l, x2: W - pad.r, y1: yy, y2: yy, class: 'grid' }));
    const tx = el('text', { x: pad.l - 6, y: yy + 4, class: 'tick', 'text-anchor': 'end' }); tx.textContent = fmtY(t); g.appendChild(tx);
  }
  for (const t of niceTicks(x0, x1, 4)) {
    const tx = el('text', { x: sx(t), y: H - 6, class: 'tick', 'text-anchor': 'middle' }); tx.textContent = fmtX(t); g.appendChild(tx);
  }
  svg.appendChild(g);
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${sx(p[0]).toFixed(1)},${sy(p[1]).toFixed(1)}`).join('');
  const base = invert ? pad.t : H - pad.b;
  const gid = 'g' + Math.random().toString(36).slice(2, 8);
  const defs = el('defs');
  const lg = el('linearGradient', { id: gid, x1: 0, y1: invert ? 1 : 0, x2: 0, y2: invert ? 0 : 1 });
  lg.appendChild(el('stop', { offset: 0, 'stop-color': color, 'stop-opacity': 0.35 }));
  lg.appendChild(el('stop', { offset: 1, 'stop-color': color, 'stop-opacity': 0.02 }));
  defs.appendChild(lg); svg.appendChild(defs);
  svg.appendChild(el('path', { d: `${d}L${sx(pts.at(-1)[0]).toFixed(1)},${base}L${sx(pts[0][0]).toFixed(1)},${base}Z`, fill: `url(#${gid})` }));
  svg.appendChild(el('path', { d, fill: 'none', stroke: color, 'stroke-width': 2.2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
  if (opts.avg != null) {
    const ya = sy(opts.avg);
    svg.appendChild(el('line', { x1: pad.l, x2: W - pad.r, y1: ya, y2: ya, class: 'avg' }));
  }
  // curseur
  const cur = el('g', { class: 'cursor', visibility: 'hidden' });
  const vline = el('line', { y1: pad.t, y2: H - pad.b });
  const dot = el('circle', { r: 4.5, fill: color });
  const bubble = el('g');
  const bg = el('rect', { rx: 7, height: 22, class: 'bubble' });
  const bt = el('text', { class: 'bubble-t', y: 15 });
  bubble.append(bg, bt);
  cur.append(vline, dot, bubble);
  svg.appendChild(cur);
  container.appendChild(svg);
  const scrub = (clientX) => {
    const r = svg.getBoundingClientRect();
    const px = ((clientX - r.left) / r.width) * W;
    const xv = x0 + ((px - pad.l) / (W - pad.l - pad.r)) * (x1 - x0);
    let best = 0;
    for (let i = 1; i < pts.length; i++) if (Math.abs(pts[i][0] - xv) < Math.abs(pts[best][0] - xv)) best = i;
    const p = pts[best];
    const cx = sx(p[0]), cy = sy(p[1]);
    cur.setAttribute('visibility', 'visible');
    vline.setAttribute('x1', cx); vline.setAttribute('x2', cx);
    dot.setAttribute('cx', cx); dot.setAttribute('cy', cy);
    bt.textContent = `${fmtX(p[0])} · ${fmtY(p[1])}`;
    const bw = bt.getComputedTextLength ? bt.getComputedTextLength() + 16 : 90;
    const bx = Math.max(pad.l, Math.min(W - pad.r - bw, cx - bw / 2));
    bg.setAttribute('width', bw); bg.setAttribute('x', bx); bt.setAttribute('x', bx + 8);
    bubble.setAttribute('transform', `translate(0, ${Math.max(0, Math.min(H - pad.b - 24, cy - 32))})`);
    onScrub?.(p[2]);
  };
  const end = () => { cur.setAttribute('visibility', 'hidden'); onScrub?.(null); };
  svg.addEventListener('pointerdown', (e) => { svg.setPointerCapture(e.pointerId); scrub(e.clientX); });
  svg.addEventListener('pointermove', (e) => { if (e.buttons || e.pointerType === 'mouse') scrub(e.clientX); });
  svg.addEventListener('pointerup', () => setTimeout(end, 1200));
  svg.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') end(); });
}

/** Barres verticales (totaux hebdomadaires). items: [{label, value, highlight}] */
export function barChart(container, items, { height = 110, fmt = (v) => v, color = 'var(--accent)' } = {}) {
  container.innerHTML = '';
  container.classList.add('chart');
  const W = container.clientWidth || 340, H = height;
  const pad = { l: 4, r: 4, t: 18, b: 20 };
  const max = Math.max(1e-9, ...items.map((i) => i.value));
  const bw = (W - pad.l - pad.r) / items.length;
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H });
  items.forEach((it, k) => {
    const h = (it.value / max) * (H - pad.t - pad.b);
    const x = pad.l + k * bw + bw * 0.18;
    const w = bw * 0.64;
    svg.appendChild(el('rect', { x, y: H - pad.b - Math.max(2, h), width: w, height: Math.max(2, h), rx: Math.min(6, w / 3), fill: it.highlight ? color : 'var(--bar)', class: 'bar' }));
    const lab = el('text', { x: x + w / 2, y: H - 5, class: 'tick', 'text-anchor': 'middle' }); lab.textContent = it.label; svg.appendChild(lab);
    if (it.value > 0 && (it.highlight || items.length <= 8)) {
      const v = el('text', { x: x + w / 2, y: H - pad.b - Math.max(2, h) - 5, class: 'tick strong', 'text-anchor': 'middle' }); v.textContent = fmt(it.value); svg.appendChild(v);
    }
  });
  container.appendChild(svg);
}

/** Vignette de trace (pour l'historique), sans fond de carte. */
export function trackThumb(coords, { w = 64, h = 64, color = 'var(--accent)' } = {}) {
  if (!coords || coords.length < 2) return '';
  let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
  const k = Math.cos((coords[0][0] * Math.PI) / 180);
  for (const [lat, lon] of coords) { const x = lon * k; a = Math.min(a, x); c = Math.max(c, x); b = Math.min(b, lat); d = Math.max(d, lat); }
  const s = Math.min((w - 10) / (c - a || 1e-9), (h - 10) / (d - b || 1e-9));
  const ox = (w - (c - a) * s) / 2, oy = (h - (d - b) * s) / 2;
  const path = coords.map(([lat, lon], i) => `${i ? 'L' : 'M'}${(ox + (lon * k - a) * s).toFixed(1)},${(h - oy - (lat - b) * s).toFixed(1)}`).join('');
  return `<svg class="thumb" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" aria-hidden="true"><path d="${path}" fill="none" stroke="${color}" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round"/></svg>`;
}
