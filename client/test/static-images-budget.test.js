import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

// T-221 CI guard: client/public/images once held 46 MB (banh-mi.png alone 21 MB) that
// every visitor could download. Keep each static image small and every reference valid.
const CLIENT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const IMAGES = path.join(CLIENT, 'public/images');
const MAX_BYTES = 500 * 1024;

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });
}

test('every image in client/public/images is at most 500 KB', () => {
  const tooBig = walk(IMAGES)
    .filter((file) => /\.(png|jpe?g|webp|avif|gif)$/i.test(file))
    .map((file) => [path.relative(CLIENT, file), fs.statSync(file).size])
    .filter(([, size]) => size > MAX_BYTES)
    .map(([file, size]) => `${file} (${Math.round(size / 1024)} KB)`);
  assert.deepEqual(tooBig, [], 'Nén bằng sips (JPEG ≤ 300 KB, cạnh dài ≤ 1920) trước khi commit');
});

test('every /images/… path used in the source exists', () => {
  const sources = walk(path.join(CLIENT, 'src')).filter((file) => /\.(jsx?|css)$/.test(file));
  sources.push(path.join(CLIENT, 'index.html'));
  const missing = new Set();
  for (const file of sources) {
    const text = fs.readFileSync(file, 'utf8');
    const refs = [
      ...[...text.matchAll(/\/images\/([\w\-./@]+\.(?:png|jpe?g|webp|avif|svg))/g)].map((m) => m[1]),
      ...[...text.matchAll(/\bphoto\('([\w\-.@]+\.(?:png|jpe?g|webp))'\)/g)].map((m) => m[1])
    ];
    for (const ref of refs) {
      if (!fs.existsSync(path.join(IMAGES, ref))) missing.add(`${path.relative(CLIENT, file)} → /images/${ref}`);
    }
  }
  assert.deepEqual([...missing], []);
});

test('vercel.json caches /images for a week and maps the old .png names', () => {
  const config = JSON.parse(fs.readFileSync(path.join(CLIENT, 'vercel.json'), 'utf8'));
  const images = config.headers.find((rule) => rule.source === '/images/(.*)');
  const cache = images?.headers.find((h) => h.key === 'Cache-Control')?.value;
  assert.equal(cache, 'public, max-age=604800, stale-while-revalidate=86400');
  const catchAll = config.rewrites.findIndex((rule) => rule.destination === '/index.html');
  for (const legacy of ['pho', 'banh-mi', 'background']) {
    const index = config.rewrites.findIndex((rule) => rule.source === `/images/${legacy}.png`);
    assert.ok(index !== -1 && index < catchAll, `${legacy}.png must rewrite before the SPA fallback`);
    assert.ok(fs.existsSync(path.join(IMAGES, `${legacy}.jpg`)));
  }
});
