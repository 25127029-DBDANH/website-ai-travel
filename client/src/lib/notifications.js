// T-069b: pure notification helpers shared by NotificationContext and tests.
// Server items come from GET /api/v1/notifications (T-069a). Local items come from
// on-device hooks (T-069c) via pushLocal and live only in sessionStorage.
import { localeTag } from '../i18n/localeTag.js';

export const POLL_INTERVAL_MS = 60_000;
export const PAGE_SIZE = 30;
export const LOCAL_LIMIT = 30;
export const LOCAL_STORAGE_KEY = 'hcmc_local_notifications_v1';

// Local items are personal (places you arrived at, your schedule): one key per owner.
export function localStorageKey(ownerKey = 'guest') {
  return `${LOCAL_STORAGE_KEY}:${ownerKey}`;
}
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
    unreadCount: Number.isFinite(reported) && reported >= 0 ? Math.floor(reported) : countUnread(list),
    hasMore: payload?.has_more === true
  };
}

// Poll results are equal when the same ids arrive in the same order with the same read flag.
export function sameNotificationList(left = [], right = []) {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  return left.every((item, index) => item.id === right[index].id && item.read === right[index].read);
}

export const AI_MODEL_LABEL_MAX_LENGTH = 24;

function sameAiStatus(left, right) {
  return (
    left === right ||
    (left?.state === right?.state &&
      left?.since === right?.since &&
      left?.modelLabel === right?.modelLabel)
  );
}

export function normalizeAiModelLabel(payload) {
  const raw = payload?.ai?.model_label;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > AI_MODEL_LABEL_MAX_LENGTH || /[\r\n]/.test(trimmed)) return null;
  return trimmed;
}

export function normalizeAiStatus(payload) {
  const state = payload?.ai?.state;
  if (!AI_STATES.includes(state)) return null;
  const since = parseTimestamp(payload.ai.since);
  return {
    state,
    since: Number.isFinite(since) ? new Date(since).toISOString() : null,
    modelLabel: normalizeAiModelLabel(payload)
  };
}

// Not `toSorted`: Vite 6 builds for its default target (Safari 14 / Chrome 87) and does not
// polyfill ES2023 array methods, which need Safari 16 / Chrome 110.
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

export function readLocalNotifications(storage, ownerKey = 'guest') {
  try {
    const raw = storage?.getItem(localStorageKey(ownerKey));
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

export function writeLocalNotifications(storage, list, ownerKey = 'guest') {
  try {
    storage?.setItem(localStorageKey(ownerKey), JSON.stringify(list.slice(0, LOCAL_LIMIT)));
  } catch {
    // sessionStorage may be full or blocked; local items then live in memory only.
  }
}

// Called when the owner changes (sign-out, sign-in): the next person must not see them.
export function clearLocalNotifications(storage, ownerKey = 'guest') {
  try {
    storage?.removeItem(localStorageKey(ownerKey));
  } catch {
    // Blocked storage holds nothing to clear.
  }
}

// Server inbox for one owner. Mark-read updates the badge at once; a poll that started
// before (or during) the latest mark-read carries stale read flags, so it is dropped and
// re-fetched once all mark-read requests settle. State only changes when data changes,
// so a quiet poll does not re-render consumers. `close()` drops responses for an old owner.
export function createServerInbox(client, { enabled = true, pageSize = PAGE_SIZE } = {}) {
  let state = {
    items: [],
    unread: 0,
    hasMore: false,
    aiStatus: null,
    aiModelLabel: null,
    status: enabled ? 'loading' : 'ready',
    error: null
  };
  const listeners = new Set();
  let mutationSeq = 0;
  let pendingMutations = 0;
  let resyncNeeded = false;
  let inFlight = null;
  let closed = false;
  let confirmed = null; // Read state before overlapping optimistic writes.


  function update(patch) {
    if (closed || Object.keys(patch).every((key) => Object.is(patch[key], state[key]))) return;
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  }

  function resyncIfSettled() {
    if (closed || pendingMutations > 0 || !resyncNeeded) return;
    resyncNeeded = false;
    refresh();
  }

  function refresh() {
    if (!enabled || closed) return Promise.resolve();
    if (inFlight) return inFlight;
    const startedAt = mutationSeq;
    const startedClean = pendingMutations === 0;
    inFlight = Promise.allSettled([
      client.listNotifications({ limit: pageSize }),
      client.getSystemStatus()
    ]).then(([list, system]) => {
      inFlight = null;
      if (closed) return;
      const patch = {};
      if (system.status === 'fulfilled') {
        const aiStatus = normalizeAiStatus(system.value);
        if (!sameAiStatus(state.aiStatus, aiStatus)) patch.aiStatus = aiStatus;
        const aiModelLabel = normalizeAiModelLabel(system.value);
        if (state.aiModelLabel !== aiModelLabel) patch.aiModelLabel = aiModelLabel;
      }
      if (!startedClean || startedAt !== mutationSeq) {
        resyncNeeded = true;
      } else if (list.status === 'fulfilled') {
        confirmed = null;
        const page = normalizeNotificationList(list.value);
        Object.assign(patch, { unread: page.unreadCount, hasMore: page.hasMore, status: 'ready', error: null });
        if (!sameNotificationList(state.items, page.items)) patch.items = page.items;
      } else {
        Object.assign(patch, confirmed);
        confirmed = null;
        Object.assign(patch, { status: 'error', error: list.reason });
      }
      update(patch);
      resyncIfSettled();
    });
    return inFlight;
  }

  async function mutate(optimistic, send) {
    if (!enabled || closed) return;
    mutationSeq += 1;
    pendingMutations += 1;
    const seq = mutationSeq;
    confirmed ??= { items: state.items, unread: state.unread };
    update(optimistic(state));
    try {
      const result = await send();
      confirmed = optimistic(confirmed);
      // Only the newest mark-read knows the final count.
      if (seq === mutationSeq && Number.isFinite(result?.unread_count)) update({ unread: result.unread_count });
    } catch {
      resyncNeeded = true; // server state is unknown: fetch it again
    } finally {
      pendingMutations -= 1;
      if (!pendingMutations && !resyncNeeded && !inFlight) confirmed = null;
      resyncIfSettled();
    }
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    refresh,
    markRead(id) {
      const target = state.items.find((item) => item.id === id);
      if (!target || target.read) return Promise.resolve();
      return mutate(
        (current) => {
          const items = markReadInList(current.items, id);
          const unread = items === current.items ? current.unread : Math.max(0, current.unread - 1);
          return { items, unread };
        },
        () => client.markNotificationRead(id)
      );
    },
    markAllRead() {
      return mutate(
        (current) => ({ items: markAllReadInList(current.items), unread: 0 }),
        () => client.markAllNotificationsRead()
      );
    },
    close() {
      closed = true;
      listeners.clear();
    }
  };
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
  const formatter = new Intl.RelativeTimeFormat(localeTag(lang), { numeric: 'always' });
  for (const [unit, size] of RELATIVE_STEPS) {
    if (abs >= size) return formatter.format(Math.trunc(seconds / size), unit);
  }
  return justNow;
}
