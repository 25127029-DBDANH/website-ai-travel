// T-069b: pure notification helpers shared by NotificationContext and tests.
// Server items come from GET /api/v1/notifications (T-069a). Local items come from
// on-device hooks (T-069c) via pushLocal and live only in sessionStorage.

export const POLL_INTERVAL_MS = 60_000;
export const LOCAL_LIMIT = 30;
export const LOCAL_STORAGE_KEY = 'hcmc_local_notifications_v1';
export const NOTIFICATION_GROUPS = ['trip', 'reminder', 'account', 'system'];
export const AI_STATES = ['ok', 'degraded', 'quota'];

const REMINDER_TYPES = new Set(['trip_reminder', 'rain_suggest', 'arrival']);

export function groupForType(type) {
  const value = String(type || '');
  if (REMINDER_TYPES.has(value)) return 'reminder';
  if (value.startsWith('trip_')) return 'trip';
  if (value.startsWith('security_')) return 'account';
  return 'system';
}

// Backend stores naive UTC datetimes (utc_now(), no tzinfo), so ISO strings may
// arrive without "Z". Treat a missing offset as UTC instead of local time.
export function parseTimestamp(value) {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  if (typeof value !== 'string' || !value.trim()) return NaN;
  const text = value.trim();
  const hasZone = /([zZ]|[+-]\d{2}:?\d{2})$/.test(text);
  const isoLike = /^\d{4}-\d{2}-\d{2}T/.test(text);
  return Date.parse(isoLike && !hasZone ? `${text}Z` : text);
}

// Only same-origin router paths are followed; "//host" and "javascript:" are dropped.
export function safeInternalLink(link) {
  if (typeof link !== 'string') return null;
  const value = link.trim();
  if (!value.startsWith('/') || value.startsWith('//') || value.startsWith('/\\')) return null;
  return value;
}

export function normalizeServerNotification(raw) {
  if (!raw || typeof raw !== 'object' || raw.id == null) return null;
  const createdAt = parseTimestamp(raw.created_at);
  return {
    id: String(raw.id),
    type: String(raw.type || 'system_broadcast'),
    title: String(raw.title || ''),
    body: String(raw.body || ''),
    link: safeInternalLink(raw.link),
    createdAt: Number.isFinite(createdAt) ? new Date(createdAt).toISOString() : null,
    read: Boolean(raw.is_read || raw.read_at),
    local: false
  };
}

export function normalizeLocalNotification(raw, nowMs = Date.now()) {
  if (!raw || typeof raw !== 'object' || raw.id == null) return null;
  const title = String(raw.title || '').trim();
  if (!title) return null;
  const createdAt = parseTimestamp(raw.createdAt);
  return {
    id: String(raw.id),
    type: String(raw.type || 'system_local'),
    title,
    body: String(raw.body || ''),
    link: safeInternalLink(raw.link),
    createdAt: new Date(Number.isFinite(createdAt) ? createdAt : nowMs).toISOString(),
    read: Boolean(raw.read),
    local: true
  };
}

export function normalizeNotificationList(payload) {
  const items = Array.isArray(payload?.items) ? payload.items : [];
  const list = items.map(normalizeServerNotification).filter(Boolean);
  const reported = Number(payload?.unread_count);
  return {
    items: list,
    unreadCount: Number.isFinite(reported) && reported >= 0 ? Math.floor(reported) : countUnread(list)
  };
}

export function normalizeAiStatus(payload) {
  const state = payload?.ai?.state;
  if (!AI_STATES.includes(state)) return null;
  const since = parseTimestamp(payload.ai.since);
  return { state, since: Number.isFinite(since) ? new Date(since).toISOString() : null };
}

export function sortByNewest(list) {
  return [...list].sort((a, b) => {
    const left = parseTimestamp(a.createdAt);
    const right = parseTimestamp(b.createdAt);
    return (Number.isFinite(right) ? right : 0) - (Number.isFinite(left) ? left : 0);
  });
}

export function mergeNotifications(serverItems = [], localItems = []) {
  const seen = new Set();
  const merged = [];
  for (const item of [...serverItems, ...localItems]) {
    if (!item || seen.has(item.id)) continue;
    seen.add(item.id);
    merged.push(item);
  }
  return sortByNewest(merged);
}

export function countUnread(list = []) {
  return list.reduce((total, item) => total + (item && !item.read ? 1 : 0), 0);
}

// Server count covers items outside the fetched page; local items are counted here.
export function totalUnread(serverUnreadCount, localItems = []) {
  const server = Number.isFinite(serverUnreadCount) ? Math.max(0, serverUnreadCount) : 0;
  return server + countUnread(localItems);
}

export function formatBadge(count) {
  const value = Number(count);
  if (!Number.isFinite(value) || value <= 0) return '';
  return value > 99 ? '99+' : String(Math.floor(value));
}

export function pushLocalNotification(list = [], raw, limit = LOCAL_LIMIT, nowMs = Date.now()) {
  const item = normalizeLocalNotification(raw, nowMs);
  if (!item || list.some((existing) => existing.id === item.id)) return list;
  return sortByNewest([item, ...list]).slice(0, limit);
}

export function markReadInList(list = [], id) {
  let changed = false;
  const next = list.map((item) => {
    if (item.id !== id || item.read) return item;
    changed = true;
    return { ...item, read: true };
  });
  return changed ? next : list;
}

export function markAllReadInList(list = []) {
  if (!list.some((item) => !item.read)) return list;
  return list.map((item) => (item.read ? item : { ...item, read: true }));
}

export function readLocalNotifications(storage) {
  try {
    const raw = storage?.getItem(LOCAL_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return sortByNewest(parsed.map((item) => normalizeLocalNotification(item)).filter(Boolean)).slice(
      0,
      LOCAL_LIMIT
    );
  } catch {
    return [];
  }
}

export function writeLocalNotifications(storage, list) {
  try {
    storage?.setItem(LOCAL_STORAGE_KEY, JSON.stringify(list.slice(0, LOCAL_LIMIT)));
  } catch {
    // sessionStorage may be full or blocked; local items then live in memory only.
  }
}

// Ids that are unread and were not seen before. `seenIds === null` means the first
// load, which sets a baseline and must not be announced to screen readers.
export function findNewUnread(seenIds, list = []) {
  if (!seenIds) return [];
  return list.filter((item) => !item.read && !seenIds.has(item.id));
}

export function groupNotifications(list = []) {
  const buckets = new Map(NOTIFICATION_GROUPS.map((group) => [group, []]));
  for (const item of list) buckets.get(groupForType(item.type)).push(item);
  return NOTIFICATION_GROUPS.filter((group) => buckets.get(group).length > 0).map((group) => ({
    group,
    items: buckets.get(group)
  }));
}

const RELATIVE_STEPS = [
  ['year', 365 * 24 * 3600],
  ['month', 30 * 24 * 3600],
  ['week', 7 * 24 * 3600],
  ['day', 24 * 3600],
  ['hour', 3600],
  ['minute', 60]
];

// "5 phút trước" / "5 minutes ago". Under a minute returns `justNow`.
export function formatRelativeTime(value, nowMs = Date.now(), lang = 'vi', justNow = '') {
  const time = parseTimestamp(value);
  if (!Number.isFinite(time)) return '';
  const seconds = Math.round((time - nowMs) / 1000);
  const abs = Math.abs(seconds);
  if (abs < 60) return justNow;
  const formatter = new Intl.RelativeTimeFormat(lang === 'en' ? 'en' : 'vi', { numeric: 'always' });
  for (const [unit, size] of RELATIVE_STEPS) {
    if (abs >= size) return formatter.format(Math.trunc(seconds / size), unit);
  }
  return justNow;
}
