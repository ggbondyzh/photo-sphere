/**
 * 扫描 photos/ 目录中的图片，生成 photos.js 清单。
 * 已存在的图片会保留原有的标题与说明（按文件名匹配）。
 * 用法： node add-photos.mjs
 */
import { readdirSync, statSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, extname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const photoDir = join(here, 'photos');
const manifest = join(here, 'photos.js');
const EXT = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.avif', '.svg', '.heic']);

if (!existsSync(photoDir)) {
  console.error('找不到 photos/ 目录');
  process.exit(1);
}

/* 读取旧清单，尽量保留标题 */
const prev = new Map();
if (existsSync(manifest)) {
  const old = readFileSync(manifest, 'utf8');
  const re = /src\s*:\s*'([^']+)'[\s\S]*?title\s*:\s*'([^']*)'(?:[\s\S]*?caption\s*:\s*'([^']*)')?/g;
  let m;
  while ((m = re.exec(old)) !== null) {
    prev.set(basename(m[1]), { title: m[2], caption: m[3] || '' });
  }
}

const files = readdirSync(photoDir)
  .filter((f) => EXT.has(extname(f).toLowerCase()))
  .filter((f) => {
    try { return statSync(join(photoDir, f)).isFile(); } catch { return false; }
  })
  .sort((a, b) => a.localeCompare(b, 'zh-Hans-CN', { numeric: true }));

const items = files.map((f, i) => {
  const key = basename(f);
  const old = prev.get(key);
  const raw = basename(f, extname(f));
  // 纯数字文件名（01.jpg）→ 「照片 01」；占位图给个像样的标题；其余用文件名
  let fallback = raw;
  if (/^\d+$/.test(raw)) fallback = `照片 ${raw.padStart(2, '0')}`;
  else if (/^sample-(\d+)$/.test(raw)) fallback = `示例影像 ${raw.slice(-2)}`;
  const title = old?.title || fallback;
  const caption = old?.caption || '';
  return { src: `photos/${f}`, title, caption };
});

const body = `/* 自动生成于 ${new Date().toISOString()} — 请勿手工编辑，改动会在下次运行时被覆盖。
   想写说明文字，可在本文件加入 caption 字段，或直接改 add-photos.mjs 的生成逻辑。 */
window.PHOTOS = [
${items.map((p) => `  { src: '${p.src}', title: '${p.title.replace(/'/g, "\\'")}', caption: '${p.caption.replace(/'/g, "\\'")}' }`).join(',\n')}
];
`;

writeFileSync(manifest, body, 'utf8');
console.log(`photos.js 已更新：共 ${items.length} 张照片`);
items.forEach((p, i) => console.log(`  ${String(i + 1).padStart(2, '0')}  ${p.src}  ·  ${p.title}`));
