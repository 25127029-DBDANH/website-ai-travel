import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { translations } from '../src/i18n/translations.js';
import {
  buildExpenseAriaLabels,
  getExpenseDiffTone,
  shouldAutoFocusExpenseInput
} from '../src/lib/expenseTrackerLogic.js';

const SRC = readFileSync(
  new URL('../src/components/companion/ExpenseTrackerView.jsx', import.meta.url),
  'utf8'
);

test('buildExpenseAriaLabels appends expense name to avoid ambiguous controls', () => {
  const t = (key) => translations.vi[key] || key;
  const labels = buildExpenseAriaLabels({ name: 'Phở Lệ (Ngày 1)' }, t);
  assert.equal(labels.editInputLabel, `${translations.vi['companion.expense.editActualAria']}: Phở Lệ (Ngày 1)`);
  assert.equal(labels.deleteButtonLabel, `${translations.vi['companion.expense.deleteAria']}: Phở Lệ (Ngày 1)`);

  const emptyLabels = buildExpenseAriaLabels({ name: '' }, t);
  assert.equal(emptyLabels.deleteButtonLabel, translations.vi['companion.expense.deleteAria']);
});

test('shouldAutoFocusExpenseInput enables autoFocus only for the active viewport branch', () => {
  assert.equal(shouldAutoFocusExpenseInput({ mobile: true, isDesktop: false }), true);
  assert.equal(shouldAutoFocusExpenseInput({ mobile: false, isDesktop: false }), false);
  assert.equal(shouldAutoFocusExpenseInput({ mobile: true, isDesktop: true }), false);
  assert.equal(shouldAutoFocusExpenseInput({ mobile: false, isDesktop: true }), true);
});

test('getExpenseDiffTone returns >= 4.5:1 AA contrast tones on bg-vn-paper', () => {
  assert.equal(getExpenseDiffTone(50000), 'text-rose-700');
  assert.equal(getExpenseDiffTone(-25000), 'text-emerald-700');
  assert.equal(getExpenseDiffTone(0), 'text-vn-muted');
});

test('ExpenseTrackerView uses mobile cards (< md), scrollable desktop table (>= md), and 44px touch targets', () => {
  assert.ok(SRC.includes('md:hidden'), 'Expected mobile card list under md:hidden');
  assert.ok(SRC.includes('hidden divide-y divide-vn-rule overflow-x-auto md:block'), 'Expected desktop table wrapper');
  assert.ok(SRC.includes('min-w-[640px]'), 'Expected min-w-[640px] table inside overflow-x-auto');
  assert.ok(SRC.includes('text-base'), 'Expected >=16px mobile input font-size to prevent iOS Safari zoom');
  assert.ok(SRC.includes('min="0"'), 'Expected min="0" on number editor');
  assert.ok(SRC.includes('inputMode="numeric"'), 'Expected inputMode="numeric" on number editor');
  assert.ok(SRC.includes('aria-pressed={activeCategoryFilter === cat.id}'), 'Expected aria-pressed on filter chips');
  assert.ok(SRC.includes('flex-wrap items-center justify-between'), 'Expected flex-wrap on mobile actual row');
  assert.ok(SRC.includes('min-h-11 rounded-xl px-3'), 'Expected 44px filter button targets');
  assert.match(SRC, /key === 'Enter'[\s\S]{0,120}isImeComposing\(e\)/);
  assert.equal(SRC.includes('transition-[width]'), false);
});

test('ExpenseTrackerView i18n keys exist in both vi and en', () => {
  const keys = [...SRC.matchAll(/t\('((?:companion\.expense|common)\.[\w.]+)'/g)].map((m) => m[1]);
  assert.ok(keys.length > 10);
  for (const lang of ['vi', 'en']) {
    for (const key of keys) {
      assert.ok(translations[lang][key], `Missing translation ${lang}.${key}`);
    }
  }
});
