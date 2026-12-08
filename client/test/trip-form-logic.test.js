import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { translations } from '../src/i18n/translations.js';
import { parseTripSentence } from '../src/lib/sentenceParser.js';
import {
  applyParsedToForm,
  buildAiRequest,
  clampGroupSize,
  companionsPatch,
  customBudgetPatch,
  daysPatch,
  defaultTripForm,
  groupSizeDropdownPatch,

  getInvalidScheduleDays,
  groupSizePatch,
  nextBudget,
  validateTripForm
} from '../src/lib/tripFormLogic.js';
import { CATALOG_DISTRICTS, DISTRICTS, hasParsedTripContent } from '../src/lib/tripOptions.js';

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

  // 3. Weekend couple + "k" budget + Thảo Điền + grab car + nightlife
  const s3 = parseTripSentence(
    'Cuối tuần cặp đôi ở Thảo Điền 800k, thích cà phê và nightlife, đi grab car',
    NOW
  );
  assert.equal(s3.days, 2);
  assert.equal(s3.companions, 'couple');
  assert.equal(s3.district, 'Thủ Đức');
  assert.equal(s3.budget, 800_000);
  assert.equal(s3.transportation, 'grab_car');
  assert.deepEqual(s3.preferences, ['cafe', 'nightlife']);

  // 4. Colleagues -> friends + shorthand "2tr5" + dietary + avoid district
  const s4 = parseTripSentence(
    '5 đồng nghiệp đi chơi 1 ngày ở Quận 5, ăn chay, tránh Quận 7, ngân sách 2tr5',
    NOW
  );
  assert.equal(s4.days, 1);
  assert.equal(s4.companions, 'friends');
  assert.equal(s4.group_size, 5);
  assert.equal(s4.district, 'Quận 5');
  assert.equal(s4.budget, 2_500_000);
  assert.deepEqual(s4.dietary, ['vegetarian']);
  assert.deepEqual(s4.avoid_districts, ['Quận 7']);

  // 5. Partial sentence (missing days, budget, group)
  const s5 = parseTripSentence('Muốn đi ăn vặt và mua sắm ở Sài Gòn', NOW);
  assert.equal(s5.days, null);
  assert.equal(s5.budget, null);
  assert.equal(s5.companions, null);
  assert.deepEqual(s5.preferences, ['food', 'shopping']);
  assert.equal(hasParsedTripContent(s5), true);

  // 6. Relaxed pace + walking + grouped VND + dietary no_seafood/no_spicy
  const s6 = parseTripSentence(
    '4 ngày thong thả ở Phú Nhuận, không ăn hải sản, không ăn cay, đi bộ, 4.000.000',
    NOW
  );
  assert.equal(s6.days, 4);
  assert.equal(s6.pace, 'relaxed');
  assert.equal(s6.district, 'Phú Nhuận');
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
  // T-044: preferences cũ của parser được map ngược sang interests (food → 2 key, cafe → 1 key).
  assert.deepEqual(first.form.interests, ['street_food', 'cafe_hopping', 'local_classics']);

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
  assert.deepEqual(second.form.interests, ['cafe_hopping']);
});

test('buildAiRequest produces payload conforming to server TripConceptRequest schema', () => {
  const form = {
    ...defaultTripForm('Thảo Điền, TP. Thủ Đức'),
    days: 2,
    companions: 'colleagues',
    group_size: 5,
    budget: 5_000_000.4,
    transport_mode: 'metro_walking',
    interests: ['street_food', 'cafe_hopping', 'history'],
    pace_override: 'relaxed',
    custom_notes: 'Đi cùng người lớn tuổi',
    dietary: ['vegetarian', 'no_seafood'],
    avoid_districts: ['Quận 10']
  };

  const req = buildAiRequest(form);
  assert.equal(req.start_location, 'Thảo Điền, TP. Thủ Đức');
  assert.equal(req.budget, 5_000_000);
  assert.equal(req.days, 2);
  assert.deepEqual(req.districts, ['Thủ Đức']);
  assert.equal(req.places_per_day, 3);
  assert.equal(req.companion, 'friends');
  assert.equal(req.member_count, 5);
  assert.equal(req.transport_mode, 'public');
  assert.deepEqual(req.preferences, ['food', 'cafe', 'culture']);
  assert.equal(req.pace, 'relaxed');
  assert.equal(req.vibe_energy, 25);
  assert.equal(req.vibe_spend, 20);
  assert.deepEqual(req.interests, ['street_food', 'cafe_hopping', 'history']);
  assert.equal(req.special_notes, 'Đi cùng người lớn tuổi');
  assert.ok(req.special_notes.length <= 500);
  assert.deepEqual(req.dietary, ['vegetarian', 'no_seafood']);
  assert.deepEqual(req.avoid_districts, ['Quận 10']);
});

test('validateTripForm requires start_location, positive budget, and at least one preference', () => {
  const valid = validateTripForm(defaultTripForm());
  assert.equal(valid.valid, true);

  const invalid = validateTripForm(
    { ...defaultTripForm('   '), days: 15, interests: [], budget: 0 },
    '0'
  );
  assert.equal(invalid.valid, false);
  assert.equal(invalid.errors.start_location, 'start');
  assert.equal(invalid.errors.days, 'days');
  assert.equal(invalid.errors.budget, 'budget');
  assert.equal(invalid.errors.interests, 'interests');
  // Quá 5 sở thích hoặc key lạ cũng không hợp lệ.
  const tooMany = ['street_food', 'history', 'markets', 'parks', 'riverside', 'chinatown'];
  assert.equal(validateTripForm({ ...defaultTripForm(), interests: tooMany }).errors.interests, 'interests');
  assert.equal(validateTripForm({ ...defaultTripForm(), interests: ['food'] }).errors.interests, 'interests');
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

test('CATALOG_DISTRICTS and DISTRICTS stay synced with catalogSnapshot.json without stale districts', () => {
  const snapshot = JSON.parse(readFileSync(new URL('../src/lib/catalogSnapshot.json', import.meta.url), 'utf8'));
  const expectedEntries = Object.entries(snapshot.districts).map(([name, count]) => ({ name, count }));

  assert.deepEqual(CATALOG_DISTRICTS, expectedEntries);
  assert.deepEqual(DISTRICTS, ['Quận 1', 'Quận 3', 'Quận 5', 'Quận 10', 'Quận 11']);
  assert.equal(
    CATALOG_DISTRICTS.reduce((sum, item) => sum + item.count, 0),
    snapshot.total
  );

  for (const stale of ['Quận 4', 'Quận 7', 'Bình Thạnh', 'Phú Nhuận', 'Thủ Đức']) {
    assert.equal(DISTRICTS.includes(stale), false, `Expected stale district ${stale} to be absent`);
  }
});

test('parseTripSentence recognizes Quận 10 and Quận 11 without false Quận 1 matches and filters avoid_districts', () => {
  const parsedAvoid = parseTripSentence(
    '2 ngày ở Quận 3 với bạn bè, thích cà phê, tránh Quận 10 và Q.11',
    NOW
  );
  assert.equal(parsedAvoid.district, 'Quận 3');
  assert.deepEqual(parsedAvoid.avoid_districts, ['Quận 10', 'Quận 11']);

  const commaAvoid = parseTripSentence('tránh Q1, Q10', NOW);
  assert.deepEqual(commaAvoid.avoid_districts, ['Quận 1', 'Quận 10']);
  assert.equal(commaAvoid.district, null);
  assert.equal(commaAvoid.start_location, null);

  const avoidThenGo = parseTripSentence('tránh Q10, đi Q1', NOW);
  assert.deepEqual(avoidThenGo.avoid_districts, ['Quận 10']);
  assert.equal(avoidThenGo.district, 'Quận 1');
  assert.equal(avoidThenGo.start_location, 'Quận 1, TP. Hồ Chí Minh');

  const mixedAvoid = parseTripSentence('tránh Q1, Q.10 và Q.11, ở Q3', NOW);
  assert.deepEqual(mixedAvoid.avoid_districts, ['Quận 1', 'Quận 10', 'Quận 11']);
  assert.equal(mixedAvoid.district, 'Quận 3');

  const nonDistrictAvoid = parseTripSentence('tránh nắng, đi Q1', NOW);
  assert.deepEqual(nonDistrictAvoid.avoid_districts, []);
  assert.equal(nonDistrictAvoid.district, 'Quận 1');

  const manyAvoid = parseTripSentence('tránh Quận 4, Quận 7, Bình Thạnh, Quận 10', NOW);
  assert.deepEqual(manyAvoid.avoid_districts, ['Quận 4', 'Quận 7', 'Bình Thạnh', 'Quận 10']);
  const filteredAfterSlice = applyParsedToForm(defaultTripForm(), manyAvoid);
  assert.deepEqual(filteredAfterSlice.form.avoid_districts, ['Quận 10']);

  for (const staleSentence of ['tránh Quận 7', 'tránh TP. Thủ Đức']) {
    const staleParsed = parseTripSentence(staleSentence, NOW);
    const staleApplied = applyParsedToForm(defaultTripForm(), staleParsed);
    assert.deepEqual(staleApplied.parse.keys, []);
  }
  const tripFormSrc = readFileSync(new URL('../src/components/TripForm.jsx', import.meta.url), 'utf8');
  assert.ok(tripFormSrc.includes('applied.parse.keys.length === 0'));

  const parsedD10 = parseTripSentence('1 ngày ở Quận 10, 2 triệu', NOW);
  assert.equal(parsedD10.district, 'Quận 10');
  assert.equal(parsedD10.start_location, 'Quận 10, TP. Hồ Chí Minh');

  const parsedD11 = parseTripSentence('1 ngày quanh Đầm Sen Quận 11, 2 triệu', NOW);
  assert.equal(parsedD11.district, 'Quận 11');
  assert.equal(parsedD11.start_location, 'Quận 11, TP. Hồ Chí Minh');

  const applied = applyParsedToForm(defaultTripForm(), {
    avoid_districts: ['Quận 10', 'Quận 7', 'Quận 11']
  });
  assert.deepEqual(applied.form.avoid_districts, ['Quận 10', 'Quận 11']);

  const appliedLive = applyParsedToForm(
    defaultTripForm(),
    { avoid_districts: ['Quận 4', 'Quận 7', 'Quận 10'] },
    null,
    [{ district: 'Quận 10', count: 107 }, { district: 'Quận 4', count: 12 }]
  );
  assert.deepEqual(appliedLive.form.avoid_districts, ['Quận 4', 'Quận 10']);

  const reqDefault = buildAiRequest({
    ...defaultTripForm(),
    avoid_districts: ['Quận 10', 'Quận 7', 'Bình Thạnh', 'Quận 11']
  });
  assert.deepEqual(reqDefault.avoid_districts, ['Quận 10', 'Quận 11']);

  const reqLiveRows = buildAiRequest(
    {
      ...defaultTripForm(),
      avoid_districts: ['Quận 10', 'Quận 4']
    },
    [{ district: 'Quận 10', count: 107 }, { district: 'Quận 4', count: 12 }]
  );
  assert.deepEqual(reqLiveRows.avoid_districts, ['Quận 10', 'Quận 4']);
});
