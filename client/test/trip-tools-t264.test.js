// T-264: itinerary tools that use the real plan: rush hour, budget, packing, reminders, rain.
import assert from 'node:assert/strict';
import test from 'node:test';
import { groupMenuItems, getEnabledIndices, menuShift } from '../src/components/itinerary/overflowMenuLogic.js';
import { startAllDayReminders } from '../src/hooks/useTripReminders.js';
import { loadForecast } from '../src/hooks/useRainForecast.js';
import { applyRushSchedule, listBudgetOptions, unshiftRushSchedule } from '../src/lib/itineraryAdaptive.js';
import { suggestPacking } from '../src/lib/packingSuggestions.js';
import { firstRainyTripDate, forecastRange, stopRainOutlook } from '../src/lib/rainForecast.js';
import {
  dayBudgetStatus, estimateRainRideCost, explainNoSavings, pickRainTarget, previewRushSchedule
} from '../src/lib/tripTools.js';

const stop = (order, start, end, extra = {}) => ({
  day_number: 1, order_index: order, place_id: `p${order}`, place_name: `Stop ${order}`, category: 'food',
  start_time: start, end_time: end, time_slot: `${start} - ${end}`, estimated_cost: 0, visited: false, ...extra
});
const ride = (min, extra = {}) => ({ mode: 'grab_bike', distance_km: 2, duration_min: min, estimated_fare_vnd: 13800, ...extra });

const withRush = (items) => items.map((it) => (it.transit_info && it.start_time >= '17:00' && it.start_time < '19:00' && !it.visited
  ? { ...it, transit_info: { ...it.transit_info, duration_min: it.transit_info.duration_min + 20, is_rush_hour: true } }
  : it));
const times = (items) => items.map((it) => [it.start_time, it.end_time, it.time_slot, it.transit_info?.start_time]);

// ---------- 1. Rush hour ----------
test('rush hour on then off gives back the exact planned times, also past 23:59', () => {
  const day = [
    stop(1, '15:00', '17:10'),
    stop(2, '17:20', '18:50', { transit_info: ride(5, { start_time: '17:10', end_time: '17:15' }) }),
    stop(3, '18:55', '23:30', { transit_info: ride(5, { start_time: '18:50', end_time: '18:55' }) }),
    stop(4, '23:36', '23:58', { transit_info: ride(6, { start_time: '23:30', end_time: '23:36' }) })
  ];
  const shifted = applyRushSchedule(withRush(day), 1);
  assert.equal(shifted[1].start_time, '17:35');
  assert.equal(shifted[3].end_time, '23:59', 'the clock stops at midnight, so the shift alone cannot be reversed');
  assert.deepEqual(times(unshiftRushSchedule(shifted, 1)), times(day));
  assert.equal('rush_planned' in unshiftRushSchedule(shifted, 1)[1], false);
});

test('a day shifted by an older build is still restored from its stored delay', () => {
  const old = [stop(1, '17:35', '18:05', { rush_shift_min: 15 })];
  assert.equal(unshiftRushSchedule(old, 1)[0].start_time, '17:20');
});

test('rush hour never moves a checked-in stop, and the preview says what will move', () => {
  const day = [
    stop(1, '15:00', '17:10', { visited: true }),
    stop(2, '17:15', '17:40', { visited: true, transit_info: ride(5) }),
    stop(3, '17:45', '18:30', { transit_info: ride(5) }),
    stop(4, '21:00', '22:00', { transit_info: ride(5) })
  ];
  assert.deepEqual(previewRushSchedule(day, 1), [{ orderIndex: 3, name: 'Stop 3', from: '17:45', to: '18:05' }]);
  const applied = applyRushSchedule(withRush(day), 1);
  assert.equal(applied[0], day[0]);
  assert.equal(applied[1], day[1]);
  assert.equal(applied[2].start_time, '18:05');
  assert.deepEqual(previewRushSchedule([stop(1, '17:30', '18:30', { transit_info: ride(5) })], 1), []);
});

// ---------- 2. Budget ----------
test('budget status compares the day with an equal share of the trip budget', () => {
  assert.deepEqual(
    dayBudgetStatus({ tripBudget: 1_500_000, dayCount: 2, dayEstimated: 900_000, tripEstimated: 1_200_000 }),
    { budget: 1_500_000, days: 2, share: 750_000, dayLeft: -150_000, tripLeft: 300_000 }
  );
  assert.equal(dayBudgetStatus({ tripBudget: 0, dayEstimated: 100 }), null);
  assert.equal(dayBudgetStatus({ tripBudget: null, dayEstimated: 100 }), null);
});

test('every stop with a real saving is offered, biggest first, and an empty list has a reason', () => {
  const day = [stop(1, '09:00', '10:00', { estimated_cost: 100_000 }), stop(2, '12:00', '13:00', { estimated_cost: 400_000 })];
  const targets = [
    { order_index: 1, alternatives: [{ place_id: 'a', estimated_cost: 60_000 }] },
    { order_index: 2, alternatives: [{ place_id: 'b', estimated_cost: 100_000 }, { place_id: 'c', estimated_cost: 400_000 }] }
  ];
  const plans = listBudgetOptions(targets, day, { memberCount: 2 });
  assert.deepEqual(plans.map((p) => [p.stop.order_index, p.choices.length, p.choices[0].netSavings]), [[2, 1, 600_000], [1, 1, 80_000]]);

  assert.equal(explainNoSavings(day.map((it) => ({ ...it, visited: true }))), 'visited');
  assert.equal(explainNoSavings([stop(1, '09:00', '10:00')]), 'free');
  assert.equal(explainNoSavings(day, targets), 'rides');
  assert.equal(explainNoSavings(day, []), 'none');
});

// ---------- 3. Packing ----------
test('packing follows the plan and gives a reason for every item', () => {
  const items = [
    stop(1, '08:30', '10:00', { place_name: 'Chùa Ngọc Hoàng', category: 'culture', is_indoor: true }),
    stop(2, '14:00', '15:00', { place_name: 'Công viên Tao Đàn', category: 'park', is_indoor: false }),
    stop(3, '19:30', '21:00', { place_name: 'Bến Bạch Đằng', category: 'park', is_indoor: false })
  ];
  const list = suggestPacking({ trip: { days: 2, transport_mode: 'self_drive', special_notes: 'Đi cùng em bé 3 tuổi' }, items });
  const reasons = Object.fromEntries(list.map((entry) => [entry.id, entry.reason]));
  assert.deepEqual(reasons['temple-wear'], { key: 'visit', params: { name: 'Chùa Ngọc Hoàng' } });
  assert.deepEqual(reasons['1'], { key: 'outdoorDay', params: { name: 'Công viên Tao Đàn' } });
  assert.deepEqual(reasons.repellent, { key: 'eveningOutdoor', params: { name: 'Bến Bạch Đằng' } });
  assert.deepEqual(reasons['5'], { key: 'longDay', params: { from: '08:30', to: '21:00' } });
  assert.equal(reasons['2'].key, 'ownVehicle');
  assert.equal(reasons['vehicle-papers'].key, 'ownVehicle');
  assert.equal(reasons.clothes.params.days, 2);
  assert.equal(reasons.kids.key, 'childNote');
  assert.ok(list.every((entry) => entry.reason));

  const plain = suggestPacking({ trip: { days: 1 }, items: [stop(1, '10:00', '11:00', { is_indoor: true })] }).map((e) => e.id);
  assert.deepEqual(plain, ['3', '5', '6'], 'no temple, vehicle, children, rain or outdoor items without a cause');
  assert.equal(suggestPacking({ trip: {}, items: [], rainDate: '2026-12-30' })[0].reason.key, 'rain');
});

test('items ticked by an older build stay listed even without a reason', () => {
  const list = suggestPacking({ trip: { days: 1 }, items: [], packed: ['1', '4', 'unknown'] });
  assert.deepEqual(list, [{ id: '1', reason: { key: 'kept', params: {} } }, { id: '4', reason: { key: 'kept', params: {} } }]);
});

test('worship places are told apart from similar names', () => {
  const wears = (place_name, category = 'culture') =>
    suggestPacking({ trip: {}, items: [stop(1, '09:00', '10:00', { place_name, category })] }).some((e) => e.id === 'temple-wear');
  for (const name of ['Chùa Vĩnh Nghiêm', 'Nhà thờ Tân Định', 'Đền thờ Đức Thánh Trần', 'Jade Emperor Pagoda']) assert.ok(wears(name), name);
  for (const name of ['Dinh Độc Lập', 'Chợ Tân Định', 'Bảo tàng Mỹ thuật']) assert.equal(wears(name), false, name);
  assert.equal(wears('Bún chả Chùa Láng', 'food'), false);
});

// ---------- 4. Reminders ----------
function clockHarness(t, startIso) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.parse(startIso) });
  const notices = [];
  return { notices, onNotify: (n) => notices.push(n), tick: (minutes) => t.mock.timers.tick(minutes * 60_000) };
}
const twoDays = [
  stop(1, '09:00', '10:00', { place_id: 'a' }),
  stop(1, '09:00', '10:00', { day_number: 2, place_id: 'a' })
];

test('every day is reminded on its own date, once, even when tabs re-arm the timers', (t) => {
  const { notices, onNotify, tick } = clockHarness(t, '2026-11-29T08:00:00+07:00');
  const options = { items: twoDays, tripId: 't1', travelDate: '2026-11-29', enabled: true, onNotify, lang: 'vi', leadMinutes: 30 };
  const sent = new Set();
  let stopAll = startAllDayReminders(options, sent);
  tick(29);
  assert.equal(notices.length, 0);
  tick(1);
  assert.equal(notices.length, 1, 'lead of 30 minutes: 08:30');
  stopAll();
  stopAll = startAllDayReminders(options, sent);
  tick(20);
  assert.equal(notices.length, 1, 're-arming does not repeat it');
  tick(24 * 60 - 20);
  assert.equal(notices.length, 2, 'day 2 is reminded without opening day 2');
  assert.notEqual(notices[0].id, notices[1].id);
  assert.match(notices[0].id, /t1/);
  stopAll();
});

test('no travel date, or reminders switched off: nothing is ever sent', (t) => {
  const { notices, onNotify, tick } = clockHarness(t, '2026-11-29T08:00:00+07:00');
  startAllDayReminders({ items: twoDays, travelDate: null, enabled: true, onNotify, lang: 'vi' }, new Set());
  startAllDayReminders({ items: twoDays, travelDate: '2026-11-29', enabled: false, onNotify, lang: 'vi' }, new Set());
  tick(3 * 24 * 60);
  assert.deepEqual(notices, []);
});

// ---------- 5. Rain ----------
const DATE = '2026-12-30';
const block = (from, to, rain_mm, hours = 6, date = DATE) => ({
  start: `${date}T${from}:00+07:00`, end: `${date}T${to}:00+07:00`, hours, rain_mm, raining: rain_mm > 0, temperature_c: 30
});
const forecast = (periods, extra = {}) => ({ source: 'MET Norway', days: [{ date: DATE, available: true, periods, ...extra }] });
const park = stop(2, '14:00', '15:30', { is_indoor: false });

test('rain is reported for the whole source block, once, only above the threshold', () => {
  const shared = block('13:00', '19:00', 9.4);
  const wet = forecast({ morning: [], noon: [shared], afternoon: [shared], evening: [shared] });
  assert.deepEqual(stopRainOutlook(wet, DATE, park), { rain: true, from: '13:00', to: '19:00' });
  assert.deepEqual(stopRainOutlook(wet, DATE, stop(1, '09:00', '10:00')), null, 'no block covers the morning');

  // The API flag `raining` is true from 0.1 mm; that is not worth an alert.
  assert.deepEqual(stopRainOutlook(forecast({ noon: [block('13:00', '19:00', 0.3)] }), DATE, park), { rain: false });
  assert.deepEqual(stopRainOutlook(forecast({ noon: [block('13:00', '19:00', 2.4)] }), DATE, park), { rain: false });
  assert.equal(stopRainOutlook(forecast({ noon: [block('13:00', '19:00', 2.5)] }), DATE, park).rain, true);

  const hourly = forecast({ afternoon: [block('14:00', '15:00', 0.4, 1), block('15:00', '16:00', 1.2, 1), block('16:00', '17:00', 5, 1)] });
  assert.deepEqual(stopRainOutlook(hourly, DATE, park), { rain: true, from: '15:00', to: '16:00' });
});

test('no forecast data stays silent', () => {
  assert.equal(stopRainOutlook(null, DATE, park), null);
  assert.equal(stopRainOutlook(forecast({}, { available: false }), DATE, park), null);
  assert.equal(stopRainOutlook(forecast({ noon: [block('13:00', '19:00', 9)] }), '2026-12-31', park), null);
  assert.equal(stopRainOutlook(forecast({ noon: [block('13:00', '19:00', 9)] }), DATE, { place_name: 'no time' }), null);
  assert.equal(firstRainyTripDate(null, DATE, 2), null);
  assert.equal(firstRainyTripDate(forecast({ noon: [block('13:00', '19:00', 9)] }), DATE, 2), DATE);
});

test('only dates the source can know are requested', () => {
  const now = Date.parse('2026-12-29T18:00:00+07:00');
  assert.deepEqual(forecastRange('2026-12-30', 2, now), { startDate: '2026-12-30', endDate: '2026-12-31' });
  assert.deepEqual(forecastRange('2026-12-28', 3, now), { startDate: '2026-12-29', endDate: '2026-12-30' });
  assert.deepEqual(forecastRange('2027-01-05', 7, now), { startDate: '2027-01-05', endDate: '2027-01-07' });
  assert.equal(forecastRange('2027-02-01', 2, now), null);
  assert.equal(forecastRange('2026-12-01', 2, now), null);
  assert.equal(forecastRange('', 2, now), null);
  assert.equal(forecastRange(null, 2, now), null);
});

test('the forecast is shared within the hour and a failure can be tried again', async () => {
  let calls = 0;
  const range = { startDate: '2026-12-30', endDate: '2026-12-30' };
  const failing = async () => { calls += 1; throw new Error('503'); };
  const working = async () => { calls += 1; return { days: [] }; };
  await assert.rejects(loadForecast(range, { fetchWeather: failing, nowMs: 0 }));
  await loadForecast(range, { fetchWeather: working, nowMs: 1 });
  await loadForecast(range, { fetchWeather: working, nowMs: 59 * 60_000 });
  assert.equal(calls, 2);
  await loadForecast(range, { fetchWeather: working, nowMs: 61 * 60_000 });
  assert.equal(calls, 3);
});

test('rain opens on the tapped stop, else a rainy one, else the next outdoor stop', () => {
  const day = [park, stop(3, '16:00', '17:00', { is_indoor: true }), stop(4, '18:00', '19:00', { is_indoor: false })];
  assert.equal(pickRainTarget(day, { orderIndex: 4 }).order_index, 4);
  assert.equal(pickRainTarget(day, { isRainy: (it) => it.order_index === 4 }).order_index, 4);
  assert.equal(pickRainTarget(day).order_index, 2);
  assert.equal(pickRainTarget(day.map((it) => ({ ...it, visited: true }))), null);
});

test('ride cost in the rain covers the legs still ahead and leaves own vehicles at zero', () => {
  const day = [
    stop(1, '09:00', '10:00', { visited: true, transit_info: ride(10) }),
    stop(2, '11:00', '12:00', { transit_info: ride(10) })
  ];
  const { before, after } = estimateRainRideCost({ dayItems: day, memberCount: 2, mode: 'grab_bike' });
  assert.equal(before, 27_600);
  assert.ok(after > before);
  const own = day.map((it) => ({ ...it, transit_info: { ...it.transit_info, mode: 'self_drive', estimated_fare_vnd: 0 } }));
  assert.deepEqual(estimateRainRideCost({ dayItems: own, memberCount: 2, mode: 'self_drive' }), { before: 0, after: 0 });
});

// ---------- 6. Menu ----------
test('menu headings make named groups and are skipped by the keyboard', () => {
  const items = [{ type: 'heading', id: 'road' }, { id: 'rain' }, { type: 'heading', id: 'prep' }, { id: 'pack' }];
  assert.deepEqual(groupMenuItems(items).map((g) => [g.heading.id, g.entries.map((e) => e.index)]), [['road', [1]], ['prep', [3]]]);
  assert.deepEqual(getEnabledIndices(items), [1, 3]);
  assert.deepEqual(groupMenuItems([{ id: 'only' }]).map((g) => g.heading), [null]);
});

test('a menu that would be cut is moved back inside', () => {
  const card = { left: 12, right: 378 };
  assert.equal(menuShift({ left: -78, right: 210 }, card), 98);
  assert.equal(menuShift({ left: 100, right: 300 }, card), 0);
  assert.equal(menuShift({ left: 200, right: 400 }, card), -30);
});
