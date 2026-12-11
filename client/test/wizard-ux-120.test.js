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
import {
  deriveAddressPopupState,
  isGroupCompanion,
  isLargeGroupWalk,
  QUICK_FILL_STEP,
  resolveBudgetDraftState,
  stepStatus,
  validateStep
} from '../src/lib/tripWizardLogic.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NOW = new Date('2026-11-24T02:00:00Z');

test('locked plan days block step advancement and submit validation; quick fill opens when_where on Free plan', () => {
  const lockedForm = { ...defaultTripForm(), days: 10, travel_date: '2026-12-01' };
  assert.equal(validateStep('when_where', lockedForm, { now: NOW, maxDays: 7 }).days, 'days_locked');
  assert.equal(stepStatus(lockedForm, { now: NOW, maxDays: 7 }).when_where, 'incomplete');
  assert.equal(validateTripForm(lockedForm, null, NOW, undefined, 7).errors.days, 'days_locked');

  // Free-plan quick-fill "10 ngày...": wizard opens when_where (T-213: always) and "Tiếp" stays blocked by days_locked.
  assert.equal(QUICK_FILL_STEP, 'when_where');

  assert.deepEqual(validateStep('when_where', lockedForm, { now: NOW, maxDays: 14 }), {});
  assert.equal(stepStatus(lockedForm, { now: NOW, maxDays: 14 }).when_where, 'complete');
  assert.equal(validateTripForm(lockedForm, null, NOW, undefined, 14).valid, true);
});

test('out-of-range travel dates are rejected by isValidTravelDate for inline validation', () => {
  assert.equal(isValidTravelDate('2020-01-01', NOW), false);
  assert.equal(isValidTravelDate('2030-01-01', NOW), false);
  assert.equal(isValidTravelDate('2026-12-10', NOW), true);
});

test('deriveAddressPopupState opens searching state immediately on first keystroke and avoids stale results', () => {
  // First time typing (>= 3 chars): listOpen is opened & stale suggestions cleared before fetch finishes
  assert.equal(
    deriveAddressPopupState({ listOpen: true, suggestions: [], searching: true, searchStatus: '' }),
    'searching'
  );
  // Stale searchStatus ('empty') from an earlier search cannot override an active pending search
  assert.equal(
    deriveAddressPopupState({ listOpen: true, suggestions: [], searching: true, searchStatus: 'empty' }),
    'searching'
  );
  assert.equal(
    deriveAddressPopupState({ listOpen: true, suggestions: [{ label: 'Q1' }], searching: false, searchStatus: '' }),
    'suggestions'
  );
  assert.equal(
    deriveAddressPopupState({ listOpen: true, suggestions: [], searching: false, searchStatus: 'empty' }),
    'empty'
  );
  assert.equal(
    deriveAddressPopupState({ listOpen: true, suggestions: [], searching: false, searchStatus: 'rate_limited' }),
    'rate_limited'
  );
  assert.equal(
    deriveAddressPopupState({ listOpen: false, suggestions: [{ label: 'Q1' }], searching: true, searchStatus: '' }),
    'closed'
  );
});

test('resolveBudgetDraftState handles 0, empty while typing/blurred, and > 1B max cleanly', () => {
  assert.deepEqual(resolveBudgetDraftState({ formBudget: 3_000_000, budgetDraft: null, focused: false }), {
    effectiveVnd: 3_000_000,
    inlineErrorKey: null
  });
  // While actively clearing the focused input, summary updates to 0 without premature error flash
  assert.deepEqual(resolveBudgetDraftState({ formBudget: 3_000_000, budgetDraft: '', focused: true }), {
    effectiveVnd: 0,
    inlineErrorKey: null
  });
  // Once blurred empty or explicitly 0 / invalid, show budget error and 0 VND
  assert.deepEqual(resolveBudgetDraftState({ formBudget: 3_000_000, budgetDraft: '', focused: false }), {
    effectiveVnd: 0,
    inlineErrorKey: 'budget'
  });
  assert.deepEqual(resolveBudgetDraftState({ formBudget: 3_000_000, budgetDraft: '-1', focused: true }), {
    effectiveVnd: 0,
    inlineErrorKey: 'budget'
  });
  // Exceeding 1 billion shows dedicated budget_max error instead of "> 0"
  assert.deepEqual(resolveBudgetDraftState({ formBudget: 1_500_000_000, budgetDraft: '1500000000', focused: true }), {
    effectiveVnd: 1_500_000_000,
    inlineErrorKey: 'budget_max'
  });
});

test('isGroupCompanion & isLargeGroupWalk flag invalid 1-person group and large walking party', () => {
  assert.equal(isGroupCompanion('family'), true);
  assert.equal(isGroupCompanion('friends'), true);
  assert.equal(isGroupCompanion('solo'), false);
  assert.equal(isGroupCompanion('couple'), false);

  assert.equal(isLargeGroupWalk({ companions: 'family', group_size: 20, transport_mode: 'walk' }), true);
  assert.equal(isLargeGroupWalk({ companions: 'family', group_size: 6, transport_mode: 'walk' }), true);
  assert.equal(isLargeGroupWalk({ companions: 'friends', group_size: 4, transport_mode: 'walk' }), false);
  assert.equal(isLargeGroupWalk({ companions: 'family', group_size: 20, transport_mode: 'grab_car' }), false);
});

test('issue #120 i18n keys exist across all 5 languages with {maxDays} placeholder and budget_max copy', () => {
  const dicts = { en: translations.en, vi: translations.vi, ja, ko, zh };
  const keys = [
    'form.sentence.missing',
    'form.validation.days_locked',
    'form.validation.budget_max',
    'form.address.searching',
    'form.transport.largeGroupWalkHint'
  ];
  for (const [lang, dict] of Object.entries(dicts)) {
    for (const key of keys) {
      assert.equal(typeof dict[key], 'string', `${lang} missing ${key}`);
      assert.ok(dict[key].trim().length > 0, `${lang} empty ${key}`);
    }
    assert.ok(dict['form.validation.days_locked'].includes('{maxDays}'), `${lang} days_locked missing {maxDays}`);
  }
  assert.ok(!translations.vi['form.sentence.missing'].includes('giữ giá trị hiện tại'));
  assert.ok(!translations.en['form.sentence.missing'].includes('kept the current values'));
});

// T-213: điền nhanh không còn nhảy cóc tới bước còn thiếu / bước cuối; vẫn giữ banner nâng cấp khi vượt số ngày.
test('wizard UI opens QUICK_FILL_STEP after quick fill (no skipping) and preserves upgrade banner on days_locked', () => {
  const tripFormSrc = fs.readFileSync(path.join(ROOT, 'src/components/TripForm.jsx'), 'utf8');
  assert.match(tripFormSrc, /goToStep\(QUICK_FILL_STEP\);/);
  assert.doesNotMatch(tripFormSrc, /firstIncompleteStep/);
  assert.match(tripFormSrc, /targetErrors\.days === 'days_locked'/);

  const whenWhereSrc = fs.readFileSync(path.join(ROOT, 'src/components/tripForm/StepWhenWhere.jsx'), 'utf8');
  assert.match(whenWhereSrc, /errors\?\.days === 'days_locked'/);
});
