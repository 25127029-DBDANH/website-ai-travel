import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import ja from '../src/i18n/locales/ja.js';
import ko from '../src/i18n/locales/ko.js';
import zh from '../src/i18n/locales/zh.js';
import { translations } from '../src/i18n/translations.js';
import { defaultTripForm, isValidTravelDate, validateTripForm } from '../src/lib/tripFormLogic.js';
import { stepStatus, validateStep } from '../src/lib/tripWizardLogic.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NOW = new Date('2026-11-24T02:00:00Z');

test('locked plan days (e.g. 8 days on maxDays=7) block step advancement and submit validation', () => {
  const lockedForm = { ...defaultTripForm(), days: 8, travel_date: '2026-12-01' };
  assert.equal(validateStep('when_where', lockedForm, { now: NOW, maxDays: 7 }).days, 'days_locked');
  assert.equal(stepStatus(lockedForm, { now: NOW, maxDays: 7 }).when_where, 'incomplete');
  assert.equal(validateTripForm(lockedForm, null, NOW, undefined, 7).errors.days, 'days_locked');

  assert.deepEqual(validateStep('when_where', lockedForm, { now: NOW, maxDays: 14 }), {});
  assert.equal(stepStatus(lockedForm, { now: NOW, maxDays: 14 }).when_where, 'complete');
  assert.equal(validateTripForm(lockedForm, null, NOW, undefined, 14).valid, true);
});

test('out-of-range travel dates are rejected by isValidTravelDate for inline validation', () => {
  assert.equal(isValidTravelDate('2020-01-01', NOW), false);
  assert.equal(isValidTravelDate('2030-01-01', NOW), false);
  assert.equal(isValidTravelDate('2026-12-10', NOW), true);
});

test('issue #120 i18n keys exist across all 5 languages and clarify missing quick-fill semantics', () => {
  const dicts = { en: translations.en, vi: translations.vi, ja, ko, zh };
  const keys = [
    'form.sentence.missing',
    'form.validation.days_locked',
    'form.address.searching',
    'form.transport.largeGroupWalkHint'
  ];
  for (const [lang, dict] of Object.entries(dicts)) {
    for (const key of keys) {
      assert.equal(typeof dict[key], 'string', `${lang} missing ${key}`);
      assert.ok(dict[key].trim().length > 0, `${lang} empty ${key}`);
    }
  }
  assert.ok(!translations.vi['form.sentence.missing'].includes('giữ giá trị hiện tại'));
  assert.ok(!translations.en['form.sentence.missing'].includes('kept the current values'));
});

test('wizard components handle budget=0 draft, pending address search, group>=2, and large-group walk hint', () => {
  const stepWho = fs.readFileSync(path.join(ROOT, 'src/components/tripForm/StepWho.jsx'), 'utf8');
  assert.match(stepWho, /disabled:\s*isGroupType && count < 2/);
  assert.match(stepWho, /form\.transport\.largeGroupWalkHint/);

  const stepVibe = fs.readFileSync(path.join(ROOT, 'src/components/tripForm/StepVibe.jsx'), 'utf8');
  assert.match(stepVibe, /hasBudgetDraftInvalid/);
  assert.match(stepVibe, /inlineBudgetError/);

  const tripSummary = fs.readFileSync(path.join(ROOT, 'src/components/tripForm/TripSummary.jsx'), 'utf8');
  assert.match(tripSummary, /buildRows\(form, t, lang, budgetDraft = null\)/);

  const addressField = fs.readFileSync(path.join(ROOT, 'src/components/tripForm/StartAddressField.jsx'), 'utf8');
  assert.match(addressField, /setSearchStatus\(''\)/);
  assert.match(addressField, /form\.address\.searching/);
});
