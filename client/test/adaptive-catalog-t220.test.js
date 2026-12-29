// T-220 (T-215 #6, #7, #8, #12): adaptive suggestions come from the real catalog, savings are
// real, rush hour moves the schedule, and a leg chip prices the same km it shows.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  applyRushSchedule,
  formatAltDistance,
  legArrivesInRush,
  listBudgetOptions,
  routeLegTransit,
  toAlternativeRequestItem,
  toCatalogReplacement,
  unshiftRushSchedule
} from '../src/lib/itineraryAdaptive.js';
import { BRAND_FARE_RULES, calculateRuleFare } from '../src/lib/transitPricing.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const leg = (km, extra = {}) => ({ mode: 'grab_bike', distance_km: km, duration_min: 10, estimated_fare_vnd: 15000, ...extra });

test('no hard-coded replacement places or fixed -20% label remain (T-215 #6, #7, #8)', () => {
  const panel = read('src/components/itinerary/ItineraryPanel.jsx');
  for (const fake of ['p-com-tam-ba-ghien', 'p-com-nieu-sg', 'p-quan-bui', 'p-bep-me-in', 'p-bao-tang-my-thuat', 'NEARBY_RUSH', 'NEARBY_RAIN', 'BUDGET_REPLACEMENT']) {
    assert.equal(panel.includes(fake), false, `ItineraryPanel still contains ${fake}`);
  }
  assert.match(panel, /api\s*\.getAdaptiveAlternatives\(/);
  const adaptive = read('src/lib/itineraryAdaptive.js');
  assert.equal(adaptive.includes('p-com-tam-ba-ghien'), false);
  const api = read('src/lib/api.js');
  const optimize = api.slice(api.indexOf('optimizeBudget: async'), api.indexOf('getMessages: async'));
  assert.equal(optimize.includes('p-com-tam-ba-ghien'), false);
  assert.equal(optimize.includes('55000'), false);
  for (const file of ['src/i18n/translations.js', 'src/i18n/locales/ja.js', 'src/i18n/locales/ko.js', 'src/i18n/locales/zh.js']) {
    const line = read(file).split('\n').find((l) => l.includes('itinerary.toolbar.optimizeBudget'));
    assert.doesNotMatch(line, /20\s*%/, `${file}: optimizeBudget label promises a fixed -20%`);
  }
});

test('listBudgetOptions keeps only swaps that lower ticket + rides and reports that real saving', () => {
  const day = [
    { day_number: 1, order_index: 0, place_id: 'a', latitude: 10.7769, longitude: 106.7009, estimated_cost: 0, start_time: '09:00', end_time: '10:00' },
    { day_number: 1, order_index: 1, place_id: 'dinner', latitude: 10.7775, longitude: 106.7015, estimated_cost: 300000, start_time: '18:00', end_time: '19:00', transit_info: leg(0.5) },
    { day_number: 1, order_index: 2, place_id: 'bar', latitude: 10.7780, longitude: 106.7020, estimated_cost: 200000, start_time: '19:40', end_time: '21:00', transit_info: leg(0.5) }
  ];
  const targets = [
    {
      order_index: 1,
      alternatives: [
        // 5 km away: cheaper ticket but the rides cost more than the saving
        { place_id: 'far', estimated_cost: 290000, latitude: 10.8200, longitude: 106.7009 },
        { place_id: 'near', estimated_cost: 120000, latitude: 10.7776, longitude: 106.7016 }
      ]
    }
  ];
  const [plan] = listBudgetOptions(targets, day, { memberCount: 2, defaultTransportMode: 'grab_bike' });
  assert.equal(plan.stop.place_id, 'dinner');
  assert.deepEqual(plan.choices.map((c) => c.alt.place_id), ['near']);
  assert.ok(plan.choices[0].netSavings > 0);
  // The new place is a short walk from both neighbours, so the two 15k GrabBike legs (x2 bikes)
  // become free: saving = ticket gap x members + the rides no longer needed.
  assert.equal(plan.choices[0].netSavings, (300000 - 120000) * 2 + 2 * 15000 * 2);
  assert.deepEqual(listBudgetOptions([{ order_index: 1, alternatives: [targets[0].alternatives[0]] }], day, { memberCount: 2 }), []);
});

test('rush hour moves the rush stop and later stops, and turning it off restores them (T-215 #7)', () => {
  const items = [
    { day_number: 1, order_index: 0, start_time: '15:00', end_time: '16:30', time_slot: '15:00 - 16:30' },
    { day_number: 1, order_index: 1, start_time: '17:30', end_time: '18:30', time_slot: '17:30 - 18:30',
      transit_info: leg(3, { duration_min: 27, is_rush_hour: true, start_time: '16:30', end_time: '17:30' }) },
    { day_number: 1, order_index: 2, start_time: '18:40', end_time: '19:40', time_slot: '18:40 - 19:40',
      transit_info: leg(1, { duration_min: 7, is_rush_hour: false }) },
    { day_number: 2, order_index: 0, start_time: '18:00', end_time: '19:00' }
  ];
  // Previous stop ends 16:30; +27 min ride -> 16:57 fits before 17:30: nothing moves.
  assert.equal(applyRushSchedule(items, 1), items);

  const tight = items.map((it) => (it.order_index === 1 && it.day_number === 1
    ? { ...it, transit_info: { ...it.transit_info, duration_min: 70 } } : it));
  const shifted = applyRushSchedule(tight, 1);
  // 16:30 + 70 = 17:40 -> stop 1 moves 10 min; stop 2 needs 18:40 + 7 = 18:47 -> moves 7 min.
  assert.equal(shifted[1].start_time, '17:40');
  assert.equal(shifted[1].end_time, '18:40');
  assert.equal(shifted[1].time_slot, '17:40 - 18:40');
  assert.equal(shifted[1].rush_shift_min, 10);
  assert.equal(shifted[2].start_time, '18:47');
  assert.equal(shifted[2].rush_shift_min, 7);
  assert.equal(shifted[3], tight[3], 'another day is untouched');

  const restored = unshiftRushSchedule(shifted, 1);
  assert.equal(restored[1].start_time, '17:30');
  assert.equal(restored[2].time_slot, '18:40 - 19:40');
  assert.equal('rush_shift_min' in restored[1], false);

  assert.equal(legArrivesInRush({ start_time: '10:00' }), false);
  assert.equal(legArrivesInRush({ start_time: '17:10' }), true);
  assert.equal(legArrivesInRush({}), true);
});

test('leg chip prices the same km it shows (T-215 #12)', () => {
  const stored = leg(1.8, { estimated_fare_vnd: 13800, is_min_fare: true });
  const shown = routeLegTransit(stored, { distance_km: 2.2, duration_min: 9.4 }, 'grab_bike');
  assert.equal(shown.distance_km, 2.2);
  assert.equal(shown.is_min_fare, false, 'no "base fare <= 2 km" badge on a 2.2 km leg');
  assert.equal(shown.estimated_fare_vnd, calculateRuleFare(BRAND_FARE_RULES[0].bike, 2.2));
  assert.ok(shown.estimated_fare_vnd > 13800);
  assert.equal(shown.duration_min, 9);
  const short = routeLegTransit(leg(2.4, { estimated_fare_vnd: 15720 }), { distance_km: 1.9, duration_min: 6 }, 'grab_bike');
  assert.equal(short.is_min_fare, true);
  assert.equal(short.estimated_fare_vnd, 13800);
  const rush = routeLegTransit({ ...stored, is_rush_hour: true }, { distance_km: 2.2, duration_min: 9 }, 'grab_bike');
  assert.equal(rush.duration_min, 29);
  const free = routeLegTransit({ mode: 'self_drive', distance_km: 2.03, estimated_fare_vnd: 0 }, { distance_km: 2.75, duration_min: 8 }, 'self_drive');
  assert.equal(free.distance_km, 2.75);
  assert.equal(free.estimated_fare_vnd, 0);
  assert.equal(routeLegTransit(stored, undefined, 'grab_bike'), stored);
});

test('catalog replacement carries only place fields; the stop keeps its time and meal label', () => {
  const alt = { place_id: 'x', place_name: 'X', estimated_cost: 1, latitude: 1, longitude: 2, distance_km: 0.4, savings_vnd: 9, match: 'type', is_lunch: true, meal: 'lunch' };
  const out = toCatalogReplacement(alt);
  for (const key of ['distance_km', 'savings_vnd', 'match', 'is_lunch', 'meal', 'start_time']) assert.equal(key in out, false);
  assert.equal(out.place_id, 'x');
  const req = toAlternativeRequestItem({ day_number: 1, order_index: 0, place_id: 'p', activity_kind: 'food', meal: null, estimated_cost: 1234.6, photo_url: 'data:image/png;base64,AAA', note: 'n' });
  assert.deepEqual(req, { day_number: 1, order_index: 0, place_id: 'p', activity_kind: 'food', estimated_cost: 1235 });
  assert.equal(formatAltDistance(0.4561), '460 m');
  assert.equal(formatAltDistance(2.34), '2.3 km');
  assert.equal(formatAltDistance(null), null);
});
