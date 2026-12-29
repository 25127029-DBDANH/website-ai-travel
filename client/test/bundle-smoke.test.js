// T-069b CI guard: bundle the whole client in memory so a bad named import
// (e.g. a lucide-react icon that does not exist) fails `npm test`, not only `vite build`.
import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

test('client bundles with esbuild without errors', async () => {
  const result = await build({
    entryPoints: [fileURLToPath(new URL('../src/main.jsx', import.meta.url))],
    bundle: true,
    write: false,
    outdir: '/tmp/client-bundle-smoke',
    format: 'esm',
    // Static files are Vite's job: /images/* lives in public/, leaflet images are copied.
    external: ['/images/*'],
    loader: { '.js': 'jsx', '.png': 'file', '.jpg': 'file', '.jpeg': 'file', '.svg': 'file', '.webp': 'file', '.woff': 'file' },
    jsx: 'automatic',
    logLevel: 'silent'
  });
  assert.deepEqual(result.errors, []);
  assert.ok(result.outputFiles.some((file) => file.path.endsWith('.js') && file.contents.length > 0));
});
