// T-079: regression tests for the PR #73 review (T-077). These call the real functions
// with a fake clock / fake API instead of grepping source, so behaviour bugs show up.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { startTripReminders, tripDayDate } from '../src/hooks/useTripReminders.js';
import { translations } from '../src/i18n/translations.js';
import {
  LOCAL_STORAGE_KEY,
  clearLocalNotifications,
  createServerInbox,
  formatRelativeTime,
  localStorageKey,
  normalizeNotificationList,
  normalizeServerNotification,
  pushLocalNotification,
  readLocalNotifications,
  writeLocalNotifications
} from '../src/lib/notifications.js';

const readSrc = (rel) => readFileSync(new URL(`../src/${rel}`, import.meta.url), 'utf8');
const hcmc = (date, time) => Date.parse(`${date}T${time}:00+07:00`);
const MIN = 60_000;

// ---------------------------------------------------------------- 1. reminders follow the trip date
const day2Items = [
  { trip_id: 't1', day_number: 2, id: 'a', place_name: 'Bảo tàng Chứng tích', start_time: '09:00', is_indoor: true },
  { trip_id: 't1', day_number: 2, id: 'b', place_name: 'Chợ Bến Thành', start_time: '11:00', is_indoor: false }
];

test('tripDayDate = travel_date + (day − 1), and null without a valid date', () => {
  assert.equal(tripDayDate('2026-12-07', 1), '2026-12-07');
  assert.equal(tripDayDate('2026-12-07', 2), '2026-12-08');
  assert.equal(tripDayDate('2026-12-31', 2), '2027-01-01');
  for (const bad of [undefined, null, '', 'next week', '2026-02-30', '2026-13-01', 20261207]) {
    assert.equal(tripDayDate(bad, 1), null, `travel_date ${bad}`);
  }
  assert.equal(tripDayDate('2026-12-07', 0), null);
  assert.equal(tripDayDate('2026-12-07', 1.5), null);
});

test('repro [1]/[1b]: Day 2 of a trip dated next week pushes nothing today, even in rain mode', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: hcmc('2026-11-30', '08:50') });
  const notices = [];
  for (const rainMode of [false, true]) {
    const items = rainMode ? day2Items.map((item) => ({ ...item, is_indoor: false })) : day2Items;
    const cleanup = startTripReminders(
      { dayItems: items, travelDate: '2026-12-07', dayNumber: 2, enabled: true, rainMode, onNotify: (n) => notices.push(n), lang: 'vi' },
      new Set()
    );
    t.mock.timers.tick(12 * 60 * MIN); // the rest of today
    cleanup?.();
  }
  assert.deepEqual(notices, []);
});

test('a trip without travel_date never gets a timed or rain reminder', () => {
  const notices = [];
  for (const travelDate of [undefined, null, '']) {
    const stop = startTripReminders(
      { dayItems: day2Items, travelDate, dayNumber: 2, now: hcmc('2026-11-30', '08:50'), enabled: true, rainMode: true, onNotify: (n) => notices.push(n), lang: 'vi' },
      new Set()
    );
    assert.equal(stop, undefined);
  }
  assert.deepEqual(notices, []);
});

test('trip today, Day 1: the reminder fires exactly 15 minutes before the stop', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: hcmc('2026-11-30', '08:30') });
  const notices = [];
  const cleanup = startTripReminders(
    {
      dayItems: [{ trip_id: 't1', day_number: 1, id: 'a', place_name: 'Dinh Độc Lập', start_time: '09:00' }],
      travelDate: '2026-11-30', dayNumber: 1, enabled: true, rainMode: false, onNotify: (n) => notices.push(n), lang: 'vi'
    },
    new Set()
  );
  t.mock.timers.tick(15 * MIN - 1);
  assert.equal(notices.length, 0, 'not before 08:45');
  t.mock.timers.tick(1);
  assert.equal(notices.length, 1);
  assert.equal(notices[0].type, 'trip_reminder');
  assert.equal(notices[0].createdAt, new Date(hcmc('2026-11-30', '08:45')).toISOString());
  assert.match(notices[0].body, /Dinh Độc Lập.*09:00/);
  cleanup();
});

test('Day 2 of a trip that started yesterday is today; Day 1 is not', () => {
  const notices = [];
  const run = (dayNumber) => startTripReminders(
    { dayItems: day2Items, travelDate: '2026-11-29', dayNumber, now: hcmc('2026-11-30', '08:50'), enabled: true, rainMode: false, onNotify: (n) => notices.push(n), lang: 'en' },
    new Set()
  )?.();
  run(1);
  assert.deepEqual(notices, []);
  run(2);
  assert.deepEqual(notices.map((n) => n.type), ['trip_reminder']);
});

test('a trip tomorrow waits in bounded steps and reminds on the day itself', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: hcmc('2026-11-30', '20:00') });
  const notices = [];
  const cleanup = startTripReminders(
    {
      dayItems: [{ trip_id: 't2', day_number: 1, id: 'm', place_name: 'Chợ Bến Thành', start_time: '08:00', is_indoor: false }],
      travelDate: '2026-12-01', dayNumber: 1, enabled: true, rainMode: true, onNotify: (n) => notices.push(n), lang: 'vi'
    },
    new Set()
  );
  t.mock.timers.tick(4 * 60 * MIN - 1); // 23:59:59 on 30/11
  assert.deepEqual(notices, []);
  t.mock.timers.tick(1); // midnight: the trip day starts, rain advice for the outdoor stop
  assert.deepEqual(notices.map((n) => n.type), ['rain_suggest']);
  t.mock.timers.tick(7 * 60 * MIN + 45 * MIN); // 07:45
  assert.deepEqual(notices.map((n) => n.type), ['rain_suggest', 'trip_reminder']);
  cleanup();
});

test('the trip page arms reminders with travel_date and every day, on all tabs (T-264)', () => {
  const page = readSrc('pages/TripPage.jsx');
  assert.match(page, /<TripReminders tripId=\{trip\.id \|\| id\} items=\{effectiveItems\} travelDate=\{trip\.travel_date\} \/>/);
  // Outside the tab switch: it must not unmount when the traveller changes tab.
  assert.ok(page.indexOf('<TripReminders') < page.indexOf("viewMode === 'itinerary'", page.indexOf('<SiteHeader')));
  const reminders = readSrc('components/companion/TripReminders.jsx');
  assert.match(reminders, /useTripReminders\(\{[^}]*travelDate, enabled: Boolean\(travelDate\)/);
});

test('api.createTrip keeps travel_date so the live reminders have a date to anchor to', async () => {
  const data = new Map();
  globalThis.localStorage = {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: (key) => data.delete(key),
    clear: () => data.clear()
  };
  const { api, setUseBackend } = await import('../src/lib/api.js');
  setUseBackend(false);
  try {
    const trip = await api.createTrip({ days: 2, travel_date: '2026-12-07' });
    assert.equal(trip.travel_date, '2026-12-07');
    assert.equal((await api.createTrip({ days: 1 })).travel_date, null);
  } finally {
    setUseBackend(null);
  }
});

// ---------------------------------------------------------------- 2. local items belong to one owner
function memoryStorage() {
  const data = new Map();
  return {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: (key) => data.delete(key),
    data
  };
}

test('repro [2]: local notifications are scoped per owner and cleared for the previous owner', () => {
  const storage = memoryStorage();
  const arrival = { id: 'local-arrival-p1', type: 'arrival', title: 'Bạn đã đến Nhà riêng của A', createdAt: '2026-11-30T01:50:00.000Z' };
  writeLocalNotifications(storage, pushLocalNotification([], arrival), 'user-a');
  assert.equal(storage.data.has(LOCAL_STORAGE_KEY), false, 'the shared key is never written');
  assert.deepEqual(readLocalNotifications(storage, 'guest'), [], 'a guest on the same tab sees nothing');
  assert.deepEqual(readLocalNotifications(storage, 'user-b'), []);
  assert.deepEqual(readLocalNotifications(storage, 'user-a').map((item) => item.title), [arrival.title]);
  // Sign-out: the provider clears the previous owner's key.
  clearLocalNotifications(storage, 'user-a');
  assert.deepEqual(readLocalNotifications(storage, 'user-a'), []);
  assert.equal(localStorageKey('user-a'), `${LOCAL_STORAGE_KEY}:user-a`);
  clearLocalNotifications(null, 'user-a'); // blocked storage does not throw
});

test('NotificationProvider swaps inbox + local list on owner change and wipes the old owner', () => {
  const provider = readSrc('context/NotificationContext.jsx');
  assert.match(provider, /readCombinedLocalNotifications\(ownerKey\)/);
  assert.match(provider, /clearLocalNotifications\(localStore\(\), previousOwner\.current\)/);
  assert.match(provider, /clearLocalNotifications\(sessionStore\(\), previousOwner\.current\)/);
  // Only trip notes may outlive the tab; arrivals and reminders say where the person is.
  assert.match(provider, /writeLocalNotifications\(localStore\(\), persistentLocalNotifications\(local\.items\), local\.owner\)/);
  assert.match(provider, /writeLocalNotifications\(sessionStore\(\), local\.items, local\.owner\)/);
  assert.match(provider, /previousStore\.current\.close\(\)/);
});

// ---------------------------------------------------------------- 3 + 7. server inbox
function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const raw = (id, read = false) => ({ id, type: 'trip_created', title: `T${id}`, is_read: read, created_at: '2026-11-30T01:00:00' });
const unreadPage = { items: [raw(1), raw(2)], unread_count: 2, has_more: false };
const readPage = { items: [raw(1, true), raw(2, true)], unread_count: 0, has_more: false };
const flush = () => new Promise((resolve) => setImmediate(resolve));

function fakeClient() {
  const calls = { list: [], status: 0, read: [], readAll: [] };
  return {
    calls,
    listNotifications: () => {
      const d = deferred();
      calls.list.push(d);
      return d.promise;
    },
    getSystemStatus: async () => {
      calls.status += 1;
      return { ai: { state: 'ok', since: null } };
    },
    markNotificationRead: (id) => {
      const d = deferred();
      calls.read.push({ id, ...d });
      return d.promise;
    },
    markAllNotificationsRead: () => {
      const d = deferred();
      calls.readAll.push(d);
      return d.promise;
    }
  };
}

async function loadedInbox() {
  const client = fakeClient();
  const inbox = createServerInbox(client);
  const first = inbox.refresh();
  client.calls.list[0].resolve(unreadPage);
  await first;
  assert.equal(inbox.getState().unread, 2);
  return { client, inbox };
}

test('a GET that returns after mark-all POST does not bring the badge back', async () => {
  const { client, inbox } = await loadedInbox();
  const poll = inbox.refresh(); // slow poll, e.g. Render waking up
  const markAll = inbox.markAllRead();
  assert.equal(inbox.getState().unread, 0, 'optimistic');
  client.calls.readAll[0].resolve({ updated: 2, unread_count: 0 });
  await markAll;
  client.calls.list[1].resolve(unreadPage); // stale: started before the POST
  await poll;
  assert.equal(inbox.getState().unread, 0);
  assert.ok(inbox.getState().items.every((item) => item.read));
  // The dropped poll is replaced by one fresh GET.
  assert.equal(client.calls.list.length, 3);
  client.calls.list[2].resolve(readPage);
  await flush();
  assert.equal(inbox.getState().unread, 0);
});

test('a GET sent while mark-all is still pending is dropped too, then re-synced once', async () => {
  const { client, inbox } = await loadedInbox();
  const markAll = inbox.markAllRead();
  const poll = inbox.refresh();
  client.calls.list[1].resolve(unreadPage);
  await poll;
  assert.equal(inbox.getState().unread, 0);
  assert.equal(client.calls.list.length, 2, 'no re-sync while the POST is pending');
  client.calls.readAll[0].resolve({ updated: 2, unread_count: 0 });
  await markAll;
  assert.equal(client.calls.list.length, 3);
  client.calls.list[2].resolve(readPage);
  await flush();
  assert.equal(inbox.getState().unread, 0);
});

test('an older mark-read response cannot overwrite the newer count', async () => {
  const { client, inbox } = await loadedInbox();
  const first = inbox.markRead('1');
  const second = inbox.markRead('2');
  assert.equal(inbox.getState().unread, 0);
  client.calls.read[1].resolve({ unread_count: 0 });
  client.calls.read[0].resolve({ unread_count: 1 }); // arrives last
  await Promise.all([first, second]);
  assert.equal(inbox.getState().unread, 0);
});

test('a failed mark-read re-syncs from the server', async () => {
  const { client, inbox } = await loadedInbox();
  const mark = inbox.markRead('1');
  client.calls.read[0].reject(new Error('offline'));
  await mark;
  assert.equal(client.calls.list.length, 2);
  client.calls.list[1].resolve(unreadPage);
  await flush();
  assert.equal(inbox.getState().unread, 2);
});

test('a closed inbox (old owner) ignores late responses', async () => {
  const client = fakeClient();
  const inbox = createServerInbox(client);
  const poll = inbox.refresh();
  inbox.close();
  client.calls.list[0].resolve(unreadPage);
  await poll;
  assert.equal(inbox.getState().unread, 0);
  assert.equal(inbox.getState().status, 'loading');
});

test('a poll with unchanged data keeps the same state and notifies nobody', async () => {
  const { client, inbox } = await loadedInbox();
  let renders = 0;
  inbox.subscribe(() => {
    renders += 1;
  });
  const before = inbox.getState();
  const poll = inbox.refresh();
  client.calls.list[1].resolve({ items: [raw(1), raw(2)], unread_count: 2, has_more: false }); // new objects, same data
  await poll;
  assert.equal(renders, 0);
  assert.equal(inbox.getState(), before);
  assert.equal(client.calls.status, 2, 'AI status is read in the same poll');
  const changed = inbox.refresh();
  client.calls.list[2].resolve({ items: [raw(1, true), raw(2)], unread_count: 1, has_more: false });
  await changed;
  assert.equal(renders, 1);
});

test('errors keep the old list; offline inbox never calls the API', async () => {
  const { client, inbox } = await loadedInbox();
  const poll = inbox.refresh();
  client.calls.list[1].reject(Object.assign(new Error('500'), { status: 500 }));
  await poll;
  assert.equal(inbox.getState().status, 'error');
  assert.equal(inbox.getState().items.length, 2);
  const offline = createServerInbox(fakeClient(), { enabled: false });
  await offline.refresh();
  await offline.markAllRead();
  assert.equal(offline.getState().status, 'ready');
});

// ---------------------------------------------------------------- 5. has_more
test('has_more from the server reaches the panel as a "latest N" line in both languages', async () => {
  assert.equal(normalizeNotificationList({ items: [], has_more: true }).hasMore, true);
  assert.equal(normalizeNotificationList({ items: [], has_more: 'yes' }).hasMore, false);
  const client = fakeClient();
  const inbox = createServerInbox(client);
  const poll = inbox.refresh();
  client.calls.list[0].resolve({ items: Array.from({ length: 30 }, (_, i) => raw(i)), unread_count: 150, has_more: true });
  await poll;
  assert.equal(inbox.getState().hasMore, true);
  assert.equal(inbox.getState().items.length, 30);
  for (const lang of ['vi', 'en']) assert.match(translations[lang]['notifications.latestOnly'], /\{count\}/);
  assert.match(readSrc('components/NotificationBell.jsx'), /hasMore && items\.length > 0[\s\S]*notifications\.latestOnly/);
});

// ---------------------------------------------------------------- 6. a11y markup
test('group headings use useId, the geo toggle exposes aria-pressed, long titles wrap', () => {
  const bell = readSrc('components/NotificationBell.jsx');
  assert.equal(bell.includes('`notifications-group-'), false, 'fixed ids collide when two bells render');
  assert.match(bell, /const headingPrefix = useId\(\)/);
  assert.match(bell, /'block break-words text-sm text-vn-ink'/);
  const alerts = readSrc('components/companion/CompanionAlerts.jsx');
  assert.match(alerts, /aria-pressed=\{geoOn\}/);
  assert.equal(alerts.includes("geoOn ? t('notify.geo.disable')"), false, 'a toggle keeps one name');
  assert.equal(alerts.includes('id="companion-geo-title"'), false);
});

// ---------------------------------------------------------------- T-078 timestamps: with or without Z
test('server timestamps parse the same with or without the UTC "Z" suffix', () => {
  const naive = normalizeServerNotification({ id: 1, title: 'x', created_at: '2026-12-01T17:30:00', read_at: '2026-12-01T17:31:00' });
  const zulu = normalizeServerNotification({ id: 1, title: 'x', created_at: '2026-12-01T17:30:00Z', read_at: '2026-12-01T17:31:00Z' });
  assert.equal(naive.createdAt, '2026-12-01T17:30:00.000Z');
  assert.deepEqual(zulu, naive);
  assert.equal(zulu.read, true);
  const now = Date.UTC(2026, 11, 1, 18, 30);
  assert.equal(formatRelativeTime('2026-12-01T17:30:00Z', now, 'vi'), '1 giờ trước');
  assert.equal(formatRelativeTime('2026-12-01T17:30:00', now, 'vi'), '1 giờ trước');
});

test('failed read-all and failed refresh restore unread flags and badge', async () => {
  const { client, inbox } = await loadedInbox();
  const before = inbox.getState();
  const mark = inbox.markAllRead();
  assert.equal(inbox.getState().unread, 0);
  client.calls.readAll[0].reject(new Error('offline'));
  await mark;
  client.calls.list[1].reject(new Error('offline'));
  await flush();
  assert.equal(inbox.getState().status, 'error');
  assert.deepEqual(inbox.getState().items, before.items);
  assert.equal(inbox.getState().unread, before.unread);
});

test('rollback preserves a concurrent successful read', async () => {
  const { client, inbox } = await loadedInbox();
  const one = inbox.markRead('1');
  const all = inbox.markAllRead();
  client.calls.readAll[0].reject(new Error('offline'));
  client.calls.read[0].resolve({ unread_count: 1 });
  await Promise.all([one, all]);
  client.calls.list[1].reject(new Error('offline'));
  await flush();
  assert.equal(inbox.getState().unread, 1);
  assert.deepEqual(inbox.getState().items.map(item => item.read), [true, false]);
});

test('createServerInbox tracks aiModelLabel changes and keeps label when ai.state is unrecognized', async () => {
  let systemPayload = { ai: { state: 'ok', since: null, model_label: 'GPT' } };
  const client = fakeClient();
  client.getSystemStatus = async () => systemPayload;
  const inbox = createServerInbox(client);
  let notifications = 0;
  inbox.subscribe(() => {
    notifications += 1;
  });

  const first = inbox.refresh();
  client.calls.list[0].resolve(unreadPage);
  await first;
  assert.equal(inbox.getState().aiStatus?.modelLabel, 'GPT');
  assert.equal(inbox.getState().aiModelLabel, 'GPT');

  // Same state & model_label: quiet poll does not notify.
  notifications = 0;
  const quiet = inbox.refresh();
  client.calls.list[1].resolve({ items: [raw(1), raw(2)], unread_count: 2, has_more: false });
  await quiet;
  assert.equal(notifications, 0);

  // Only model_label changes: sameAiStatus detects the change and notifies consumers.
  systemPayload = { ai: { state: 'ok', since: null, model_label: 'Claude' } };
  const changed = inbox.refresh();
  client.calls.list[2].resolve({ items: [raw(1), raw(2)], unread_count: 2, has_more: false });
  await changed;
  assert.equal(notifications, 1);
  assert.equal(inbox.getState().aiStatus?.modelLabel, 'Claude');
  assert.equal(inbox.getState().aiModelLabel, 'Claude');

  // Invalid state still preserves aiModelLabel for badges and subtitles.
  systemPayload = { ai: { state: 'unknown', since: null, model_label: 'GPT' } };
  const strangeState = inbox.refresh();
  client.calls.list[3].resolve({ items: [raw(1), raw(2)], unread_count: 2, has_more: false });
  await strangeState;
  assert.equal(inbox.getState().aiStatus, null);
  assert.equal(inbox.getState().aiModelLabel, 'GPT');
});
