import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const checker = fileURLToPath(new URL('../scripts/check-bundle.mjs', import.meta.url));
const entry = '<script type="module" src="/main.js"></script>';
for (const [name, html, main, child, error] of [
  ['lazy import and static cycle', '', 'import "./child.js"', 'import "./main.js"; import("./vendor-three-a.js")'],
  ['preload', '<link href="/vendor-three-a.js" rel="modulepreload">', '', '', /index.html loads/],
  ['script', '<script src="vendor-three-a.js"></script>', '', '', /index.html loads/],
  ['direct', '', 'import "./vendor-three-a.js"', '', /main.js statically imports/],
  ['transitive', '', 'import "./child.js"', 'export * from "./vendor-three-a.js"', /child.js statically imports/],
  ['gzip budget', '', JSON.stringify(randomBytes(180000).toString('base64')), '', /exceeds 155 kB/],
]) {
  test(`production bundle: ${name}`, t => {
    const dir = mkdtempSync(join(tmpdir(), 'bundle-test-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    for (const [file, content] of Object.entries({ 'index.html': entry + html, 'main.js': main, 'child.js': child })) {
      writeFileSync(join(dir, file), content);
    }
    const result = spawnSync(process.execPath, [checker, dir], { encoding: 'utf8' });
    assert.equal(result.status, error ? 1 : 0, result.stderr);
    if (error) assert.match(result.stderr, error);
  });
}
