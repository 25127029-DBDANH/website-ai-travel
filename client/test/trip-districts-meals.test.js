import assert from 'node:assert/strict';
import test from 'node:test';
import { applicableMealDays, itineraryMeal } from '../src/lib/mealPlanning.js';
import { applyParsedToForm, buildAiRequest, buildTripCreatePayload, defaultTripForm, selectedDistricts, validateTripForm } from '../src/lib/tripFormLogic.js';
import { parseDraft, serializeDraft, stepIndexOf, stepStatus, validateStep } from '../src/lib/tripWizardLogic.js';
import { parseTripSentence } from '../src/lib/sentenceParser.js';
import { api, PLACES, setUseBackend, snapshotDistricts } from '../src/lib/api.js';
import { mockMealItinerary } from '../src/lib/mockMealItinerary.js';

test('45-minute boundary, day overrides, flexible days and no applicable meal', () => {
  const form = { days: 3, day_start: '13:00', day_end: '18:14', day_schedules: [
    { day_number: 2, day_start: '13:00', day_end: '18:15' },
    { day_number: 3, day_start: '08:15', day_end: '12:00' }
  ] };
  assert.deepEqual(applicableMealDays(form), { breakfast: [3], lunch: [3], dinner: [2] });
  assert.deepEqual(applicableMealDays({ days: 1 }), { breakfast: [], lunch: [1], dinner: [1] });
  assert.deepEqual(buildAiRequest({ ...defaultTripForm(), ...form, days: 1 }).meals, []);
});

test('district follows address until edited and survives quick fill without districts, draft and request', () => {
  const base = defaultTripForm('Đường 3 Tháng 2, Q.10');
  assert.deepEqual(selectedDistricts(base), ['Quận 10']);
  const parsed = parseTripSentence('2 ngày ở Quận 3 với gia đình 4 người');
  assert.deepEqual(selectedDistricts(applyParsedToForm(base, parsed).form), ['Quận 3']);
  assert.deepEqual(applyParsedToForm(base, parsed).form.districts, ['Quận 3']);
  const chosen = ['Quận 5', 'Quận 10'];
  const manual = { ...base, districts: chosen, day_start: '10:00', day_end: '21:00', meals: [
    { meal: 'lunch', want: false }, { meal: 'dinner', cuisine: 'chinese', area: 'district', district: 'Quận 5' }
  ] };
  const parsedNoDistrict = parseTripSentence('2 ngày với gia đình 4 người');
  const restored = parseDraft(serializeDraft({ form: applyParsedToForm(manual, parsedNoDistrict).form, step: 'day_plan' }));
  assert.equal(restored.step, 'day_plan');
  // T-207: draft v5 đang ở bước "meals" cũ → mở bước "Lịch từng buổi".
  assert.equal(parseDraft(JSON.stringify({ version: 5, form: manual, step: 'meals' })).step, 'day_plan');
  const request = buildAiRequest(restored.form);
  assert.deepEqual(request.districts, chosen);
  assert.deepEqual(request.meals, [
    { meal: 'lunch', want: false, cuisine: 'any', area: 'near_route' },
    { meal: 'dinner', want: true, cuisine: 'chinese', area: 'district', district: 'Quận 5' }
  ]);
  assert.equal(buildAiRequest({ ...manual, districts: ['Quận 10'] }).meals[1].area, 'near_route');
  for (const districts of [[], Array.from({ length: 6 }, (_, i) => String(i))]) {
    assert.equal(validateStep('when_where', { ...base, districts }).districts, 'range');
    assert.equal(validateTripForm({ ...base, districts }).valid, false);
  }
});

// T-207: kiểm "capacity" theo nhịp độ đã bỏ (nhịp độ không còn chọn tay). Số điểm/ngày giờ = số bữa
// muốn ăn + số khung hoạt động, nên 3 bữa luôn còn chỗ cho hoạt động.
test('3 meals a day no longer block the Day plan step; places_per_day grows with meals + activity slots', () => {
  const form = { ...defaultTripForm(), days: 2, day_start: '08:00', day_end: '21:00', pace_override: 'relaxed' };
  assert.equal(stepIndexOf('day_plan'), 2);
  assert.ok(Object.values(stepStatus(form)).every((value) => value === 'complete'));
  assert.deepEqual(validateStep('day_plan', form), {});
  assert.equal(validateTripForm(form).errors.meals, undefined);
  const request = buildAiRequest(form);
  assert.equal(request.meals.filter((pref) => pref.want).length, 3);
  assert.equal(request.places_per_day, 6);
  assert.equal(request.pace, 'moderate');
  assert.equal(buildAiRequest({ ...form, meals: [{ meal: 'lunch', want: false }] }).places_per_day, 5);
});

test('offline itinerary respects every catalog district and labels only requested meals', () => {
  const allDistricts = [...new Set([...snapshotDistricts.map(row => row.district), 'Bình Thạnh', 'Thủ Đức'])];
  for (const district of allDistricts) {
    const form = { ...defaultTripForm(), days: 1, districts: [district], meals: [{ meal: 'lunch', want: false }] };
    const request = buildAiRequest(form);
    const stops = mockMealItinerary(request, PLACES, request.places_per_day);
    assert.equal(stops.length, request.places_per_day);
    assert.ok(stops.every(p => p.district === district));
    assert.deepEqual(stops.map(itineraryMeal).filter(Boolean), ['dinner']);
    assert.equal(stops.find(p => p.meal)?.category, 'food');
  }
  assert.equal(itineraryMeal({ is_lunch: true }), 'lunch');
  assert.equal(itineraryMeal({ meal: 'breakfast', is_lunch: true }), 'breakfast');
  const warnings = { budget_warning: 'budget', district_warning: 'district', meal_warning: 'meal' };
  assert.deepEqual(buildTripCreatePayload({}, warnings), { source: 'form', group_type: undefined, ...warnings });
});

test('only active districts can host a requested meal', () => {
  const form = { ...defaultTripForm(), districts: ['Quận 5'], meals: [
    { meal: 'dinner', area: 'district', district: 'Quận 5' }
  ] };
  assert.deepEqual(validateStep('day_plan', form, { districtRows: [] }), { meals: 'inactive' });
  // Quận đang tick luôn thắng danh sách tránh còn sót trong bản nháp cũ.
  assert.equal(validateTripForm({ ...form, avoid_districts: ['Quận 5'] }).errors.meals, undefined);
  assert.deepEqual(buildAiRequest({ ...form, avoid_districts: ['Quận 5', 'Quận 3'] }).avoid_districts, ['Quận 3']);
  form.meals[0].want = false;
  assert.deepEqual(validateStep('day_plan', form, { districtRows: [] }), {});
  assert.equal(buildAiRequest(form).meals[1].area, 'near_route');
});

test('concurrent district reads share the request and reuse counts from the current session', async t => {
  const values = new Map();
  const storage = { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) };
  const original = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: storage });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'sessionStorage', original);
    else delete globalThis.sessionStorage;
  });
  const rows = [{ district: 'Quận 10', count: 23 }];
  const fetch = t.mock.method(globalThis, 'fetch', async url => {
    assert.ok(String(url).endsWith('/api/v1/places/districts'));
    return new Response(JSON.stringify(rows));
  });
  assert.deepEqual(await Promise.all([api.listDistricts(), api.listDistricts()]), [rows, rows]);
  assert.deepEqual(await api.listDistricts(), rows);
  assert.equal(fetch.mock.callCount(), 1);
});

test('district API falls back to snapshot offline or on request error', async () => {
  setUseBackend(false);
  try {
    assert.deepEqual(await api.listDistricts(), snapshotDistricts);
    setUseBackend(true);
    assert.deepEqual(await api.listDistricts(), snapshotDistricts);
  } finally { setUseBackend(true); }
});
