/**
 * 生成占位照片（SVG 抽象海报），用于在放入真实照片之前预览球内效果。
 * 用法： node make-placeholders.mjs
 */
import { writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, 'photos');
const COUNT = 40;

if (!existsSync(outDir)) mkdirSync(outDir, { recursive: true });

const PALETTES = [
  { bg1: '#1a2534', bg2: '#0a0f17', glow: '#f5b45c' },
  { bg1: '#13272a', bg2: '#080f11', glow: '#66dcc2' },
  { bg1: '#2a2016', bg2: '#0d0a06', glow: '#f0cd8c' },
  { bg1: '#1a1d2b', bg2: '#090b14', glow: '#9cc6ea' },
  { bg1: '#291c20', bg2: '#0d0809', glow: '#eda3a0' },
  { bg1: '#1e2618', bg2: '#0a0d07', glow: '#bcd189' }
];

const motifs = [
  // 同心弧
  (p) => {
    let s = '';
    for (let k = 0; k < 7; k++) {
      const r = 70 + k * 52;
      s += `<circle cx="240" cy="620" r="${r}" fill="none" stroke="${p.glow}" stroke-opacity="${(0.46 - k * 0.05).toFixed(2)}" stroke-width="3.5"/>`;
    }
    return s;
  },
  // 地平线与日轮
  (p) => `<path d="M0 520 H1200" stroke="${p.glow}" stroke-opacity="0.42" stroke-width="3.5"/>
    <circle cx="760" cy="520" r="150" fill="${p.glow}" fill-opacity="0.16"/>
    <circle cx="760" cy="520" r="92" fill="${p.glow}" fill-opacity="0.26"/>
    <circle cx="760" cy="520" r="46" fill="${p.glow}" fill-opacity="0.62"/>`,
  // 层叠山影
  (p) => `<path d="M0 640 L260 420 L430 560 L640 360 L820 540 L1010 430 L1200 600 V800 H0 Z" fill="${p.glow}" fill-opacity="0.14"/>
    <path d="M0 700 L220 560 L470 680 L700 520 L940 660 L1200 580 V800 H0 Z" fill="${p.glow}" fill-opacity="0.24"/>`,
  // 点阵
  (p) => {
    let s = '';
    for (let y = 0; y < 9; y++) {
      for (let x = 0; x < 15; x++) {
        const big = (x + y * 3) % 7 === 0;
        s += `<circle cx="${70 + x * 76}" cy="${90 + y * 74}" r="${big ? 11 : 4}" fill="${p.glow}" fill-opacity="${big ? 0.62 : 0.28}"/>`;
      }
    }
    return s;
  },
  // 斜向光束
  (p) => {
    let s = '';
    for (let k = 0; k < 5; k++) {
      const x = 160 + k * 210;
      s += `<path d="M${x} -40 L${x + 120} -40 L${x - 180} 840 L${x - 300} 840 Z" fill="${p.glow}" fill-opacity="${(0.17 - k * 0.02).toFixed(2)}"/>`;
    }
    return s;
  },
  // 波纹
  (p) => {
    let s = '';
    for (let k = 0; k < 14; k++) {
      const y = 120 + k * 46;
      s += `<path d="M-40 ${y} Q 300 ${y - 60 - k * 4} 600 ${y} T 1240 ${y - 30}" fill="none" stroke="${p.glow}" stroke-opacity="${(0.38 - k * 0.022).toFixed(2)}" stroke-width="3.2"/>`;
    }
    return s;
  }
];

for (let i = 0; i < COUNT; i++) {
  const p = PALETTES[i % PALETTES.length];
  const motif = motifs[i % motifs.length](p, i);
  const n = String(i + 1).padStart(2, '0');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="533" viewBox="0 0 1200 800">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${p.bg1}"/><stop offset="1" stop-color="${p.bg2}"/>
    </linearGradient>
    <radialGradient id="haze" cx="0.72" cy="0.3" r="0.72">
      <stop offset="0" stop-color="${p.glow}" stop-opacity="0.30"/>
      <stop offset="1" stop-color="${p.glow}" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="1200" height="800" fill="url(#bg)"/>
  <rect width="1200" height="800" fill="url(#haze)"/>
  ${motif}
  <rect x="26" y="26" width="1148" height="748" fill="none" stroke="#ffffff" stroke-opacity="0.11" stroke-width="2.5"/>
  <text x="58" y="742" font-family="Consolas, Menlo, monospace" font-size="30" letter-spacing="7" fill="#ffffff" fill-opacity="0.45">SAMPLE ${n}</text>
  <text x="1142" y="742" text-anchor="end" font-family="Consolas, Menlo, monospace" font-size="22" letter-spacing="5" fill="${p.glow}" fill-opacity="0.6">PHOTO DOME</text>
</svg>`;
  writeFileSync(join(outDir, `sample-${n}.svg`), svg, 'utf8');
}

console.log(`已生成 ${COUNT} 张占位图 → photos/sample-01.svg … sample-${String(COUNT).padStart(2, '0')}.svg`);
