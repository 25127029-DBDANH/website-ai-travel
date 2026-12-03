import assert from 'node:assert/strict';
import test from 'node:test';
import { computeNextReminder, startTripReminders } from '../src/hooks/useTripReminders.js';

const at = (time, day = 29) => Date.parse(`2026-11-${day}T${time}:00+07:00`);
const stop = (place_id, start_time, extra) => ({ place_id, place_name: place_id, start_time, ...extra });

test('next reminder skips visited, expired and untimed stops and uses the HCMC clock', () => {
  const park = stop('Park', '09:00');
  const items = [
    stop('Breakfast', '08:00'), stop('Market', '08:30', { visited: true }),
    stop('Museum'), stop('Zoo', '09:60'), stop('Invalid hour', '25:00'), park
  ];
  assert.deepEqual(computeNextReminder(items, at('08:15')), {
    item: park, startAt: at('09:00'), remindAt: at('08:45')
  });
  assert.equal(computeNextReminder(items, at('09:01')), null);
  assert.equal(computeNextReminder([stop('Museum')], at('09:00')), null);
  assert.equal(computeNextReminder([], at('09:00')), null);
});

test('reminders can fall on the preceding date and survive an overnight route', () => {
  const night = stop('Night market', '00:10');
  const expected = { item: night, startAt: at('00:10', 30), remindAt: at('23:55') };
  assert.deepEqual(computeNextReminder([night], at('23:45')), expected);
  const midnightReminder = stop('Night bus', '00:15');
  assert.deepEqual(computeNextReminder([midnightReminder], at('23:55')), {
    item: midnightReminder, startAt: at('00:15', 30), remindAt: at('00:00', 30)
  });
  assert.equal(computeNextReminder([night], at('00:11')), null);
  const route = [stop('Dinner', '23:40', { visited: true }), night];
  assert.deepEqual(computeNextReminder(route, at('23:45')), expected);
  assert.deepEqual(computeNextReminder(route, at('00:01', 30)), expected);
});

test('only the nearest wake-up is armed and cleanup cancels it', t => {
  const first = stop('Park', '10:00');
  const second = stop('Museum', '10:20', { is_indoor: true });
  const notices = [];
  let currentTime = at('09:20');
  const pending = new Map();
  let id = 0;
  t.mock.method(globalThis, 'setTimeout', (callback, delay) => {
    assert.ok(delay > 0);
    assert.equal(pending.size, 0, 'only one timer may be active');
    pending.set(++id, { callback, due: currentTime + delay });
    return id;
  });
  t.mock.method(globalThis, 'clearTimeout', timer => pending.delete(timer));
  function wake(time) {
    const [timer, { callback, due }] = [...pending.entries()][0];
    currentTime = at(time);
    assert.ok(currentTime >= due);
    pending.delete(timer);
    callback();
  }
  const sent = new Set();
  const options = {
    dayItems: [first, second], now: () => currentTime, enabled: true, travelDate: '2026-11-29', rainMode: true,
    lang: 'en', onNotify: n => notices.push(n)
  };
  const disabled = startTripReminders({ ...options, enabled: false }, sent);
  assert.equal(disabled, undefined);
  assert.deepEqual(notices, []);
  assert.equal(pending.size, 0);

  let cleanup = startTripReminders(options, sent);
  assert.deepEqual(notices.map(n => n.type), ['rain_suggest']);
  assert.equal([...pending.values()][0].due, at('09:45'));
  wake('09:45');
  assert.equal(notices[1].type, 'trip_reminder');
  assert.match(notices[1].body, /Park.*10:00/);
  cleanup();
  assert.equal(pending.size, 0);

  cleanup = startTripReminders({ ...options, dayItems: [{ ...first }, second], lang: 'vi' }, sent);
  assert.equal(notices.length, 2);
  wake('10:00');
  assert.equal([...pending.values()][0].due, at('10:05'));
  wake('10:07');
  assert.match(notices[2].body, /Museum.*10:20/);
  assert.equal(notices[2].createdAt, new Date(at('10:07')).toISOString());
  cleanup();
  assert.equal(pending.size, 0);

  const updated = [{ ...first, visited: true }, second];
  startTripReminders({ ...options, dayItems: updated }, sent)();
  assert.deepEqual(notices.map(n => n.type), ['rain_suggest', 'trip_reminder', 'trip_reminder']);
  assert.equal(new Set(notices.map(n => n.id)).size, 3);
  assert.ok(notices.every(n => n.local));
});

test('reordering a stop with a stable identity does not resend its notices', () => {
  const sent = new Set();
  const notices = [];
  for (const order_index of [1, 2]) {
    startTripReminders({
      dayItems: [stop('Park', '10:00', { order_index })], now: at('09:49'),
      enabled: true, travelDate: '2026-11-29', rainMode: true, lang: 'en', onNotify: n => notices.push(n.type)
    }, sent)();
  }
  assert.deepEqual(notices, ['rain_suggest', 'trip_reminder']);
});

test('a late timer skips a stop whose start has passed', t => {
  let currentTime = at('09:00');
  let callback;
  t.mock.method(globalThis, 'setTimeout', fn => { callback = fn; return 1; });
  t.mock.method(globalThis, 'clearTimeout', () => {});
  const notices = [];
  const cleanup = startTripReminders({
    dayItems: [stop('Market', '09:20'), stop('Garden', '09:30')], enabled: true, travelDate: '2026-11-29',
    now: () => currentTime, lang: 'vi', onNotify: n => notices.push(n)
  }, new Set());
  currentTime = at('09:24');
  callback();
  assert.equal(notices.length, 1);
  assert.match(notices[0].body, /Garden/);
  cleanup();
});

test('rain follows the clock to the next outdoor stop without a rerender', t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: at('09:59') });
  const notices = [];
  const options = {
    dayItems: [stop('Museum', '10:00', { is_indoor: true }), stop('Park', '10:10')],
    enabled: true, travelDate: '2026-11-29', rainMode: true, lang: 'en', onNotify: n => notices.push(n)
  };
  const sent = new Set();
  const cleanup = startTripReminders(options, sent);
  assert.deepEqual(notices.map(n => n.type), ['trip_reminder']);
  t.mock.timers.tick(60_000);
  const rain = notices.filter(n => n.type === 'rain_suggest');
  assert.equal(rain.length, 1);
  assert.match(rain[0].body, /Park/);
  cleanup();
  startTripReminders(options, sent)();
  assert.equal(notices.length, 3);
});

test('rain follows the next unvisited outdoor stop even without a time', () => {
  const notices = [];
  const sent = new Set();
  const park = stop('Công viên', undefined, { is_indoor: false });
  function run(dayItems, rainMode) {
    startTripReminders({
      dayItems, rainMode, enabled: true, travelDate: '2026-11-29', now: at('08:00'), lang: 'vi', onNotify: n => notices.push(n)
    }, sent)();
  }
  run([park], false);
  run([stop('Bảo tàng', undefined, { is_indoor: true }), park], true);
  assert.deepEqual(notices, []);
  run([park], true);
  run([park], true);
  run([{ ...park, visited: true }, stop('Vườn hoa')], true);
  assert.deepEqual(notices.map(n => n.type), ['rain_suggest', 'rain_suggest']);
  assert.match(notices[0].body, /Công viên/);
  assert.match(notices[1].body, /Vườn hoa/);
});

test('reminder leadMinutes (5, 15, 30) shifts remindAt and timeFormat formats notification time', () => {
  const lunch = stop('Pho', '14:30');
  assert.equal(computeNextReminder([lunch], at('13:00'), at('13:00'), null, 5).remindAt, at('14:25'));
  assert.equal(computeNextReminder([lunch], at('13:00'), at('13:00'), null, 15).remindAt, at('14:15'));
  assert.equal(computeNextReminder([lunch], at('13:00'), at('13:00'), null, 30).remindAt, at('14:00'));

  const notices = [];
  const cleanup = startTripReminders(
    {
      dayItems: [lunch],
      travelDate: '2026-11-29',
      now: at('14:05'),
      enabled: true,
      rainMode: false,
      lang: 'en',
      leadMinutes: 30,
      timeFormat: '12h',
      onNotify: (n) => notices.push(n)
    },
    new Set()
  );
  cleanup?.();
  assert.equal(notices.length, 1);
  assert.match(notices[0].body, /2:30 PM/);
});
