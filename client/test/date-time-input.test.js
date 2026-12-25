// T-248: hàm thuần parseTypedDate/parseTypedTime/formatTypedDate, component TypedDateTimeInput,
// nối dây StepWhenWhere/TripSummary/TripIntro và i18n 5 ngôn ngữ.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ja from '../src/i18n/locales/ja.js';
import ko from '../src/i18n/locales/ko.js';
import zh from '../src/i18n/locales/zh.js';
import { translations } from '../src/i18n/translations.js';
import {
  formatTravelDate,
  formatTypedDate,
  joinDescribedBy,
  parseIsoDateUtc,
  parseTypedDate,
  parseTypedTime,
  smartTypedEdit,
  typedRemainder
} from '../src/lib/dateTimeInput.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readSrc = (rel) => fs.readFileSync(path.join(ROOT, 'src', rel), 'utf8');

function findElements(node, predicate, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const child of node) findElements(child, predicate, out);
    return out;
  }
  if (predicate(node)) out.push(node);
  if (node.props && node.props.children !== undefined) {
    findElements(node.props.children, predicate, out);
  }
  return out;
}

async function loadTypedDateTimeInputForTests() {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'typed-datetime-test-'));
  const reactShimPath = path.join(dir, 'react-shim.mjs');
  const lucideShimPath = path.join(dir, 'lucide-shim.mjs');
  const ssrOutfile = path.join(dir, 'ssr.mjs');
  const interactiveOutfile = path.join(dir, 'interactive.mjs');

  fs.writeFileSync(
    reactShimPath,
    `
let stateSlots = [];
let refSlots = [];
let effectSlots = [];
let cursor = 0;

export function __resetHooks() {
  stateSlots = [];
  refSlots = [];
  effectSlots = [];
  cursor = 0;
}

export function __beginRender() {
  cursor = 0;
}

export function __flushEffects() {
  for (let i = 0; i < effectSlots.length; i += 1) {
    const slot = effectSlots[i];
    if (!slot || !slot.pending) continue;
    slot.pending = false;
    slot.fn();
  }
}

export function useState(initial) {
  const idx = cursor++;
  if (!(idx in stateSlots)) {
    stateSlots[idx] = typeof initial === 'function' ? initial() : initial;
  }
  const setState = (next) => {
    stateSlots[idx] = typeof next === 'function' ? next(stateSlots[idx]) : next;
  };
  return [stateSlots[idx], setState];
}

export function useRef(initial) {
  const idx = cursor++;
  if (!(idx in refSlots)) {
    refSlots[idx] = { current: initial };
  }
  return refSlots[idx];
}

export function useEffect(fn, deps) {
  const idx = cursor++;
  const prev = effectSlots[idx];
  const changed =
    !prev ||
    !Array.isArray(deps) ||
    !Array.isArray(prev.deps) ||
    deps.length !== prev.deps.length ||
    deps.some((d, i) => !Object.is(d, prev.deps[i]));
  effectSlots[idx] = { fn, deps, pending: changed };
}

export function createElement(type, props, ...children) {
  return {
    type,
    props: {
      ...(props || {}),
      children: children.length === 0 ? undefined : children.length === 1 ? children[0] : children
    }
  };
}

export const Fragment = Symbol('Fragment');
export const React = { createElement, Fragment, useState, useRef, useEffect };
export default React;
`
  );

  fs.writeFileSync(
    lucideShimPath,
    `export function Calendar(props) { return { type: 'svg', props }; }\n`
  );

  const componentEntry = path.join(ROOT, 'src/components/tripForm/TypedDateTimeInput.jsx');
  const externalPkgs = new Set([
    'react',
    'react/jsx-runtime',
    'react/jsx-dev-runtime',
    'react-dom',
    'react-dom/server',
    'lucide-react'
  ]);

  await build({
    entryPoints: [componentEntry],
    outfile: ssrOutfile,
    bundle: true,
    format: 'esm',
    platform: 'node',
    jsx: 'automatic',
    plugins: [
      {
        name: 'resolve-ssr-external',
        setup(pluginBuild) {
          pluginBuild.onResolve({ filter: /^[^./]/ }, (args) => {
            if (externalPkgs.has(args.path)) {
              return { path: import.meta.resolve(args.path), external: true };
            }
            return null;
          });
        }
      }
    ]
  });

  const reactShimUrl = pathToFileURL(reactShimPath).href;
  const lucideShimUrl = pathToFileURL(lucideShimPath).href;

  await build({
    entryPoints: [componentEntry],
    outfile: interactiveOutfile,
    bundle: true,
    format: 'esm',
    platform: 'node',
    jsx: 'transform',
    jsxFactory: 'React.createElement',
    jsxFragment: 'React.Fragment',
    banner: { js: `import React from ${JSON.stringify(reactShimUrl)};` },
    plugins: [
      {
        name: 'test-shims',
        setup(pluginBuild) {
          pluginBuild.onResolve({ filter: /^react$/ }, () => ({ path: reactShimUrl, external: true }));
          pluginBuild.onResolve({ filter: /^lucide-react$/ }, () => ({ path: lucideShimUrl, external: true }));
        }
      }
    ]
  });

  const ssrMod = await import(pathToFileURL(ssrOutfile).href);
  const interactiveMod = await import(pathToFileURL(interactiveOutfile).href);
  const hooks = await import(pathToFileURL(reactShimPath).href);

  return {
    SsrComponent: ssrMod.default,
    InteractiveComponent: interactiveMod.default,
    hooks,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true })
  };
}

test('parseIsoDateUtc parses valid YYYY-MM-DD in UTC and rejects invalid/overflow dates', () => {
  const christmas = parseIsoDateUtc('2026-12-25');
  assert.ok(christmas instanceof Date);
  assert.equal(christmas.toISOString(), '2026-12-25T00:00:00.000Z');

  const trimmed = parseIsoDateUtc('  2024-02-29  ');
  assert.ok(trimmed instanceof Date);
  assert.equal(trimmed.toISOString(), '2024-02-29T00:00:00.000Z');

  for (const bad of [
    '',
    '   ',
    null,
    undefined,
    20261225,
    '25/12/2026',
    '2026-2-5',
    '2025-02-29',
    '2026-02-30',
    '2026-13-01',
    '2026-00-10',
    '2026-01-00',
    '2026-04-31',
    '2026-12-25T10:00:00Z'
  ]) {
    assert.equal(parseIsoDateUtc(bad), null, `Expected null for ${String(bad)}`);
  }
});

test('formatTypedDate converts valid ISO dates to DD/MM/YYYY and returns empty for invalid values', () => {
  assert.equal(formatTypedDate('2026-12-25'), '25/12/2026');
  assert.equal(formatTypedDate('2027-01-05'), '05/01/2027');
  assert.equal(formatTypedDate('2024-02-29'), '29/02/2024');
  assert.equal(formatTypedDate(''), '');
  assert.equal(formatTypedDate(null), '');
  assert.equal(formatTypedDate('2025-02-29'), '');
  assert.equal(formatTypedDate('25/12/2026'), '');
});

test('formatTravelDate formats ISO dates in UTC across all 5 languages and returns empty for invalid values', () => {
  const vi = formatTravelDate('2026-12-25', 'vi');
  assert.match(vi, /25\/12\/2026/);
  assert.match(vi, /Thứ Sáu/i);

  const en = formatTravelDate('2026-12-25', 'en');
  assert.match(en, /Friday/i);
  assert.match(en, /12\/25\/2026/);

  for (const lang of ['zh', 'ko', 'ja']) {
    const formatted = formatTravelDate('2026-12-25', lang);
    assert.ok(
      formatted.includes('2026') && formatted.includes('12') && formatted.includes('25'),
      `${lang}: ${formatted}`
    );
  }

  assert.equal(formatTravelDate('', 'vi'), '');
  assert.equal(formatTravelDate(null, 'vi'), '');
  assert.equal(formatTravelDate('2026-02-31', 'vi'), '');
  assert.equal(formatTravelDate('not-a-date', 'en'), '');
});

test('parseTypedDate accepts all documented formats, handles year rollover, and rejects invalid/out-of-range dates', () => {
  const opts = { today: '2026-12-21', min: '2026-12-20', max: '2027-12-21' };

  const validCases = [
    ['', { ok: true, empty: true, value: '', formatted: '', error: null }],
    ['   ', { ok: true, empty: true, value: '', formatted: '', error: null }],
    ['25/12/2026', { ok: true, empty: false, value: '2026-12-25', formatted: '25/12/2026', error: null }],
    ['25-12-2026', { ok: true, empty: false, value: '2026-12-25', formatted: '25/12/2026', error: null }],
    ['25.12.2026', { ok: true, empty: false, value: '2026-12-25', formatted: '25/12/2026', error: null }],
    ['25/12/26', { ok: true, empty: false, value: '2026-12-25', formatted: '25/12/2026', error: null }],
    ['25122026', { ok: true, empty: false, value: '2026-12-25', formatted: '25/12/2026', error: null }],
    ['5/1/2027', { ok: true, empty: false, value: '2027-01-05', formatted: '05/01/2027', error: null }],
    ['05/01/2027', { ok: true, empty: false, value: '2027-01-05', formatted: '05/01/2027', error: null }],
    // Full-width CJK digits/slashes
    ['２５／１２／２０２６', { ok: true, empty: false, value: '2026-12-25', formatted: '25/12/2026', error: null }],
    // Missing year: still upcoming in current year
    ['25/12', { ok: true, empty: false, value: '2026-12-25', formatted: '25/12/2026', error: null }],
    // Missing year: today itself counts as not yet passed
    ['21/12', { ok: true, empty: false, value: '2026-12-21', formatted: '21/12/2026', error: null }],
    // Missing year: already passed -> rolls over to next year
    ['20/12', { ok: true, empty: false, value: '2027-12-20', formatted: '20/12/2027', error: null }],
    ['5/1', { ok: true, empty: false, value: '2027-01-05', formatted: '05/01/2027', error: null }],
    // Exact min & max boundaries
    ['20/12/2026', { ok: true, empty: false, value: '2026-12-20', formatted: '20/12/2026', error: null }],
    ['21/12/2027', { ok: true, empty: false, value: '2027-12-21', formatted: '21/12/2027', error: null }]
  ];

  for (const [input, expected] of validCases) {
    assert.deepEqual(parseTypedDate(input, opts), expected, `parseTypedDate(${JSON.stringify(input)})`);
  }

  // Leap year rollover when year omitted
  assert.deepEqual(parseTypedDate('29/02', { today: '2027-06-01', min: '2027-05-31', max: '2028-06-01' }), {
    ok: true,
    empty: false,
    value: '2028-02-29',
    formatted: '29/02/2028',
    error: null
  });
  // Leap day beyond maxDate returns out_of_range
  assert.equal(parseTypedDate('29/02', opts).error, 'out_of_range');

  // Out of range (below min or above max)
  for (const outOfRange of ['19/12/2026', '22/12/2027', '01/01/2020', '01/01/2030']) {
    const res = parseTypedDate(outOfRange, opts);
    assert.equal(res.ok, false, `Expected out_of_range for ${outOfRange}`);
    assert.equal(res.error, 'out_of_range', `Expected out_of_range error for ${outOfRange}`);
  }

  // Half-typed by the smart field, or pasted from elsewhere
  assert.equal(parseTypedDate('25/12/', opts).value, '2026-12-25');
  assert.equal(parseTypedDate('15/01/', opts).value, '2027-01-15');
  assert.equal(parseTypedDate('2026-12-25', opts).value, '2026-12-25');

  // Invalid format or non-existent calendar dates
  for (const invalid of [
    '31/02/2026',
    '31/02',
    '29/02/2025',
    '31/04/2026',
    '00/12/2026',
    '25/13/2026',
    '25/',
    '25/12/202',
    '251226',
    'abc'
  ]) {
    const res = parseTypedDate(invalid, opts);
    assert.equal(res.ok, false, `Expected invalid for ${invalid}`);
    assert.equal(res.error, 'invalid', `Expected invalid error for ${invalid}`);
  }
});

test('parseTypedTime accepts all documented 24h/12h/Vietnamese formats and rejects invalid times', () => {
  const validCases = [
    ['', { ok: true, empty: true, value: '', formatted: '', error: null }],
    ['  ', { ok: true, empty: true, value: '', formatted: '', error: null }],
    ['8:30', '08:30'],
    ['08:30', '08:30'],
    ['8h30', '08:30'],
    ['8H30', '08:30'],
    ['8h', '08:00'],
    ['8g30', '08:30'],
    ['8g', '08:00'],
    ['830', '08:30'],
    ['0830', '08:30'],
    ['8', '08:00'],
    ['0', '00:00'],
    ['21', '21:00'],
    ['21h', '21:00'],
    ['9pm', '21:00'],
    ['9:30 PM', '21:30'],
    ['9 am', '09:00'],
    ['12am', '00:00'],
    ['12:30am', '00:30'],
    ['12pm', '12:00'],
    ['12:30pm', '12:30'],
    ['8.30', '08:30'],
    ['23:59', '23:59'],
    ['00:00', '00:00'],
    ['０８：３０', '08:30']
  ];

  for (const [input, expected] of validCases) {
    const res = parseTypedTime(input);
    if (typeof expected === 'string') {
      assert.deepEqual(
        res,
        { ok: true, empty: false, value: expected, formatted: expected, error: null },
        `parseTypedTime(${JSON.stringify(input)})`
      );
    } else {
      assert.deepEqual(res, expected, `parseTypedTime(${JSON.stringify(input)})`);
    }
  }

  for (const invalid of [
    '24:00',
    '25:00',
    '8:75',
    '8:3',
    '8.',
    '13pm',
    '0am',
    '0pm',
    '2500',
    '0875',
    '08300',
    '8h30x',
    'abc',
    'pm',
    '-1:00'
  ]) {
    const res = parseTypedTime(invalid);
    assert.equal(res.ok, false, `Expected invalid for ${invalid}`);
    assert.equal(res.error, 'invalid', `Expected invalid error for ${invalid}`);
  }
});

test('joinDescribedBy deduplicates tokens and omits empty values', () => {
  assert.equal(joinDescribedBy('a', 'b'), 'a b');
  assert.equal(joinDescribedBy('a', 'a b', 'b', null, undefined, '  '), 'a b');
  assert.equal(joinDescribedBy(null, undefined, '', '   '), undefined);
  assert.equal(joinDescribedBy('trip-travel-date-error', 'trip-travel-date-error'), 'trip-travel-date-error');
});

// Presses keys one by one like a person does; '<' is Backspace, '|n' moves the caret to n.
function press(mode, keys, start = '') {
  let text = start;
  let caret = start.length;
  for (const key of keys) {
    if (typeof key === 'number') {
      caret = key;
      continue;
    }
    const isBackspace = key === '<';
    if (isBackspace && caret === 0) continue;
    const raw = isBackspace
      ? text.slice(0, caret - 1) + text.slice(caret)
      : text.slice(0, caret) + key + text.slice(caret);
    ({ text, caret } = smartTypedEdit(mode, text, raw, {
      caret: isBackspace ? caret - 1 : caret + 1,
      inputType: isBackspace ? 'deleteContentBackward' : 'insertText'
    }));
  }
  return { text, caret };
}

test('smart typing: digits flow through day, month, year and hour, minute', () => {
  const cases = [
    ['date', '1', '1'],
    ['date', '15', '15/'],
    ['date', '1501', '15/01/'],
    ['date', '15012027', '15/01/2027'],
    ['date', '150120279', '15/01/2027'],
    ['date', '15/01/2027', '15/01/2027'],
    ['date', '15-1-2027', '15/01/2027'],
    ['date', '5/1/2027', '05/01/2027'],
    ['date', '5.12.2026', '05/12/2026'],
    ['date', '1/2/27', '01/02/27'],
    ['date', '31/02/2026', '31/02/2026'],
    ['date', '15<', '1'],
    ['date', '1501<', '15/0'],
    ['date', '15<<', ''],
    ['date', '15<601', '16/01/'],
    ['time', '8', '08:'],
    ['time', '08', '08:'],
    ['time', '0830', '08:30'],
    ['time', '830', '08:30'],
    ['time', '08305', '08:30'],
    ['time', '8h30', '08:30'],
    ['time', '8:30', '08:30'],
    ['time', '21:00', '21:00'],
    ['time', '25:00', '25:00'],
    ['time', '9pm', '09 pm'],
    ['time', '9 pm', '09 pm'],
    ['time', '10am', '10 am'],
    ['time', '9:30pm', '09:30pm'],
    ['time', '8<', '0'],
    ['time', '8<930', '09:30']
  ];
  for (const [mode, keys, expected] of cases) {
    const { text, caret } = press(mode, keys);
    assert.equal(text, expected, `${mode} ${keys}`);
    assert.equal(caret, expected.length, `caret after ${mode} ${keys}`);
  }
  // Free forms still parse after the field reshaped them.
  assert.equal(parseTypedTime('09 pm').value, '21:00');
  assert.equal(parseTypedTime('09:30pm').value, '21:30');
  assert.equal(parseTypedTime('08:').value, '08:00');
});

test('smart typing: editing inside a complete value overwrites and keeps the caret', () => {
  assert.deepEqual(press('date', [0, '2', '0'], '15/01/2027'), { text: '20/01/2027', caret: 3 });
  assert.deepEqual(press('date', [2, '1', '2'], '15/01/2027'), { text: '15/12/2027', caret: 6 });
  assert.deepEqual(press('time', [3, '4', '5'], '08:30'), { text: '08:45', caret: 5 });
  // Deleting in the middle never reformats or moves the caret, and the gap can be refilled.
  assert.deepEqual(press('date', [2, '<'], '15/01/2027'), { text: '1/01/2027', caret: 1 });
  assert.deepEqual(press('date', [2, '<', '6'], '15/01/2027'), { text: '16/01/2027', caret: 2 });
  // Pasted dates, undo and other text pass through.
  const paste = (text) => smartTypedEdit('date', '', text, { inputType: 'insertFromPaste' }).text;
  assert.equal(paste('25122026'), '25/12/2026');
  assert.equal(paste('2026-12-25'), '2026-12-25');
  assert.equal(paste('１５/０１'), '15/01/');
  assert.equal(smartTypedEdit('date', '15/01/', '15/0', { inputType: 'historyUndo' }).text, '15/0');
});

test('smart typing: the faint remainder shows what is still missing', () => {
  const date = (text, value) => typedRemainder('date', text, 'dd/mm/yyyy', value);
  assert.equal(date(''), '');
  assert.equal(date('1'), 'd/mm/yyyy');
  assert.equal(date('15/'), 'mm/yyyy');
  assert.equal(date('15/0'), 'm/yyyy');
  assert.equal(date('15/01/', '2027-01-15'), '2027');
  assert.equal(date('31/02/'), 'yyyy');
  assert.equal(date('15/01/20'), 'yy');
  assert.equal(date('15/01/2027', '2027-01-15'), '');
  assert.equal(date('abc'), '');
  assert.equal(typedRemainder('date', '15/0', '日/月/年'), '/年');
  assert.equal(typedRemainder('date', '15/', '日/月/年'), '月/年');
  assert.equal(typedRemainder('time', '08:', 'HH:MM', '08:00'), '00');
  assert.equal(typedRemainder('time', '08:3', 'HH:MM'), 'M');
  assert.equal(typedRemainder('time', '09 pm', 'HH:MM', '21:00'), '');
});

test('TypedDateTimeInput renders accessible text inputs, updates on external value changes, and formats on blur/Enter', async () => {
  const { SsrComponent, InteractiveComponent, hooks, cleanup } = await loadTypedDateTimeInputForTests();
  try {
    // 1. SSR markup verification with real React
    const dateHtml = renderToStaticMarkup(
      React.createElement(SsrComponent, {
        id: 'trip-travel-date',
        mode: 'date',
        value: '2026-12-25',
        min: '2026-12-20',
        max: '2027-12-21',
        placeholder: 'dd/mm/yyyy',
        calendarLabel: 'Chọn ngày từ lịch',
        describedBy: 'trip-travel-date-hint'
      })
    );
    assert.match(dateHtml, /id="trip-travel-date"/);
    assert.match(dateHtml, /type="text"/);
    assert.match(dateHtml, /autocomplete="off"/i);
    assert.match(dateHtml, /inputmode="numeric"/i);
    assert.match(dateHtml, /value="25\/12\/2026"/);
    assert.match(dateHtml, /aria-label="Chọn ngày từ lịch"/);
    assert.match(dateHtml, /type="date"[^>]*tabindex="-1"[^>]*aria-hidden="true"/);

    const timeHtml = renderToStaticMarkup(
      React.createElement(SsrComponent, {
        id: 'trip-day-start',
        mode: 'time',
        value: '08:30',
        placeholder: 'HH:MM',
        'aria-label': 'Giờ bắt đầu',
        invalid: true,
        describedBy: 'trip-day-hours-error'
      })
    );
    assert.match(timeHtml, /id="trip-day-start"/);
    assert.match(timeHtml, /type="text"/);
    assert.doesNotMatch(timeHtml, /type="time"/);
    assert.doesNotMatch(timeHtml, /<button/);
    assert.match(timeHtml, /aria-invalid="true"/);
    assert.match(timeHtml, /aria-describedby="trip-day-hours-error"/);

    // 2. Interactive time input: typing adds the separator, blur formats to HH:MM, external value updates draft
    hooks.__resetHooks();
    const emittedTime = [];
    const timeErrors = [];
    let currentTimeVal = '';
    const renderTime = (overrides = {}) => {
      hooks.__beginRender();
      const root = InteractiveComponent({
        id: 'trip-day-start',
        mode: 'time',
        value: currentTimeVal,
        placeholder: 'HH:MM',
        onValueChange: (next) => {
          emittedTime.push(next);
          currentTimeVal = next;
        },
        onErrorChange: (err) => timeErrors.push(err),
        ...overrides
      });
      hooks.__flushEffects();
      return findElements(root, (el) => el.type === 'input')[0];
    };

    let node = renderTime();
    assert.equal(node.props.value, '');

    // Typing '8' can only be 8 o'clock: it emits '08:00' and moves on to the minutes
    node.props.onChange({ target: { value: '8' } });
    node = renderTime();
    assert.equal(currentTimeVal, '08:00');
    assert.equal(node.props.value, '08:');

    // Typing '8h30' updates form and box to '08:30'
    node.props.onChange({ target: { value: '8h30' } });
    node = renderTime();
    assert.equal(currentTimeVal, '08:30');
    assert.equal(node.props.value, '08:30');

    // Blur formats to canonical '08:30'
    node.props.onBlur({});
    node = renderTime();
    assert.equal(node.props.value, '08:30');
    assert.equal(node.props['aria-invalid'], undefined);

    // External value update (e.g. quick fill / draft restore / reset) updates displayed draft
    currentTimeVal = '10:15';
    renderTime();
    node = renderTime();
    assert.equal(node.props.value, '10:15');

    // Invalid input does not error while typing, shows error on blur and preserves typed text
    node.props.onChange({ target: { value: '25:00' } });
    node = renderTime();
    assert.equal(node.props['aria-invalid'], undefined);
    node.props.onBlur({});
    node = renderTime();
    assert.equal(node.props.value, '25:00');
    assert.equal(node.props['aria-invalid'], true);
    assert.equal(timeErrors[timeErrors.length - 1], 'invalid');
    assert.equal(currentTimeVal, '');

    // clearVersion clears invalid draft even when value is already ''
    renderTime({ clearVersion: 1 });
    node = renderTime({ clearVersion: 1 });
    assert.equal(node.props.value, '');
    assert.equal(node.props['aria-invalid'], undefined);
    assert.equal(timeErrors[timeErrors.length - 1], null);

    // 3. Interactive date input: Enter formats (respecting IME), external updates, calendar button showPicker/fallback
    hooks.__resetHooks();
    const dateErrors = [];
    let currentDateVal = '';
    const renderDate = (overrides = {}) => {
      hooks.__beginRender();
      const tree = InteractiveComponent({
        id: 'trip-travel-date',
        mode: 'date',
        today: '2026-12-21',
        min: '2026-12-20',
        max: '2027-12-21',
        value: currentDateVal,
        placeholder: 'dd/mm/yyyy',
        calendarLabel: 'Chọn ngày từ lịch',
        onValueChange: (next) => {
          currentDateVal = next;
        },
        onErrorChange: (err) => dateErrors.push(err),
        ...overrides
      });
      hooks.__flushEffects();
      return tree;
    };

    let tree = renderDate();
    const getControls = (root) => {
      const inputs = findElements(root, (el) => el.type === 'input');
      const buttons = findElements(root, (el) => el.type === 'button');
      return {
        textInput: inputs.find((el) => el.props.type === 'text'),
        pickerInput: inputs.find((el) => el.props.type === 'date'),
        calendarBtn: buttons[0]
      };
    };

    let { textInput, pickerInput, calendarBtn } = getControls(tree);
    textInput.props.onChange({ target: { value: '5/1/2027' } });
    tree = renderDate();
    ({ textInput } = getControls(tree));
    assert.equal(currentDateVal, '2027-01-05');
    assert.equal(textInput.props.value, '05/01/2027');

    // Enter during IME composition must be ignored
    let imePrevented = false;
    textInput.props.onKeyDown({
      key: 'Enter',
      isComposing: true,
      preventDefault: () => {
        imePrevented = true;
      }
    });
    tree = renderDate();
    ({ textInput } = getControls(tree));
    assert.equal(imePrevented, false);
    assert.equal(textInput.props.value, '05/01/2027');

    // Plain Enter prevents submit and formats to canonical DD/MM/YYYY
    let prevented = false;
    textInput.props.onKeyDown({
      key: 'Enter',
      isComposing: false,
      preventDefault: () => {
        prevented = true;
      }
    });
    tree = renderDate();
    ({ textInput, pickerInput, calendarBtn } = getControls(tree));
    assert.equal(prevented, true);
    assert.equal(textInput.props.value, '05/01/2027');

    // Calendar button opens hidden date picker via showPicker(), or focuses text input if unavailable/throws
    let showPickerCalls = 0;
    let focusCalls = 0;
    textInput.props.ref.current = { focus: () => { focusCalls += 1; } };
    pickerInput.props.ref.current = { showPicker: () => { showPickerCalls += 1; } };
    calendarBtn.props.onClick();
    assert.equal(showPickerCalls, 1);
    assert.equal(focusCalls, 0);

    pickerInput.props.ref.current = { showPicker: () => { throw new Error('blocked'); } };
    calendarBtn.props.onClick();
    assert.equal(focusCalls, 1);

    // Selecting a date in hidden picker updates both form value and formatted text
    pickerInput.props.onChange({ target: { value: '2026-12-31' } });
    tree = renderDate();
    ({ textInput } = getControls(tree));
    assert.equal(currentDateVal, '2026-12-31');
    assert.equal(textInput.props.value, '31/12/2026');

    // External reset to '' updates displayed text to ''
    currentDateVal = '';
    renderDate();
    tree = renderDate();
    ({ textInput } = getControls(tree));
    assert.equal(textInput.props.value, '');

    // Out-of-range date reports out_of_range on blur and keeps typed text
    textInput.props.onChange({ target: { value: '01/01/2020' } });
    tree = renderDate();
    ({ textInput } = getControls(tree));
    textInput.props.onBlur({});
    tree = renderDate();
    ({ textInput } = getControls(tree));
    assert.equal(textInput.props.value, '01/01/2020');
    assert.equal(textInput.props['aria-invalid'], true);
    assert.equal(dateErrors[dateErrors.length - 1], 'out_of_range');
  } finally {
    cleanup();
  }
});

test('StepWhenWhere and TripSummary wire TypedDateTimeInput and remove legacy native input logic', () => {
  const stepSrc = readSrc('components/tripForm/StepWhenWhere.jsx');
  const inputSrc = readSrc('components/tripForm/TypedDateTimeInput.jsx');
  const summarySrc = readSrc('components/tripForm/TripSummary.jsx');

  // All 5 date/time fields (travel_date, day_start, day_end, per-day start, per-day end) use TypedDateTimeInput
  assert.equal((stepSrc.match(/<TypedDateTimeInput\b/g) || []).length, 5);
  assert.doesNotMatch(stepSrc, /<input[^>]+type=["'](date|time)["']/);
  assert.match(stepSrc, /formatTravelDate\(form\.travel_date, lang\)/);
  assert.match(stepSrc, /form\.validation\.date_invalid/);
  assert.match(stepSrc, /form\.validation\.time_invalid/);
  assert.match(stepSrc, /form\.travelDatePlaceholder/);
  assert.match(stepSrc, /form\.travelDateOpenCalendar/);
  assert.match(summarySrc, /formatTravelDate\(form\.travel_date, lang\)/);

  // Guard: text input itself never calls showPicker; only the dedicated calendar button triggers it
  assert.match(inputSrc, /type:\s*'text'/);
  assert.match(inputSrc, /autoComplete:\s*'off'/);
  assert.doesNotMatch(inputSrc, /inputMode\s*=/);
  assert.match(inputSrc, /onClick=\{openCalendarPicker\}/);
  assert.match(inputSrc, /isImeComposing\(event\)/);
  assert.equal(fs.existsSync(path.join(ROOT, 'src/components/tripForm/TypedDateTimeInput.jsx')), true);
});

test('T-248 i18n keys exist in all 5 languages and removed obsolete keys are gone', () => {
  const dicts = { en: translations.en, vi: translations.vi, ja, ko, zh };
  const requiredKeys = [
    'form.step.start.hint',
    'form.intro.sentenceLabel',
    'form.travelDatePlaceholder',
    'form.travelDateOpenCalendar',
    'form.validation.date_invalid',
    'form.validation.time_invalid'
  ];
  const removedKeys = ['form.validation.date_incomplete', 'form.validation.time_incomplete'];

  for (const [lang, dict] of Object.entries(dicts)) {
    for (const key of requiredKeys) {
      assert.equal(typeof dict[key], 'string', `${lang} missing ${key}`);
      assert.ok(dict[key].trim().length > 0, `${lang} empty ${key}`);
    }
    for (const key of removedKeys) {
      assert.equal(dict[key], undefined, `${lang} should remove obsolete key ${key}`);
    }
  }
});
