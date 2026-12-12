import test from 'node:test';
import assert from 'node:assert/strict';

const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SESSION_KEY = 'saigon_guide_session_id';

function createMemoryStorage() {
  const store = new Map();
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
  };
}

globalThis.localStorage = createMemoryStorage();

const { getSessionId } = await import('../src/lib/auth.js');
const { api, setUseBackend } = await import('../src/lib/api.js');

test('getSessionId returns a valid UUID v4 and reuses the same value', () => {
  globalThis.localStorage.clear();

  const first = getSessionId();
  assert.match(first, UUID_V4_RE);
  assert.equal(globalThis.localStorage.getItem(SESSION_KEY), first);

  const second = getSessionId();
  assert.equal(second, first);
});

test('getSessionId falls back to an in-memory UUID v4 when localStorage throws', () => {
  const prevStorage = globalThis.localStorage;
  globalThis.localStorage = {
    getItem() {
      throw new Error('Storage disabled');
    },
    setItem() {
      throw new Error('Storage disabled');
    },
    removeItem() {
      throw new Error('Storage disabled');
    },
  };

  try {
    const first = getSessionId();
    assert.match(first, UUID_V4_RE);
    const second = getSessionId();
    assert.equal(second, first);
  } finally {
    globalThis.localStorage = prevStorage;
  }
});

test('request sends x-session-id on /api/v1/trips, /api/v1/auth/, /api/v1/billing, and AI endpoints, but not /api/v1/places', async () => {
  globalThis.localStorage.clear();
  setUseBackend(true);

  const expectedSessionId = getSessionId();
  const captured = [];
  const originalFetch = globalThis.fetch;
  const originalWindow = globalThis.window;

  globalThis.fetch = async (url, options = {}) => {
    captured.push({ url, headers: options.headers || {} });
    if (String(url).includes('/api/v1/trips/')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ trip: { id: 'trip-123', title: 'Test' }, itinerary_items: [] }),
      };
    }
    if (String(url).includes('/api/v1/auth/')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ user: { id: 'user-1', username: 'tester' } }),
      };
    }
    if (String(url).includes('/api/v1/places/')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ total: 0, results: [] }),
      };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ summary: 'ok' }),
    };
  };

  try {
    // 1. /api/v1/trips/... without token -> has x-session-id
    await api.getTrip('trip-123');
    const tripCall = captured.at(-1);
    assert.ok(tripCall.url.endsWith('/api/v1/trips/trip-123'));
    assert.equal(tripCall.headers['x-session-id'], expectedSessionId);

    // 2. /api/v1/auth/... while signed in -> x-session-id, and no Authorization even if an old
    //    pre-cookie token is still in storage (T-227: the session is the httpOnly cookie)
    globalThis.window = { localStorage: globalThis.localStorage };
    globalThis.localStorage.setItem('hcmc_auth_token', 'jwt-test-token');
    globalThis.localStorage.setItem('hcmc_session_hint', '1');
    await api.getMe();
    const authCall = captured.at(-1);
    assert.ok(authCall.url.endsWith('/api/v1/auth/me'));
    assert.equal('Authorization' in authCall.headers, false);
    assert.equal(authCall.headers['x-session-id'], expectedSessionId);
    globalThis.localStorage.removeItem('hcmc_auth_token');
    globalThis.localStorage.removeItem('hcmc_session_hint');

    // 3. /api/v1/places/... -> NO x-session-id
    await api.searchPlaces({ q: 'Dinh', limit: 5 });
    const placesCall = captured.at(-1);
    assert.ok(placesCall.url.includes('/api/v1/places/search'));
    assert.equal(placesCall.headers['x-session-id'], undefined);
    assert.equal('x-session-id' in placesCall.headers, false);

    // 4. AI endpoint via postAiRequest -> MUST send x-session-id for guest quota tracking
    await api.suggestTripConcept({ days: 2 });
    const aiCall = captured.at(-1);
    assert.ok(aiCall.url.endsWith('/api/v1/ai/concept'));
    assert.equal(aiCall.headers['x-session-id'], expectedSessionId);

    // 5. Billing endpoint via request -> MUST send x-session-id
    await api.getBillingMe();
    const billingCall = captured.at(-1);
    assert.ok(billingCall.url.endsWith('/api/v1/billing/me'));
    assert.equal(billingCall.headers['x-session-id'], expectedSessionId);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalWindow === undefined) {
      delete globalThis.window;
    } else {
      globalThis.window = originalWindow;
    }
    setUseBackend(null);
  }
});

test('T-069b: notification calls send x-session-id for guests; offline mode never fetches', async () => {
  globalThis.localStorage.clear();
  const expectedSessionId = getSessionId();
  const captured = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    captured.push({ url: String(url), method: options.method, headers: options.headers || {} });
    if (String(url).includes('/system/status')) {
      return { ok: true, status: 200, json: async () => ({ ai: { state: 'ok', since: null, last_error_kind: 'none' } }) };
    }
    return { ok: true, status: 200, json: async () => ({ items: [], total: 0, unread_count: 0, limit: 30, offset: 0, has_more: false, updated: 0 }) };
  };
  try {
    setUseBackend(true);
    await api.listNotifications({ limit: 30 });
    await api.markNotificationRead('abc/1');
    await api.markAllNotificationsRead();
    await api.getSystemStatus();
    assert.match(captured[0].url, /\/api\/v1\/notifications\?limit=30&offset=0$/);
    assert.match(captured[1].url, /\/api\/v1\/notifications\/abc%2F1\/read$/);
    assert.equal(captured[1].method, 'POST');
    assert.match(captured[2].url, /\/api\/v1\/notifications\/read-all$/);
    for (const call of captured.slice(0, 3)) {
      assert.equal(call.headers['x-session-id'], expectedSessionId);
    }
    assert.match(captured[3].url, /\/api\/v1\/system\/status$/);

    captured.length = 0;
    setUseBackend(false);
    assert.equal((await api.listNotifications()).unread_count, 0);
    assert.equal(await api.getSystemStatus(), null);
    assert.equal(captured.length, 0);
  } finally {
    globalThis.fetch = originalFetch;
    setUseBackend(null);
  }
});
