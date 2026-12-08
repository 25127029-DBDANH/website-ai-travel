import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { translations } from '../src/i18n/translations.js';

const SRC = readFileSync(
  new URL('../src/components/companion/ExpenseTrackerView.jsx', import.meta.url),
  'utf8'
);

test('ExpenseTrackerView uses mobile cards (< md), scrollable desktop table (>= md), and 44px touch targets', () => {
  assert.ok(SRC.includes('md:hidden'), 'Expected mobile card list under md:hidden');
  assert.ok(SRC.includes('hidden divide-y divide-vn-rule overflow-x-auto md:block'), 'Expected desktop table wrapper');
  assert.ok(SRC.includes('min-w-[640px]'), 'Expected min-w-[640px] table inside overflow-x-auto');
  assert.ok(SRC.includes('whitespace-nowrap'), 'Expected whitespace-nowrap for VND cells and headers');
  assert.ok(SRC.includes('tabular-nums'), 'Expected tabular-nums for aligned currency values');
  assert.ok(SRC.includes('h-11 w-11'), 'Expected 44px touch target buttons for mobile delete/cancel');
  assert.ok(SRC.includes('min-h-11'), 'Expected 44px touch height for mobile actual edit input and controls');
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
