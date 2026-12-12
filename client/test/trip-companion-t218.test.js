import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// T-218: expenses, day anchors and packing are stored with the trip on the backend.
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
  clear: () => store.clear()
};

const { api, setUseBackend } = await import('../src/lib/api.js');
const {
  adjustBudgetWithDayAnchors,
  clearLegacyDayAnchors,
  dayAnchorsStorageKey,
  readDayAnchors
} = await import('../src/lib/dayAnchors.js');
const {
  applyExpenseState,
  normalizeExpenseState,
  withActualAmount,
  withCustomExpense,
  withoutExpense
} = await import('../src/lib/expenseTrackerLogic.js');
const { normalizeCompanion, planLegacyAnchorMigration, togglePacked } = await import(
  '../src/lib/tripCompanion.js'
);
const { stopDurationMinutes } = await import('../src/lib/tripSummary.js');
const { knownStartCoords } = await import('../src/lib/startLocation.js');
const { defaultTripForm, validateTripForm } = await import('../src/lib/tripFormLogic.js');
const { validateStep } = await import('../src/lib/tripWizardLogic.js');

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

const PLANNED = [
  { id: 'exp-place-1-1-0', name: 'Dinh', planned: 80000, actual: 0, isRecorded: false, category: 'culture', dayNumber: 1 },
  { id: 'exp-transit-1-2-1', name: 'Leg', planned: 30000, actual: 0, isRecorded: false, category: 'transport', dayNumber: 1 }
];

test('#1 expense edits survive as plain data: actual amount, custom row on its own day, deletion', () => {
  let state = normalizeExpenseState(null);
  state = withActualAmount(state, 'exp-place-1-1-0', 70000);
  state = withCustomExpense(state, {
    id: 'custom-1-1',
    name: '  Nước suối ',
    amount: 120000,
    category: 'food',
    dayNumber: 2,
    maxDay: 3
  });
  state = withoutExpense(state, 'exp-transit-1-2-1');

  // What the backend stores and sends back after a reload / tab switch.
  const reloaded = normalizeExpenseState(JSON.parse(JSON.stringify(state)));
  const rows = applyExpenseState(PLANNED, reloaded, { formatDay: (n) => `Ngày ${n}` });

  assert.deepEqual(
    rows.map((row) => [row.id, row.actual, Boolean(row.isRecorded), row.dayNumber]),
    [
      ['exp-place-1-1-0', 70000, true, 1],
      ['custom-1-1', 120000, true, 2]
    ]
  );
  assert.equal(rows[1].name, 'Nước suối (Ngày 2)');
  assert.equal(rows[1].isTransit, false);

  // Deleting a custom row removes it instead of hiding a planned id.
  const without = withoutExpense(reloaded, 'custom-1-1');
  assert.deepEqual(without.custom, []);
  assert.deepEqual(without.removed, ['exp-transit-1-2-1']);
});

test('#1 a custom expense is never forced onto Day 1 and stays inside the trip', () => {
  const late = withCustomExpense(null, { id: 'custom-9', name: 'Taxi', amount: 50000, dayNumber: 7, maxDay: 3 });
  assert.equal(late.custom[0].day_number, 3);
  const third = withCustomExpense(null, { id: 'custom-8', name: 'Taxi', amount: 50000, dayNumber: 3, maxDay: 3 });
  assert.equal(third.custom[0].day_number, 3);
  const source = read('../src/components/companion/ExpenseTrackerView.jsx');
  assert.doesNotMatch(source, /dayNumber:\s*1\b/);
  assert.match(source, /id="expense-custom-day"/);
});

test('#1 trip page passes stored expenses to the tracker (no state-only copy)', () => {
  const page = read('../src/pages/TripPage.jsx');
  assert.match(page, /expenseState=\{companion\.expenses\}/);
  assert.match(page, /onExpenseStateChange=\{handleExpenseStateChange\}/);
  const tracker = read('../src/components/companion/ExpenseTrackerView.jsx');
  assert.doesNotMatch(tracker, /setExpenses\(/);
});

test('#10 anchors and packing load from the backend companion; the old localStorage copy is a one-time hand-off', () => {
  const companion = normalizeCompanion({
    anchors: { 1: { start: { mode: 'custom', label: 'KS', lat: 10.78, lng: 106.7 } }, 20: {} },
    packing: ['2', '2', 'bad id!', '5'],
    anchor_transit_vnd: 1e12
  });
  assert.deepEqual(companion.packing, ['2', '5']);
  assert.equal(companion.anchors['1'].start.label, 'KS');
  assert.equal(companion.anchor_transit_vnd, 100_000_000);

  const legacy = { 2: { end: { mode: 'return_start' } } };
  assert.deepEqual(planLegacyAnchorMigration({}, legacy).upload, { 2: { end: { mode: 'return_start', visited: false } } });
  assert.equal(planLegacyAnchorMigration(companion.anchors, legacy).upload, null);
  assert.equal(planLegacyAnchorMigration(companion.anchors, legacy).clearLegacy, true);
  assert.equal(planLegacyAnchorMigration({}, {}).clearLegacy, false);

  localStorage.setItem(dayAnchorsStorageKey('t-1'), JSON.stringify(legacy));
  assert.ok(Object.keys(readDayAnchors('t-1')).length > 0);
  clearLegacyDayAnchors('t-1');
  assert.equal(localStorage.getItem(dayAnchorsStorageKey('t-1')), null);

  const page = read('../src/pages/TripPage.jsx');
  assert.doesNotMatch(page, /saveDayAnchors/);
  assert.doesNotMatch(page, /useState\(\(\) => readDayAnchors/);
});

test('#10 page total and stored total agree: the backend anchor cost is replaced, not added twice', () => {
  const trip = { member_count: 1, transport_mode: 'grab_bike', budget: 1_000_000 };
  const items = [
    { day_number: 1, order_index: 1, estimated_cost: 0, transit_info: { mode: 'grab_bike', estimated_fare_vnd: 20000 } }
  ];
  const effectiveItems = [
    { ...items[0], transit_info: { mode: 'grab_bike', estimated_fare_vnd: 35000 } }
  ];
  const returnLegs = [{ transit_info: { mode: 'grab_bike', estimated_fare_vnd: 14000 } }];
  // Backend transit_cost = 20000 + 5000 service + stored anchor cost 29000.
  const backendBudget = { total_budget: 1_000_000, activities_cost: 0, transit_cost: 54000, anchor_transit_cost: 29000 };
  const adjusted = adjustBudgetWithDayAnchors(trip, items, backendBudget, effectiveItems, returnLegs);
  assert.equal(adjusted.anchor_transit_cost, 29000);
  assert.equal(adjusted.total_estimated, 54000);

  // Without a stored cost yet the page reports the delta to store.
  const fresh = adjustBudgetWithDayAnchors(trip, items, { ...backendBudget, transit_cost: 25000, anchor_transit_cost: 0 }, effectiveItems, returnLegs);
  assert.equal(fresh.total_estimated, 54000);
  assert.equal(fresh.anchor_transit_cost, 29000);
});

test('#10 api client reads and patches /trips/{id}/companion', async (t) => {
  setUseBackend(true);
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push([options.method, new URL(url, 'http://app.test').pathname, options.body ? JSON.parse(options.body) : null]);
    return { ok: true, status: 200, json: async () => ({ companion: { packing: ['1'] } }) };
  });
  await api.getTripCompanion('abc');
  await api.updateTripCompanion('abc', { packing: ['1'] });
  assert.deepEqual(calls, [
    ['GET', '/api/v1/trips/abc/companion', null],
    ['PATCH', '/api/v1/trips/abc/companion', { packing: ['1'] }]
  ]);
});

test('#11 packing list starts empty and toggles through the stored list', () => {
  const panel = read('../src/components/itinerary/ItineraryPanel.jsx');
  assert.doesNotMatch(panel, /\['1',\s*'4',\s*'6'\]/);
  assert.match(panel, /packedItems/);
  assert.deepEqual(normalizeCompanion(null).packing, []);
  assert.deepEqual(togglePacked([], '2'), ['2']);
  assert.deepEqual(togglePacked(['2', '5'], '2'), ['5']);
});

test('#9 default and district-level starts have coordinates; an unresolved address blocks the step', () => {
  const form = defaultTripForm();
  assert.equal(form.start_location, 'Quận 1, TP. Hồ Chí Minh');
  assert.deepEqual([form.start_lat, form.start_lng], [10.7769, 106.7009]);
  assert.deepEqual(knownStartCoords('District 3, Ho Chi Minh City'), { lat: 10.7844, lng: 106.6844 });
  assert.equal(knownStartCoords('51 Nguyễn Trãi, Quận 1'), null);

  const typed = { ...form, start_location: 'Hẻm 51 Nguyễn Trãi', start_lat: null, start_lng: null };
  assert.equal(validateStep('when_where', typed).start_location, 'start_coords');
  assert.equal(validateTripForm(typed).errors.start_location, 'start_coords');
  assert.equal(validateStep('when_where', form).start_location, undefined);

  const field = read('../src/components/tripForm/StartAddressField.jsx');
  assert.match(field, /onBlur=/);
  assert.match(field, /searchAddresses\(trimmed, \{ limit: 1/);
});

test('#13 live view shows the slot length, not a fixed 90 minutes', () => {
  assert.equal(stopDurationMinutes({ start_time: '09:00', end_time: '10:00', suggested_duration: 90 }), 60);
  assert.equal(stopDurationMinutes({ time_slot: '14:00 - 15:30' }), 90);
  assert.equal(stopDurationMinutes({ suggested_duration: 45 }), 45);
  assert.equal(stopDurationMinutes({}), 60);
  const live = read('../src/components/companion/LiveCompanionView.jsx');
  assert.doesNotMatch(live, /suggested_duration \|\| 90/);
});
