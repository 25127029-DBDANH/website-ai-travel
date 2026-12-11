import assert from 'node:assert/strict';
import test from 'node:test';
import { parseTripSentence } from '../src/lib/sentenceParser.js';
import { slotsFromTemplate } from '../src/lib/activityKinds.js';
import { applyParsedToForm, buildAiRequest, defaultTripForm } from '../src/lib/tripFormLogic.js';
import {
  autoAdjustments,
  DRAFT_VERSION,
  normalizePlaceResult,
  parseDraft,
  QUICK_FILL_STEP,
  serializeDraft,
  stepStatus,
  validateStep,
  WIZARD_STEPS
} from '../src/lib/tripWizardLogic.js';
import { suggestTransport } from '../src/lib/tripOptions.js';

const NOW = new Date('2026-11-24T02:00:00Z'); // 2026-11-24 (Tue) in Asia/Ho_Chi_Minh

test('WIZARD_STEPS defines the 6 steps in order, first and last optional', () => {
  assert.deepEqual(
    WIZARD_STEPS.map((s) => s.id),
    ['start', 'when_where', 'day_plan', 'who', 'budget', 'options']
  );
  assert.equal(WIZARD_STEPS[0].optional, true);
  assert.equal(WIZARD_STEPS[5].optional, true);
  // T-207: bước "Lịch từng buổi" gồm bữa ăn + khung hoạt động; Ngân sách và Tuỳ chọn tách làm 2 bước riêng.
  assert.deepEqual(WIZARD_STEPS.find((s) => s.id === 'day_plan').fields, ['meals', 'activity_slots']);
  assert.deepEqual(WIZARD_STEPS.find((s) => s.id === 'budget').fields, ['budget']);
  assert.equal(WIZARD_STEPS.find((s) => s.id === 'options').fields.includes('interests'), false);
  assert.equal(WIZARD_STEPS.find((s) => s.id === 'options').fields.includes('pace_override'), false);
  assert.ok(WIZARD_STEPS.find((s) => s.id === 'when_where').fields.includes('day_start'));
  assert.ok(WIZARD_STEPS.find((s) => s.id === 'who').fields.includes('transport_mode'));
  assert.ok(WIZARD_STEPS.find((s) => s.id === 'options').fields.includes('must_visit'));
});

test('validateStep validates every step including travel_date bounds and >= 4h daily window', () => {
  const base = defaultTripForm();

  // Page 1: start (always valid)
  assert.deepEqual(validateStep('start', base, { now: NOW }), {});

  // Page 2: when_where (days, travel_date, daily hours >= 4h, start_location)
  assert.deepEqual(validateStep('when_where', base, { now: NOW }), {});
  assert.deepEqual(validateStep('when_where', { ...base, travel_date: '2026-11-23' }, { now: NOW }), {});
  assert.deepEqual(validateStep('when_where', { ...base, travel_date: '2027-11-24' }, { now: NOW }), {});
  assert.equal(validateStep('when_where', { ...base, start_location: '   ' }, { now: NOW }).start_location, 'start');
  assert.equal(validateStep('when_where', { ...base, days: 0 }, { now: NOW }).days, 'days');
  assert.equal(validateStep('when_where', { ...base, days: 15 }, { now: NOW }).days, 'days');
  assert.equal(validateStep('when_where', { ...base, travel_date: '2026-11-22' }, { now: NOW }).travel_date, 'travel_date');
  assert.equal(validateStep('when_where', { ...base, travel_date: '2027-11-25' }, { now: NOW }).travel_date, 'travel_date');
  assert.equal(validateStep('when_where', { ...base, travel_date: '2026-02-30' }, { now: NOW }).travel_date, 'travel_date');
  assert.equal(validateStep('when_where', { ...base, day_start: '09:00', day_end: '' }, { now: NOW }).day_end, 'day_hours_incomplete');
  assert.equal(validateStep('when_where', { ...base, day_start: '', day_end: '18:00' }, { now: NOW }).day_start, 'day_hours_incomplete');
  assert.equal(validateStep('when_where', { ...base, day_start: '09:00', day_end: '12:59' }, { now: NOW }).day_end, 'day_hours_min');
  assert.equal(validateStep('when_where', { ...base, day_start: '18:00', day_end: '09:00' }, { now: NOW }).day_end, 'day_hours_min');
  assert.deepEqual(validateStep('when_where', { ...base, day_start: '09:00', day_end: '13:00' }, { now: NOW }), {});
  assert.equal(validateStep('when_where', { ...base, day_start: '25:00', day_end: '29:00' }, { now: NOW }).day_start, 'day_hours');

  // Page 3: who
  assert.deepEqual(validateStep('who', base), {});
  assert.equal(validateStep('who', { ...base, companions: 'invalid' }).companions, 'companions');
  assert.equal(validateStep('who', { ...base, companions: 'family', group_size: 1 }).group_size, 'group_size');
  assert.equal(validateStep('who', { ...base, companions: 'friends', group_size: 21 }).group_size, 'group_size');

  // Page 3: day_plan (T-207) — mỗi ngày phải còn ≥ 1 hoạt động.
  assert.deepEqual(validateStep('day_plan', base), {});
  assert.equal(validateStep('day_plan', { ...base, activity_slots: [] }).activity_slots, 'activity_empty_day');

  // Page 5: budget
  assert.deepEqual(validateStep('budget', base), {});
  assert.equal(validateStep('budget', { ...base, budget: 0 }).budget, 'budget');
  assert.equal(validateStep('budget', base, { budgetDraft: '' }).budget, 'budget');
  assert.equal(validateStep('budget', base, { budgetDraft: '-50000' }).budget, 'budget');

  // Page 6: options
  assert.deepEqual(validateStep('options', base), {});
  const sixPlaces = Array.from({ length: 6 }, (_, i) => ({ id: `p${i}`, name: `Place ${i}`, district: 'Quận 1' }));
  assert.equal(validateStep('options', { ...base, must_visit: sixPlaces }).must_visit, 'must_visit');
  assert.equal(validateStep('options', { ...base, custom_notes: 'a'.repeat(501) }).special_notes, 'special_notes');
  assert.equal(
    validateStep('options', { ...base, avoid_districts: ['Quận 1', 'Quận 3', 'Quận 5', 'Quận 10'] }).avoid_districts,
    'avoid_districts'
  );
});

// T-213: trước đây điền nhanh nhảy thẳng tới bước còn thiếu hoặc bước cuối (firstIncompleteStep).
// GĐ đổi: câu mô tả chỉ điền sẵn, người dùng vẫn đi qua từng trang từ trang đầu của wizard.
test('stepStatus flags missing pages; quick fill only pre-fills and always opens the first wizard page', () => {
  const base = defaultTripForm();
  assert.deepEqual(stepStatus(base, { now: NOW }), {
    start: 'complete',
    when_where: 'complete',
    day_plan: 'complete',
    who: 'complete',
    budget: 'complete',
    options: 'complete'
  });
  assert.equal(stepStatus({ ...base, budget: 0 }, { now: NOW }).budget, 'incomplete');
  assert.equal(stepStatus({ ...base, start_location: '' }, { now: NOW }).when_where, 'incomplete');
  assert.equal(stepStatus({ ...base, day_start: '09:00' }, { now: NOW }).when_where, 'incomplete');

  // Trang mở sau khi điền nhanh = trang đầu ngay sau phần mô tả, dù câu đủ hay thiếu thông tin.
  assert.equal(QUICK_FILL_STEP, 'when_where');
  assert.equal(QUICK_FILL_STEP, WIZARD_STEPS[WIZARD_STEPS.findIndex((s) => s.id === 'start') + 1].id);

  // Câu đầy đủ điền sẵn trường ở nhiều trang; mọi trang vẫn hợp lệ nên "Tiếp" đi qua được hết.
  const fullParsed = parseTripSentence('2 ngày ở Quận 1 với gia đình 4 người, 3 triệu, thích ăn uống và cà phê', NOW);
  const full = applyParsedToForm(base, fullParsed);
  for (const key of ['days', 'districts', 'activity_slots', 'companions', 'group_size', 'budget']) {
    assert.ok(full.parse.keys.includes(key), `expected ${key} to be pre-filled`);
  }
  assert.ok(Object.values(stepStatus(full.form, { now: NOW })).every((value) => value === 'complete'));

  // Câu thiếu số ngày / đoàn: chỉ điền phần đọc được, phần còn lại giữ mặc định để người dùng tự xem.
  const missingDaysParsed = parseTripSentence('Muốn đi ăn vặt và cà phê ở Quận 1', NOW);
  const partial = applyParsedToForm(base, missingDaysParsed);
  assert.equal(partial.parse.keys.includes('days'), false);
  assert.equal(partial.parse.keys.includes('companions'), false);
  assert.equal(partial.form.days, base.days);
});

test('autoAdjustments keeps the day plan, swaps walk for limited mobility, suggests transport', () => {
  // T-207: nhịp độ suy ra từ "Lịch từng buổi" nên bật trẻ nhỏ / người lớn tuổi không còn tự hạ nhịp
  // (người dùng tự bớt khung). Chỉ còn gợi ý phương tiện.
  const busy = {
    ...defaultTripForm(),
    activity_slots: slotsFromTemplate({ morning: ['sightseeing', 'park'], afternoon: ['cafe', 'shopping'], evening: ['night'] }),
    activity_slots_custom: true
  };

  const withChildren = autoAdjustments(busy, { ...busy, has_children: true });
  assert.deepEqual(withChildren.form.activity_slots, busy.activity_slots);
  assert.deepEqual(withChildren.notices, []);

  // Elderly triggers the grab_car suggestion only.
  const withElderly = autoAdjustments(busy, { ...busy, has_elderly: true });
  assert.equal(withElderly.form.transport_mode, 'grab_car');
  assert.deepEqual(withElderly.notices, ['form.notice.transportSuggested']);

  // Limited mobility disables walk and switches to grab_car (even if chosen manually)
  const walking = { ...defaultTripForm(), transport_mode: 'walk', transport_manual: true };
  const limited = autoAdjustments(walking, { ...walking, mobility: 'limited' });
  assert.equal(limited.form.transport_mode, 'grab_car');
  assert.deepEqual(limited.notices, ['form.notice.transportGrabCar']);

  // Suggestion: limited mobility → grab_car; solo/couple → grab_bike
  const friendsCar = { ...defaultTripForm(), companions: 'friends', group_size: 4, transport_mode: 'grab_car' };
  const toCouple = autoAdjustments(friendsCar, { ...friendsCar, companions: 'couple', group_size: 2 });
  assert.equal(toCouple.form.transport_mode, 'grab_bike');
  const limitedBike = autoAdjustments(defaultTripForm(), { ...defaultTripForm(), mobility: 'limited' });
  assert.equal(limitedBike.form.transport_mode, 'grab_car');
  assert.equal(suggestTransport({ companions: 'family', mobility: 'normal' }), null);

  // A manual pick is never overridden by a suggestion.
  const manualPublic = { ...defaultTripForm(), transport_mode: 'public', transport_manual: true };
  const elderlyManual = autoAdjustments(manualPublic, { ...manualPublic, has_elderly: true });
  assert.equal(elderlyManual.form.transport_mode, 'public');
});

test('buildAiRequest omits default/empty optional keys and maps must_visit to must_visit_ids', () => {
  const defaultReq = buildAiRequest(defaultTripForm());
  for (const key of [
    'travel_date',
    'day_start',
    'day_end',
    'has_children',
    'has_elderly',
    'mobility',
    'prefer_indoor',
    'must_visit_ids',
    'must_visit'
  ]) {
    assert.equal(key in defaultReq, false, `Expected default request to omit "${key}"`);
  }

  const customReq = buildAiRequest({
    ...defaultTripForm(),
    travel_date: '2026-12-25',
    day_start: '08:30',
    day_end: '18:00',
    has_children: true,
    has_elderly: true,
    mobility: 'limited',
    prefer_indoor: true,
    must_visit: [
      { id: 'p-dinh-doc-lap', name: 'Dinh Độc Lập', district: 'Quận 1' },
      { id: 'p-bao-tang-ctct', name: 'Bảo tàng Chứng tích Chiến tranh', district: 'Quận 3' },
      { id: 'p-dinh-doc-lap', name: 'Duplicate', district: 'Quận 1' }
    ]
  });

  assert.equal(customReq.travel_date, '2026-12-25');
  assert.equal(customReq.day_start, '08:30');
  assert.equal(customReq.day_end, '18:00');
  assert.equal(customReq.has_children, true);
  assert.equal(customReq.has_elderly, true);
  assert.equal(customReq.mobility, 'limited');
  assert.equal(customReq.prefer_indoor, true);
  assert.deepEqual(customReq.must_visit_ids, ['p-dinh-doc-lap', 'p-bao-tang-ctct']);
  assert.equal('must_visit' in customReq, false);

  // Invalid short window (< 4h) is omitted from request
  const shortHoursReq = buildAiRequest({
    ...defaultTripForm(),
    day_start: '09:00',
    day_end: '11:00'
  });
  assert.equal('day_start' in shortHoursReq, false);
  assert.equal('day_end' in shortHoursReq, false);
});

test('serializeDraft and parseDraft round-trip valid drafts and return null on corrupt or wrong-version drafts', () => {
  const form = {
    ...defaultTripForm(),
    days: 4,
    travel_date: '2026-12-25',
    has_children: true,
    activity_slots: [
      { day: null, session: 'morning', kind: 'sightseeing' },
      { day: null, session: 'evening', kind: 'night' },
      { day: 2, session: 'afternoon', kind: 'cinema' },
      { day: 9, session: 'morning', kind: 'park' }
    ],
    activity_slots_custom: true,
    avoid_districts: ['Quận 10', 'Quận 11', 'Bình Thạnh', 'Quận 7'],
    must_visit: [{ id: 'p-1', name: 'Dinh Độc Lập', district: 'Quận 1' }]
  };
  const serialized = serializeDraft({ form, step: 'options', sentence: '4 ngày 25/12 có con nhỏ' });
  const parsed = parseDraft(serialized);

  assert.ok(parsed);
  assert.equal(DRAFT_VERSION, 7);
  assert.equal(parsed.version, DRAFT_VERSION);
  assert.equal(parsed.step, 'options');
  assert.equal(parsed.sentence, '4 ngày 25/12 có con nhỏ');
  assert.equal(parsed.form.days, 4);
  assert.equal(parsed.form.travel_date, '2026-12-25');
  assert.equal(parsed.form.has_children, true);
  // Ngày 9 vượt số ngày (4) nên bị bỏ; còn lại giữ nguyên thứ tự hợp đồng.
  assert.deepEqual(parsed.form.activity_slots, [
    { day: null, session: 'morning', kind: 'sightseeing' },
    { day: null, session: 'evening', kind: 'night' },
    { day: 2, session: 'afternoon', kind: 'cinema' }
  ]);
  assert.equal(parsed.form.activity_slots_custom, true);
  assert.equal('interests' in parsed.form, false);
  assert.equal('pace_override' in parsed.form, false);
  assert.deepEqual(parsed.form.avoid_districts, ['Quận 10', 'Quận 11', 'Bình Thạnh']);
  assert.equal('vibe_energy' in parsed.form, false);
  assert.equal('vibe_spend' in parsed.form, false);
  assert.deepEqual(parsed.form.must_visit, [{ id: 'p-1', name: 'Dinh Độc Lập', district: 'Quận 1' }]);

  // Intro screen is a valid draft step; unknown steps fall back to it.
  assert.equal(parseDraft(serializeDraft({ form, step: 'start' })).step, 'start');
  assert.equal(parseDraft(JSON.stringify({ version: DRAFT_VERSION, form, step: 'nope' })).step, 'start');

  // Corrupt JSON, wrong version, missing form, non-string
  assert.equal(parseDraft('{invalid json'), null);
  assert.equal(parseDraft(''), null);
  assert.equal(parseDraft(null), null);
  assert.equal(parseDraft(JSON.stringify({ version: 999, form, step: 'when_where' })), null);
  assert.equal(parseDraft(JSON.stringify({ version: DRAFT_VERSION, step: 'when_where' })), null);
  assert.equal(parseDraft(JSON.stringify({ version: DRAFT_VERSION, form: [], step: 'when_where' })), null);
});

test('normalizePlaceResult handles both backend and local catalog shapes', () => {
  assert.deepEqual(
    normalizePlaceResult({ id: 'plc-1', name: 'Palace', name_vi: 'Dinh Độc Lập', district: 'Quận 1' }),
    { id: 'plc-1', name: 'Dinh Độc Lập', district: 'Quận 1' }
  );
  assert.deepEqual(
    normalizePlaceResult({ place_id: 'p-cho-ben-thanh', place_name: 'Chợ Bến Thành', district: 'Quận 1' }),
    { id: 'p-cho-ben-thanh', name: 'Chợ Bến Thành', district: 'Quận 1' }
  );
  assert.equal(normalizePlaceResult({}), null);
});
