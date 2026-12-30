import { translateKey } from '../i18n/localeTag.js';
import { resolveTripStartDate } from './api.js';
import { googleMapsSearchUrl } from './externalApps.js';
import { formatVnd } from './format.js';
import { GOOGLE_CLIENT_ID, loadGoogleScript } from './google.js';
import { placeDescription } from './placeDescription.js';
import {
  GCAL_STORAGE_PREFIX,
  hasStoredGoogleCalendar,
  normalizeGoogleCalendarTripKey,
  registerSessionWipeCallback
} from './offlineScope.js';
import { addDateDays, hcmcDate } from './tripOptions.js';

export const GOOGLE_CALENDAR_SCOPE = 'https://www.googleapis.com/auth/calendar.app.created';
export const GOOGLE_CALENDAR_TIMEZONE = 'Asia/Ho_Chi_Minh';

const GOOGLE_CALENDAR_API_BASE = 'https://www.googleapis.com/calendar/v3';
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;
const MAX_RETRIES = 3;
const MAX_CONCURRENCY = 3;
const DEFAULT_RETRY_DELAYS_MS = [450, 1000, 2100];
const TOKEN_EXPIRY_SAFETY_MS = 60_000;

const RATE_LIMIT_REASONS = new Set([
  'rateLimitExceeded',
  'userRateLimitExceeded',
  'quotaExceeded'
]);

// Security invariant: OAuth access token lives strictly in module memory.
// Never persisted to Web Storage, cookies, URLs, logs, or our own backend.
let memoryAccessToken = null;
let memoryTokenExpiresAt = 0;

const inFlightTrips = new Set();

let timingOverrides = null;

export function _setGoogleCalendarTimingForTests(overrides) {
  timingOverrides = overrides || null;
}

export function clearGoogleCalendarMemoryToken() {
  memoryAccessToken = null;
  memoryTokenExpiresAt = 0;
}

registerSessionWipeCallback(clearGoogleCalendarMemoryToken);

function safeLocalStorage(customStorage) {
  if (customStorage !== undefined) return customStorage;
  try {
    return globalThis.window?.localStorage ?? globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function clearStoredGoogleCalendars(customStorage) {
  clearGoogleCalendarMemoryToken();
  const store = safeLocalStorage(customStorage);
  if (!store) return;
  try {
    for (let idx = store.length - 1; idx >= 0; idx -= 1) {
      const key = store.key(idx);
      if (key && key.startsWith(GCAL_STORAGE_PREFIX)) {
        store.removeItem(key);
      }
    }
  } catch {
    // Ignore restricted storage errors.
  }
}

export function readStoredGoogleCalendarRecord(tripId, customStorage) {
  const store = safeLocalStorage(customStorage);
  if (!store) return null;
  try {
    const raw = store.getItem(`${GCAL_STORAGE_PREFIX}${normalizeGoogleCalendarTripKey(tripId)}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed.calendarId !== 'string' || !parsed.calendarId.trim()) {
      return null;
    }
    return {
      calendarId: parsed.calendarId.trim(),
      partial: Boolean(parsed.partial),
      completedOnce: parsed.completedOnce !== false,
      updatedAt: Number(parsed.updatedAt) || 0
    };
  } catch {
    return null;
  }
}

function writeStoredGoogleCalendarRecord(tripId, record, customStorage) {
  const store = safeLocalStorage(customStorage);
  if (!store || !record?.calendarId) return false;
  try {
    store.setItem(
      `${GCAL_STORAGE_PREFIX}${normalizeGoogleCalendarTripKey(tripId)}`,
      JSON.stringify({
        calendarId: String(record.calendarId).trim(),
        partial: Boolean(record.partial),
        completedOnce: Boolean(record.completedOnce),
        updatedAt: Number(record.updatedAt) || Date.now()
      })
    );
    return true;
  } catch {
    return false;
  }
}

function removeStoredGoogleCalendarRecord(tripId, customStorage) {
  const store = safeLocalStorage(customStorage);
  if (!store) return;
  try {
    store.removeItem(`${GCAL_STORAGE_PREFIX}${normalizeGoogleCalendarTripKey(tripId)}`);
  } catch {
    // Ignore storage errors.
  }
}

export { hasStoredGoogleCalendar };

function setMemoryAccessToken(token, expiresInSec = 3600, nowMs = Date.now()) {
  const clean = typeof token === 'string' ? token.trim() : '';
  if (!clean) {
    clearGoogleCalendarMemoryToken();
    return;
  }
  const ttlMs = Math.max(0, (Number(expiresInSec) || 3600) * 1000 - TOKEN_EXPIRY_SAFETY_MS);
  memoryAccessToken = clean;
  memoryTokenExpiresAt = nowMs + ttlMs;
}

function getValidMemoryAccessToken(nowMs = Date.now()) {
  if (memoryAccessToken && nowMs < memoryTokenExpiresAt) {
    return memoryAccessToken;
  }
  clearGoogleCalendarMemoryToken();
  return null;
}

export async function prepareGoogleCalendarAuth() {
  const google = await loadGoogleScript({ requireOauth2: true });
  if (!google?.accounts?.oauth2?.initTokenClient) {
    throw new Error('GOOGLE_SCRIPT_FAILED');
  }
  return google;
}

/**
 * Strip private home/hotel departure & return addresses and coordinates so they never leave
 * the device into a shareable Google Calendar.
 */
export function sanitizeTripForGoogleCalendar(trip, items = []) {
  const cleanTrip = trip && typeof trip === 'object' ? { ...trip } : {};
  delete cleanTrip.start_location;
  delete cleanTrip.end_location;
  delete cleanTrip.start_lat;
  delete cleanTrip.start_lng;
  delete cleanTrip.end_lat;
  delete cleanTrip.end_lng;
  delete cleanTrip.user_id;
  delete cleanTrip.anchors;
  delete cleanTrip.resolvedAnchors;
  delete cleanTrip.returnLegs;

  const cleanItems = Array.isArray(items)
    ? items
        .filter((it) => it && typeof it === 'object' && !it.is_anchor && !it.is_return_leg)
        .map((it) => {
          const next = { ...it };
          delete next.start_location;
          delete next.end_location;
          delete next.start_lat;
          delete next.start_lng;
          delete next.end_lat;
          delete next.end_lng;
          delete next.transit_info;
          return next;
        })
    : [];

  return { trip: cleanTrip, items: cleanItems };
}

function utf8HexAndDigest(text) {
  const input = String(text || 'draft');
  const bytes =
    typeof TextEncoder === 'function'
      ? new TextEncoder().encode(input)
      : Uint8Array.from(
          unescape(encodeURIComponent(input)),
          (ch) => ch.charCodeAt(0)
        );

  let hex = '';
  const limit = Math.min(bytes.length, 120);
  for (let i = 0; i < limit; i += 1) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }

  if (bytes.length <= 120) return hex;

  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < bytes.length; i += 1) {
    h1 ^= bytes[i];
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= bytes[i] + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return `${hex}h${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

/**
 * Deterministic Google Calendar Event ID per (tripId, dayNumber, slotOrder).
 * Google Calendar restricts custom event IDs to base32hex: lowercase `a-v` and `0-9`, length 5..1024.
 */
export function buildGoogleCalendarEventId(tripId, dayNumber, slotOrder) {
  const tripKey = normalizeGoogleCalendarTripKey(tripId);
  const tripPart = utf8HexAndDigest(tripKey);
  const dayHex = Math.max(1, Math.trunc(Number(dayNumber) || 1)).toString(16).padStart(4, '0');
  const orderHex = Math.max(1, Math.trunc(Number(slotOrder) || 1)).toString(16).padStart(4, '0');
  return `sgc${tripPart}d${dayHex}o${orderHex}`;
}

function parseClockHm(raw) {
  if (typeof raw !== 'string') return null;
  const match = raw.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (!Number.isInteger(h) || !Number.isInteger(m) || h < 0 || h > 23 || m < 0 || m > 59) {
    return null;
  }
  return {
    hours: h,
    minutes: m,
    totalMinutes: h * 60 + m,
    hhmm: `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
  };
}

function resolveStopTimes(stop) {
  let start = parseClockHm(stop?.start_time);
  let end = parseClockHm(stop?.end_time);

  if ((!start || !end) && typeof stop?.time_slot === 'string') {
    const parts = stop.time_slot.split(/\s*[-–—]\s*/);
    if (!start && parts[0]) start = parseClockHm(parts[0]);
    if (!end && parts[1]) end = parseClockHm(parts[1]);
  }

  if (!start) start = parseClockHm('09:00');
  if (!end) {
    const fallbackEndMin = (start.totalMinutes + 90) % (24 * 60);
    const fh = Math.floor(fallbackEndMin / 60);
    const fm = fallbackEndMin % 60;
    end = parseClockHm(`${String(fh).padStart(2, '0')}:${String(fm).padStart(2, '0')}`);
  }

  return { start, end };
}

export function resolveEffectiveCalendarStartDate(trip, now = new Date()) {
  const explicit = resolveTripStartDate(trip);
  if (explicit) return explicit;
  return addDateDays(hcmcDate(now), 1);
}

export function buildGoogleCalendarOpenUrl(startDateStr) {
  if (typeof startDateStr === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(startDateStr.trim())) {
    const [year, month, day] = startDateStr.trim().split('-').map(Number);
    return `https://calendar.google.com/calendar/r/day/${year}/${month}/${day}`;
  }
  return 'https://calendar.google.com/calendar/r';
}

export function buildGoogleCalendarPlan(trip, items = [], { lang = 'vi', now = new Date() } = {}) {
  const { trip: safeTrip, items: safeItems } = sanitizeTripForGoogleCalendar(trip, items);
  const startDate = resolveEffectiveCalendarStartDate(safeTrip, now);
  const memberCount = Math.max(1, Math.trunc(Number(safeTrip?.member_count) || 1));
  const rawTitle = typeof safeTrip?.title === 'string' ? safeTrip.title.trim() : '';
  const calendarSummary = (
    rawTitle ||
    translateKey(lang, 'trip.title', {
      days: Math.max(1, Math.trunc(Number(safeTrip?.days) || 1)),
      prefs: 'TP.HCM'
    })
  ).slice(0, 200);

  const sortedItems = safeItems
    .map((item, idx) => ({ item, idx }))
    .sort((a, b) => {
      const dayA = Math.max(1, Math.trunc(Number(a.item.day_number) || 1));
      const dayB = Math.max(1, Math.trunc(Number(b.item.day_number) || 1));
      if (dayA !== dayB) return dayA - dayB;
      const ordA = Number(a.item.order_index) || 0;
      const ordB = Number(b.item.order_index) || 0;
      if (ordA !== ordB) return ordA - ordB;
      return a.idx - b.idx;
    })
    .map((entry) => entry.item);

  const usedSlotsByDay = new Map();
  const events = sortedItems.map((stop) => {
    const dayNumber = Math.max(1, Math.trunc(Number(stop.day_number) || 1));
    if (!usedSlotsByDay.has(dayNumber)) {
      usedSlotsByDay.set(dayNumber, new Set());
    }
    const daySlots = usedSlotsByDay.get(dayNumber);
    let slotOrder = Math.trunc(Number(stop.order_index) || 0);
    if (slotOrder <= 0 || daySlots.has(slotOrder)) {
      slotOrder = 1;
      while (daySlots.has(slotOrder)) {
        slotOrder += 1;
      }
    }
    daySlots.add(slotOrder);

    const eventId = buildGoogleCalendarEventId(safeTrip?.id, dayNumber, slotOrder);
    const eventDate = addDateDays(startDate, dayNumber - 1);
    const { start, end } = resolveStopTimes(stop);
    const endDate = end.totalMinutes < start.totalMinutes ? addDateDays(eventDate, 1) : eventDate;

    const placeName = (
      [stop.place_name, stop.name_vi, stop.name]
        .map((s) => (typeof s === 'string' ? s.trim() : ''))
        .find(Boolean) || translateKey(lang, 'itinerary.map.stopOrder', { order: slotOrder })
    ).slice(0, 500);

    const address = typeof stop.address === 'string' ? stop.address.trim() : '';
    const unitCost = Math.max(0, Number(stop.estimated_cost) || 0);
    const costLabel =
      unitCost > 0
        ? memberCount > 1
          ? `${formatVnd(unitCost, lang)}/${translateKey(lang, 'itinerary.card.perPersonShort')} (${translateKey(lang, 'place.fact.groupCost', { count: memberCount, amount: formatVnd(unitCost * memberCount, lang) })})`
          : formatVnd(unitCost, lang)
        : translateKey(lang, 'itinerary.free');

    const mapsUrl = googleMapsSearchUrl({
      lat: stop.latitude ?? stop.lat,
      lng: stop.longitude ?? stop.lng,
      name: placeName,
      address,
      source_url: stop.source_url,
      queryPlaceId: stop.google_place_id
    });

    const notes = [placeDescription(stop, lang), stop.checkin_note]
      .map((s) => (typeof s === 'string' ? s.trim() : ''))
      .filter(Boolean);

    const descLines = [];
    if (notes.length > 0) {
      descLines.push(notes.join('\n'));
    }
    if (address) {
      descLines.push(`${translateKey(lang, 'place.section.address')}: ${address}`);
    }
    descLines.push(`${translateKey(lang, 'place.fact.cost')}: ${costLabel}`);
    if (mapsUrl) {
      descLines.push(`${translateKey(lang, 'pdf.doc.openMaps')}: ${mapsUrl}`);
    }

    const eventBody = {
      id: eventId,
      summary: placeName,
      description: descLines.join('\n'),
      start: {
        dateTime: `${eventDate}T${start.hhmm}:00+07:00`,
        timeZone: GOOGLE_CALENDAR_TIMEZONE
      },
      end: {
        dateTime: `${endDate}T${end.hhmm}:00+07:00`,
        timeZone: GOOGLE_CALENDAR_TIMEZONE
      },
      reminders: {
        useDefault: false,
        overrides: [{ method: 'popup', minutes: 30 }]
      },
      status: 'confirmed'
    };
    if (address) {
      eventBody.location = address;
    }

    return eventBody;
  });

  return {
    calendar: {
      summary: calendarSummary,
      timeZone: GOOGLE_CALENDAR_TIMEZONE
    },
    startDate,
    calendarUrl: buildGoogleCalendarOpenUrl(startDate),
    events
  };
}

class GoogleCalendarHttpError extends Error {
  constructor({ status = 0, reason = 'unknown', isRateLimit = false, isNetwork = false, isTimeout = false } = {}) {
    super(`GOOGLE_CALENDAR_HTTP_${status}_${reason}`);
    this.name = 'GoogleCalendarHttpError';
    this.status = status;
    this.reason = reason;
    this.isRateLimit = isRateLimit;
    this.isNetwork = isNetwork;
    this.isTimeout = isTimeout;
  }
}

function classifyGoogleErrorPayload(status, payload) {
  const errObj = payload && typeof payload === 'object' ? payload.error : null;
  const errorsList = Array.isArray(errObj?.errors) ? errObj.errors : [];
  const firstReason = typeof errorsList[0]?.reason === 'string' ? errorsList[0].reason : '';
  const apiStatus = typeof errObj?.status === 'string' ? errObj.status : '';
  const message = typeof errObj?.message === 'string' ? errObj.message : '';

  const hasRateReason =
    errorsList.some((e) => RATE_LIMIT_REASONS.has(e?.reason)) ||
    apiStatus === 'RESOURCE_EXHAUSTED' ||
    (status === 403 && /rate\s*limit|quota\s*exceeded/i.test(message));

  const isRateLimit = status === 429 || (status === 403 && hasRateReason);
  const reason = firstReason || apiStatus || (status === 429 ? 'rateLimitExceeded' : 'http_error');
  return { reason, isRateLimit };
}

function sleepMs(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, Math.max(0, ms));
  });
}

async function googleCalendarFetch(
  path,
  {
    method = 'GET',
    token,
    body,
    fetchImpl = globalThis.fetch,
    timeoutMs = timingOverrides?.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
    retryDelaysMs = timingOverrides?.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS
  } = {}
) {
  const url = `${GOOGLE_CALENDAR_API_BASE}${path}`;
  if (!url.startsWith('https://www.googleapis.com/calendar/v3/')) {
    throw new Error('UNSAFE_GOOGLE_CALENDAR_URL');
  }

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    let timedOut = false;
    const timerId = controller
      ? setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, timeoutMs)
      : null;

    let res;
    try {
      const headers = {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json'
      };
      if (body !== undefined) {
        headers['Content-Type'] = 'application/json';
      }
      res = await fetchImpl(url, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller ? controller.signal : undefined,
        credentials: 'omit',
        cache: 'no-store'
      });
    } catch (err) {
      if (timerId !== null) clearTimeout(timerId);
      if (timedOut || err?.name === 'AbortError') {
        throw new GoogleCalendarHttpError({ status: 408, reason: 'timeout', isTimeout: true });
      }
      throw new GoogleCalendarHttpError({ status: 0, reason: 'network_error', isNetwork: true });
    }

    if (timerId !== null) clearTimeout(timerId);

    if (res.status === 204) {
      return { status: 204, data: null };
    }

    let data = null;
    try {
      const text = await res.text();
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }

    if (res.ok) {
      return { status: res.status, data };
    }

    const { reason, isRateLimit } = classifyGoogleErrorPayload(res.status, data);
    const isServerError = res.status >= 500 && res.status <= 599;
    if ((isRateLimit || isServerError) && attempt < MAX_RETRIES) {
      const delay = retryDelaysMs[Math.min(attempt, retryDelaysMs.length - 1)] ?? 1000;
      await sleepMs(delay);
      continue;
    }

    throw new GoogleCalendarHttpError({
      status: res.status,
      reason,
      isRateLimit
    });
  }

  throw new GoogleCalendarHttpError({ status: 503, reason: 'exhausted_retries' });
}

function isMissingOrForeignCalendarError(err) {
  if (!(err instanceof GoogleCalendarHttpError)) return false;
  if (err.status === 404 || err.status === 410) return true;
  if (
    err.status === 403 &&
    !err.isRateLimit &&
    err.reason !== 'accessNotConfigured' &&
    err.reason !== 'PERMISSION_DENIED_API_DISABLED'
  ) {
    return true;
  }
  return false;
}

function isSameEventPayload(existing, desired) {
  if (!existing || !desired) return false;
  if (existing.status === 'cancelled') return false;
  if ((existing.summary || '') !== (desired.summary || '')) return false;
  if ((existing.location || '') !== (desired.location || '')) return false;
  if ((existing.description || '') !== (desired.description || '')) return false;
  const exStart = existing.start?.dateTime || '';
  const exEnd = existing.end?.dateTime || '';
  if (!exStart || !exEnd) return false;
  const exStartMs = Date.parse(exStart);
  const dsStartMs = Date.parse(desired.start?.dateTime || '');
  const exEndMs = Date.parse(exEnd);
  const dsEndMs = Date.parse(desired.end?.dateTime || '');
  if (Number.isNaN(exStartMs) || Number.isNaN(exEndMs)) return false;
  return exStartMs === dsStartMs && exEndMs === dsEndMs;
}

async function listAllCalendarEvents(calendarId, requestOpts) {
  const map = new Map();
  let pageToken = '';
  for (let page = 0; page < 10; page += 1) {
    const qs = `?maxResults=250&showDeleted=false${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`;
    const { data } = await googleCalendarFetch(
      `/calendars/${encodeURIComponent(calendarId)}/events${qs}`,
      requestOpts
    );
    const items = Array.isArray(data?.items) ? data.items : [];
    for (const ev of items) {
      if (ev && typeof ev.id === 'string' && ev.id && ev.status !== 'cancelled') {
        map.set(ev.id, ev);
      }
    }
    if (!data?.nextPageToken) break;
    pageToken = String(data.nextPageToken);
  }
  return map;
}

async function runCalendarSyncWithToken({
  token,
  trip,
  items,
  lang,
  now,
  onProgress,
  storage,
  fetchImpl
}) {
  const tripId = trip?.id;
  const plan = buildGoogleCalendarPlan(trip, items, { lang, now });
  const total = plan.events.length;
  const stored = readStoredGoogleCalendarRecord(tripId, storage);
  const hadPreviousCalendar = Boolean(stored?.calendarId);
  const wasPartial = Boolean(stored?.partial);
  const reqBase = { token, fetchImpl };

  let calendarId = stored?.calendarId || '';
  let existingEvents = new Map();
  let createdNewCalendar = false;

  if (calendarId) {
    try {
      const patched = await googleCalendarFetch(
        `/calendars/${encodeURIComponent(calendarId)}`,
        {
          ...reqBase,
          method: 'PATCH',
          body: plan.calendar
        }
      );
      if (patched.data?.deleted) {
        calendarId = '';
      } else {
        existingEvents = await listAllCalendarEvents(calendarId, reqBase);
      }
    } catch (err) {
      if (err?.status === 401) {
        clearGoogleCalendarMemoryToken();
        return { ok: false, reason: 'auth_expired' };
      }
      if (isMissingOrForeignCalendarError(err)) {
        removeStoredGoogleCalendarRecord(tripId, storage);
        calendarId = '';
      } else if (err?.isNetwork) {
        return { ok: false, reason: 'offline' };
      } else {
        return { ok: false, reason: 'api_error' };
      }
    }
  }

  if (!calendarId) {
    try {
      const created = await googleCalendarFetch('/calendars', {
        ...reqBase,
        method: 'POST',
        body: plan.calendar
      });
      const newId = typeof created.data?.id === 'string' ? created.data.id.trim() : '';
      if (!newId) {
        return { ok: false, reason: 'api_error' };
      }
      calendarId = newId;
      createdNewCalendar = true;
      existingEvents = new Map();
      // Save calendarId IMMEDIATELY before inserting events so any mid-way failure resumes cleanly.
      writeStoredGoogleCalendarRecord(
        tripId,
        { calendarId, partial: true, completedOnce: false, updatedAt: Date.now() },
        storage
      );
    } catch (err) {
      if (err?.status === 401) {
        clearGoogleCalendarMemoryToken();
        return { ok: false, reason: 'auth_expired' };
      }
      if (err?.isNetwork) {
        return { ok: false, reason: 'offline' };
      }
      return { ok: false, reason: 'api_error' };
    }
  }

  let completed = 0;
  onProgress?.({ completed: 0, total });

  const desiredIds = new Set();
  const tasks = [];

  for (const eventBody of plan.events) {
    desiredIds.add(eventBody.id);
    const existing = existingEvents.get(eventBody.id);

    if (existing && wasPartial && !createdNewCalendar && isSameEventPayload(existing, eventBody)) {
      completed += 1;
      onProgress?.({ completed, total });
      continue;
    }

    if (existing) {
      tasks.push({ kind: 'update', eventBody });
    } else {
      tasks.push({ kind: 'insert', eventBody });
    }
  }

  for (const oldId of existingEvents.keys()) {
    if (!desiredIds.has(oldId)) {
      tasks.push({ kind: 'delete', eventId: oldId });
    }
  }

  let firstFailure = null;
  let stopWorkers = false;
  let cursor = 0;

  async function executeTask(task) {
    const encodedCal = encodeURIComponent(calendarId);
    if (task.kind === 'insert') {
      try {
        await googleCalendarFetch(`/calendars/${encodedCal}/events`, {
          ...reqBase,
          method: 'POST',
          body: task.eventBody
        });
      } catch (err) {
        // Soft-deleted tombstone with same deterministic ID still lives on Google Calendar -> restore via PUT.
        if (err instanceof GoogleCalendarHttpError && err.status === 409) {
          await googleCalendarFetch(
            `/calendars/${encodedCal}/events/${encodeURIComponent(task.eventBody.id)}`,
            {
              ...reqBase,
              method: 'PUT',
              body: task.eventBody
            }
          );
        } else {
          throw err;
        }
      }
      completed += 1;
      onProgress?.({ completed, total });
      return;
    }

    if (task.kind === 'update') {
      try {
        await googleCalendarFetch(
          `/calendars/${encodedCal}/events/${encodeURIComponent(task.eventBody.id)}`,
          {
            ...reqBase,
            method: 'PUT',
            body: task.eventBody
          }
        );
      } catch (err) {
        if (err instanceof GoogleCalendarHttpError && err.status === 404) {
          await googleCalendarFetch(`/calendars/${encodedCal}/events`, {
            ...reqBase,
            method: 'POST',
            body: task.eventBody
          });
        } else {
          throw err;
        }
      }
      completed += 1;
      onProgress?.({ completed, total });
      return;
    }

    if (task.kind === 'delete') {
      try {
        await googleCalendarFetch(
          `/calendars/${encodedCal}/events/${encodeURIComponent(task.eventId)}`,
          {
            ...reqBase,
            method: 'DELETE'
          }
        );
      } catch (err) {
        if (!(err instanceof GoogleCalendarHttpError && (err.status === 404 || err.status === 410))) {
          throw err;
        }
      }
    }
  }

  const workerCount = Math.min(MAX_CONCURRENCY, tasks.length);
  const workers = [];
  for (let w = 0; w < workerCount; w += 1) {
    workers.push(
      (async () => {
        while (!stopWorkers) {
          const nextIdx = cursor;
          if (nextIdx >= tasks.length) break;
          cursor += 1;
          try {
            await executeTask(tasks[nextIdx]);
          } catch (err) {
            if (!firstFailure) firstFailure = err;
            if (err?.status === 401) {
              clearGoogleCalendarMemoryToken();
              stopWorkers = true;
            } else if (err?.isNetwork && typeof navigator !== 'undefined' && navigator.onLine === false) {
              stopWorkers = true;
            }
          }
        }
      })()
    );
  }
  await Promise.all(workers);

  const everCompleted = Boolean(stored?.completedOnce) && !createdNewCalendar;

  if (firstFailure) {
    writeStoredGoogleCalendarRecord(
      tripId,
      { calendarId, partial: true, completedOnce: everCompleted, updatedAt: Date.now() },
      storage
    );
    if (firstFailure.status === 401 && completed === 0) {
      return { ok: false, reason: 'auth_expired', completed: 0, total, calendarId };
    }
    if (firstFailure.isNetwork && completed === 0) {
      return { ok: false, reason: 'offline', completed: 0, total, calendarId };
    }
    if (
      completed === 0 &&
      !firstFailure.isRateLimit &&
      !firstFailure.isTimeout &&
      !(firstFailure.status >= 500 && firstFailure.status <= 599)
    ) {
      return { ok: false, reason: 'api_error', completed: 0, total, calendarId };
    }
    return {
      ok: false,
      reason: 'partial_failure',
      completed,
      total,
      calendarId
    };
  }

  writeStoredGoogleCalendarRecord(
    tripId,
    { calendarId, partial: false, completedOnce: true, updatedAt: Date.now() },
    storage
  );

  return {
    ok: true,
    mode: hadPreviousCalendar && !createdNewCalendar && everCompleted ? 'updated' : 'created',
    calendarId,
    calendarUrl: plan.calendarUrl,
    startDate: plan.startDate,
    completed: total,
    total
  };
}

/**
 * Start a Google Calendar sync directly from a user click handler.
 * IMPORTANT: Calls `tokenClient.requestAccessToken()` synchronously inside this function
 * (zero `await` ahead of it) so Safari / iOS never blocks the Google OAuth popup.
 */
export function syncTripToGoogleCalendar({
  trip,
  items = [],
  lang = 'vi',
  onProgress,
  clientId = GOOGLE_CLIENT_ID,
  now = new Date(),
  storage,
  fetchImpl,
  googleObj
} = {}) {
  const tripKey = normalizeGoogleCalendarTripKey(trip?.id);
  if (inFlightTrips.has(tripKey)) {
    return Promise.resolve({ ok: false, reason: 'busy' });
  }

  const cleanClientId = typeof clientId === 'string' ? clientId.trim() : '';
  if (!cleanClientId) {
    return Promise.resolve({ ok: false, reason: 'not_configured' });
  }

  if (!fetchImpl && typeof navigator !== 'undefined' && navigator.onLine === false) {
    return Promise.resolve({ ok: false, reason: 'offline' });
  }

  inFlightTrips.add(tripKey);

  const existingToken = getValidMemoryAccessToken();
  let authOutcomePromise;

  if (existingToken) {
    authOutcomePromise = Promise.resolve({ ok: true, token: existingToken });
  } else {
    const google = googleObj || globalThis.window?.google;
    const oauth2 = google?.accounts?.oauth2;
    if (!oauth2?.initTokenClient) {
      inFlightTrips.delete(tripKey);
      return Promise.resolve({ ok: false, reason: 'script_unavailable' });
    }

    // Executor of `new Promise` runs synchronously on the click call stack.
    authOutcomePromise = new Promise((resolve) => {
      let settled = false;
      const finish = (outcome) => {
        if (settled) return;
        settled = true;
        resolve(outcome);
      };

      try {
        const tokenClient = oauth2.initTokenClient({
          client_id: cleanClientId,
          scope: GOOGLE_CALENDAR_SCOPE,
          include_granted_scopes: false,
          callback: (response) => {
            if (!response || response.error) {
              const errCode = String(response?.error || '');
              if (errCode === 'access_denied' || errCode === 'user_cancelled') {
                finish({ ok: false, reason: 'cancelled' });
              } else {
                finish({ ok: false, reason: 'oauth_error' });
              }
              return;
            }

            let granted = true;
            if (typeof oauth2.hasGrantedAllScopes === 'function') {
              granted = Boolean(oauth2.hasGrantedAllScopes(response, GOOGLE_CALENDAR_SCOPE));
            } else if (typeof response.scope === 'string' && response.scope.trim()) {
              granted = response.scope.trim().split(/\s+/).includes(GOOGLE_CALENDAR_SCOPE);
            }

            if (!granted) {
              finish({ ok: false, reason: 'cancelled' });
              return;
            }

            const accessToken =
              typeof response.access_token === 'string' ? response.access_token.trim() : '';
            if (!accessToken) {
              finish({ ok: false, reason: 'oauth_error' });
              return;
            }

            setMemoryAccessToken(accessToken, response.expires_in);
            finish({ ok: true, token: accessToken });
          },
          error_callback: (err) => {
            const type = String(err?.type || '');
            if (type === 'popup_closed') {
              finish({ ok: false, reason: 'cancelled' });
            } else if (type === 'popup_failed_to_open') {
              finish({ ok: false, reason: 'popup_blocked' });
            } else if (typeof navigator !== 'undefined' && navigator.onLine === false) {
              finish({ ok: false, reason: 'offline' });
            } else {
              finish({ ok: false, reason: 'oauth_error' });
            }
          }
        });

        tokenClient.requestAccessToken({ prompt: '' });
      } catch {
        finish({ ok: false, reason: 'oauth_error' });
      }
    });
  }

  return authOutcomePromise
    .then((auth) => {
      if (!auth.ok) return auth;
      return runCalendarSyncWithToken({
        token: auth.token,
        trip,
        items,
        lang,
        now,
        onProgress,
        storage,
        fetchImpl
      });
    })
    .finally(() => {
      inFlightTrips.delete(tripKey);
    });
}
