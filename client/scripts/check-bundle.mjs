import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve, relative } from 'node:path';
import vm from 'node:vm';
import { gzipSync } from 'node:zlib';

// Entry measured 143.58 kB gzip on 03/12. Vite reports decimal kB.
// CI limit 155 kB. preflight passes 152 kB: macOS gzip measured 520 B smaller than CI Linux (T-181).
const budget = Number(process.env.BUNDLE_BUDGET_BYTES) || 155_000;
if (!vm.SourceTextModule) {
  // Node's built-in ESM parser exposes static dependencies without executing JS.
  const child = spawnSync(process.execPath, ['--experimental-vm-modules', ...process.argv.slice(1)], { stdio: 'inherit' });
  process.exit(child.status ?? 1);
}

const root = resolve(process.argv[2]);
const base = new URL('https://dist.invalid/index.html');
const html = readFileSync(resolve(root, 'index.html'), 'utf8').replace(/<!--[\s\S]*?-->/g, '');
const entries = new Set();
const errors = [];
const sizes = [];
function isThree(url) {
  return /\/vendor-three(?:[-.][^/]*)?$/.test(url.pathname);
}
for (const [, tag, attrs] of html.matchAll(/<(script|link)\b([^>]*)>/gi)) {
  const attributes = {};
  for (const [, key, double, single, bare] of attrs.matchAll(/([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
    attributes[key.toLowerCase()] = double ?? single ?? bare ?? '';
  }
  const script = tag.toLowerCase() === 'script';
  const source = script ? attributes.src : attributes.href;
  if (!source) continue;
  const url = new URL(source, base);
  if ((script || attributes.rel?.toLowerCase().split(/\s+/).includes('modulepreload')) && isThree(url)) {
    errors.push('index.html loads ' + url.pathname);
  }
  if (script && attributes.type?.toLowerCase() === 'module') entries.add(url.href);
}
if (!entries.size) errors.push('No module entry found in index.html');
const visited = new Set();
function inspect(url) {
  if (visited.has(url.href)) return;
  visited.add(url.href);
  if (url.origin !== base.origin) throw new Error('Cannot inspect external module ' + url.href);
  const file = resolve(root, '.' + decodeURIComponent(url.pathname));
  if (relative(root, file).startsWith('..')) throw new Error('Module outside dist: ' + file);
  const source = readFileSync(file);
  if (source.includes('My Banh Mi')) errors.push(url.pathname + ' contains the hero photo pool');
  const gzip = gzipSync(source).length;
  sizes.push({ chunk: url.pathname, 'raw kB': source.length / 1000, 'gzip kB': gzip / 1000 });
  if (entries.has(url.href) && gzip > budget) errors.push(url.pathname + ` exceeds ${budget / 1000} kB gzip`);
  const parsed = new vm.SourceTextModule(source.toString());
  const imports = parsed.moduleRequests?.map(request => request.specifier) ?? parsed.dependencySpecifiers;
  for (const specifier of imports) {
    const dependency = new URL(specifier, url);
    if (isThree(dependency)) errors.push(url.pathname + ' statically imports ' + dependency.pathname);
    else inspect(dependency);
  }
}
for (const entry of entries) inspect(new URL(entry));
console.table(sizes);
if (errors.length) {
  console.error(errors.join('\n'));
  process.exitCode = 1;
}
