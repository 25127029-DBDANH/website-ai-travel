import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { translations } from '../src/i18n/translations.js';
import {
  convertFromVnd,
  convertToVnd,
  CURRENCY_STORAGE_KEY,
  dedupeGeoResults,
  FALLBACK_FX_RATES,
  formatCurrencyAmount,
  geoApi,
  getInitialCurrency,
  parseCurrencyInput,
  resetFxRatesCache,
  saveCurrency,
  SUPPORTED_CURRENCIES
} from '../src/lib/geoApi.js';
import { buildAiRequest, buildTripCreatePayload, defaultTripForm } from '../src/lib/tripFormLogic.js';
import { TRIP_OPTION_VALUES } from '../src/lib/tripOptions.js';
import { DRAFT_VERSION, parseDraft, stepOptionSelectKey, SUBMIT_STEP_IDS, WIZARD_STEPS } from '../src/lib/tripWizardLogic.js';

const memStore = new Map();
globalThis.localStorage = {
  getItem: (k) => (memStore.has(k) ? memStore.get(k) : null),
  setItem: (k, v) => memStore.set(k, String(v)),
  removeItem: (k) => memStore.delete(k),
  clear: () => memStore.clear()
};

test('T-113: wizard structure, legacy draft migration, and removed UI/i18n artifacts', () => {
  assert.deepEqual(
    WIZARD_STEPS.map((s) => s.id),
    ['start', 'when_where', 'day_plan', 'who', 'budget', 'options']
  );
  assert.deepEqual(SUBMIT_STEP_IDS, ['options']);
  assert.equal(DRAFT_VERSION, 7);

  const legacyForm = { ...defaultTripForm(), transport_mode: 'self_drive' };
  delete legacyForm.day_schedules;
  const v4 = parseDraft(JSON.stringify({ version: 4, form: legacyForm, step: 'when_where' }));
  assert.equal(v4.version, DRAFT_VERSION);
  assert.deepEqual(v4.form.day_schedules, []);
  assert.equal(v4.step, 'when_where');
  assert.equal(v4.form.transport_mode, 'self_drive');

  // Legacy v3 draft on finetune maps cleanly to page 4 (vibe) and preserves coordinates if valid
  const migrated = parseDraft(
    JSON.stringify({
      version: 3,
      step: 'finetune',
      form: {
        ...defaultTripForm('Hẻm 51 Nguyễn Trãi, Quận 5'),
        start_lat: 10.7542,
        start_lng: 106.6789,
        budget_preset: 500_000,
        budget: 2_500_000,
        transport_mode: 'self_drive'
      }
    })
  );
  assert.equal(migrated.step, 'options');
  assert.equal(migrated.form.start_lat, 10.7542);
  assert.equal(migrated.form.start_lng, 106.6789);
  assert.equal(migrated.form.transport_mode, 'self_drive');
  assert.equal('budget_preset' in migrated.form, false);

  // Removed i18n keys stay deleted in vi and en (and zh/ko/ja checked by i18n-locales.test.js)
  for (const lang of ['vi', 'en']) {
    for (const removedKey of [
      'form.intro.templatesLabel',
      'form.template.first_time.title',
      'form.stay.label',
      'form.stay.d1.label',
      'form.budgetTier.label',
      'form.budgetTier.saver.title',
      'form.groupDetailsLabel',
      'form.hasChildrenLabel',
      'form.hasElderlyLabel',
      'form.mobilityLimitedLabel',
      'form.wizard.finetune',
      'form.step.finetune.title'
    ]) {
      assert.equal(removedKey in translations[lang], false, `${lang} must not keep ${removedKey}`);
    }
  }
});

test('T-113: currency conversion rounds foreign currency to 1,000 VND, supports 10 currencies, and persists selection', () => {
  assert.deepEqual(SUPPORTED_CURRENCIES, [
    'VND', 'USD', 'EUR', 'KRW', 'JPY', 'CNY', 'SGD', 'THB', 'AUD', 'GBP'
  ]);

  // Live rate example: 100 USD at 1/26300 -> 2,630,000 VND
  const liveRates = { ...FALLBACK_FX_RATES, USD: 1 / 26300 };
  assert.equal(convertToVnd(100, 'USD', liveRates), 2_630_000);
  assert.equal(convertToVnd(100.5, 'USD', liveRates), 2_643_000);
  assert.equal(convertToVnd(100, 'USD', FALLBACK_FX_RATES), 2_540_000);
  assert.equal(convertToVnd(3_000_000, 'VND', liveRates), 3_000_000);
  assert.equal(convertToVnd(0, 'USD', liveRates), 0);
  assert.equal(convertToVnd(-10, 'USD', liveRates), 0);

  // Reverse conversion formatting precision (0 decimals for VND/JPY/KRW, 2 for USD/EUR)
  assert.equal(convertFromVnd(2_630_000, 'USD', liveRates), 100);
  assert.equal(Number.isInteger(convertFromVnd(3_000_000, 'JPY', FALLBACK_FX_RATES)), true);
  assert.equal(Number.isInteger(convertFromVnd(3_000_000, 'KRW', FALLBACK_FX_RATES)), true);

  // Parse locale inputs
  assert.equal(parseCurrencyInput('3.000.000', 'VND'), 3_000_000);
  assert.equal(parseCurrencyInput('3,000,000', 'VND'), 3_000_000);
  assert.equal(parseCurrencyInput('100.50', 'USD'), 100.5);
  assert.equal(parseCurrencyInput('100,50', 'EUR'), 100.5);
  assert.equal(parseCurrencyInput('', 'USD'), null);
  assert.equal(Number.isNaN(parseCurrencyInput('abc', 'USD')), true);
  assert.ok(formatCurrencyAmount(3_000_000, 'VND', 'vi').includes('3.000.000'));
  assert.ok(formatCurrencyAmount(100.5, 'USD', 'en').includes('100.5'));

  // Initial currency default & persistence
  memStore.clear();
  assert.equal(getInitialCurrency('vi', globalThis.localStorage), 'VND');
  assert.equal(getInitialCurrency('en', globalThis.localStorage), 'USD');
  assert.equal(getInitialCurrency('ja', globalThis.localStorage), 'USD');
  saveCurrency('EUR', globalThis.localStorage);
  assert.equal(memStore.get(CURRENCY_STORAGE_KEY), 'EUR');
  assert.equal(getInitialCurrency('vi', globalThis.localStorage), 'EUR');
  memStore.clear();
});

test('T-113: dedupeGeoResults removes duplicate labels and filters invalid items', () => {
  const deduped = dedupeGeoResults([
    { label: 'Hẻm 51/25/1 Nguyễn Trãi, Quận 5', lat: 10.754, lng: 106.678 },
    { label: '  hẻm 51/25/1   nguyễn trãi, quận 5 ', lat: 10.755, lng: 106.679 },
    { label: '51 Nguyễn Trãi, Quận 5', lat: 10.756, lng: 106.68 },
    { label: '', lat: 10.75, lng: 106.68 },
    { label: 'No coords', lat: 'bad', lng: 106.68 }
  ]);
  assert.equal(deduped.length, 2);
  assert.equal(deduped[0].label, 'Hẻm 51/25/1 Nguyễn Trãi, Quận 5');
  assert.equal(deduped[1].label, '51 Nguyễn Trãi, Quận 5');
});

test('T-113: geoApi uses mocked fetch for search, reverse, and cached fx rates with fallback', async () => {
  resetFxRatesCache();
  let calls = 0;
  const mockFetch = async (url, init) => {
    calls += 1;
    const u = String(url);
    if (init?.signal?.aborted) {
      const err = new Error('aborted');
      err.name = 'AbortError';
      throw err;
    }
    if (u.includes('/api/v1/geo/search')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          results: [
            { label: 'Hẻm 51 Nguyễn Trãi, Quận 5', lat: 10.7541, lng: 106.6782 },
            { label: 'Hẻm 51 Nguyễn Trãi, Quận 5', lat: 10.7542, lng: 106.6783 }
          ]
        })
      };
    }
    if (u.includes('/api/v1/geo/reverse')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          label: '51 Nguyễn Trãi, Phường 2, Quận 5, TP. Hồ Chí Minh',
          lat: 10.7541,
          lng: 106.6782
        })
      };
    }
    if (u.includes('/api/v1/fx/rates')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          base: 'VND',
          rates: { USD: 0.00003802 },
          updated_at: '2026-12-03T06:00:00Z',
          source: 'live'
        })
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  // < 3 chars skips fetch
  assert.deepEqual(await geoApi.searchAddresses('ab', { fetchImpl: mockFetch }), []);
  assert.equal(calls, 0);

  // Search dedupes
  const results = await geoApi.searchAddresses('Hẻm 51 Nguyễn Trãi', { fetchImpl: mockFetch });
  assert.equal(results.length, 1);
  assert.equal(results[0].lat, 10.7541);

  // Reverse validates HCMC/South VN bounds
  await assert.rejects(
    () => geoApi.reverseAddress(21.0285, 105.8542, { fetchImpl: mockFetch }),
    (err) => err.code === 'GEO_OUT_OF_RANGE'
  );
  const rev = await geoApi.reverseAddress(10.7541, 106.6782, { fetchImpl: mockFetch });
  assert.equal(rev.label, '51 Nguyễn Trãi, Phường 2, Quận 5, TP. Hồ Chí Minh');

  // FX rates cached in session
  const fxCallsBefore = calls;
  const fx1 = await geoApi.getFxRates({ fetchImpl: mockFetch });
  const fx2 = await geoApi.getFxRates({ fetchImpl: mockFetch });
  assert.equal(fx1.source, 'live');
  assert.equal(fx1.rates.USD, 0.00003802);
  assert.equal(fx2, fx1);
  assert.equal(calls - fxCallsBefore, 1);

  // Fallback when FX fetch fails
  resetFxRatesCache();
  const fxFallback = await geoApi.getFxRates({
    fetchImpl: async () => ({ ok: false, status: 503, json: async () => ({}) })
  });
  assert.equal(fxFallback.source, 'fallback');
  assert.equal(fxFallback.rates.USD, FALLBACK_FX_RATES.USD);
  resetFxRatesCache();
});

test('T-113: AI and trip payloads carry start_lat, start_lng, and self_drive while allowing missing coords', () => {
  assert.ok(TRIP_OPTION_VALUES.transport_mode.includes('self_drive'));

  const withCoords = buildAiRequest({
    ...defaultTripForm('51 Nguyễn Trãi, Quận 5'),
    start_lat: 10.7541,
    start_lng: 106.6782,
    transport_mode: 'self_drive'
  });
  assert.equal(withCoords.start_lat, 10.7541);
  assert.equal(withCoords.start_lng, 106.6782);
  assert.equal(withCoords.transport_mode, 'self_drive');

  const tripPayload = buildTripCreatePayload(withCoords, null, 'form');
  assert.equal(tripPayload.start_lat, 10.7541);
  assert.equal(tripPayload.start_lng, 106.6782);
  assert.equal(tripPayload.transport_mode, 'self_drive');

  const withoutCoords = buildAiRequest(defaultTripForm('51 Nguyễn Trãi, Quận 5'));
  assert.equal('start_lat' in withoutCoords, false);
  assert.equal('start_lng' in withoutCoords, false);

  // T-218 #9: the default "Quận 1" start carries coordinates, so the plan has a first leg.
  const defaultStart = buildAiRequest(defaultTripForm('Quận 1, TP. Hồ Chí Minh'));
  assert.equal(defaultStart.start_lat, 10.7769);
  assert.equal(defaultStart.start_lng, 106.7009);
});

test('T-113: OptionSelect keyboard state machine skips disabled options and styles.css disables CJK fake italic', () => {
  const options = [
    { value: 'grab_bike' },
    { value: 'grab_car' },
    { value: 'self_drive' },
    { value: 'public' },
    { value: 'walk', disabled: true }
  ];

  assert.deepEqual(
    stepOptionSelectKey('ArrowDown', { open: false, activeIndex: 0, selectedIndex: 1, options }),
    { action: 'open', nextIndex: 1, preventDefault: true }
  );
  // ArrowDown from index 3 ('public') skips disabled index 4 ('walk') and wraps to 0
  assert.deepEqual(
    stepOptionSelectKey('ArrowDown', { open: true, activeIndex: 3, selectedIndex: 1, options }),
    { action: 'move', nextIndex: 0, preventDefault: true }
  );
  // End jumps to last enabled option (index 3, skipping disabled index 4)
  assert.deepEqual(
    stepOptionSelectKey('End', { open: true, activeIndex: 0, selectedIndex: 1, options }),
    { action: 'move', nextIndex: 3, preventDefault: true }
  );

  const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
  assert.match(css, /:lang\(zh-Hans\)\s+\.italic/);
  assert.match(css, /:lang\(ko\)\s+\.italic/);
  assert.match(css, /:lang\(ja\)\s+\.italic/);
  assert.match(css, /:lang\(ja\)\s+\.editorial-deck/);
});
