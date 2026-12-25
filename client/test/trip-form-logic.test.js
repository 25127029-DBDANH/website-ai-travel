import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { translations } from '../src/i18n/translations.js';
import { parseTripSentence } from '../src/lib/sentenceParser.js';
import {
  applyParsedToForm,
  buildAiRequest,
  CATALOG_DISTRICTS,
  clampGroupSize,
  companionsPatch,
  customBudgetPatch,
  daysPatch,
  defaultTripForm,
  describeFilledFields,
  groupSizeDropdownPatch,
  getInvalidScheduleDays,
  groupSizePatch,
  missingParsedLabels,
  nextBudget,
  validateTripForm
} from '../src/lib/tripFormLogic.js';
import { DISTRICTS, hasParsedTripContent } from '../src/lib/tripOptions.js';
import { formatVnd } from '../src/lib/format.js';
import { sessionKinds, slotsFromTemplate, suggestedActivitySlots } from '../src/lib/activityKinds.js';

// T-207: kind của mẫu chung theo buổi, để so ngắn gọn.
const plan = (form) => ['morning', 'afternoon', 'evening'].map((s) => sessionKinds(form.activity_slots, null, s));

const NOW = new Date('2026-11-24T02:00:00Z');

test('parseTripSentence: handles 7 Vietnamese sample sentences including triệu/tr/k and missing info', () => {
  // 1. Director's canonical example
  const s1 = parseTripSentence(
    '2 ngày ở Quận 1 với gia đình 4 người, 3 triệu, thích ăn uống và cà phê',
    NOW
  );
  assert.equal(s1.days, 2);
  assert.equal(s1.district, 'Quận 1');
  assert.equal(s1.start_location, 'Quận 1, TP. Hồ Chí Minh');
  assert.equal(s1.companions, 'family');
  assert.equal(s1.group_size, 4);
  assert.equal(s1.budget, 3_000_000);
  assert.deepEqual(s1.preferences, ['food', 'cafe']);

  // 2. Solo + decimal "tr" + bus + culture & nature
  const s2 = parseTripSentence(
    'Đi một mình 3 ngày 2 đêm ở Quận 3, ngân sách 1.5tr, thích bảo tàng và công viên, đi xe buýt',
    NOW
  );
  assert.equal(s2.days, 3);
  assert.equal(s2.companions, 'solo');
  assert.equal(s2.district, 'Quận 3');
  assert.equal(s2.budget, 1_500_000);
  assert.equal(s2.transportation, 'public');
  assert.deepEqual(s2.preferences, ['culture', 'nature']);

  // 3. Weekend couple + "k" budget + Thảo Điền (Thủ Đức catalog district) + grab car + nightlife
  const s3 = parseTripSentence(
    'Cuối tuần cặp đôi ở Thảo Điền 800k, thích cà phê và nightlife, đi grab car',
    NOW
  );
  assert.equal(s3.days, 2);
  assert.equal(s3.companions, 'couple');
  assert.equal(s3.district, 'Thủ Đức');
  assert.deepEqual(s3.districts, ['Thủ Đức']);
  assert.equal(s3.start_location, 'Thủ Đức, TP. Hồ Chí Minh');
  assert.deepEqual(s3.unsupported_districts, []);
  assert.equal(s3.budget, 800_000);
  assert.equal(s3.transportation, 'grab_car');
  assert.deepEqual(s3.preferences, ['cafe', 'nightlife']);

  // 4. Colleagues -> friends + shorthand "2tr5" + dietary + avoid catalog district (Q10) & ignore unsupported (Q7)
  const s4 = parseTripSentence(
    '5 đồng nghiệp đi chơi 1 ngày ở Quận 5, ăn chay, tránh Quận 10 và Quận 7, ngân sách 2tr5',
    NOW
  );
  assert.equal(s4.days, 1);
  assert.equal(s4.companions, 'friends');
  assert.equal(s4.group_size, 5);
  assert.equal(s4.district, 'Quận 5');
  assert.deepEqual(s4.districts, ['Quận 5']);
  assert.equal(s4.budget, 2_500_000);
  assert.deepEqual(s4.dietary, ['vegetarian']);
  assert.deepEqual(s4.avoid_districts, ['Quận 10']);

  // 5. Partial sentence (missing days, budget, group)
  const s5 = parseTripSentence('Muốn đi ăn vặt và mua sắm ở Sài Gòn', NOW);
  assert.equal(s5.days, null);
  assert.equal(s5.budget, null);
  assert.equal(s5.companions, null);
  assert.deepEqual(s5.preferences, ['food', 'shopping']);
  assert.equal(hasParsedTripContent(s5), true);

  // 6. Relaxed pace + walking + grouped VND + dietary no_seafood/no_spicy + unsupported Phú Nhuận
  const s6 = parseTripSentence(
    '4 ngày thong thả ở Phú Nhuận, không ăn hải sản, không ăn cay, đi bộ, 4.000.000',
    NOW
  );
  assert.equal(s6.days, 4);
  assert.equal(s6.pace, 'relaxed');
  assert.equal(s6.district, null);
  assert.deepEqual(s6.unsupported_districts, ['Phú Nhuận']);
  assert.equal(s6.transportation, 'walk');
  assert.equal(s6.budget, 4_000_000);
  assert.deepEqual(s6.dietary.sort(), ['no_seafood', 'no_spicy']);

  // 7. Avoid false positives on Vietnamese homographs ("cho" vs "chợ", "chưa" vs "chùa", "phố" vs "phở")
  const s7 = parseTripSentence('Lịch trình 2 ngày cho nhóm 3 người dạo phố, chưa biết ăn gì', NOW);
  assert.equal(s7.days, 2);
  assert.equal(s7.group_size, 3);
  assert.deepEqual(s7.preferences, []);
});

test('parseTripSentence: parses short dates, relative weekend/weekday, children, and elderly phrases', () => {
  // 1. Short DD/MM date ("ngày 25/12") + children ("có con nhỏ")
  const d1 = parseTripSentence('Đi chơi 2 ngày từ ngày 25/12 ở Quận 1, có con nhỏ, thích cà phê', NOW);
  assert.equal(d1.travel_date, '2026-12-25');
  assert.equal(d1.days, 2);
  assert.equal(d1.has_children, true);
  assert.equal(d1.has_elderly, false);
  assert.equal(d1.companions, 'family');

  // 2. Short DD/MM without "ngày" + rollover to next year ("5/1") + "em bé"
  const d2 = parseTripSentence('Đi 3 ngày từ 5/1 với em bé, ngân sách 3tr', NOW);
  assert.equal(d2.travel_date, '2027-01-05');
  assert.equal(d2.days, 3);
  assert.equal(d2.has_children, true);

  // 3. Relative Saturday ("thứ 7 này") + elderly ("ông bà")
  const d3 = parseTripSentence('Thứ 7 này đưa ông bà đi tham quan Quận 1, 2 triệu', NOW);
  assert.equal(d3.travel_date, '2026-11-28');
  assert.equal(d3.has_elderly, true);
  assert.equal(d3.has_children, false);
  assert.equal(d3.companions, 'family');

  // 4. Relative weekend ("cuối tuần này") + "bố mẹ lớn tuổi" + "trẻ em"
  const d4 = parseTripSentence('Cuối tuần này đi cùng bố mẹ lớn tuổi và trẻ em ở Quận 3', NOW);
  assert.equal(d4.travel_date, '2026-11-28');
  assert.equal(d4.days, 2);
  assert.equal(d4.has_elderly, true);
  assert.equal(d4.has_children, true);

  // 5. "ngày 5/12" must NOT confuse 5 with 5 days, and "người già" sets has_elderly
  const d5 = parseTripSentence('Ngày 5/12 đưa người già đi ăn uống ở Quận 5', NOW);
  assert.equal(d5.travel_date, '2026-12-05');
  assert.equal(d5.days, null);
  assert.equal(d5.has_elderly, true);

  // Wired into applyParsedToForm and reverts cleanly on re-parse
  const first = applyParsedToForm(defaultTripForm(), d1);
  assert.equal(first.form.travel_date, '2026-12-25');
  assert.equal(first.form.has_children, true);
  assert.equal(first.form.has_elderly, false);

  const second = applyParsedToForm(first.form, d3, first.parse);
  assert.equal(second.form.travel_date, '2026-11-28');
  assert.equal(second.form.has_children, false);
  assert.equal(second.form.has_elderly, true);
});

test('clampGroupSize, companionsPatch & groupSizeDropdownPatch enforce solo=1, couple=2, groups 2..20, colleagues->friends', () => {
  assert.equal(clampGroupSize('solo', 5), 1);
  assert.equal(clampGroupSize('couple', 8), 2);
  assert.equal(clampGroupSize('friends', 1), 2);
  assert.equal(clampGroupSize('family', 25), 20);
  assert.equal(clampGroupSize('colleagues', 6), 6);

  const soloForm = defaultTripForm();
  assert.deepEqual(companionsPatch(soloForm, 'couple'), {
    companions: 'couple',
    group_size: 2
  });
  assert.deepEqual(companionsPatch(soloForm, 'family'), {
    companions: 'family',
    group_size: 4
  });
  assert.deepEqual(
    companionsPatch({ companions: 'family', group_size: 7, days: 2 }, 'colleagues'),
    { companions: 'friends', group_size: 7 }
  );

  assert.deepEqual(groupSizeDropdownPatch(soloForm, 1), { companions: 'solo', group_size: 1 });
  assert.deepEqual(groupSizeDropdownPatch(soloForm, 2), { companions: 'couple', group_size: 2 });
  assert.deepEqual(groupSizeDropdownPatch(soloForm, 5), { companions: 'friends', group_size: 5 });
  assert.deepEqual(groupSizeDropdownPatch({ companions: 'family', group_size: 4 }, 6), {
    companions: 'family',
    group_size: 6
  });
  assert.deepEqual(groupSizeDropdownPatch({ companions: 'family', group_size: 4 }, 1), {
    companions: 'solo',
    group_size: 1
  });
});

test('custom budget stays intact across days/group changes and nextBudget guards invalid input', () => {
  let form = defaultTripForm();
  assert.equal(form.budget, 3_000_000);
  assert.equal('budget_preset' in form, false);

  form = { ...form, ...daysPatch(form, 2) };
  assert.equal(form.days, 2);
  assert.equal(form.budget, 3_000_000);

  form = { ...form, ...companionsPatch(form, 'family') };
  assert.equal(form.group_size, 4);
  assert.equal(form.budget, 3_000_000);

  form = { ...form, ...groupSizePatch(form, 5) };
  assert.equal(form.group_size, 5);

  form = { ...form, ...customBudgetPatch(form, '3500000') };
  assert.equal(form.budget, 3_500_000);

  // nextBudget keeps previous value on empty/invalid input
  assert.equal(nextBudget('', 3_500_000), 3_500_000);
  assert.equal(nextBudget('0', 3_500_000), 3_500_000);
  assert.equal(nextBudget('-500', 3_500_000), 3_500_000);
});

test('applyParsedToForm fills fields and reverts untouched fields on re-parse', () => {
  const start = defaultTripForm();
  const first = applyParsedToForm(
    start,
    parseTripSentence('2 ngày ở Quận 5 với gia đình 4 người, 3 triệu, ăn chay, thích ăn uống và cà phê', NOW)
  );
  assert.equal(first.form.days, 2);
  assert.equal(first.form.companions, 'family');
  assert.equal(first.form.group_size, 4);
  assert.equal(first.form.budget, 3_000_000);
  assert.deepEqual(first.form.dietary, ['vegetarian']);
  // T-207: preferences của parser thành gợi ý kind cho mẫu chung (food → food, cafe → cafe).
  assert.deepEqual(plan(first.form), [['sightseeing'], ['food'], ['cafe']]);
  assert.equal(first.form.activity_slots_custom, true);

  // Second parse without budget reverts previous untouched parse cleanly
  const second = applyParsedToForm(
    first.form,
    parseTripSentence('4 ngày đi một mình thích cà phê', NOW),
    first.parse
  );
  assert.equal(second.form.days, 4);
  assert.equal(second.form.companions, 'solo');
  assert.equal(second.form.group_size, 1);
  assert.equal(second.form.budget, 3_000_000);
  assert.deepEqual(second.form.dietary, []);
  assert.deepEqual(plan(second.form), [['sightseeing'], ['cafe'], ['night']]);

  // Câu thứ ba không nói sở thích → trả mẫu về gợi ý mặc định (nhóm chưa bị sửa tay).
  const third = applyParsedToForm(second.form, parseTripSentence('4 ngày đi một mình', NOW), second.parse);
  assert.deepEqual(third.form.activity_slots, suggestedActivitySlots());
  assert.equal(third.form.activity_slots_custom, false);
});

test('buildAiRequest produces payload conforming to server TripConceptRequest schema', () => {
  const form = {
    ...defaultTripForm('Thảo Điền, TP. Thủ Đức'),
    days: 2,
    companions: 'colleagues',
    group_size: 5,
    budget: 5_000_000.4,
    transport_mode: 'metro_walking',
    // Field cũ bị bỏ qua: interests / pace giờ suy ra từ activity_slots (T-207).
    interests: ['street_food', 'cafe_hopping', 'history'],
    pace_override: 'relaxed',
    activity_slots: [
      ...slotsFromTemplate({ morning: ['sightseeing'], afternoon: ['dessert', 'cafe'], evening: [] }),
      { day: 2, session: 'evening', kind: 'night' }
    ],
    activity_slots_custom: true,
    custom_notes: 'Đi cùng người lớn tuổi',
    dietary: ['vegetarian', 'no_seafood'],
    avoid_districts: ['Quận 10', 'Quận 11', 'Quận 7']
  };

  const req = buildAiRequest(form);
  assert.equal(req.start_location, 'Thảo Điền, TP. Thủ Đức');
  assert.equal(req.budget, 5_000_000);
  assert.equal(req.days, 2);
  assert.deepEqual(req.districts, ['Thủ Đức']);
  // 2 bữa (trưa, tối trong khung mặc định 08:30–22:00) + 3 khung mẫu chung = 5 điểm/ngày.
  assert.equal(req.places_per_day, 5);
  assert.equal(req.companion, 'friends');
  assert.equal(req.member_count, 5);
  assert.equal(req.transport_mode, 'public');
  assert.deepEqual(req.preferences, ['culture', 'food', 'cafe', 'nightlife']);
  assert.equal(req.pace, 'moderate');
  assert.equal(req.vibe_energy, 50);
  assert.equal(req.vibe_spend, 20);
  assert.deepEqual(req.interests, ['history', 'museums_art', 'street_food', 'cafe_hopping', 'nightlife_street']);
  assert.deepEqual(req.activity_slots, [
    { day: null, session: 'morning', kind: 'sightseeing' },
    { day: null, session: 'afternoon', kind: 'dessert' },
    { day: null, session: 'afternoon', kind: 'cafe' },
    { day: 2, session: 'evening', kind: 'night' }
  ]);
  assert.equal(req.special_notes, 'Đi cùng người lớn tuổi');
  assert.ok(req.special_notes.length <= 500);
  assert.deepEqual(req.dietary, ['vegetarian', 'no_seafood']);
  assert.deepEqual(req.avoid_districts, ['Quận 10', 'Quận 11']);
});

test('validateTripForm requires start_location, positive budget, and at least one activity per day', () => {
  const valid = validateTripForm(defaultTripForm());
  assert.equal(valid.valid, true);

  const invalid = validateTripForm(
    { ...defaultTripForm('   '), days: 15, activity_slots: [], budget: 0 },
    '0'
  );
  assert.equal(invalid.valid, false);
  assert.equal(invalid.errors.start_location, 'start');
  assert.equal(invalid.errors.days, 'days');
  assert.equal(invalid.errors.budget, 'budget');
  // T-207: sở thích không còn hỏi; thay bằng luật khung hoạt động.
  assert.equal(invalid.errors.interests, undefined);
  assert.equal(invalid.errors.activity_slots, 'activity_empty_day');
  const three = [0, 1, 2].map(() => ({ day: null, session: 'afternoon', kind: 'cafe' }));
  assert.equal(validateTripForm({ ...defaultTripForm(), activity_slots: three }).errors.activity_slots, 'activity_max');
  const nightMorning = [{ day: null, session: 'morning', kind: 'night' }];
  assert.equal(validateTripForm({ ...defaultTripForm(), activity_slots: nightMorning }).errors.activity_slots, 'activity_night');
});

test('TripForm i18n keys exist in both vi and en and TripForm uses no decorative gradients', () => {
  const wizardDir = new URL('../src/components/tripForm/', import.meta.url);
  const files = [
    new URL('../src/components/TripForm.jsx', import.meta.url),
    ...readdirSync(wizardDir)
      .filter((name) => name.endsWith('.jsx'))
      .map((name) => new URL(name, wizardDir))
  ];
  const combinedSource = files.map((fileUrl) => readFileSync(fileUrl, 'utf8')).join('\n');
  const keys = [...combinedSource.matchAll(/t\('((?:form|common|preference)\.[\w.]+)'/g)].map((m) => m[1]);
  assert.ok(keys.length > 20);
  for (const lang of ['vi', 'en']) {
    for (const key of keys) {
      assert.ok(translations[lang][key], `Missing translation ${lang}.${key}`);
    }
  }
  assert.equal(/bg-gradient-to|linear-gradient|radial-gradient|bg-clip-text/.test(combinedSource), false);
});

test('TripForm StrictMode mount guard only focuses heading on step change or explicit #plan jump', () => {
  const tripFormSrc = readFileSync(new URL('../src/components/TripForm.jsx', import.meta.url), 'utf8');
  assert.equal(tripFormSrc.includes('didMountRef'), false);
  assert.ok(tripFormSrc.includes('prevStepRef.current === step'));
  assert.ok(tripFormSrc.includes('focusPlanAfterScroll'));
});

test('getInvalidScheduleDays flags only the specific invalid day schedule', () => {
  const invalid = getInvalidScheduleDays(
    [
      { day_number: 1, day_start: '08:00', day_end: '18:00' },
      { day_number: 2, day_start: '17:00', day_end: '18:30' }
    ],
    3
  );
  assert.equal(invalid[1], undefined);
  assert.deepEqual(invalid[2], { day_end: 'day_hours_min' });
  assert.equal(invalid[3], undefined);
});

const tVi = (key, params = {}) =>
  Object.entries(params).reduce(
    (acc, [name, value]) => acc.replaceAll(`{${name}}`, String(value)),
    translations.vi[key] || key
  );

test('T-168: 8 regression sentences cover Q10/Q11, unsupported districts, multi-district, negation, Chợ Lớn, per-person budget, VN & EN', () => {
  // 1. Quận 10 & Quận 11 in one sentence -> both ticked into form.districts, start_location is first
  const p1 = parseTripSentence('Đi Quận 10 và Quận 11 2 ngày với nhóm bạn, thích ăn uống', NOW);
  assert.equal(p1.days, 2);
  assert.equal(p1.district, 'Quận 10');
  assert.deepEqual(p1.districts, ['Quận 10', 'Quận 11']);
  assert.equal(p1.start_location, 'Quận 10, TP. Hồ Chí Minh');
  assert.deepEqual(p1.preferences, ['food']);
  const f1 = applyParsedToForm(defaultTripForm(), p1);
  assert.deepEqual(f1.form.districts, ['Quận 10', 'Quận 11']);
  assert.equal(f1.form.start_location, 'Quận 10, TP. Hồ Chí Minh');
  assert.ok(describeFilledFields(f1.parse.keys, f1.form, tVi, formatVnd, 'vi').some((b) => b.includes('Quận 10, Quận 11')));

  // 2. Unsupported districts (Q4, Q7, Phú Nhuận) -> never filled, reported via missingParsedLabels
  const p2 = parseTripSentence('Muốn đi Quận 7 và Phú Nhuận', NOW);
  assert.equal(p2.district, null);
  assert.deepEqual(p2.districts, []);
  assert.equal(p2.start_location, null);
  assert.deepEqual(p2.unsupported_districts, ['Quận 7', 'Phú Nhuận']);
  assert.equal(hasParsedTripContent(p2), false);
  assert.ok(missingParsedLabels(p2, tVi).some((msg) => msg.includes('Quận 7, Phú Nhuận')));
  const f2 = applyParsedToForm(defaultTripForm(), p2);
  assert.equal(f2.form.districts, null);
  assert.equal(f2.form.start_location, 'Quận 1, TP. Hồ Chí Minh');

  const p2b = parseTripSentence('Đi Quận 4, Quận 7 và Phú Nhuận 2 ngày', NOW);
  assert.deepEqual(p2b.districts, []);
  assert.deepEqual(p2b.unsupported_districts, ['Quận 4', 'Quận 7', 'Phú Nhuận']);

  // 3. Multiple catalog districts & verified neighborhood aliases keep appearance order (max 5)
  const p3 = parseTripSentence('Đi Đầm Sen, Chợ Lớn, Hồ Thị Kỷ, Hồ Con Rùa và Bến Thành 3 ngày', NOW);
  assert.deepEqual(p3.districts, ['Quận 11', 'Quận 5', 'Quận 10', 'Quận 3', 'Quận 1']);
  assert.equal(p3.start_location, 'Quận 11, TP. Hồ Chí Minh');
  assert.deepEqual(p3.preferences, []);
  const f3 = applyParsedToForm(defaultTripForm(), p3);
  assert.deepEqual(f3.form.districts, ['Quận 11', 'Quận 5', 'Quận 10', 'Quận 3', 'Quận 1']);
  assert.equal(f3.form.start_location, 'Quận 11, TP. Hồ Chí Minh');

  // 4. Negation clauses must not turn on negated preferences (VN & EN)
  const p4 = parseTripSentence('Gia đình 4 người đi 2 ngày ở Quận 1, thích ăn uống, không thích bảo tàng', NOW);
  assert.equal(p4.companions, 'family');
  assert.deepEqual(p4.preferences, ['food']);
  const f4 = applyParsedToForm(defaultTripForm(), p4);
  assert.deepEqual(plan(f4.form), [['sightseeing'], ['food'], ['night']]);

  const p4b = parseTripSentence('Không muốn đi chùa, ko thích mua sắm, không cần cà phê, tránh quán bar', NOW);
  assert.deepEqual(p4b.preferences, []);

  const p4c = parseTripSentence('2 days in district 1, no museum, not shopping, avoid bar, without park, street food', NOW);
  assert.deepEqual(p4c.preferences, ['food']);

  // 5. "Chợ Lớn" and other area names only detect district, never toggle preferences
  const p5 = parseTripSentence('Cặp đôi đi Chợ Lớn 2 ngày, ngân sách 2 triệu', NOW);
  assert.equal(p5.companions, 'couple');
  assert.equal(p5.district, 'Quận 5');
  assert.deepEqual(p5.districts, ['Quận 5']);
  assert.deepEqual(p5.preferences, []);
  const f5 = applyParsedToForm(defaultTripForm(), p5);
  assert.deepEqual(f5.form.districts, ['Quận 5']);
  assert.equal(f5.form.companions, 'couple');
  assert.equal(f5.form.group_size, 2);
  assert.deepEqual(f5.form.activity_slots, defaultTripForm().activity_slots);

  const p5b = parseTripSentence('Cặp đôi đi Bùi Viện và Nguyễn Huệ 1 ngày', NOW);
  assert.deepEqual(p5b.districts, ['Quận 1']);
  assert.deepEqual(p5b.preferences, []);

  // 6. Per-person budget multiplies by group_size or companion default (clampGroupSize)
  const p6a = parseTripSentence('3 ngày ở Quận 1 với gia đình, mỗi người 500k', NOW);
  assert.equal(p6a.days, 3);
  assert.equal(p6a.companions, 'family');
  assert.equal(p6a.budget, 2_000_000);
  const f6a = applyParsedToForm(defaultTripForm(), p6a);
  assert.equal(f6a.form.budget, 2_000_000);
  assert.equal(f6a.form.group_size, 4);

  const p6b = parseTripSentence('3 ngày với nhóm 5 người, 500k/người', NOW);
  assert.equal(p6b.group_size, 5);
  assert.equal(p6b.budget, 2_500_000);
  assert.equal(applyParsedToForm(defaultTripForm(), p6b).form.budget, 2_500_000);

  const p6c = parseTripSentence('2 ngày cặp đôi ở Quận 3, 1 người 500k', NOW);
  assert.equal(p6c.companions, 'couple');
  assert.equal(p6c.group_size, null);
  assert.equal(p6c.budget, 1_000_000);
  const f6c = applyParsedToForm(defaultTripForm(), p6c);
  assert.equal(f6c.form.group_size, 2);
  assert.equal(f6c.form.budget, 1_000_000);

  const p6d = parseTripSentence('2 days with friends, 500k per person', NOW);
  assert.equal(p6d.budget, 2_000_000);

  const p6e = parseTripSentence('2 days with 3 people, 500k each', NOW);
  assert.equal(p6e.budget, 1_500_000);

  // 7. Regression: VN days, "1tr5", companions, transport, "cuối tuần này"
  const p7 = parseTripSentence('Cuối tuần này đi cùng bạn bè ở Quận 3, ngân sách 1tr5, đi xe máy, thích cà phê', NOW);
  assert.equal(p7.days, 2);
  assert.equal(p7.travel_date, '2026-11-28');
  assert.equal(p7.companions, 'friends');
  assert.deepEqual(p7.districts, ['Quận 3']);
  assert.equal(p7.budget, 1_500_000);
  assert.equal(p7.transportation, 'grab_bike');
  assert.deepEqual(p7.preferences, ['cafe']);
  const f7 = applyParsedToForm(defaultTripForm(), p7);
  assert.equal(f7.form.days, 2);
  assert.equal(f7.form.travel_date, '2026-11-28');
  assert.equal(f7.form.budget, 1_500_000);
  assert.equal(f7.form.transport_mode, 'grab_bike');
  assert.deepEqual(f7.form.districts, ['Quận 3']);

  // 8. Regression: English sentence
  const p8 = parseTripSentence(
    '2 days in district 1 with friends, budget 3 million, street food and rooftop bar',
    NOW
  );
  assert.equal(p8.days, 2);
  assert.equal(p8.district, 'Quận 1');
  assert.deepEqual(p8.districts, ['Quận 1']);
  assert.equal(p8.companions, 'friends');
  assert.equal(p8.budget, 3_000_000);
  assert.deepEqual(p8.preferences, ['food', 'nightlife']);
  const f8 = applyParsedToForm(defaultTripForm(), p8);
  assert.equal(f8.form.days, 2);
  assert.deepEqual(f8.form.districts, ['Quận 1']);
  assert.equal(f8.form.companions, 'friends');
  assert.equal(f8.form.group_size, 4);
  assert.equal(f8.form.budget, 3_000_000);
  assert.deepEqual(plan(f8.form), [['sightseeing'], ['food'], ['night']]);
});

test('T-200: 7 active districts accept Bình Thạnh & Thủ Đức and strip unsupported Q7 across parser and request', () => {
  const expectedSeven = ['Quận 1', 'Quận 3', 'Quận 5', 'Quận 10', 'Quận 11', 'Bình Thạnh', 'Thủ Đức'];
  assert.deepEqual(DISTRICTS, expectedSeven);
  assert.deepEqual(
    CATALOG_DISTRICTS.map((d) => d.name),
    expectedSeven
  );

  // Parser & applyParsedToForm accept Q10, Bình Thạnh, Thủ Đức in avoid_districts and ignore Quận 7
  const parsedAvoid = parseTripSentence('2 ngày ở Quận 1, tránh Quận 10, Bình Thạnh và Quận 7', NOW);
  assert.deepEqual(parsedAvoid.avoid_districts, ['Quận 10', 'Bình Thạnh']);
  const appliedAvoid = applyParsedToForm(defaultTripForm(), parsedAvoid);
  assert.deepEqual(appliedAvoid.form.avoid_districts, ['Quận 10', 'Bình Thạnh']);

  // buildAiRequest keeps active districts (incl. Bình Thạnh, Thủ Đức) and drops Quận 7
  const req = buildAiRequest({
    ...defaultTripForm(),
    avoid_districts: ['Quận 10', 'Quận 7', 'Bình Thạnh', 'Thủ Đức']
  });
  assert.deepEqual(req.avoid_districts, ['Quận 10', 'Bình Thạnh', 'Thủ Đức']);

  const tripFormSrc = readFileSync(new URL('../src/components/TripForm.jsx', import.meta.url), 'utf8');
  assert.ok(tripFormSrc.includes('districtRows={districtRows}'));
});

test('T-200: parser ticks Bình Thạnh & Thủ Đức (accented/unaccented/prefixed) and never ticks Quận 7', () => {
  const btTd = parseTripSentence('Bình Thạnh và Thủ Đức, 2 người', NOW);
  assert.equal(btTd.district, 'Bình Thạnh');
  assert.deepEqual(btTd.districts, ['Bình Thạnh', 'Thủ Đức']);
  assert.equal(btTd.group_size, 2);
  assert.deepEqual(btTd.unsupported_districts, []);
  const appliedBtTd = applyParsedToForm(defaultTripForm(), btTd);
  assert.deepEqual(appliedBtTd.form.districts, ['Bình Thạnh', 'Thủ Đức']);
  assert.equal(appliedBtTd.form.group_size, 2);

  for (const variant of [
    'Đi q. bình thạnh và tp thủ đức 2 ngày',
    'Di q. binh thanh va tp. thu duc 2 ngay',
    '3 days in Binh Thanh and Thu Duc City'
  ]) {
    const parsed = parseTripSentence(variant, NOW);
    assert.deepEqual(parsed.districts, ['Bình Thạnh', 'Thủ Đức'], `Failed variant: ${variant}`);
    assert.deepEqual(parsed.unsupported_districts, [], `Unexpected unsupported for: ${variant}`);
  }

  const q7 = parseTripSentence('Quận 7', NOW);
  assert.equal(q7.district, null);
  assert.deepEqual(q7.districts, []);
  assert.deepEqual(q7.unsupported_districts, ['Quận 7']);
  assert.equal(hasParsedTripContent(q7), false);
  const appliedQ7 = applyParsedToForm(defaultTripForm(), q7);
  assert.equal(appliedQ7.form.districts, null);
});

test('T-168b: per-person budget without headcount multiplies by existing form group_size and describes it in badge', () => {
  const noGroupSentence = '3 ngày 2 đêm ở Sài Gòn, mỗi người 500k, đi xe máy, ăn sáng phở';
  const parsed = parseTripSentence(noGroupSentence, NOW);
  assert.equal(parsed.budget_is_per_person, true);
  assert.equal(parsed.budget_per_person, 500_000);
  assert.equal(parsed.group_size, null);
  assert.equal(parsed.companions, null);

  // Form currently has 2 people -> 1,000,000
  const applied2 = applyParsedToForm({ ...defaultTripForm(), group_size: 2 }, parsed);
  assert.equal(applied2.form.group_size, 2);
  assert.equal(applied2.form.budget, 1_000_000);

  // Form currently has 4 people -> 2,000,000
  const applied4 = applyParsedToForm({ ...defaultTripForm(), group_size: 4 }, parsed);
  assert.equal(applied4.form.group_size, 4);
  assert.equal(applied4.form.budget, 2_000_000);

  // Sentence with explicit group_size ("nhóm 5 người, mỗi người 300k") -> 1,500,000 regardless of form group_size
  const explicitGroup = parseTripSentence('nhóm 5 người, mỗi người 300k', NOW);
  assert.equal(explicitGroup.budget_is_per_person, true);
  assert.equal(explicitGroup.budget_per_person, 300_000);
  assert.equal(explicitGroup.budget, 1_500_000);
  const applied5 = applyParsedToForm({ ...defaultTripForm(), group_size: 2 }, explicitGroup);
  assert.equal(applied5.form.group_size, 5);
  assert.equal(applied5.form.budget, 1_500_000);

  // Badge indicates multiplication by group_size
  const formatVnd = (n, l = 'vi') => `${new Intl.NumberFormat(l === 'vi' ? 'vi-VN' : 'en-US').format(n)} ₫`;
  const badges = describeFilledFields(applied2.parse.keys, applied2.form, tVi, formatVnd, 'vi', applied2.parse);
  const budgetBadge = badges.find((b) => b.includes('1.000.000'));
  assert.ok(budgetBadge);
  assert.ok(budgetBadge.includes('500.000') && budgetBadge.includes('2 người'));
});

test('T-184: re-parse reverts dependent field groups together, never splits companions/group_size', () => {
  const first = applyParsedToForm(defaultTripForm(), parseTripSentence('đi 2 người, mỗi người 500k', NOW));
  assert.equal(first.form.companions, 'friends');
  assert.equal(first.form.group_size, 2);
  assert.equal(first.form.budget, 1_000_000);

  // Repro: user edits group_size by hand, then types a new sentence without people/budget.
  const edited = { ...first.form, group_size: 4 };
  const second = applyParsedToForm(edited, parseTripSentence('3 ngày, thích cà phê', NOW), first.parse);
  assert.equal(second.form.companions, 'friends');
  assert.equal(second.form.group_size, 4);
  // Per-person budget follows the kept people group and stays as the user last saw it.
  assert.equal(second.form.budget, 1_000_000);
  assert.equal(second.form.days, 3);
  assert.equal(buildAiRequest(second.form).member_count, 4);

  // No hand edit: the whole previous parse is undone as before.
  const start = defaultTripForm();
  const clean = applyParsedToForm(first.form, parseTripSentence('3 ngày, thích cà phê', NOW), first.parse);
  assert.equal(clean.form.companions, start.companions);
  assert.equal(clean.form.group_size, start.group_size);
  assert.equal(clean.form.budget, start.budget);

  // Hand edit on companions keeps group_size with it.
  const family = applyParsedToForm(
    { ...first.form, companions: 'family' },
    parseTripSentence('3 ngày, thích cà phê', NOW),
    first.parse
  );
  assert.equal(family.form.companions, 'family');
  assert.equal(family.form.group_size, 2);
});

test('T-184: hand-typed start_location never gets the old coordinates back on re-parse', () => {
  const start = { ...defaultTripForm(), start_location: 'Nhà riêng', start_lat: 10.8, start_lng: 106.7 };
  const first = applyParsedToForm(start, parseTripSentence('2 ngày ở Quận 5, thích ăn uống', NOW));
  assert.equal(first.form.start_location, 'Quận 5, TP. Hồ Chí Minh');
  // T-218 #9: a district-level start resolves to that district's centre, never the old pin.
  assert.equal(first.form.start_lat, 10.754);
  assert.equal(first.form.start_lng, 106.6634);

  // User types a new address (no geocode yet): coordinates must not jump back to "Nhà riêng".
  // (Typing in StartAddressField clears the coordinates, as the field does.)
  const typed = { ...first.form, start_location: 'Chợ Bến Thành', start_lat: null, start_lng: null };
  const second = applyParsedToForm(typed, parseTripSentence('3 ngày thích cà phê', NOW), first.parse);
  assert.equal(second.form.start_location, 'Chợ Bến Thành');
  assert.equal(second.form.start_lat, null);
  assert.equal(second.form.start_lng, null);

  // Untouched start group reverts as a whole.
  const reverted = applyParsedToForm(first.form, parseTripSentence('3 ngày thích cà phê', NOW), first.parse);
  assert.equal(reverted.form.start_location, 'Nhà riêng');
  assert.equal(reverted.form.start_lat, 10.8);
  assert.equal(reverted.form.start_lng, 106.7);
});

test('T-184: hand-picked transport_mode stays manual after re-parse', () => {
  const first = applyParsedToForm(defaultTripForm(), parseTripSentence('2 ngày đi xe máy, thích cà phê', NOW));
  assert.equal(first.form.transport_manual, true);
  const other = first.form.transport_mode === 'grab_car' ? 'public' : 'grab_car';
  const picked = { ...first.form, transport_mode: other, transport_manual: true };
  const second = applyParsedToForm(picked, parseTripSentence('3 ngày thích ăn uống', NOW), first.parse);
  assert.equal(second.form.transport_mode, other);
  assert.equal(second.form.transport_manual, true);
});

test('T-235: quick-fill reads attached đ amounts, worded day counts and "tham quan <n>" correctly', () => {
  const budgets = [
    ['ngân sách 1.000.000đ', 1_000_000],
    ['ngân sách 1.000.000 đ', 1_000_000],
    ['ngân sách 1.000.000đ/người', 1_000_000],
    ['tối đa 800.000đ', 800_000],
    ['tối đa 600000đ', 600_000],
    ['2 triệu đồng', 2_000_000],
    ['1.500.000VND', 1_500_000],
    ['1,000,000 VND', 1_000_000],
    ['500k', 500_000],
    ['2tr5', 2_500_000]
  ];
  for (const [text, budget] of budgets) {
    assert.equal(parseTripSentence(text, NOW).budget, budget, text);
  }
  const perPerson = parseTripSentence('nhóm 3 bạn, 3 người, ngân sách 600.000đ/người', NOW);
  assert.equal(perPerson.budget_is_per_person, true);
  assert.equal(perPerson.budget, 1_800_000);

  const days = [
    ['đi một ngày ở Quận 1', 1],
    ['một ngày 08:30–17:00 ở Quận 1', 1],
    ['di mot ngay 8 giờ sáng', 1],
    ['2 người đi một ngày', 1],
    ['3 ngày, 500k một ngày', 3],
    ['hai ngày một đêm', 2],
    ['năm ngày ở Sài Gòn', 5],
    ['a three-day trip', 3],
    ['2 ngày 1 đêm', 2],
    ['2 full days', 2],
    ['thứ hai ngày 21/12', null],
    ['thứ hai ngày 21, đi ba ngày', 3],
    ['mười hai ngày', null],
    ['ngày 08:30 bắt đầu', null],
    ['sau ngày mai', null],
    ['5 điểm mỗi ngày', null],
    ['nửa ngày ở Quận 5', null]
  ];
  for (const [text, expected] of days) {
    assert.equal(parseTripSentence(text, NOW).days, expected, text);
  }

  assert.equal(parseTripSentence('đến ngày 20/12 năm sau', NOW).travel_date, '2027-12-20');
  assert.equal(parseTripSentence('20/12 next year', NOW).travel_date, '2027-12-20');
  assert.equal(parseTripSentence('đến ngày 20/12', NOW).travel_date, '2026-12-20');

  const sights = parseTripSentence('muốn tham quan 10 điểm', NOW);
  assert.deepEqual(sights.districts, []);
  assert.equal(sights.start_location, null);
  assert.ok(sights.preferences.includes('culture'));
  assert.deepEqual(parseTripSentence('tham quan Quận 10', NOW).districts, ['Quận 10']);
});

// "Quận muốn tránh" đã bỏ khỏi form: câu mô tả bỏ tick thẳng ở "Khu vực muốn đi".
test('"tránh Quận X" in the sentence unticks that district instead of keeping a hidden avoid list', () => {
  const apply = (text, form = defaultTripForm()) => applyParsedToForm(form, parseTripSentence(text, NOW)).form;
  const kept = apply('2 ngày, tránh Quận 3', { ...defaultTripForm(), districts: ['Quận 1', 'Quận 3'] });
  assert.deepEqual(kept.districts, ['Quận 1']);
  // Tránh đúng quận mặc định: vẫn còn quận để đi, không rơi về danh sách rỗng.
  const other = apply('2 ngày, tránh Quận 1');
  assert.ok(other.districts.length >= 1 && !other.districts.includes('Quận 1'));
  // Tick lại thì quận đó được đi, không còn bị tránh ngầm.
  const again = buildAiRequest({ ...kept, districts: ['Quận 1', 'Quận 3'] });
  assert.deepEqual([again.districts, again.avoid_districts], [['Quận 1', 'Quận 3'], []]);
});
