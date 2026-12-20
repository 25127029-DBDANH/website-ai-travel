// T-243: helper ngày/giờ, nối dây NativeDateTimeInput, StepWhenWhere, TripSummary, TripIntro và i18n 5 ngôn ngữ.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import ja from '../src/i18n/locales/ja.js';
import ko from '../src/i18n/locales/ko.js';
import zh from '../src/i18n/locales/zh.js';
import { translations } from '../src/i18n/translations.js';
import {
  formatTravelDate,
  isBadDateTimeInput,
  joinDescribedBy,
  nextBadInputState,
  parseIsoDateUtc
} from '../src/lib/dateTimeInput.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readSrc = (rel) => fs.readFileSync(path.join(ROOT, 'src', rel), 'utf8');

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

test('formatTravelDate formats ISO dates in UTC across all 5 languages and returns empty for invalid values', () => {
  const vi = formatTravelDate('2026-12-25', 'vi');
  assert.match(vi, /25\/12\/2026/);
  assert.match(vi, /Thứ Sáu/i);

  const en = formatTravelDate('2026-12-25', 'en');
  assert.match(en, /Friday/i);
  assert.match(en, /12\/25\/2026/);

  for (const lang of ['zh', 'ko', 'ja']) {
    const formatted = formatTravelDate('2026-12-25', lang);
    assert.ok(formatted.includes('2026') && formatted.includes('12') && formatted.includes('25'), `${lang}: ${formatted}`);
  }

  assert.equal(formatTravelDate('', 'vi'), '');
  assert.equal(formatTravelDate(null, 'vi'), '');
  assert.equal(formatTravelDate('2026-02-31', 'vi'), '');
  assert.equal(formatTravelDate('not-a-date', 'en'), '');
});

test('isBadDateTimeInput reads validity.badInput safely', () => {
  assert.equal(isBadDateTimeInput({ validity: { badInput: true } }), true);
  assert.equal(isBadDateTimeInput({ validity: { badInput: false } }), false);
  assert.equal(isBadDateTimeInput({ validity: {} }), false);
  assert.equal(isBadDateTimeInput({}), false);
  assert.equal(isBadDateTimeInput(null), false);
  assert.equal(isBadDateTimeInput(undefined), false);
});

test('nextBadInputState shows error on blur, avoids premature error while typing, and clears when valid or cleared', () => {
  // Typing an incomplete date/time should not flash an error before blur
  assert.equal(nextBadInputState(false, 'input', true), false);
  assert.equal(nextBadInputState(false, 'change', true), false);
  assert.equal(nextBadInputState(false, 'keyup', true), false);

  // Blurring with badInput activates error; blurring valid/empty clears it
  assert.equal(nextBadInputState(false, 'blur', true), true);
  assert.equal(nextBadInputState(true, 'blur', true), true);
  assert.equal(nextBadInputState(true, 'blur', false), false);

  // While error is active, it stays while still badInput and clears immediately on input/change/keyup once valid or empty
  assert.equal(nextBadInputState(true, 'input', true), true);
  assert.equal(nextBadInputState(true, 'keyup', true), true);
  assert.equal(nextBadInputState(true, 'input', false), false);
  assert.equal(nextBadInputState(true, 'change', false), false);
  assert.equal(nextBadInputState(true, 'keyup', false), false);

  // Explicit clear always resets
  assert.equal(nextBadInputState(true, 'clear', true), false);
  assert.equal(nextBadInputState(false, 'clear', true), false);

  // Unknown events keep prior boolean state
  assert.equal(nextBadInputState(true, 'focus', false), true);
  assert.equal(nextBadInputState(false, 'focus', true), false);
});

test('joinDescribedBy deduplicates tokens and omits empty values', () => {
  assert.equal(joinDescribedBy('a', 'b'), 'a b');
  assert.equal(joinDescribedBy('a', 'a b', 'b', null, undefined, '  '), 'a b');
  assert.equal(joinDescribedBy(null, undefined, '', '   '), undefined);
  assert.equal(joinDescribedBy('trip-travel-date-error', 'trip-travel-date-error'), 'trip-travel-date-error');
});

test('NativeDateTimeInput never calls showPicker and wires badInput + ARIA correctly', () => {
  const helperSrc = readSrc('lib/dateTimeInput.js');
  const inputSrc = readSrc('components/tripForm/NativeDateTimeInput.jsx');

  // Regression guard (T-243 req 4): clicking date/time inputs must NOT invoke showPicker().
  assert.doesNotMatch(helperSrc, /openNativePicker|showPicker/);
  assert.doesNotMatch(inputSrc, /openNativePicker|showPicker/);

  assert.match(inputSrc, /aria-invalid=\{isInvalid \|\| undefined\}/);
  assert.match(inputSrc, /aria-describedby=\{ariaDescribedBy\}/);
  assert.match(inputSrc, /joinDescribedBy\(badInput \? badInputErrorId : null, describedBy\)/);
  assert.match(inputSrc, /onBlur=\{/);
  assert.match(inputSrc, /onInput=\{/);
  assert.match(inputSrc, /onChange=\{/);
  assert.match(inputSrc, /onKeyUp=\{/);
  assert.match(inputSrc, /nextBadInputState/);
  assert.match(inputSrc, /isBadDateTimeInput/);
});

test('StepWhenWhere and TripSummary wire NativeDateTimeInput and formatTravelDate for all date/time fields', () => {
  const stepSrc = readSrc('components/tripForm/StepWhenWhere.jsx');
  const summarySrc = readSrc('components/tripForm/TripSummary.jsx');
  const introSrc = readSrc('components/tripForm/TripIntro.jsx');

  // All 5 date/time inputs (travel_date, day_start, day_end, per-day start, per-day end) use NativeDateTimeInput
  assert.equal((stepSrc.match(/<NativeDateTimeInput\b/g) || []).length, 5);
  assert.doesNotMatch(stepSrc, /<input[^>]+type=["'](date|time)["']/);
  assert.match(stepSrc, /formatTravelDate\(form\.travel_date, lang\)/);
  assert.match(stepSrc, /form\.validation\.date_incomplete/);
  assert.match(stepSrc, /form\.validation\.time_incomplete/);
  assert.match(summarySrc, /formatTravelDate\(form\.travel_date, lang\)/);

  // TripIntro places the two primary action buttons before the sentence quickfill input
  const quickIdx = introSrc.indexOf("t('form.intro.quickCreate')");
  const manualIdx = introSrc.indexOf("t('form.intro.manual')");
  const quickFillIdx = introSrc.indexOf('id="trip-quickfill"');
  assert.ok(quickIdx > 0 && manualIdx > quickIdx && quickFillIdx > manualIdx);
});

test('T-243 i18n keys exist and are non-empty in all 5 languages', () => {
  const dicts = { en: translations.en, vi: translations.vi, ja, ko, zh };
  const requiredKeys = [
    'form.step.start.hint',
    'form.intro.sentenceLabel',
    'form.validation.date_incomplete',
    'form.validation.time_incomplete'
  ];
  for (const [lang, dict] of Object.entries(dicts)) {
    for (const key of requiredKeys) {
      assert.equal(typeof dict[key], 'string', `${lang} missing ${key}`);
      assert.ok(dict[key].trim().length > 0, `${lang} empty ${key}`);
    }
  }
});
