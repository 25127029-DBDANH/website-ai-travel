// T-207: bước "Lịch từng buổi" — mẫu chung + sửa từng ngày, khung buổi, payload activity_slots.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { translations } from '../src/i18n/translations.js';
import {
  ACTIVITY_KINDS,
  activityKindOptions,
  activitySlotsPayload,
  clearDayOverride,
  customizedDays,
  effectiveSlotsForDay,
  emptyActivityDays,
  interestsFromSlots,
  isKindAvailable,
  kindsFromInterests,
  kindsFromPreferences,
  normalizeAvailability,
  preferencesFromSlots,
  sanitizeActivitySlots,
  sanitizeSessionDistricts,
  sessionCoverage,
  sessionDistrict,
  sessionKinds,
  sessionsForDay,
  setSessionDistrict,
  setSessionKinds,
  slotsFromTemplate,
  suggestedActivitySlots,
  templateFromKinds,
  validateActivitySlots
} from '../src/lib/activityKinds.js';
import { countedDistrictsLabel } from '../src/lib/landingData.js';
import { isMealCustomized, itineraryMeal, mealPreference } from '../src/lib/mealPlanning.js';
import { toAlternativeRequestItem, toCatalogReplacement } from '../src/lib/itineraryAdaptive.js';
import { swapItemsSignature } from '../src/lib/swapOptions.js';
import { buildAiRequest, daysPatch, defaultTripForm, describeFilledFields, selectedDistricts } from '../src/lib/tripFormLogic.js';
import { DRAFT_VERSION, parseDraft, validateStep } from '../src/lib/tripWizardLogic.js';

const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
  clear: () => store.clear()
};
const { api, setUseBackend, resetActivityAvailabilitySupport } = await import('../src/lib/api.js');

const SESSIONS = ['morning', 'afternoon', 'evening'];
const planFor = (slots, scope) => SESSIONS.map((s) => sessionKinds(slots, scope, s));

test('10 activity kinds match the contract; night is evening-only', () => {
  assert.deepEqual(ACTIVITY_KINDS, ['any', 'food', 'sightseeing', 'cafe', 'dessert', 'cinema', 'shopping', 'park', 'fun', 'night']);
  assert.equal(isKindAvailable(null, 'night', 'morning'), false);
  assert.equal(isKindAvailable(null, 'night', 'evening'), true);
  assert.equal(isKindAvailable(null, 'cinema', 'afternoon'), true);
});

test('food slots in every session use the culinary label and accepted legacy keys', () => {
  const rows = SESSIONS.map((session) => ({ day: null, session, kind: 'food' }));
  assert.deepEqual(sanitizeActivitySlots(rows), rows);
  assert.deepEqual(interestsFromSlots(rows), ['local_classics']);
  assert.deepEqual(preferencesFromSlots(rows), ['food']);
  assert.deepEqual(kindsFromInterests(['local_classics', 'seafood_nhau', 'street_food']), ['food', 'food', 'dessert']);
  assert.deepEqual(kindsFromPreferences(['food']), ['food']);
  assert.equal(translations.vi['form.activity.food'], 'Ẩm thực');
  assert.equal(translations.en['form.activity.food'], 'Food');
});

test('default form is pre-filled with the suggestion (morning sightseeing, afternoon cafe, evening night)', () => {
  const form = defaultTripForm();
  assert.deepEqual(form.activity_slots, [
    { day: null, session: 'morning', kind: 'sightseeing' },
    { day: null, session: 'afternoon', kind: 'cafe' },
    { day: null, session: 'evening', kind: 'night' }
  ]);
  assert.equal(form.activity_slots_custom, false);
  assert.equal('interests' in form, false);
  assert.equal('pace_override' in form, false);
});

test('availability: normalize counts, kinds with 0 places are disabled and the suggestion falls back to any', () => {
  const availability = normalizeAvailability({
    kinds: {
      sightseeing: { morning: 0, afternoon: 4, evening: 1 },
      cafe: { morning: 31, afternoon: 40, evening: 28 },
      cinema: { morning: 0, afternoon: 2, evening: 2 },
      night: { morning: 0, afternoon: 0, evening: 0 },
      bogus: { morning: 9 }
    }
  });
  assert.deepEqual(availability.cinema, { morning: 0, afternoon: 2, evening: 2 });
  assert.equal('bogus' in availability, false);
  assert.equal(isKindAvailable(availability, 'cinema', 'morning'), false);
  assert.equal(isKindAvailable(availability, 'cinema', 'evening'), true);
  // Kind thiếu trong response → coi như có (không chặn form).
  assert.equal(isKindAvailable(availability, 'park', 'morning'), true);
  assert.equal(isKindAvailable(availability, 'any', 'morning'), true);
  assert.deepEqual(planFor(suggestedActivitySlots(availability), null), [['any'], ['cafe'], ['any']]);
  assert.equal(normalizeAvailability(null), null);
  assert.equal(normalizeAvailability({ kinds: [] }), null);
});

test('editing one day copies the shared plan to that day; "use shared plan" removes the override', () => {
  const template = suggestedActivitySlots();
  const edited = setSessionKinds(template, 2, 'afternoon', ['cinema', 'dessert']);
  // Ngày 2 = bản sao mẫu chung + buổi chiều đã sửa; mẫu chung giữ nguyên.
  assert.deepEqual(planFor(edited, 2), [['sightseeing'], ['cinema', 'dessert'], ['night']]);
  assert.deepEqual(planFor(edited, null), [['sightseeing'], ['cafe'], ['night']]);
  assert.deepEqual(planFor(edited, 1), [['sightseeing'], ['cafe'], ['night']]);
  // Ngày có ghi đè dùng CHỈ các dòng của nó, kể cả khi mẫu chung đổi sau đó.
  const templateChanged = setSessionKinds(edited, null, 'morning', ['park']);
  assert.deepEqual(planFor(templateChanged, 1), [['park'], ['cafe'], ['night']]);
  assert.deepEqual(planFor(templateChanged, 2), [['sightseeing'], ['cinema', 'dessert'], ['night']]);
  assert.deepEqual(planFor(clearDayOverride(templateChanged, 2), 2), [['park'], ['cafe'], ['night']]);
  // Tối đa 2 ô/buổi; night bị loại khỏi buổi không phải tối.
  assert.deepEqual(sessionKinds(setSessionKinds(template, null, 'morning', ['park', 'cafe', 'fun']), null, 'morning'), ['park', 'cafe']);
  assert.deepEqual(sessionKinds(setSessionKinds(template, null, 'morning', ['night']), null, 'morning'), []);
});

test('sessions follow each day window: a day ending before 17:30 has no evening', () => {
  assert.deepEqual(sessionsForDay(defaultTripForm(), 1), { morning: true, afternoon: true, evening: true });
  assert.deepEqual(sessionsForDay({ days: 1, day_start: '08:00', day_end: '17:00' }, 1), { morning: true, afternoon: true, evening: false });
  assert.deepEqual(sessionsForDay({ days: 1, day_start: '17:00', day_end: '23:00' }, 1), { morning: false, afternoon: false, evening: true });
  const coverage = sessionCoverage({
    days: 2,
    day_schedules: [{ day_number: 1, day_start: '08:00', day_end: '17:00' }]
  });
  assert.deepEqual(coverage.evening, { days: [2], missing: [1] });
});

test('validation: <= 2 per session, night only in the evening, each day keeps >= 1 activity', () => {
  const base = defaultTripForm();
  assert.deepEqual(validateActivitySlots(base), {});
  assert.deepEqual(validateActivitySlots({ ...base, activity_slots: [{ day: null, session: 'morning', kind: 'night' }] }), {
    activity_slots: 'activity_night'
  });
  const three = ['cafe', 'park', 'fun'].map((kind) => ({ day: null, session: 'morning', kind }));
  assert.deepEqual(validateActivitySlots({ ...base, activity_slots: three }), { activity_slots: 'activity_max' });
  assert.deepEqual(validateActivitySlots({ ...base, activity_slots: [{ day: null, session: 'morning', kind: 'karaoke' }] }), {
    activity_slots: 'activity_invalid'
  });
  // Mẫu chỉ có buổi tối nhưng ngày 1 kết thúc 17:00 → ngày 1 không còn hoạt động nào.
  const eveningOnly = {
    ...base,
    days: 2,
    day_schedules: [{ day_number: 1, day_start: '08:00', day_end: '17:00' }],
    activity_slots: [{ day: null, session: 'evening', kind: 'night' }]
  };
  assert.deepEqual(emptyActivityDays(eveningOnly), [1]);
  assert.deepEqual(validateStep('day_plan', eveningOnly), { activity_slots: 'activity_empty_day' });
  // Sửa riêng ngày 1 thêm hoạt động chiều → hợp lệ.
  const fixed = { ...eveningOnly, activity_slots: setSessionKinds(eveningOnly.activity_slots, 1, 'afternoon', ['cafe']) };
  assert.deepEqual(validateStep('day_plan', fixed), {});
});

test('payload: 2-day trip with a day-2 override follows the contract (day null = shared, day N = override)', () => {
  let slots = slotsFromTemplate({ morning: ['sightseeing'], afternoon: ['cafe', 'cinema'], evening: ['night'] });
  slots = setSessionKinds(slots, 2, 'morning', ['park']);
  slots = setSessionKinds(slots, 2, 'evening', []);
  const form = { ...defaultTripForm(), days: 2, activity_slots: slots, activity_slots_custom: true };
  const req = buildAiRequest(form);
  assert.deepEqual(req.activity_slots, [
    { day: null, session: 'morning', kind: 'sightseeing' },
    { day: null, session: 'afternoon', kind: 'cafe' },
    { day: null, session: 'afternoon', kind: 'cinema' },
    { day: null, session: 'evening', kind: 'night' },
    { day: 2, session: 'morning', kind: 'park' },
    { day: 2, session: 'afternoon', kind: 'cafe' },
    { day: 2, session: 'afternoon', kind: 'cinema' }
  ]);
  // 2 bữa + 4 khung mẫu chung = 6 → moderate, places_per_day 6 (kẹp 3..6).
  assert.equal(req.places_per_day, 6);
  assert.equal(req.pace, 'moderate');
  assert.deepEqual(req.preferences, ['culture', 'cafe', 'nightlife', 'nature']);
  assert.ok(req.interests.length >= 1 && req.interests.length <= 5);
});

test('payload drops override rows outside that day window and caps at 60 rows', () => {
  const form = {
    ...defaultTripForm(),
    days: 2,
    day_schedules: [{ day_number: 2, day_start: '08:00', day_end: '17:00' }],
    activity_slots: [
      ...suggestedActivitySlots(),
      { day: 2, session: 'afternoon', kind: 'cafe' },
      { day: 2, session: 'evening', kind: 'night' }
    ]
  };
  assert.deepEqual(activitySlotsPayload(form).filter((row) => row.day === 2), [{ day: 2, session: 'afternoon', kind: 'cafe' }]);
  const many = Array.from({ length: 14 }, (_, i) => slotsFromTemplate(
    { morning: ['park', 'cafe'], afternoon: ['cafe', 'fun'], evening: ['night', 'cafe'] }, i + 1
  )).flat();
  assert.equal(sanitizeActivitySlots(many, 14).length, 60);
});

test('all-"any" plan still sends a non-empty preferences list (backend min_length=1)', () => {
  const slots = slotsFromTemplate({ morning: ['any'], afternoon: ['any'], evening: ['any'] });
  assert.deepEqual(interestsFromSlots(slots), []);
  assert.deepEqual(preferencesFromSlots(slots), ['food', 'culture']);
  assert.deepEqual(buildAiRequest({ ...defaultTripForm(), activity_slots: slots }).preferences, ['food', 'culture']);
});

test('templateFromKinds places night in the evening, cafes in the afternoon and adds "any" for packed pace', () => {
  assert.deepEqual(templateFromKinds(['night', 'cafe', 'park']), { morning: ['park'], afternoon: ['cafe'], evening: ['night'] });
  assert.deepEqual(templateFromKinds([], 'packed'), { morning: ['sightseeing', 'any'], afternoon: ['cafe', 'any'], evening: ['night'] });
});

test('shrinking the trip drops day overrides beyond the new length', () => {
  const form = { ...defaultTripForm(), days: 3, activity_slots: setSessionKinds(suggestedActivitySlots(), 3, 'morning', ['park']) };
  const patch = daysPatch(form, 2);
  assert.equal(patch.days, 2);
  assert.deepEqual(effectiveSlotsForDay(patch.activity_slots, 3), suggestedActivitySlots());
  assert.equal(patch.activity_slots.some((row) => row.day === 3), false);
});

test('quick-fill badge describes the parsed activity kinds', () => {
  const t = (key, vars = {}) => (key === 'form.field.dayPlan' ? `Hoạt động: ${vars.value}` : key.replace('form.activity.', ''));
  const form = { ...defaultTripForm(), activity_slots: slotsFromTemplate({ afternoon: ['cafe'], evening: ['any'] }) };
  assert.deepEqual(describeFilledFields(['activity_slots'], form, t, String, 'vi'), ['Hoạt động: cafe']);
});

test('api.activityAvailability returns null when backend is off, on 404 (remembered) or on errors', async () => {
  const realFetch = globalThis.fetch;
  try {
    setUseBackend(false);
    assert.equal(await api.activityAvailability({ districts: ['Quận 1'] }), null);

    setUseBackend(true);
    resetActivityAvailabilitySupport();
    let lastUrl = '';
    globalThis.fetch = async (url) => {
      lastUrl = String(url);
      return { ok: true, status: 200, json: async () => ({ kinds: { cinema: { morning: 0, afternoon: 2, evening: 2 } } }) };
    };
    const ok = await api.activityAvailability({ districts: ['Quận 1', 'Quận 3'] });
    assert.deepEqual(ok, { cinema: { morning: 0, afternoon: 2, evening: 2 } });
    assert.ok(lastUrl.includes('/api/v1/places/activity-availability'));
    assert.equal(new URL(lastUrl, 'http://app.test').searchParams.get('districts'), 'Quận 1,Quận 3');

    globalThis.fetch = async () => ({ ok: false, status: 500, json: async () => ({}) });
    assert.equal(await api.activityAvailability({ districts: ['Quận 1'] }), null);
    globalThis.fetch = async () => { throw new TypeError('offline'); };
    assert.equal(await api.activityAvailability({ districts: ['Quận 1'] }), null);

    let calls = 0;
    globalThis.fetch = async () => { calls += 1; return { ok: false, status: 404, json: async () => ({}) }; };
    assert.equal(await api.activityAvailability({ districts: ['Quận 1'] }), null);
    assert.equal(await api.activityAvailability({ districts: ['Quận 3'] }), null);
    assert.equal(calls, 1, '404 is remembered: the old backend is not asked again');
  } finally {
    globalThis.fetch = realFetch;
    setUseBackend(false);
    resetActivityAvailabilitySupport();
  }
});

test('every i18n key used by StepDayPlan / MealCard exists in vi and en', () => {
  const sources = ['StepDayPlan.jsx', 'StepMeals.jsx'].map((name) =>
    readFileSync(new URL(`../src/components/tripForm/${name}`, import.meta.url), 'utf8')
  ).join('\n');
  const keys = [...sources.matchAll(/t\('([a-zA-Z0-9_.]+)'/g)].map((m) => m[1]);
  const dynamic = [
    ...ACTIVITY_KINDS.map((kind) => `form.activity.${kind}`),
    ...SESSIONS.flatMap((s) => [`form.dayPlan.session.${s}`, `form.dayPlan.sessionShort.${s}`]),
    ...['activity_max', 'activity_night', 'activity_invalid'].map((code) => `form.dayPlan.error.${code}`),
    'form.step.day_plan.title',
    'form.step.day_plan.hint'
  ];
  assert.ok(keys.length > 15);
  for (const lang of ['vi', 'en']) {
    for (const key of [...keys, ...dynamic]) assert.ok(key in translations[lang], `${lang} missing ${key}`);
  }
});

// ---------------------------------------------------------------------------
// T-209: ô hoạt động = 1 nút mở danh sách; form tối giản, phần phụ nằm trong "Tuỳ chỉnh thêm".
// ---------------------------------------------------------------------------
test('activityKindOptions lists the kinds of a session with counts; 0-place kinds are disabled unless already chosen', () => {
  const availability = normalizeAvailability({
    kinds: { cinema: { morning: 0, afternoon: 2, evening: 2 }, night: { morning: 0, afternoon: 0, evening: 14 } }
  });
  const morning = activityKindOptions('morning', 'sightseeing', availability);
  assert.deepEqual(morning.map((o) => o.kind), ACTIVITY_KINDS.filter((k) => k !== 'night'));
  const cinema = morning.find((o) => o.kind === 'cinema');
  assert.deepEqual(cinema, { kind: 'cinema', available: false, count: 0, disabled: true });
  assert.equal(morning.find((o) => o.kind === 'any').count, null);
  assert.equal(morning.find((o) => o.kind === 'cafe').disabled, false, 'unknown count = available');

  // Đang chọn Xem phim (0 điểm): vẫn chọn lại được, chỉ báo "AI sẽ chọn loại khác".
  const kept = activityKindOptions('morning', 'cinema', availability).find((o) => o.kind === 'cinema');
  assert.equal(kept.disabled, false);
  assert.equal(kept.available, false);

  const evening = activityKindOptions('evening', 'night', availability);
  assert.deepEqual(evening.find((o) => o.kind === 'night'), { kind: 'night', available: true, count: 14, disabled: false });
  // Không có dữ liệu số điểm (endpoint 404): mọi loại chọn được.
  assert.ok(activityKindOptions('afternoon', 'cafe', null).every((o) => !o.disabled && o.count === null));
});

test('isMealCustomized opens the extra options only when the meal differs from the default', () => {
  const form = defaultTripForm();
  assert.equal(isMealCustomized(mealPreference(form, 'lunch', ['Quận 1'])), false);
  const chinese = { ...form, meals: [{ meal: 'lunch', want: true, cuisine: 'chinese', area: 'near_route' }] };
  assert.equal(isMealCustomized(mealPreference(chinese, 'lunch', ['Quận 1'])), true);
  const inDistrict = { ...form, meals: [{ meal: 'dinner', want: true, cuisine: 'any', area: 'district', district: 'Quận 1' }] };
  assert.equal(isMealCustomized(mealPreference(inDistrict, 'dinner', ['Quận 1'])), true);
  const skipped = { ...form, meals: [{ meal: 'lunch', want: false, cuisine: 'chinese', area: 'near_route' }] };
  assert.equal(isMealCustomized(mealPreference(skipped, 'lunch', ['Quận 1'])), false);
  assert.equal(isMealCustomized(null), false);
});

test('StepDayPlan uses a list button per activity and native disclosures instead of 9 radio chips', () => {
  const source = readFileSync(new URL('../src/components/tripForm/StepDayPlan.jsx', import.meta.url), 'utf8');
  assert.ok(source.includes("import OptionSelect from '../form/OptionSelect.jsx'"));
  assert.ok(!source.includes('type="radio"'), 'no more chip radios');
  assert.equal((source.match(/<details/g) || []).length, 2, '"Sửa riêng từng ngày" + "Tuỳ chỉnh thêm"');
  assert.ok(source.includes('onToggle='), 'details state stays in sync with React');
  assert.ok(source.includes('useState(() => overridden.length > 0)'), 'per-day editor opens itself when a day was customized');
  assert.ok(source.includes('useState(mealCustom)'), 'meal options open themselves when customized');
  assert.ok(source.includes('motion-reduce:transition-none'), 'chevron respects reduced motion');
});

test('T-209 day plan copy exists in all 5 languages and removed keys are gone', () => {
  const locales = {
    en: translations.en,
    vi: translations.vi
  };
  const added = ['noPlaces', 'perDay', 'perDayEdited', 'more', 'moreSr', 'customized', 'count', 'countDistricts', 'noActivity', 'district', 'districtAuto'].map((k) => `form.dayPlan.${k}`).concat('form.meals.districtHint');
  const removed = ['unavailable', 'countSr', 'removeActivity', 'removeActivitySr'].map((k) => `form.dayPlan.${k}`);
  for (const lang of ['ko', 'ja', 'zh']) {
    const file = readFileSync(new URL(`../src/i18n/locales/${lang}.js`, import.meta.url), 'utf8');
    assert.ok(file.includes("'form.activity.food':"), `${lang} missing food activity label`);
    for (const key of added) assert.ok(file.includes(`'${key}':`), `${lang} missing ${key}`);
    for (const key of removed) assert.ok(!file.includes(`'${key}':`), `${lang} still has ${key}`);
    assert.ok(/'form\.dayPlan\.count': '(?=[^']*\{count\})[^']*\{where\}/.test(file), `${lang} count names the districts`);
  }
  for (const [lang, dict] of Object.entries(locales)) {
    for (const key of added) assert.ok(key in dict, `${lang} missing ${key}`);
    for (const key of removed) assert.ok(!(key in dict), `${lang} still has ${key}`);
    assert.ok(dict['form.dayPlan.count'].includes('{where}'), `${lang} count names the districts`);
  }
});

test('activity counts say which districts they cover: names for 1-2, a number for more', () => {
  const t = (key, params) => `${key}:${params.count}`;
  assert.equal(countedDistrictsLabel(['Quận 3'], t), 'Quận 3');
  assert.equal(countedDistrictsLabel(['Quận 1', 'Quận 3'], t), 'Quận 1, Quận 3');
  assert.equal(countedDistrictsLabel(['Quận 1', 'Quận 3'], t, 'en'), 'District 1, District 3');
  assert.equal(countedDistrictsLabel(['Quận 1', 'Quận 3', 'Quận 5'], t), 'form.dayPlan.countDistricts:3');
});

test('11:00-12:00 food activity without lunch stays an activity across client save, read, share, clone, swap, prefetch, rain and display; legacy infers lunch', async () => {
  setUseBackend(false);
  const foodVisit = {
    day_number: 1,
    order_index: 1,
    place_id: 'soul-ben-thanh',
    place_name: 'Soul Ben Thanh Restaurant & Bar',
    category: 'food',
    district: 'Quận 1',
    latitude: 10.7731,
    longitude: 106.6983,
    start_time: '11:00',
    end_time: '12:00',
    time_slot: '11:00 - 12:00',
    estimated_cost: 220000,
    is_indoor: false,
    visited: false,
    activity_kind: 'food',
    meal: null,
    is_lunch: false,
    transit_info: { mode: 'grab_bike', distance_km: 1.5, duration_min: 10, estimated_fare_vnd: 15000 }
  };

  // Display rule: stop with activity_kind and no meal never shows a meal badge (even with legacy is_lunch=true)
  assert.equal(itineraryMeal(foodVisit), null);
  assert.equal(itineraryMeal({ ...foodVisit, is_lunch: true }), null);

  // Legacy stop without activity_kind or meal still infers lunch
  const legacyLunch = {
    day_number: 1,
    order_index: 1,
    place_id: 'legacy-q1-lunch',
    place_name: 'Cơm Tấm Cũ',
    category: 'food',
    district: 'Quận 1',
    start_time: '11:00',
    end_time: '12:00',
    is_lunch: true
  };
  assert.equal(itineraryMeal(legacyLunch), 'lunch');
  assert.equal('activity_kind' in toAlternativeRequestItem(legacyLunch), false);

  // Adaptive rain request keeps activity_kind so backend /transit/alternatives does not infer lunch
  const altReq = toAlternativeRequestItem({ ...foodVisit, checkin_note: 'private' });
  assert.equal(altReq.activity_kind, 'food');
  assert.equal('meal' in altReq, false);
  assert.equal('checkin_note' in altReq, false);

  // Prefetch signature tracks activity_kind
  assert.notEqual(
    swapItemsSignature([foodVisit]),
    swapItemsSignature([{ ...foodVisit, activity_kind: null }])
  );

  // Save, read, share, clone, swap, rain swap
  const assertActivity = (stop) => {
    assert.equal(stop.activity_kind, 'food');
    assert.equal(stop.meal, null);
    assert.equal(stop.is_lunch, false);
    assert.equal(itineraryMeal(stop), null);
  };

  const created = await api.createTrip({
    title: 'Ẩm thực 11h không ăn trưa',
    days: 1,
    budget: 2000000,
    itinerary_items: [foodVisit]
  });
  const loaded = await api.getTrip(created.id);
  assertActivity(loaded.itinerary_items[0]);

  const sharedLink = await api.createShareLink(created.id);
  const shared = await api.getSharedTrip(sharedLink.share_token);
  assertActivity(shared.itinerary_items[0]);

  const cloned = await api.duplicateTrip(created.id);
  const clonedLoaded = await api.getTrip(cloned.id);
  assertActivity(clonedLoaded.itinerary_items[0]);

  const swapped = await api.swapPlace(created.id, 1, 1, {
    place_id: 'bep-me-in-swap',
    place_name: 'Bếp Mẹ Ỉn',
    category: 'food',
    district: 'Quận 1',
    latitude: 10.7735,
    longitude: 106.6989,
    estimated_cost: 180000,
    is_indoor: false
  });
  assertActivity(swapped.items[0]);

  const rainReplacement = toCatalogReplacement({
    place_id: 'nha-hang-ngon-indoor',
    place_name: 'Nhà Hàng Ngon',
    category: 'food',
    district: 'Quận 1',
    latitude: 10.7765,
    longitude: 106.6998,
    estimated_cost: 160000,
    is_indoor: true,
    match: 'kind',
    meal: 'lunch',
    is_lunch: true
  });
  const rained = await api.applyRainMode(created.id, 1, true, {
    target: swapped.items[0],
    replacement: rainReplacement
  });
  assertActivity(rained.items[0]);
  assert.equal(rained.items[0].place_id, 'nha-hang-ngon-indoor');
});

// Quận cho từng buổi: chuyến Quận 1/3/5/10, sáng Quận 3, chiều Quận 5, tối Quận 10.
const FOUR = ['Quận 1', 'Quận 3', 'Quận 5', 'Quận 10'];
const ROWS = FOUR.map((district) => ({ district, count: 10 }));
const byDay = (form, scope) => ['morning', 'afternoon', 'evening'].map((s) => sessionDistrict(form, scope, s, selectedDistricts(form)));
const pick = (form, scope, session, district) => ({
  ...form,
  session_districts: setSessionDistrict(form, scope, session, district, selectedDistricts(form))
});
const sessionTrip = () => {
  let form = { ...defaultTripForm(), days: 3, districts: FOUR };
  form = pick(form, null, 'morning', 'Quận 3');
  form = pick(form, null, 'afternoon', 'Quận 5');
  return pick(form, null, 'evening', 'Quận 10');
};

test('a district per session is sent to the planner, and nothing is sent when unused', () => {
  assert.equal('session_districts' in buildAiRequest(defaultTripForm()), false);
  assert.deepEqual(buildAiRequest(sessionTrip(), ROWS).session_districts, [
    { day: null, session: 'morning', district: 'Quận 3' },
    { day: null, session: 'afternoon', district: 'Quận 5' },
    { day: null, session: 'evening', district: 'Quận 10' }
  ]);
});

test('one day can use another district or go back to automatic without touching other days', () => {
  let form = pick(sessionTrip(), 2, 'morning', 'Quận 1');
  form = pick(form, 2, 'evening', null);
  assert.deepEqual(byDay(form, 2), ['Quận 1', 'Quận 5', null]);
  assert.deepEqual(byDay(form, 1), ['Quận 3', 'Quận 5', 'Quận 10']);
  assert.deepEqual(customizedDays(form, FOUR), [2]);
  // Chọn lại đúng như mẫu chung thì ngày đó hết "sửa riêng".
  form = pick(pick(form, 2, 'morning', 'Quận 3'), 2, 'evening', 'Quận 10');
  assert.deepEqual(customizedDays(form, FOUR), []);
  assert.deepEqual(byDay(pick(form, null, 'morning', null), null), [null, 'Quận 5', 'Quận 10']);
});

test('a session district is ignored once its district leaves the trip', () => {
  const removed = { ...sessionTrip(), districts: ['Quận 1', 'Quận 3'] };
  assert.deepEqual(byDay(removed, null), ['Quận 3', null, null]);
  assert.deepEqual(buildAiRequest(removed, ROWS).session_districts, [{ day: null, session: 'morning', district: 'Quận 3' }]);
  assert.equal('session_districts' in buildAiRequest({ ...sessionTrip(), districts: ['Quận 1'] }, ROWS), false);
});

test('session districts outside the trip hours or days are not sent', () => {
  const short = { ...sessionTrip(), day_start: '08:00', day_end: '16:00' };
  assert.deepEqual(buildAiRequest(short, ROWS).session_districts.map((r) => r.session), ['morning', 'afternoon']);
  const day3 = pick(sessionTrip(), 3, 'morning', 'Quận 1');
  assert.equal(daysPatch(day3, 2).session_districts.some((r) => r.day === 3), false);
});

test('session districts survive the draft and junk rows are dropped', () => {
  const form = sessionTrip();
  const restored = parseDraft(JSON.stringify({ version: DRAFT_VERSION, savedAt: Date.now(), step: 'day_plan', form }));
  assert.deepEqual(restored.form.session_districts, form.session_districts);
  assert.deepEqual(sanitizeSessionDistricts([null, 3, { day: 9, session: 'morning', district: 'Quận 1' }, { day: null, session: 'noon', district: 'Quận 1' }, { day: null, session: 'morning', district: 7 }], 3), []);
  assert.deepEqual(sanitizeSessionDistricts('x'), []);
});

test('StepDayPlan removes an activity from the list itself, not with extra "Bỏ …" buttons', () => {
  const source = readFileSync(new URL('../src/components/tripForm/StepDayPlan.jsx', import.meta.url), 'utf8');
  assert.ok(!source.includes('removeActivity'));
  assert.ok(source.includes("t('form.dayPlan.noActivity')"));
  assert.ok(source.includes('dataSelect="session-district"'));
});

test('buttons that repeated another control stay removed', () => {
  const read = (path) => readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8');
  const count = (path, text) => read(path).split(text).length - 1;
  assert.equal(count('components/tripForm/StepWhenWhere.jsx', "t('form.dayHoursClear')"), 1);
  assert.equal(count('components/tripForm/StepFinetune.jsx', 'avoid'), 0);
  assert.equal(count('components/place/PlaceDrawer.jsx', 'setShowSwapList(false)}'), 0);
  assert.equal(count('components/companion/LiveCompanionView.jsx', "t('companion.live.finishTrip')"), 1);
  // Dấu X của 2 banner = "để sau" 7 ngày, không hiện lại ngay lần tải sau.
  assert.match(read('components/SaveTripPrompt.jsx'), /skipForNow\(SKIP_KEY, 7\)[\s\S]*skip\.close/);
  assert.match(read('pages/MyTripsPage.jsx'), /onClick=\{dismissBanner\}\s*aria-label=\{t\('skip\.close'\)\}/);
});
