#!/usr/bin/env node
// Icon generator for freekoko: one mark, a heart ("kokoro") drawn as the bars
// of a waveform, rendered for every place the app shows an icon.
//
//   resources/tray/tray-{idle,running,error}{,@2x}.png   menu bar (template)
//   build/icon.icns                                       app bundle
//   src/assets/app-icon.svg                               About card
//   ../screens/icon.png                                   README
//
// Usage: npm run generate:icons
// Needs `rsvg-convert` (brew install librsvg) and macOS `iconutil`. The outputs
// are committed, so this only runs when the art changes.

import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TMP = resolve(APP, 'out', 'icons');
mkdirSync(TMP, { recursive: true });

// ---------- The mark ------------------------------------------------------

// Top and bottom of the heart at horizontal position u in [-1, 1], in units of
// the heart's half width, y down, from the classic parametric heart curve.
function heartSpan(u) {
  let top = Infinity;
  let bottom = -Infinity;
  for (let i = 0; i <= 4000; i++) {
    const t = (i / 4000) * 2 * Math.PI;
    const x = Math.sin(t) ** 3;
    if (Math.abs(x - u) > 0.01) continue;
    const y = -(13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t)) / 16;
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  return [top, bottom];
}

// `count` capsules of width `w` and gap `g` tracing a heart `height` tall,
// centred on (cx, cy). `snap` rounds the ends to a pixel grid.
function bars({ count, w, g, height, cx, cy, snap = 0 }) {
  const width = count * w + (count - 1) * g;
  const round = (v) => (snap ? Math.round(v / snap) * snap : v);
  const spans = Array.from({ length: count }, (_, i) => {
    const x = i * (w + g);
    return [x, ...heartSpan(((x + w / 2) / width) * 2 - 1)];
  });
  const min = Math.min(...spans.map((s) => s[1]));
  const max = Math.max(...spans.map((s) => s[2]));
  const k = height / (max - min);
  return spans.map(([x, top, bottom]) => {
    const y = round(cy - height / 2 + (top - min) * k);
    const h = Math.max(w, round(cy - height / 2 + (bottom - min) * k) - y);
    return { x: cx - width / 2 + x, y, w, h };
  });
}

const rects = (list, attrs = '') =>
  list
    .map((b) => `<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="${b.w / 2}" ${attrs}/>`)
    .join('');

// ---------- Menu bar ------------------------------------------------------

// 22 pt canvas. Bars are 2 pt wide on whole points and their ends sit on half
// points, so the art is crisp at 1x and 2x. Black + alpha only: the main
// process marks these as template images and macOS tints them.
const TRAY = bars({ count: 7, w: 2, g: 1, height: 16, cx: 11, cy: 11, snap: 0.5 });

const tray = {
  // Server up.
  running: rects(TRAY),
  // Server down: the same mark, dimmed.
  idle: `<g opacity="0.4">${rects(TRAY)}</g>`,
  // Crashed, port taken: struck through, with a gap either side of the stroke.
  error: `
    <mask id="cut">
      <rect width="22" height="22" fill="#fff"/>
      <path d="M3 3.5 19 18.5" stroke="#000" stroke-width="4.5" stroke-linecap="round"/>
    </mask>
    <g mask="url(#cut)">${rects(TRAY)}</g>
    <path d="M3 3.5 19 18.5" stroke="#000" stroke-width="1.75" stroke-linecap="round"/>`,
};

function png(svg, out, size) {
  const src = resolve(TMP, 'tmp.svg');
  writeFileSync(src, svg);
  execFileSync('rsvg-convert', ['-w', String(size), '-h', String(size), '-o', out, src]);
}

for (const [state, body] of Object.entries(tray)) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 22 22">${body}</svg>`;
  png(svg, resolve(APP, 'resources', 'tray', `tray-${state}.png`), 22);
  png(svg, resolve(APP, 'resources', 'tray', `tray-${state}@2x.png`), 44);
}

// ---------- App icon ------------------------------------------------------

// macOS grid: an 824 px plate in a 1024 px canvas, corner radius 22.5 %.
const APP_BARS = rects(bars({ count: 7, w: 56, g: 28, height: 448, cx: 512, cy: 520 }));

const appIcon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">
  <defs>
    <linearGradient id="plate" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#3a2a4f"/>
      <stop offset="1" stop-color="#120d1c"/>
    </linearGradient>
    <radialGradient id="glow" cx="0.5" cy="0.5" r="0.5">
      <stop offset="0" stop-color="#ff5a7a" stop-opacity="0.45"/>
      <stop offset="1" stop-color="#ff5a7a" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="ink" gradientUnits="userSpaceOnUse" x1="240" y1="300" x2="784" y2="740">
      <stop offset="0" stop-color="#ff3d7f"/>
      <stop offset="0.55" stop-color="#ff7a59"/>
      <stop offset="1" stop-color="#ffc857"/>
    </linearGradient>
    <linearGradient id="rim" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#fff" stop-opacity="0.28"/>
      <stop offset="0.5" stop-color="#fff" stop-opacity="0"/>
    </linearGradient>
    <filter id="shadow" x="-20%" y="-20%" width="140%" height="140%">
      <feDropShadow dx="0" dy="12" stdDeviation="14" flood-color="#000" flood-opacity="0.35"/>
    </filter>
    <filter id="soft" x="-20%" y="-20%" width="140%" height="140%">
      <feDropShadow dx="0" dy="6" stdDeviation="10" flood-color="#000" flood-opacity="0.35"/>
    </filter>
  </defs>
  <rect x="100" y="100" width="824" height="824" rx="185.4" fill="url(#plate)" filter="url(#shadow)"/>
  <ellipse cx="512" cy="520" rx="400" ry="380" fill="url(#glow)"/>
  <rect x="102" y="102" width="820" height="820" rx="183.4" fill="none" stroke="url(#rim)" stroke-width="4"/>
  <g fill="url(#ink)" filter="url(#soft)">${APP_BARS}</g>
</svg>
`;

writeFileSync(resolve(APP, 'src', 'assets', 'app-icon.svg'), appIcon);
png(appIcon, resolve(APP, '..', 'screens', 'icon.png'), 256);

const iconset = resolve(TMP, 'icon.iconset');
rmSync(iconset, { recursive: true, force: true });
mkdirSync(iconset);
for (const pt of [16, 32, 128, 256, 512]) {
  png(appIcon, resolve(iconset, `icon_${pt}x${pt}.png`), pt);
  png(appIcon, resolve(iconset, `icon_${pt}x${pt}@2x.png`), pt * 2);
}
execFileSync('iconutil', ['-c', 'icns', '-o', resolve(APP, 'build', 'icon.icns'), iconset]);

console.log('icons written');
