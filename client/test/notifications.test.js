// T-069b: notification provider logic (merge, unread counts, local items, relative time).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  LOCAL_LIMIT,
  LOCAL_STORAGE_KEY,
  countUnread,
  findNewUnread,
  formatBadge,
  formatRelativeTime,
  groupForType,
  groupNotifications,
  markAllReadInList,
  markReadInList,
  mergeNotifications,
  normalizeAiModelLabel,
  normalizeAiStatus,
  normalizeNotificationList,
  normalizeServerNotification,
  parseTimestamp,
  pushLocalNotification,
  readLocalNotifications,
  safeInternalLink,
  totalUnread,
  writeLocalNotifications
} from '../src/lib/notifications.js';

const readSrc = (rel) => readFileSync(new URL(`../src/${rel}`, import.meta.url), 'utf8');

function memoryStorage() {
  const data = new Map();
  return {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
    data
  };
}

const serverRaw = (overrides = {}) => ({
  id: 'n1',
  audience: 'user',
  type: 'trip_created',
  title: 'Đã lưu lịch trình mới',
  body: 'Chuyến đi đã sẵn sàng.',
  link: '/trip/42',
  meta: {},
  read_at: null,
  is_read: false,
  created_at: '2026-11-29T03:00:00',
  ...overrides
});

const local = (id, createdAt, extra = {}) => ({
  id,
  type: 'arrival',
  title: `Local ${id}`,
  body: '',
  createdAt,
  local: true,
  ...extra
});

test('parseTimestamp treats naive backend datetimes as UTC', () => {
  assert.equal(parseTimestamp('2026-11-29T03:00:00'), Date.UTC(2026, 10, 29, 3));
  assert.equal(parseTimestamp('2026-11-29T03:00:00.123456'), Date.UTC(2026, 10, 29, 3, 0, 0, 123));
  assert.equal(parseTimestamp('2026-11-29T10:00:00+07:00'), Date.UTC(2026, 10, 29, 3));
  assert.equal(parseTimestamp('2026-11-29T03:00:00Z'), Date.UTC(2026, 10, 29, 3));
  assert.ok(Number.isNaN(parseTimestamp(null)));
  assert.ok(Number.isNaN(parseTimestamp('')));
});

test('normalizeServerNotification maps the T-069a schema and drops unsafe links', () => {
  const item = normalizeServerNotification(serverRaw());
  assert.deepEqual(item, {
    id: 'n1',
    type: 'trip_created',
    title: 'Đã lưu lịch trình mới',
    body: 'Chuyến đi đã sẵn sàng.',
    link: '/trip/42',
    createdAt: '2026-11-29T03:00:00.000Z',
    read: false,
    local: false
  });
  assert.equal(normalizeServerNotification(serverRaw({ is_read: true })).read, true);
  assert.equal(normalizeServerNotification(serverRaw({ link: 'https://evil.example' })).link, null);
  assert.equal(normalizeServerNotification(serverRaw({ link: '//evil.example' })).link, null);
  assert.equal(normalizeServerNotification(serverRaw({ link: 'javascript:alert(1)' })).link, null);
  assert.equal(normalizeServerNotification({ title: 'no id' }), null);
  assert.equal(safeInternalLink('/settings'), '/settings');
});

test('normalizeNotificationList trusts server unread_count, falls back to page count', () => {
  const page = { items: [serverRaw(), serverRaw({ id: 'n2', is_read: true })], unread_count: 7 };
  assert.equal(normalizeNotificationList(page).unreadCount, 7);
  assert.equal(normalizeNotificationList(page).items.length, 2);
  assert.equal(normalizeNotificationList({ items: page.items }).unreadCount, 1);
  assert.deepEqual(normalizeNotificationList(null), { items: [], unreadCount: 0, hasMore: false });
});

test('mergeNotifications combines server and local items newest first without duplicates', () => {
  const server = [
    normalizeServerNotification(serverRaw({ id: 'a', created_at: '2026-11-29T01:00:00' })),
    normalizeServerNotification(serverRaw({ id: 'b', created_at: '2026-11-29T05:00:00' }))
  ];
  const locals = pushLocalNotification(
    pushLocalNotification([], local('local-1', '2026-11-29T03:00:00.000Z')),
    local('a', '2026-11-29T09:00:00.000Z')
  );
  const merged = mergeNotifications(server, locals);
  assert.deepEqual(merged.map((item) => item.id), ['b', 'local-1', 'a']);
  assert.equal(merged.find((item) => item.id === 'a').local, false);
});

test('unread counting: totals, badge cap and mark-read helpers', () => {
  const list = [
    { id: 'x', read: false },
    { id: 'y', read: true },
    { id: 'z', read: false }
  ];
  assert.equal(countUnread(list), 2);
  assert.equal(totalUnread(5, list), 7);
  assert.equal(totalUnread(undefined, list), 2);
  assert.equal(formatBadge(0), '');
  assert.equal(formatBadge(9), '9');
  assert.equal(formatBadge(99), '99');
  assert.equal(formatBadge(100), '99+');
  assert.equal(countUnread(markReadInList(list, 'x')), 1);
  assert.equal(markReadInList(list, 'y'), list, 'no-op keeps the same reference');
  assert.equal(countUnread(markAllReadInList(list)), 0);
});

test('pushLocalNotification keeps the hook contract, dedupes ids and caps at 30', () => {
  let list = [];
  list = pushLocalNotification(list, local('local-arrival-p1', '2026-11-29T03:00:00.000Z'));
  list = pushLocalNotification(list, local('local-arrival-p1', '2026-11-29T04:00:00.000Z'));
  assert.equal(list.length, 1);
  assert.equal(list[0].local, true);
  assert.equal(list[0].read, false);
  assert.equal(pushLocalNotification(list, { id: 'no-title' }), list);
  for (let i = 0; i < 40; i += 1) {
    list = pushLocalNotification(list, local(`l-${i}`, new Date(Date.UTC(2026, 10, 29, 5, i)).toISOString()));
  }
  assert.equal(list.length, LOCAL_LIMIT);
  assert.equal(list[0].id, 'l-39');
});

test('local notifications round-trip through sessionStorage and ignore corrupt data', () => {
  const storage = memoryStorage();
  const list = pushLocalNotification([], local('local-1', '2026-11-29T03:00:00.000Z'));
  writeLocalNotifications(storage, list);
  assert.deepEqual(readLocalNotifications(storage), list);
  storage.setItem(`${LOCAL_STORAGE_KEY}:guest`, '{oops');
  assert.deepEqual(readLocalNotifications(storage), []);
  assert.deepEqual(readLocalNotifications(null), []);
});

test('findNewUnread sets a silent baseline on first load and reports only new unread ids', () => {
  const list = [
    { id: 'a', read: false },
    { id: 'b', read: false }
  ];
  assert.deepEqual(findNewUnread(null, list), []);
  const seen = new Set(['a']);
  assert.deepEqual(findNewUnread(seen, list).map((item) => item.id), ['b']);
  assert.deepEqual(findNewUnread(new Set(['a', 'b']), list), [], 'a repeat poll announces nothing');
  assert.deepEqual(findNewUnread(seen, [{ id: 'c', read: true }]), []);
});

test('groupNotifications orders groups by category', () => {
  assert.equal(groupForType('trip_fallback'), 'trip');
  assert.equal(groupForType('trip_reminder'), 'reminder');
  assert.equal(groupForType('rain_suggest'), 'reminder');
  assert.equal(groupForType('arrival'), 'reminder');
  assert.equal(groupForType('security_password_changed'), 'account');
  assert.equal(groupForType('system_broadcast'), 'system');
  const groups = groupNotifications([
    { id: '1', type: 'system_broadcast' },
    { id: '2', type: 'arrival' },
    { id: '3', type: 'trip_upcoming' }
  ]);
  assert.deepEqual(groups.map((group) => group.group), ['trip', 'reminder', 'system']);
});

test('normalizeAiStatus and normalizeAiModelLabel parse state and model_label safely', () => {
  assert.deepEqual(normalizeAiStatus({ ai: { state: 'degraded', since: '2026-11-29T03:00:00', last_error_kind: 'overloaded' } }), {
    state: 'degraded',
    since: '2026-11-29T03:00:00.000Z',
    modelLabel: null
  });
  assert.deepEqual(normalizeAiStatus({ ai: { state: 'ok', since: null, model_label: '  GPT  ' } }), {
    state: 'ok',
    since: null,
    modelLabel: 'GPT'
  });
  assert.equal(normalizeAiStatus({ ai: { state: 'broken', model_label: 'GPT' } }), null);
  assert.equal(normalizeAiStatus(null), null);

  // Label is extracted independently even when state is missing or unrecognized.
  assert.equal(normalizeAiModelLabel({ ai: { state: 'broken', model_label: 'GPT' } }), 'GPT');
  assert.equal(normalizeAiModelLabel({ ai: { model_label: 'Claude' } }), 'Claude');
  assert.equal(normalizeAiModelLabel({ ai: { model_label: 'x'.repeat(24) } }), 'x'.repeat(24));
  assert.equal(normalizeAiModelLabel({ ai: { model_label: 'x'.repeat(25) } }), null);
  assert.equal(normalizeAiModelLabel({ ai: { model_label: '   ' } }), null);
  assert.equal(normalizeAiModelLabel({ ai: { model_label: 'GPT\nline2' } }), null);
  assert.equal(normalizeAiModelLabel({ ai: { model_label: 123 } }), null);
  assert.equal(normalizeAiModelLabel({ ai: { model_label: null } }), null);
  assert.equal(normalizeAiModelLabel(null), null);
});

test('formatRelativeTime gives "5 phút trước" style output', () => {
  const now = Date.UTC(2026, 10, 29, 12);
  assert.equal(formatRelativeTime(new Date(now - 20_000).toISOString(), now, 'vi', 'Vừa xong'), 'Vừa xong');
  assert.equal(formatRelativeTime(new Date(now - 5 * 60_000).toISOString(), now, 'vi', ''), '5 phút trước');
  assert.equal(formatRelativeTime(new Date(now - 5 * 60_000).toISOString(), now, 'en', ''), '5 minutes ago');
  assert.equal(formatRelativeTime(new Date(now - 3 * 3600_000).toISOString(), now, 'vi', ''), '3 giờ trước');
  assert.equal(formatRelativeTime(new Date(now - 2 * 86400_000).toISOString(), now, 'en', ''), '2 days ago');
  assert.equal(formatRelativeTime('2026-11-29T11:00:00', now, 'en', ''), '1 hour ago');
  assert.equal(formatRelativeTime('bad', now, 'en', 'x'), '');
});

test('NotificationBell and provider wiring keep the a11y and polling contract', () => {
  const bell = readSrc('components/NotificationBell.jsx');
  const provider = readSrc('context/NotificationContext.jsx');
  const header = readSrc('components/SiteHeader.jsx');
  const app = readSrc('App.jsx');
  for (const attr of ['aria-expanded=', 'aria-controls=', 'aria-live="polite"', 'useFocusTrap(', "'Escape'", 'safe-area-inset']) {
    assert.ok(bell.includes(attr), `NotificationBell must include ${attr}`);
  }
  assert.equal(bell.includes('transition-all'), false);
  assert.ok(provider.includes('visibilitychange') && provider.includes('document.hidden'));
  // AI status in the same poll: covered by notifications-review-fixes.test.js (createServerInbox).
  assert.ok(provider.includes('createServerInbox(api'), 'provider polls through the shared inbox');
  assert.ok(header.includes('<NotificationBell />'));
  assert.ok(app.indexOf('<AuthProvider>') < app.indexOf('<NotificationProvider>'));
});
