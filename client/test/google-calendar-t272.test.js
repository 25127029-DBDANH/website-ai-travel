import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

import { loadLocaleDictionary } from '../src/i18n/localeTag.js';
import {
  GOOGLE_CALENDAR_SCOPE,
  GOOGLE_CALENDAR_TIMEZONE,
  _setGoogleCalendarTimingForTests,
  buildGoogleCalendarEventId,
  buildGoogleCalendarOpenUrl,
  buildGoogleCalendarPlan,
  clearGoogleCalendarMemoryToken,
  clearStoredGoogleCalendars,
  hasStoredGoogleCalendar,
  readStoredGoogleCalendarRecord,
  syncTripToGoogleCalendar
} from '../src/lib/googleCalendar.js';
import { detectInAppBrowser } from '../src/lib/inAppBrowser.js';
import { wipeOfflineUserSession } from '../src/lib/offlineScope.js';
import { buildServiceWorkerSource } from '../src/lib/swScript.js';

const CLIENT_DIR = fileURLToPath(new URL('..', import.meta.url));

function createMemoryStorage() {
  const map = new Map();
  return {
    _map: map,
    get length() {
      return map.size;
    },
    key(idx) {
      return Array.from(map.keys())[idx] ?? null;
    },
    getItem(k) {
      return map.has(String(k)) ? map.get(String(k)) : null;
    },
    setItem(k, v) {
      map.set(String(k), String(v));
    },
    removeItem(k) {
      map.delete(String(k));
    },
    clear() {
      map.clear();
    }
  };
}

function makeFakeGoogleOAuth({
  token = 'ya29.fake_secret_oauth_access_token_do_not_persist',
  expiresIn = 3600,
  scope = GOOGLE_CALENDAR_SCOPE,
  error = null,
  errorType = null
} = {}) {
  const calls = [];
  const googleObj = {
    accounts: {
      oauth2: {
        initTokenClient(cfg) {
          calls.push({ step: 'initTokenClient', cfg });
          return {
            requestAccessToken(opts) {
              calls.push({ step: 'requestAccessToken', opts });
              queueMicrotask(() => {
                if (errorType) {
                  cfg.error_callback?.({ type: errorType });
                } else if (error) {
                  cfg.callback?.({ error });
                } else {
                  cfg.callback?.({
                    access_token: token,
                    expires_in: expiresIn,
                    scope
                  });
                }
              });
            }
          };
        }
      }
    }
  };
  return { googleObj, calls, token };
}

function jsonResponse(body, status = 200) {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: body === null ? {} : { 'Content-Type': 'application/json' }
  });
}

test('event content: hours, midnight crossover, missing travel_date tomorrow fallback, 5 locales, 30-min popup reminder, and zero home address leak', async () => {
  await Promise.all(['zh', 'ko', 'ja'].map((code) => loadLocaleDictionary(code)));

  const privateTrip = {
    id: 'trip-272-privacy',
    title: 'Sài Gòn Ăn Chơi Đêm',
    days: 2,
    member_count: 2,
    travel_date: '2026-12-10',
    start_location: '456 Hẻm Nhà Riêng Tuyệt Mật, Quận 3',
    end_location: '789 Chung Cư Cá Nhân, Bình Thạnh',
    start_lat: 10.784321,
    start_lng: 106.681234,
    end_lat: 10.801122,
    end_lng: 106.712233,
    anchors: { '1': { start: { label: 'Nhà riêng', lat: 10.784321, lng: 106.681234 } } },
    returnLegs: [{ label: 'Về nhà 456 Hẻm Nhà Riêng' }]
  };

  const stops = [
    {
      day_number: 1,
      order_index: 1,
      place_id: 'palace',
      place_name: 'Dinh Độc Lập',
      address: '135 Nam Kỳ Khởi Nghĩa, Quận 1',
      latitude: 10.7769,
      longitude: 106.6953,
      start_time: '08:30',
      end_time: '10:00',
      estimated_cost: 65000,
      description: 'Di tích lịch sử trung tâm.',
      start_location: '456 Hẻm Nhà Riêng Tuyệt Mật',
      end_location: '789 Chung Cư Cá Nhân',
      transit_info: {
        mode: 'grab_bike',
        origin_label: '456 Hẻm Nhà Riêng Tuyệt Mật',
        origin_lat: 10.784321,
        origin_lng: 106.681234
      }
    },
    {
      day_number: 1,
      order_index: 2,
      place_id: 'night-hutieu',
      place_name: 'Hủ Tiếu Đêm Sài Gòn',
      address: 'Nguyễn Trãi, Quận 5',
      latitude: 10.755,
      longitude: 106.678,
      start_time: '23:15',
      end_time: '01:00', // Crosses midnight -> ends on 2026-12-11
      estimated_cost: 0,
      checkin_note: 'Gọi thêm xương tủy'
    },
    {
      day_number: 2,
      order_index: 1,
      place_id: 'market',
      place_name: 'Chợ Bến Thành',
      address: 'Lê Lợi, Quận 1',
      latitude: 10.7725,
      longitude: 106.698,
      time_slot: '09:00 - 10:45',
      estimated_cost: 50000
    }
  ];

  for (const lang of ['vi', 'en', 'zh', 'ko', 'ja']) {
    const plan = buildGoogleCalendarPlan(privateTrip, stops, { lang });
    assert.equal(plan.calendar.summary, 'Sài Gòn Ăn Chơi Đêm');
    assert.equal(plan.calendar.timeZone, GOOGLE_CALENDAR_TIMEZONE);
    assert.equal(plan.startDate, '2026-12-10');
    assert.equal(plan.calendarUrl, 'https://calendar.google.com/calendar/r/day/2026/12/10');
    assert.equal(plan.events.length, 3);

    const [ev1, evNight, evDay2] = plan.events;
    assert.equal(ev1.summary, 'Dinh Độc Lập');
    assert.equal(ev1.location, '135 Nam Kỳ Khởi Nghĩa, Quận 1');
    assert.equal(ev1.start.dateTime, '2026-12-10T08:30:00+07:00');
    assert.equal(ev1.end.dateTime, '2026-12-10T10:00:00+07:00');
    assert.equal(ev1.start.timeZone, 'Asia/Ho_Chi_Minh');
    assert.deepEqual(ev1.reminders, {
      useDefault: false,
      overrides: [{ method: 'popup', minutes: 30 }]
    });
    assert.match(ev1.description, /https:\/\/www\.google\.com\/maps\//);
    assert.match(ev1.description, /65[.,]000/);

    // Midnight crossover: starts 2026-12-10 23:15, ends 2026-12-11 01:00
    assert.equal(evNight.start.dateTime, '2026-12-10T23:15:00+07:00');
    assert.equal(evNight.end.dateTime, '2026-12-11T01:00:00+07:00');
    assert.match(evNight.description, /Gọi thêm xương tủy/);

    // Day 2 parsed from time_slot
    assert.equal(evDay2.start.dateTime, '2026-12-11T09:00:00+07:00');
    assert.equal(evDay2.end.dateTime, '2026-12-11T10:45:00+07:00');

    // Privacy invariant: zero trace of home/start/end address or private coordinates
    const serialized = JSON.stringify(plan);
    assert.equal(serialized.includes('456 Hẻm Nhà Riêng'), false);
    assert.equal(serialized.includes('789 Chung Cư Cá Nhân'), false);
    assert.equal(serialized.includes('10.784321'), false);
    assert.equal(serialized.includes('106.681234'), false);
    assert.equal(serialized.includes('10.801122'), false);
    assert.equal(serialized.includes('106.712233'), false);
  }

  // No travel_date -> falls back to tomorrow in Asia/Ho_Chi_Minh
  // 2026-12-30T20:00:00Z is 2026-12-31 03:00 in Ho Chi Minh City -> tomorrow is 2027-01-01!
  const fixedNow = new Date('2026-12-30T20:00:00Z');
  const flexPlan = buildGoogleCalendarPlan(
    { id: 'flex-trip', title: 'Chuyến Linh Hoạt', travel_date: null },
    [stops[0]],
    { lang: 'vi', now: fixedNow }
  );
  assert.equal(flexPlan.startDate, '2027-01-01');
  assert.equal(flexPlan.events[0].start.dateTime, '2027-01-01T08:30:00+07:00');
  assert.equal(buildGoogleCalendarOpenUrl('2027-01-05'), 'https://calendar.google.com/calendar/r/day/2027/1/5');

  // Break-UI guard: extreme 350-char trip title is capped cleanly to <= 200 chars for Google Calendar API
  const hugePlan = buildGoogleCalendarPlan(
    { id: 'huge-title', title: 'S'.repeat(350), travel_date: '2026-12-10' },
    [{ day_number: 1, order_index: 1, place_name: 'P'.repeat(700) }],
    { lang: 'vi' }
  );
  assert.equal(hugePlan.calendar.summary.length, 200);
  assert.equal(hugePlan.events[0].summary.length, 500);
});

test('event id strictly obeys Google Calendar base32hex charset [a-v0-9] and length 5..1024', () => {
  const validIdRe = /^[a-v0-9]{5,1024}$/;
  const trickyIds = [
    '550e8400-e29b-41d4-a716-446655440000',
    'trip_WITH_UPPER_WXYZ-999!@#',
    'chuyến-đi-sài-gòn-🍜-2026',
    '',
    null,
    'x'.repeat(600)
  ];

  for (const tripId of trickyIds) {
    const id1 = buildGoogleCalendarEventId(tripId, 1, 1);
    const id2 = buildGoogleCalendarEventId(tripId, 1, 2);
    const idDay2 = buildGoogleCalendarEventId(tripId, 2, 1);
    assert.match(id1, validIdRe, `Invalid event id for ${tripId}: ${id1}`);
    assert.match(id2, validIdRe);
    assert.match(idDay2, validIdRe);
    assert.notEqual(id1, id2);
    assert.notEqual(id1, idDay2);
    // Deterministic across calls
    assert.equal(id1, buildGoogleCalendarEventId(tripId, 1, 1));
  }

  // Long IDs differing only at the end still hash to distinct event IDs
  const longA = `${'a'.repeat(300)}-first`;
  const longB = `${'a'.repeat(300)}-second`;
  assert.notEqual(
    buildGoogleCalendarEventId(longA, 1, 1),
    buildGoogleCalendarEventId(longB, 1, 1)
  );
});

test('OAuth scope, synchronous requestAccessToken (Safari guard), double-click guard, and token never written to localStorage', async (t) => {
  _setGoogleCalendarTimingForTests({ timeoutMs: 2000, retryDelaysMs: [5, 10, 15] });
  t.after(() => {
    _setGoogleCalendarTimingForTests(null);
    clearGoogleCalendarMemoryToken();
  });

  const storage = createMemoryStorage();
  const { googleObj, calls, token } = makeFakeGoogleOAuth();

  const apiCalls = [];
  const fetchImpl = async (url, opts) => {
    apiCalls.push({ url, method: opts.method, headers: opts.headers, body: opts.body ? JSON.parse(opts.body) : null });
    if (opts.method === 'POST' && url.endsWith('/calendars')) {
      // Right when calendar is created, before events are sent, nothing yet in storage; right after response, calendarId is saved.
      return jsonResponse({ id: 'cal-sync-1', summary: 'Saigon' });
    }
    if (opts.method === 'POST' && url.endsWith('/events')) {
      // At the moment the FIRST event is inserted, calendarId MUST ALREADY be saved in localStorage!
      assert.equal(readStoredGoogleCalendarRecord('trip-sync-1', storage)?.calendarId, 'cal-sync-1');
      return jsonResponse({ id: JSON.parse(opts.body).id, status: 'confirmed' });
    }
    return jsonResponse({});
  };

  const trip = { id: 'trip-sync-1', title: 'Saigon Sync', travel_date: '2026-12-15' };
  const items = [
    { day_number: 1, order_index: 1, place_name: 'Stop A', start_time: '08:00', end_time: '09:00' }
  ];

  // Call syncTripToGoogleCalendar -> requestAccessToken MUST have already fired synchronously!
  const p1 = syncTripToGoogleCalendar({
    trip,
    items,
    lang: 'en',
    clientId: 'test-client.apps.googleusercontent.com',
    storage,
    fetchImpl,
    googleObj
  });

  assert.equal(calls.length, 2, 'initTokenClient + requestAccessToken must run synchronously before Promise settles');
  assert.equal(calls[0].cfg.scope, 'https://www.googleapis.com/auth/calendar.app.created');
  assert.equal(calls[0].cfg.include_granted_scopes, false);

  // Double click while first sync is in-flight -> immediately returns busy without opening a 2nd popup
  const p2 = syncTripToGoogleCalendar({
    trip,
    items,
    lang: 'en',
    clientId: 'test-client.apps.googleusercontent.com',
    storage,
    fetchImpl,
    googleObj
  });
  const res2 = await p2;
  assert.equal(res2.reason, 'busy');
  assert.equal(calls.length, 2, 'Double click must not call requestAccessToken twice');

  const res1 = await p1;
  assert.equal(res1.ok, true);
  assert.equal(res1.mode, 'created');
  assert.equal(res1.calendarId, 'cal-sync-1');
  assert.equal(hasStoredGoogleCalendar('trip-sync-1', storage), true);

  // Security check: OAuth token MUST NEVER appear anywhere in localStorage
  for (const [k, v] of storage._map.entries()) {
    assert.equal(k.includes(token), false);
    assert.equal(v.includes(token), false);
    assert.equal(v.includes('ya29.'), false);
  }
});

test('click again updates events, deletes removed stops, and recreates calendar on 404 / foreign 403', async (t) => {
  _setGoogleCalendarTimingForTests({ timeoutMs: 2000, retryDelaysMs: [5, 10, 15] });
  clearGoogleCalendarMemoryToken();
  t.after(() => {
    _setGoogleCalendarTimingForTests(null);
    clearGoogleCalendarMemoryToken();
  });

  const storage = createMemoryStorage();
  const { googleObj, calls } = makeFakeGoogleOAuth({ token: 'ya29.mem_session_tok' });

  // Fake Google Calendar server state
  const calendars = new Map();
  let calCounter = 0;

  const fetchImpl = async (url, opts) => {
    const u = new URL(url);
    const parts = u.pathname.replace('/calendar/v3', '').split('/').filter(Boolean);

    // POST /calendars
    if (opts.method === 'POST' && parts.length === 1 && parts[0] === 'calendars') {
      calCounter += 1;
      const id = `gcal-${calCounter}`;
      calendars.set(id, { meta: JSON.parse(opts.body), events: new Map() });
      return jsonResponse({ id, ...JSON.parse(opts.body) });
    }

    const calId = decodeURIComponent(parts[1] || '');
    const cal = calendars.get(calId);
    if (!cal) {
      return jsonResponse({ error: { code: 404, message: 'Not Found' } }, 404);
    }
    if (cal.foreignAccount) {
      return jsonResponse(
        { error: { code: 403, errors: [{ reason: 'forbidden' }], message: 'Forbidden' } },
        403
      );
    }

    // PATCH /calendars/:id
    if (opts.method === 'PATCH' && parts.length === 2) {
      cal.meta = { ...cal.meta, ...JSON.parse(opts.body) };
      return jsonResponse({ id: calId, ...cal.meta });
    }

    // GET /calendars/:id/events
    if (opts.method === 'GET' && parts.length === 3 && parts[2] === 'events') {
      return jsonResponse({ items: Array.from(cal.events.values()) });
    }

    // POST /calendars/:id/events
    if (opts.method === 'POST' && parts.length === 3 && parts[2] === 'events') {
      const ev = JSON.parse(opts.body);
      cal.events.set(ev.id, ev);
      return jsonResponse(ev);
    }

    // PUT /calendars/:id/events/:eventId
    if (opts.method === 'PUT' && parts.length === 4 && parts[2] === 'events') {
      const evId = decodeURIComponent(parts[3]);
      const ev = JSON.parse(opts.body);
      cal.events.set(evId, ev);
      return jsonResponse(ev);
    }

    // DELETE /calendars/:id/events/:eventId
    if (opts.method === 'DELETE' && parts.length === 4 && parts[2] === 'events') {
      const evId = decodeURIComponent(parts[3]);
      cal.events.delete(evId);
      return jsonResponse(null, 204);
    }

    return jsonResponse({}, 400);
  };

  const trip = { id: 'trip-idem', title: 'Sài Gòn 2 Ngày', travel_date: '2026-12-20' };
  const initialStops = [
    { day_number: 1, order_index: 1, place_name: 'Dinh Độc Lập', start_time: '08:30', end_time: '10:00' },
    { day_number: 1, order_index: 2, place_name: 'Chợ Bến Thành', start_time: '10:30', end_time: '12:00' },
    { day_number: 2, order_index: 1, place_name: 'Bảo tàng Mỹ thuật', start_time: '09:00', end_time: '11:00' }
  ];

  // 1. First sync creates gcal-1 with 3 events
  const first = await syncTripToGoogleCalendar({
    trip,
    items: initialStops,
    lang: 'vi',
    clientId: 'cid.apps.googleusercontent.com',
    storage,
    fetchImpl,
    googleObj
  });
  assert.equal(first.ok, true);
  assert.equal(first.mode, 'created');
  assert.equal(first.calendarId, 'gcal-1');
  assert.equal(calendars.size, 1);
  assert.equal(calendars.get('gcal-1').events.size, 3);

  // 2. Second sync: Stop 2 renamed, Stop 3 removed -> updates gcal-1 in-place (reuses memory token, 0 new popups!)
  const updatedStops = [
    { day_number: 1, order_index: 1, place_name: 'Dinh Độc Lập', start_time: '08:30', end_time: '10:00' },
    { day_number: 1, order_index: 2, place_name: 'Bưu điện Thành phố', start_time: '10:30', end_time: '12:00' }
  ];
  const second = await syncTripToGoogleCalendar({
    trip: { ...trip, title: 'Sài Gòn Đổi Điểm' },
    items: updatedStops,
    lang: 'vi',
    clientId: 'cid.apps.googleusercontent.com',
    storage,
    fetchImpl,
    googleObj
  });
  assert.equal(second.ok, true);
  assert.equal(second.mode, 'updated');
  assert.equal(second.calendarId, 'gcal-1');
  assert.equal(calendars.size, 1, 'Must not create duplicate calendar');
  assert.equal(calls.length, 2, 'Valid in-memory token reused without reopening OAuth popup');
  assert.equal(calendars.get('gcal-1').meta.summary, 'Sài Gòn Đổi Điểm');
  assert.equal(calendars.get('gcal-1').events.size, 2, 'Removed stop must be deleted from calendar');
  const summaries = Array.from(calendars.get('gcal-1').events.values()).map((e) => e.summary);
  assert.deepEqual(summaries, ['Dinh Độc Lập', 'Bưu điện Thành phố']);

  // 3. User deletes gcal-1 in Google Calendar UI (404) -> clicking again recreates gcal-2 cleanly
  calendars.delete('gcal-1');
  const third = await syncTripToGoogleCalendar({
    trip,
    items: updatedStops,
    lang: 'vi',
    clientId: 'cid.apps.googleusercontent.com',
    storage,
    fetchImpl,
    googleObj
  });
  assert.equal(third.ok, true);
  assert.equal(third.mode, 'created');
  assert.equal(third.calendarId, 'gcal-2');
  assert.equal(readStoredGoogleCalendarRecord('trip-idem', storage)?.calendarId, 'gcal-2');
  assert.equal(calendars.get('gcal-2').events.size, 2);

  // 4. Calendar belongs to another Google account (403 non-rate-limit) -> creates gcal-3 cleanly
  calendars.get('gcal-2').foreignAccount = true;
  const fourth = await syncTripToGoogleCalendar({
    trip,
    items: updatedStops,
    lang: 'vi',
    clientId: 'cid.apps.googleusercontent.com',
    storage,
    fetchImpl,
    googleObj
  });
  assert.equal(fourth.ok, true);
  assert.equal(fourth.calendarId, 'gcal-3');
});

test('retries on 429 and 403 rateLimitExceeded, enforces concurrency <= 3, and resumes missing stops after mid-way failure', async (t) => {
  _setGoogleCalendarTimingForTests({ timeoutMs: 2000, retryDelaysMs: [5, 10, 15] });
  clearGoogleCalendarMemoryToken();
  t.after(() => {
    _setGoogleCalendarTimingForTests(null);
    clearGoogleCalendarMemoryToken();
  });

  const storage = createMemoryStorage();
  const { googleObj } = makeFakeGoogleOAuth({ token: 'ya29.retry_tok' });

  const serverEvents = new Map();
  let activeInFlight = 0;
  let maxObservedConcurrency = 0;
  let stop2RateLimitLeft = 2; // Fails twice with 429 / 403 rateLimitExceeded, succeeds on 3rd try
  let blockStop4 = true; // Fails all 4 attempts (1 + 3 retries) on run 1, succeeds on run 2
  let stop4AttemptsRun1 = 0;
  let calendarCreates = 0;

  const stops = Array.from({ length: 6 }, (_, idx) => ({
    day_number: 1,
    order_index: idx + 1,
    place_name: `Điểm ${idx + 1}`,
    start_time: `0${8 + idx}:00`,
    end_time: `0${9 + idx}:00`
  }));
  const trip = { id: 'trip-partial', title: 'Sài Gòn 6 Điểm', travel_date: '2026-12-22' };
  const stop2Id = buildGoogleCalendarEventId(trip.id, 1, 2);
  const stop4Id = buildGoogleCalendarEventId(trip.id, 1, 4);

  const fetchImpl = async (url, opts) => {
    activeInFlight += 1;
    maxObservedConcurrency = Math.max(maxObservedConcurrency, activeInFlight);
    await new Promise((r) => setTimeout(r, 8));
    try {
      if (opts.method === 'POST' && url.endsWith('/calendars')) {
        calendarCreates += 1;
        return jsonResponse({ id: 'cal-partial-1', summary: trip.title });
      }
      if (opts.method === 'PATCH') {
        return jsonResponse({ id: 'cal-partial-1', summary: trip.title });
      }
      if (opts.method === 'GET' && url.includes('/events')) {
        return jsonResponse({ items: Array.from(serverEvents.values()) });
      }
      if (opts.method === 'POST' && url.endsWith('/events')) {
        const body = JSON.parse(opts.body);
        if (body.id === stop2Id && stop2RateLimitLeft > 0) {
          stop2RateLimitLeft -= 1;
          if (stop2RateLimitLeft === 1) {
            return jsonResponse({ error: { code: 429, message: 'Too Many Requests' } }, 429);
          }
          return jsonResponse(
            { error: { code: 403, errors: [{ reason: 'rateLimitExceeded' }] } },
            403
          );
        }
        if (body.id === stop4Id && blockStop4) {
          stop4AttemptsRun1 += 1;
          return jsonResponse({ error: { code: 503, message: 'Backend Error' } }, 503);
        }
        serverEvents.set(body.id, body);
        return jsonResponse(body);
      }
      return jsonResponse({});
    } finally {
      activeInFlight -= 1;
    }
  };

  // Run 1: Stop 2 recovers via retry, Stop 4 fails after 1 initial + 3 retries = 4 attempts.
  const progressLog = [];
  const run1 = await syncTripToGoogleCalendar({
    trip,
    items: stops,
    lang: 'vi',
    onProgress: (p) => progressLog.push(`${p.completed}/${p.total}`),
    clientId: 'cid.apps.googleusercontent.com',
    storage,
    fetchImpl,
    googleObj
  });

  assert.equal(maxObservedConcurrency <= 3, true, `Expected concurrency <= 3, got ${maxObservedConcurrency}`);
  assert.equal(stop2RateLimitLeft, 0, '429 + 403 rateLimitExceeded must be retried and succeed');
  assert.equal(stop4AttemptsRun1, 4, '1 initial attempt + max 3 retries = 4 total attempts');
  assert.equal(run1.ok, false);
  assert.equal(run1.reason, 'partial_failure');
  assert.equal(run1.completed, 5);
  assert.equal(run1.total, 6);
  assert.equal(calendarCreates, 1);
  // Calendar ID is saved for resume, while completedOnce is still false so button keeps "Add" label
  assert.equal(readStoredGoogleCalendarRecord(trip.id, storage)?.calendarId, 'cal-partial-1');
  assert.equal(hasStoredGoogleCalendar(trip.id, storage), false);

  // Run 2: Unblock stop 4 and click again -> reuses cal-partial-1 and ONLY inserts missing stop 4!
  blockStop4 = false;
  const run2Writes = [];
  const fetchImplRun2 = async (url, opts) => {
    if (opts.method === 'POST' || opts.method === 'PUT' || opts.method === 'DELETE') {
      run2Writes.push({ method: opts.method, url, id: opts.body ? JSON.parse(opts.body).id : null });
    }
    return fetchImpl(url, opts);
  };

  const run2 = await syncTripToGoogleCalendar({
    trip,
    items: stops,
    lang: 'vi',
    clientId: 'cid.apps.googleusercontent.com',
    storage,
    fetchImpl: fetchImplRun2,
    googleObj
  });

  assert.equal(run2.ok, true);
  assert.equal(run2.completed, 6);
  assert.equal(run2.total, 6);
  assert.equal(calendarCreates, 1, 'Resume must not create a second calendar');
  assert.deepEqual(
    run2Writes.map((w) => `${w.method}:${w.id}`),
    [`POST:${stop4Id}`],
    'Resume should only insert the missing stop'
  );
  assert.equal(serverEvents.size, 6);
  assert.equal(hasStoredGoogleCalendar(trip.id, storage), true);
});

test('logout wipeOfflineUserSession clears saved Google Calendar IDs and in-memory OAuth token', async (t) => {
  const prevWin = globalThis.window;
  const prevLs = globalThis.localStorage;
  const ls = createMemoryStorage();
  globalThis.localStorage = ls;
  globalThis.window = { localStorage: ls };

  t.after(() => {
    clearStoredGoogleCalendars(ls);
    globalThis.window = prevWin;
    globalThis.localStorage = prevLs;
  });

  const { googleObj, calls } = makeFakeGoogleOAuth({ token: 'ya29.logout_wipe_tok' });
  const fetchImpl = async (url, opts) => {
    if (opts.method === 'POST' && url.endsWith('/calendars')) {
      return jsonResponse({ id: 'cal-user-a' });
    }
    return jsonResponse({ id: 'ev-1' });
  };

  const res = await syncTripToGoogleCalendar({
    trip: { id: 'trip-u1', title: 'User A Trip', travel_date: '2026-12-24' },
    items: [{ day_number: 1, order_index: 1, place_name: 'Stop 1' }],
    clientId: 'cid.apps.googleusercontent.com',
    storage: ls,
    fetchImpl,
    googleObj
  });
  assert.equal(res.ok, true);
  assert.equal(hasStoredGoogleCalendar('trip-u1', ls), true);
  assert.equal(calls.length, 2);

  // User logs out of the website -> calendar IDs in localStorage AND in-memory OAuth token MUST be wiped!
  await wipeOfflineUserSession();
  assert.equal(hasStoredGoogleCalendar('trip-u1', ls), false);
  assert.equal(readStoredGoogleCalendarRecord('trip-u1', ls), null);

  // Next sync must request a fresh OAuth token because memory token was wiped on logout
  await syncTripToGoogleCalendar({
    trip: { id: 'trip-u1', title: 'User B Trip', travel_date: '2026-12-24' },
    items: [{ day_number: 1, order_index: 1, place_name: 'Stop 1' }],
    clientId: 'cid.apps.googleusercontent.com',
    storage: ls,
    fetchImpl,
    googleObj
  });
  assert.equal(calls.length, 4, 'Memory token must be cleared on logout so next user re-authenticates');
});

test('OAuth popup_closed, access_denied, popup_failed_to_open, and 15s request timeout are classified accurately', async (t) => {
  clearGoogleCalendarMemoryToken();
  t.after(() => {
    _setGoogleCalendarTimingForTests(null);
    clearGoogleCalendarMemoryToken();
  });

  const baseArgs = {
    trip: { id: 'trip-err', title: 'Test' },
    items: [{ day_number: 1, order_index: 1, place_name: 'A' }],
    clientId: 'cid.apps.googleusercontent.com',
    storage: createMemoryStorage(),
    fetchImpl: async () => jsonResponse({})
  };

  const closed = await syncTripToGoogleCalendar({
    ...baseArgs,
    googleObj: makeFakeGoogleOAuth({ errorType: 'popup_closed' }).googleObj
  });
  assert.equal(closed.ok, false);
  assert.equal(closed.reason, 'cancelled');

  const denied = await syncTripToGoogleCalendar({
    ...baseArgs,
    googleObj: makeFakeGoogleOAuth({ error: 'access_denied' }).googleObj
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.reason, 'cancelled');

  const blocked = await syncTripToGoogleCalendar({
    ...baseArgs,
    googleObj: makeFakeGoogleOAuth({ errorType: 'popup_failed_to_open' }).googleObj
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, 'popup_blocked');

  // Request timeout enforcement
  _setGoogleCalendarTimingForTests({ timeoutMs: 30, retryDelaysMs: [5, 5, 5] });
  const hangingFetch = (_url, opts) =>
    new Promise((_, reject) => {
      opts?.signal?.addEventListener('abort', () => {
        const err = new Error('Aborted');
        err.name = 'AbortError';
        reject(err);
      });
    });
  const timedOut = await syncTripToGoogleCalendar({
    ...baseArgs,
    fetchImpl: hangingFetch,
    googleObj: makeFakeGoogleOAuth({ token: 'ya29.timeout_tok' }).googleObj
  });
  assert.equal(timedOut.ok, false);
  assert.equal(timedOut.reason, 'api_error');
});

test('Service Worker never intercepts or caches requests to www.googleapis.com or accounts.google.com', async () => {
  const buckets = new Map();
  const caches = {
    async open(name) {
      if (!buckets.has(name)) buckets.set(name, new Map());
      const b = buckets.get(name);
      return {
        match: async (k) => b.get(typeof k === 'string' ? k : k.url) || null,
        put: async (k, v) => b.set(typeof k === 'string' ? k : k.url, v),
        delete: async (k) => b.delete(typeof k === 'string' ? k : k.url)
      };
    },
    keys: async () => Array.from(buckets.keys()),
    delete: async (name) => buckets.delete(name)
  };

  const listeners = {};
  const self = {
    location: { origin: 'https://website-ai-travel.vercel.app' },
    addEventListener: (type, fn) => {
      listeners[type] = fn;
    },
    skipWaiting: async () => {},
    clients: { claim: async () => {} },
    registration: { unregister: async () => true }
  };

  const swCode = buildServiceWorkerSource({
    buildId: 't272-check',
    shellUrls: ['/index.html']
  });
  runInNewContext(swCode, {
    self,
    caches,
    fetch: async () => new Response('should-not-be-called-by-sw'),
    URL,
    Request,
    Response,
    AbortController,
    setTimeout,
    clearTimeout
  });

  const probeUrls = [
    ['GET', 'https://www.googleapis.com/calendar/v3/calendars/cal-1/events'],
    ['POST', 'https://www.googleapis.com/calendar/v3/calendars'],
    ['PUT', 'https://www.googleapis.com/calendar/v3/calendars/cal-1/events/ev-1'],
    ['DELETE', 'https://www.googleapis.com/calendar/v3/calendars/cal-1/events/ev-1'],
    ['GET', 'https://googleapis.com/calendar/v3/users/me/calendarList/cal-1'],
    ['GET', 'https://accounts.google.com/gsi/client']
  ];

  for (const [method, targetUrl] of probeUrls) {
    let intercepted = false;
    const req = new Request(targetUrl, { method });
    listeners.fetch({
      request: req,
      respondWith() {
        intercepted = true;
      },
      waitUntil() {}
    });
    assert.equal(intercepted, false, `Service Worker must NOT intercept ${method} ${targetUrl}`);
  }
  assert.equal(buckets.size, 0, 'Service Worker must NOT open or populate any cache for Google APIs');
});

test('CI guard: googleCalendar.js is only dynamically imported and inAppBrowser list is not duplicated', () => {
  const walk = (dir) => {
    const out = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) out.push(...walk(full));
      else if (/\.(js|jsx)$/.test(entry.name)) out.push(full);
    }
    return out;
  };

  const srcFiles = walk(path.join(CLIENT_DIR, 'src'));
  const staticImports = [];
  let dynamicImportCount = 0;

  for (const file of srcFiles) {
    const rel = path.relative(CLIENT_DIR, file).replace(/\\/g, '/');
    const content = readFileSync(file, 'utf8');
    if (/^\s*import\s+[^('"]*googleCalendar\.js/m.test(content)) {
      staticImports.push(rel);
    }
    if (/import\(\s*['"][^'"]*googleCalendar\.js['"]\s*\)/.test(content)) {
      dynamicImportCount += 1;
    }
  }

  assert.deepEqual(staticImports, [], 'googleCalendar.js must never be statically imported in client/src');
  assert.ok(dynamicImportCount >= 1, 'ItineraryPanel must dynamically import googleCalendar.js');

  const tripPdfSrc = readFileSync(path.join(CLIENT_DIR, 'src/lib/tripPdf.js'), 'utf8');
  assert.doesNotMatch(tripPdfSrc, /const IN_APP_PATTERNS\b/, 'IN_APP_PATTERNS must come from shared inAppBrowser.js');
  assert.equal(
    detectInAppBrowser({
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) Mobile/15E148 Zalo/24.06.01'
    }).appName,
    'Zalo'
  );
});
