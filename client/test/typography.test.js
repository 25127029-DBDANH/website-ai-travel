// T-265 CI guard: the type scale lives in tailwind.config.js (roles: DESIGN.md, section Typography).
// These tests fail when a size, weight or spacing outside it comes back.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';
import tailwindConfig from '../tailwind.config.js';

const srcRoot = fileURLToPath(new URL('../src', import.meta.url));

function filesIn(dir, pattern) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return filesIn(full, pattern);
    return pattern.test(entry.name) ? [full] : [];
  });
}

// Tailwind replaces its default scale with ours, so an unknown class would be dropped silently:
// the text then takes its parent's size and nobody is told.
const CLASS_RULES = [
  [/(?<![\w-])text-\[(?:length:)?(?:[\d.]|clamp|min\(|max\(|calc)[^\]]*\]/g, 'use text-xs, sm, base, xl, 2xl, headline or display'],
  [/(?<![\w-])text-(?:lg|[3-9]xl)(?![\w-])/g, 'not in the scale: use text-base, text-xl or text-2xl'],
  [/(?<![\w-])leading-(?:\[[^\]]*\]|loose|\d+)(?![\w-])/g, 'use leading-none, tight, snug, normal or relaxed'],
  [/(?<![\w-])tracking-(?:\[[^\]]*\]|tighter|wide|wider|widest)(?![\w-])/g, 'use tracking-tight or tracking-caps'],
  [/(?<![\w-])font-(?:\[[^\]]*\]|thin|extralight|light|black|serif|mono)(?![\w-])/g, 'weights are 400 to 700, one family'],
  [/(?<![\w-])italic(?![\w-])/g, 'no italic is loaded']
];

function classProblems(source) {
  return CLASS_RULES.flatMap(([pattern, hint]) => [...source.matchAll(pattern)].map((m) => `${m[0]}: ${hint}`));
}

const CSS_SIZES = new Set(['0.75rem', '0.875rem', '1rem', '1.25rem', '1.5rem']);

function cssProblems(source) {
  return source.split('\n').flatMap((line, index) => {
    const size = line.match(/(?<![\w-])font-size:\s*([^;]+);/)?.[1];
    if (!size || CSS_SIZES.has(size) || /\/\* off-scale: .{10,} \*\//.test(line)) return [];
    return [`line ${index + 1}: font-size ${size} is off the scale (or say why: /* off-scale: reason */)`];
  });
}

test('the scale is small, starts at 12px and follows the browser text size', () => {
  const { fontSize, fontWeight, screens } = tailwindConfig.theme;
  assert.deepEqual(Object.keys(fontSize), ['xs', 'sm', 'base', 'xl', '2xl', 'headline', 'display']);
  for (const [name, [size, lineHeight]] of Object.entries(fontSize)) {
    const smallest = parseFloat(size.replace('clamp(', ''));
    assert.match(size, /rem/, `${name} must be in rem`);
    assert.ok(smallest >= 0.75, `${name} is under 12px`);
    // Be Vietnam Pro draws Ễ, Ộ, Ữ 1.15em above and .25em below the baseline.
    assert.ok(Number(lineHeight) >= 1.2, `${name} line height would cut stacked Vietnamese marks`);
  }
  assert.deepEqual(Object.values(fontWeight), ['400', '500', '600', '700', '800']);
  // px here would keep the desktop header at 200% text, with its menu printed over the buttons.
  for (const width of Object.values(screens)) assert.match(width, /em$/);
});

test('components only use sizes, weights and spacing from the scale', () => {
  const problems = [];
  for (const file of filesIn(srcRoot, /\.jsx?$/)) {
    const name = relative(srcRoot, file).split(sep).join('/');
    if (name.startsWith('i18n/')) continue;
    const source = readFileSync(file, 'utf8');
    for (const problem of classProblems(source)) problems.push(`${name}: ${problem}`);
    if (/font-extrabold/.test(source) && !name.startsWith('components/landing/')) {
      problems.push(`${name}: font-extrabold belongs to the landing page only`);
    }
    for (const [, size] of source.matchAll(/fontSize(?:=|:\s*)["'{]*([\d.]+)/g)) {
      if (Number(size) < 12) problems.push(`${name}: fontSize ${size} is under 12px`);
    }
    for (const [query] of source.matchAll(/(?:(?:min|max)-\[|matchMedia\(['"`]\((?:min|max)-width: )[\d.]+px/g)) {
      if (!/^(?:min|max)-\[/.test(query) || source.includes(`${query}]:`)) {
        problems.push(`${name}: ${query} must be in em, like the breakpoints in tailwind.config.js`);
      }
    }
  }
  assert.deepEqual(problems, []);
});

test('stylesheets only use sizes from the scale, or say why not', () => {
  for (const file of filesIn(srcRoot, /\.css$/)) {
    const source = readFileSync(file, 'utf8');
    assert.deepEqual(cssProblems(source), [], relative(srcRoot, file));
    assert.equal(/@media[^{]*width[^{]*\dpx/.test(source), false, `${relative(srcRoot, file)}: width queries are in em`);
  }
});

test('the guard itself catches what it is for', () => {
  for (const bad of ['text-[11px]', 'sm:text-[0.8rem]', 'text-lg', 'md:text-3xl', 'leading-[1.05]', 'tracking-wide', 'font-black', 'italic']) {
    assert.equal(classProblems(`<p className="mt-1 ${bad}">`).length, 1, bad);
  }
  for (const good of ['text-xs', 'text-[#D8CFC0]', 'text-headline', 'not-italic', 'leading-snug', 'tracking-caps']) {
    assert.deepEqual(classProblems(`<p className="mt-1 ${good}">`), [], good);
  }
  assert.equal(cssProblems('  font-size: 13px;').length, 1);
  assert.equal(cssProblems('  font-size: 13px; /* off-scale: */').length, 1);
  assert.equal(cssProblems('  font-size: 9px; /* off-scale: an icon inside a dot */').length, 0);
});

test('phone and tablet inputs are at least 16px, so iOS does not zoom the page', () => {
  const css = readFileSync(join(srcRoot, 'styles.css'), 'utf8');
  const rule = css.match(/@media \(pointer: coarse\) \{\s*html:root :is\((input[^)]*)\)[^{]*\{([^}]*)\}/);
  assert.ok(rule, 'the coarse pointer rule is gone');
  for (const field of ['input', 'select', 'textarea']) assert.ok(rule[1].includes(field), field);
  assert.match(rule[2], /font-size: max\(1rem, 16px\)/);
});

// Reads one table of a WOFF 1.0 file.
function woffTable(buffer, tag) {
  assert.equal(buffer.toString('latin1', 0, 4), 'wOFF');
  for (let i = 0; i < buffer.readUInt16BE(12); i += 1) {
    const at = 44 + i * 20;
    if (buffer.toString('latin1', at, at + 4) !== tag) continue;
    const [offset, packed, size] = [4, 8, 12].map((step) => buffer.readUInt32BE(at + step));
    const data = buffer.subarray(offset, offset + packed);
    return packed < size ? inflateSync(data) : data;
  }
  throw new Error(`no ${tag} table`);
}

test('money and times line up: every digit in the tabular font has one width', () => {
  for (const weight of [400, 500, 600, 700]) {
    const font = readFileSync(join(srcRoot, `fonts/be-vietnam-pro-digits-${weight}.woff`));
    const glyphs = woffTable(font, 'maxp').readUInt16BE(4);
    const metrics = woffTable(font, 'hhea').readUInt16BE(34);
    const hmtx = woffTable(font, 'hmtx');
    const width = (glyph) => hmtx.readUInt16BE(Math.min(glyph, metrics - 1) * 4);
    const digits = Array.from({ length: glyphs - 1 }, (_, i) => width(i + 1));
    assert.ok(digits.length >= 10, `${weight}: ${digits.length} digits`);
    assert.equal(new Set(digits).size, 1, `${weight}: digit widths ${digits}`);
  }
  const css = readFileSync(join(srcRoot, 'styles.css'), 'utf8');
  assert.match(css, /\.tabular-nums \{\s*font-family: 'Be Vietnam Pro Digits'/);
});
