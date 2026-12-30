// T-269 unit & CI-guard suite: offline itinerary storage, SW lifecycle/privacy/kill-switch,
// sleeping-server/timeout fallback, multi-user isolation, and A4 PDF print preparation.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { registerHooks } from 'node:module';
import { runInNewContext } from 'node:vm';

import { loadLocaleDictionary } from '../src/i18n/localeTag.js';
import {
  OFFLINE_SCOPE_KEY,
  getActiveOfflineScope,
  syncOfflineAuthUser,
  wipeOfflineUserSession
} from '../src/lib/offlineScope.js';
import {
  checkRemoteSwConfig,
  shouldReloadOnChunkError,
  unregisterAllServiceWorkersAndCaches
} from '../src/lib/swRegistration.js';
import {
  buildServiceWorkerSource,
  computeSwBuildId,
  shouldIncludeInSwShell
} from '../src/lib/swScript.js';
import {
  MAX_OFFLINE_TRIPS,
  PHOTO_STORE_NAME,
  TRIP_PHOTO_CACHE_NAME,
  TRIP_STORE_NAME,
  _setOfflineStoreEnvForTests,
  cacheTripThumbnails,
  clearAllOfflineTrips,
  listOfflineTrips,
  readOfflineTrip,
  reconcileOfflineTripList,
  saveOfflineTrip,
  shouldUseOfflineFallback
} from '../src/lib/tripOfflineStore.js';
import {
  buildSuggestedPdfTitle,
  detectPrintCapability,
  groupPdfDays,
  sanitizeTripForPdf,
  waitForPrintAssets
} from '../src/lib/tripPdf.js';

function createMemoryStorage({ throwOnWrite = false } = {}) {
  const map = new Map();
  return {
    get length() {
      return map.size;
    },
    key(idx) {
      return Array.from(map.keys())[idx] ?? null;
    },
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      if (throwOnWrite) {
        const err = new Error('QuotaExceededError');
        err.name = 'QuotaExceededError';
        throw err;
      }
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

function createFakeIndexedDb({ failFirstWriteWithQuota = false } = {}) {
  const stores = new Map();
  let quotaFailuresLeft = failFirstWriteWithQuota ? 1 : 0;

  const db = {
    objectStoreNames: {
      contains: (name) => stores.has(name)
    },
    createObjectStore(name, { keyPath }) {
      const data = new Map();
      stores.set(name, { keyPath, data });
      return {};
    },
    close() {},
    transaction(storeName, mode) {
      const entry = stores.get(storeName);
      if (!entry) throw new Error(`Missing store ${storeName}`);
      const ops = [];
      const tx = {
        oncomplete: null,
        onerror: null,
        onabort: null,
        error: null,
        objectStore() {
          return {
            getAll() {
              const req = { onsuccess: null, onerror: null, result: null };
              queueMicrotask(() => {
                req.result = Array.from(entry.data.values()).map((v) => structuredClone(v));
                req.onsuccess?.();
              });
              return req;
            },
            get(key) {
              const req = { onsuccess: null, onerror: null, result: null };
              queueMicrotask(() => {
                const hit = entry.data.get(String(key));
                req.result = hit ? structuredClone(hit) : undefined;
                req.onsuccess?.();
              });
              return req;
            },
            put(val) {
              ops.push(() => entry.data.set(String(val[entry.keyPath]), structuredClone(val)));
            },
            delete(key) {
              ops.push(() => entry.data.delete(String(key)));
            },
            clear() {
              ops.push(() => entry.data.clear());
            }
          };
        }
      };

      if (mode === 'readwrite') {
        queueMicrotask(() => {
          if (quotaFailuresLeft > 0) {
            quotaFailuresLeft -= 1;
            const err = new Error('QuotaExceededError');
            err.name = 'QuotaExceededError';
            tx.error = err;
            tx.onerror?.();
            return;
          }
          for (const op of ops) op();
          tx.oncomplete?.();
        });
      }
      return tx;
    }
  };

  return {
    _stores: stores,
    open() {
      const req = {
        result: db,
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
        onblocked: null
      };
      queueMicrotask(() => {
        if (!stores.has(TRIP_STORE_NAME) || !stores.has(PHOTO_STORE_NAME)) {
          req.onupgradeneeded?.();
        }
        req.onsuccess?.();
      });
      return req;
    }
  };
}

function createFakeCaches() {
  const buckets = new Map();
  return {
    _buckets: buckets,
    async open(name) {
      if (!buckets.has(name)) buckets.set(name, new Map());
      const bucket = buckets.get(name);
      return {
        async match(reqOrUrl) {
          const key = typeof reqOrUrl === 'string' ? reqOrUrl : reqOrUrl.url;
          return bucket.get(key) || null;
        },
        async put(reqOrUrl, response) {
          const key = typeof reqOrUrl === 'string' ? reqOrUrl : reqOrUrl.url;
          bucket.set(key, response);
        },
        async delete(reqOrUrl) {
          const key = typeof reqOrUrl === 'string' ? reqOrUrl : reqOrUrl.url;
          return bucket.delete(key);
        }
      };
    },
    async keys() {
      return Array.from(buckets.keys());
    },
    async delete(name) {
      return buckets.delete(name);
    }
  };
}

function makeSampleTrip(id, title = `Chuyến ${id}`) {
  return {
    trip: {
      id,
      title,
      days: 3,
      budget: 4_500_000,
      member_count: 2,
      transport_mode: 'grab_bike',
      travel_date: '2026-12-20',
      start_location: '123 Đường Nhà Riêng Bí Mật, Quận 3',
      start_lat: 10.78123,
      start_lng: 106.68987,
      special_notes: 'Ít cay, ưu tiên quán địa phương',
      cover_photo: `https://lh3.googleusercontent.com/cover-${id}=w800-h600-k-no`,
      created_at: '2026-12-01T10:00:00Z'
    },
    itinerary_items: [
      {
        day_number: 1,
        order_index: 1,
        place_id: 'p1',
        place_name: 'Dinh Độc Lập',
        address: '135 Nam Kỳ Khởi Nghĩa, Quận 1',
        district: 'Quận 1',
        latitude: 10.777,
        longitude: 106.6953,
        start_time: '08:30',
        end_time: '10:00',
        time_slot: '08:30 - 10:00',
        estimated_cost: 65_000,
        description: 'Di tích lịch sử trung tâm Sài Gòn.',
        photo_url: `https://lh3.googleusercontent.com/p1-${id}=w800-h600-k-no`,
        checkin_photo: 'data:image/jpeg;base64,VERY_LARGE_BASE64_SHOULD_BE_STRIPPED',
        transit_info: {
          mode: 'grab_bike',
          distance_km: 2.4,
          duration_min: 9,
          estimated_fare_vnd: 14_000,
          origin_label: '123 Đường Nhà Riêng Bí Mật',
          origin_lat: 10.78123,
          origin_lng: 106.68987
        }
      },
      {
        day_number: 1,
        order_index: 2,
        place_id: 'p2',
        place_name: 'Chợ Bến Thành',
        address: 'Lê Lợi, Quận 1',
        district: 'Quận 1',
        latitude: 10.7725,
        longitude: 106.698,
        start_time: '10:30',
        end_time: '12:00',
        estimated_cost: 0,
        checkin_note: 'Mua cà phê rang xay ở cửa Bắc',
        transit_info: {
          mode: 'grab_bike',
          distance_km: 1.2,
          duration_min: 7,
          estimated_fare_vnd: 16_000
        }
      }
    ],
    budget_summary: {
      total_budget: 4_500_000,
      activities_cost: 130_000,
      transit_cost: 32_000,
      total_estimated: 162_000
    },
    companion: { expenses: [], anchors: {}, packing: ['hat'] }
  };
}

test('shouldUseOfflineFallback accepts offline, timeout, and 5xx; rejects 401, 403, 404, 422 and user abort', () => {
  assert.equal(shouldUseOfflineFallback({ code: 'NETWORK_ERROR', status: 0 }), true);
  assert.equal(shouldUseOfflineFallback({ code: 'OFFLINE_TIMEOUT', status: 408 }), true);
  assert.equal(shouldUseOfflineFallback({ name: 'AbortError', code: 'OFFLINE_TIMEOUT', status: 408 }), true);
  assert.equal(shouldUseOfflineFallback({ status: 500 }), true);
  assert.equal(shouldUseOfflineFallback({ status: 502 }), true);
  assert.equal(shouldUseOfflineFallback({ status: 503 }), true);
  assert.equal(shouldUseOfflineFallback({ status: 504 }), true);

  assert.equal(shouldUseOfflineFallback({ status: 401 }), false);
  assert.equal(shouldUseOfflineFallback({ status: 403 }), false);
  assert.equal(shouldUseOfflineFallback({ status: 404 }), false);
  assert.equal(shouldUseOfflineFallback({ status: 422 }), false);
  assert.equal(shouldUseOfflineFallback({ name: 'AbortError', code: 'REQUEST_ABORTED', status: 0 }), false);
  assert.equal(shouldUseOfflineFallback(null), false);
});

test('tripOfflineStore saves, evicts oldest past limit, enforces photo byte cap, and isolates user scopes', async (t) => {
  const ls = createMemoryStorage();
  const idb = createFakeIndexedDb();
  const caches = createFakeCaches();
  const photoPayload = new Uint8Array(60 * 1024); // 60 KB per photo

  _setOfflineStoreEnvForTests({
    indexedDB: idb,
    localStorage: ls,
    caches,
    fetch: async () =>
      new Response(photoPayload, {
        status: 200,
        headers: { 'Content-Type': 'image/jpeg' }
      })
  });
  t.after(() => _setOfflineStoreEnvForTests(null));

  // Save 5 trips with maxTrips=3 for user:alice -> oldest 2 must be evicted automatically.
  for (let i = 1; i <= 5; i += 1) {
    await saveOfflineTrip(makeSampleTrip(`t-${i}`), {
      scope: 'user:alice',
      now: 1_000_000 + i * 1000,
      cachePhotos: false,
      maxTrips: 3
    });
  }

  assert.equal(MAX_OFFLINE_TRIPS, 20);
  assert.equal(await readOfflineTrip('t-1', { scope: 'user:alice' }), null);
  assert.equal(await readOfflineTrip('t-2', { scope: 'user:alice' }), null);

  const hit3 = await readOfflineTrip('t-3', { scope: 'user:alice', now: 2_000_000 });
  assert.equal(hit3.trip.id, 't-3');
  assert.equal(hit3.offlineMeta.fromCache, true);
  assert.equal('checkin_photo' in hit3.itinerary_items[0], false, 'base64 data URI stripped from JSON store');

  // Another user on the same device must NOT be able to read or list Alice's trips.
  assert.equal(await readOfflineTrip('t-3', { scope: 'user:bob' }), null);
  assert.equal(await listOfflineTrips({ scope: 'user:bob' }), null);

  const aliceList = await listOfflineTrips({ scope: 'user:alice' });
  assert.equal(aliceList.trips.length, 3);

  // Thumbnail byte cap: budget 130 KB fits at most 2 photos of 60 KB (evicts oldest).
  const firstBatch = await cacheTripThumbnails(
    makeSampleTrip('p-a').trip,
    makeSampleTrip('p-a').itinerary_items,
    { now: 1000, maxTotalBytes: 130 * 1024 }
  );
  assert.equal(firstBatch.cached, 2);
  assert.ok(firstBatch.totalBytes <= 130 * 1024);

  const secondBatch = await cacheTripThumbnails(
    makeSampleTrip('p-b').trip,
    makeSampleTrip('p-b').itinerary_items,
    { now: 2000, maxTotalBytes: 130 * 1024 }
  );
  assert.ok(secondBatch.totalBytes <= 130 * 1024);
  const cachedPhotoBucket = caches._buckets.get(TRIP_PHOTO_CACHE_NAME);
  assert.equal(cachedPhotoBucket.size, 2);

  // Reconciling against server list removes deleted trips and updates renamed titles.
  await reconcileOfflineTripList(
    [{ id: 't-5', title: 'Sài Gòn Đổi Tên Mới' }],
    { scope: 'user:alice' }
  );
  assert.equal(await readOfflineTrip('t-3', { scope: 'user:alice' }), null);
  const kept5 = await readOfflineTrip('t-5', { scope: 'user:alice' });
  assert.equal(kept5.trip.title, 'Sài Gòn Đổi Tên Mới');
});

test('tripOfflineStore handles QuotaExceededError and completely blocked storage without throwing', async (t) => {
  // 1. QuotaExceededError on IndexedDB write triggers half-eviction retry.
  const idbQuota = createFakeIndexedDb({ failFirstWriteWithQuota: true });
  const lsOk = createMemoryStorage();
  _setOfflineStoreEnvForTests({
    indexedDB: null,
    localStorage: lsOk,
    caches: null,
    fetch: null
  });
  await saveOfflineTrip(makeSampleTrip('fallback-only'), { scope: 'guest:g1', cachePhotos: false });
  const fromLs = await readOfflineTrip('fallback-only', { scope: 'guest:g1' });
  assert.equal(fromLs?.trip?.id, 'fallback-only');

  // Seed 2 items in IDB first, then trigger quota retry on the 3rd.
  const idbSeed = createFakeIndexedDb();
  _setOfflineStoreEnvForTests({ indexedDB: idbSeed, localStorage: lsOk, caches: null, fetch: null });
  await saveOfflineTrip(makeSampleTrip('q-1'), { scope: 'guest:g1', now: 100, cachePhotos: false });
  await saveOfflineTrip(makeSampleTrip('q-2'), { scope: 'guest:g1', now: 200, cachePhotos: false });

  _setOfflineStoreEnvForTests({ indexedDB: idbQuota, localStorage: lsOk, caches: null, fetch: null });
  await saveOfflineTrip(makeSampleTrip('q-3'), { scope: 'guest:g1', now: 300, cachePhotos: false });

  // 2. Completely blocked storage (null IDB, throwing localStorage, null Caches): zero crash.
  const blockedLs = createMemoryStorage({ throwOnWrite: true });
  _setOfflineStoreEnvForTests({
    indexedDB: null,
    localStorage: blockedLs,
    caches: null,
    fetch: null
  });
  t.after(() => _setOfflineStoreEnvForTests(null));

  const res = await saveOfflineTrip(makeSampleTrip('blocked-1'), { scope: 'guest:g1' });
  assert.ok(res);
  assert.equal(await readOfflineTrip('blocked-1', { scope: 'guest:g1' }), null);
  assert.equal(await listOfflineTrips({ scope: 'guest:g1' }), null);
  await clearAllOfflineTrips();
});

test('offlineScope wipes user data on logout, expiry, and account switch; claims guest trips on sign-in', async (t) => {
  const prevWindow = globalThis.window;
  const prevLs = globalThis.localStorage;
  const prevNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

  const ls = createMemoryStorage();
  const idb = createFakeIndexedDb();
  const caches = createFakeCaches();
  const swMessages = [];

  globalThis.localStorage = ls;
  globalThis.window = { localStorage: ls };
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      serviceWorker: {
        controller: {
          postMessage: (msg) => swMessages.push(msg)
        }
      }
    }
  });
  _setOfflineStoreEnvForTests({ indexedDB: idb, localStorage: ls, caches, fetch: null });

  t.after(() => {
    _setOfflineStoreEnvForTests(null);
    globalThis.localStorage = prevLs;
    globalThis.window = prevWindow;
    if (prevNav) Object.defineProperty(globalThis, 'navigator', prevNav);
  });

  // Guest saves a trip, then signs in with claimedTrips=1 -> trip migrates to user:u1.
  const guestScope = getActiveOfflineScope(ls);
  assert.match(guestScope, /^guest:/);
  await saveOfflineTrip(makeSampleTrip('claimed-trip'), { scope: guestScope, cachePhotos: false });

  ls.setItem('hcmc_session_hint', '1');
  await syncOfflineAuthUser({ id: 'u1' }, { claimedTrips: 1 });
  assert.equal(ls.getItem(OFFLINE_SCOPE_KEY), 'user:u1');
  assert.equal(getActiveOfflineScope(ls), 'user:u1');
  assert.ok(await readOfflineTrip('claimed-trip', { scope: 'user:u1' }));

  // Switch directly from user:u1 to user:u2 -> u1's offline trips are purged immediately.
  await syncOfflineAuthUser({ id: 'u2' });
  assert.equal(getActiveOfflineScope(ls), 'user:u2');
  assert.equal(await readOfflineTrip('claimed-trip', { scope: 'user:u1' }), null);
  assert.equal(await readOfflineTrip('claimed-trip', { scope: 'user:u2' }), null);

  // User u2 saves a trip, then logs out -> all offline trips and SW photo cache cleared.
  await saveOfflineTrip(makeSampleTrip('u2-trip'), { scope: 'user:u2', cachePhotos: false });
  assert.ok(await readOfflineTrip('u2-trip', { scope: 'user:u2' }));

  ls.removeItem('hcmc_session_hint');
  await wipeOfflineUserSession();
  assert.equal(ls.getItem(OFFLINE_SCOPE_KEY), null);
  assert.equal(await readOfflineTrip('u2-trip', { scope: 'user:u2' }), null);
  assert.ok(swMessages.some((m) => m.type === 'CLEAR_TRIP_PHOTOS'));
});

test('api.getTrip and api.listTrips fall back to saved copy on network/503/timeout, never on 401/403/404', async (t) => {
  const ls = createMemoryStorage();
  const idb = createFakeIndexedDb();
  const caches = createFakeCaches();
  const prevLs = globalThis.localStorage;
  const prevWin = globalThis.window;

  globalThis.localStorage = ls;
  globalThis.window = { localStorage: ls };
  _setOfflineStoreEnvForTests({ indexedDB: idb, localStorage: ls, caches, fetch: null });

  const { api, setUseBackend, _setOfflineReadTimeoutForTests } = await import('../src/lib/api.js');
  setUseBackend(true);

  t.after(() => {
    _setOfflineReadTimeoutForTests(null);
    _setOfflineStoreEnvForTests(null);
    globalThis.localStorage = prevLs;
    globalThis.window = prevWin;
  });

  let mode = 'online';
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    const u = String(url);
    if (mode === 'online') {
      if (u.endsWith('/api/v1/trips/trip-503')) {
        return new Response(JSON.stringify(makeSampleTrip('trip-503', 'Sài Gòn Ngoại Tuyến')), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (u.endsWith('/api/v1/trips/me')) {
        return new Response(
          JSON.stringify({ trips: [makeSampleTrip('trip-503', 'Sài Gòn Ngoại Tuyến').trip] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
    }
    if (mode === '503') {
      return new Response(JSON.stringify({ detail: 'Service Unavailable' }), {
        status: 503,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    if (mode === 'offline') {
      throw new TypeError('Failed to fetch');
    }
    if (mode === 'timeout') {
      return new Promise((_, reject) => {
        opts?.signal?.addEventListener('abort', () => {
          const err = new Error('Aborted');
          err.name = 'AbortError';
          reject(err);
        });
      });
    }
    if (mode === '401' || mode === '403' || mode === '404') {
      return new Response(JSON.stringify({ detail: `ERR_${mode}` }), {
        status: Number(mode),
        headers: { 'Content-Type': 'application/json' }
      });
    }
    return new Response('{}', { status: 200 });
  });

  // 1. Online visit auto-saves trip.
  const onlineData = await api.getTrip('trip-503');
  assert.equal(onlineData.trip.title, 'Sài Gòn Ngoại Tuyến');
  assert.equal(onlineData.offlineMeta, null);

  // 2. Network drop -> returns saved copy + savedAt.
  mode = 'offline';
  const offlineData = await api.getTrip('trip-503');
  assert.equal(offlineData.trip.title, 'Sài Gòn Ngoại Tuyến');
  assert.equal(offlineData.offlineMeta.fromCache, true);
  assert.equal(offlineData.offlineMeta.reason, 'offline');

  const offlineList = await api.listTrips();
  assert.equal(offlineList.trips.length, 1);
  assert.equal(offlineList.offlineMeta.fromCache, true);

  // 3. Sleeping server 503 -> returns saved copy.
  mode = '503';
  const serverSleepData = await api.getTrip('trip-503');
  assert.equal(serverSleepData.offlineMeta.fromCache, true);
  assert.equal(serverSleepData.offlineMeta.reason, 'server_error');

  // 4. Hanging server past read timeout -> aborts and returns saved copy.
  _setOfflineReadTimeoutForTests(40);
  mode = 'timeout';
  const timeoutData = await api.getTrip('trip-503');
  assert.equal(timeoutData.offlineMeta.fromCache, true);
  assert.equal(timeoutData.offlineMeta.reason, 'timeout');

  // 5. 401, 403, 404 -> NEVER show saved copy.
  for (const statusStr of ['401', '403', '404']) {
    mode = statusStr;
    await assert.rejects(
      () => api.getTrip('trip-503'),
      (err) => err.status === Number(statusStr)
    );
  }
});

test('Service Worker generator & chunk reload guard enforce privacy, no-loop offline, and remote kill-switch', async () => {
  const sess = createMemoryStorage();
  // Offline -> never reload on chunk preload error.
  assert.equal(
    shouldReloadOnChunkError({ isOnline: false, pathname: '/trip/1', now: 100_000, storage: sess }),
    false
  );
  // Blocked sessionStorage -> never reload.
  assert.equal(
    shouldReloadOnChunkError({
      isOnline: true,
      pathname: '/trip/1',
      now: 100_000,
      storage: createMemoryStorage({ throwOnWrite: true })
    }),
    false
  );
  // Online -> reload once, then block immediate repeat on same path.
  assert.equal(
    shouldReloadOnChunkError({ isOnline: true, pathname: '/trip/1', now: 100_000, storage: sess }),
    true
  );
  assert.equal(
    shouldReloadOnChunkError({ isOnline: true, pathname: '/trip/1', now: 105_000, storage: sess }),
    false
  );
  assert.equal(
    shouldReloadOnChunkError({ isOnline: true, pathname: '/trip/1', now: 130_000, storage: sess }),
    false
  );
  assert.equal(
    shouldReloadOnChunkError({ isOnline: true, pathname: '/trip/1', now: 170_000, storage: sess }),
    true
  );

  // Remote kill switch unregisters SWs and deletes hcmc-* caches only.
  const cfgOff = await checkRemoteSwConfig(async () =>
    new Response(JSON.stringify({ enabled: false }), { status: 200 })
  );
  assert.equal(cfgOff.enabled, false);

  const cfgOffline = await checkRemoteSwConfig(async () => {
    throw new Error('offline');
  });
  assert.equal(cfgOffline.enabled, true);

  let unregCalls = 0;
  const caches = createFakeCaches();
  await (await caches.open('hcmc-shell-old')).put('/index.html', new Response('ok'));
  await (await caches.open('other-cache')).put('/x', new Response('ok'));
  const removed = await unregisterAllServiceWorkersAndCaches({
    swContainer: {
      getRegistrations: async () => [
        {
          unregister: async () => {
            unregCalls += 1;
            return true;
          }
        }
      ]
    },
    cachesApi: caches
  });
  assert.equal(removed, 1);
  assert.equal(unregCalls, 1);
  assert.equal(caches._buckets.has('hcmc-shell-old'), false);
  assert.equal(caches._buckets.has('other-cache'), true);

  // Shell filter excludes admin, vendor-three, source maps, sw.js, sw-config.json.
  assert.equal(shouldIncludeInSwShell('assets/index-abc.js'), true);
  assert.equal(shouldIncludeInSwShell('assets/TripPage-abc.js'), true);
  assert.equal(shouldIncludeInSwShell('assets/AdminApp-abc.js'), false);
  assert.equal(shouldIncludeInSwShell('assets/vendor-three-abc.js'), false);
  assert.equal(shouldIncludeInSwShell('assets/index-abc.js.map'), false);
  assert.equal(shouldIncludeInSwShell('sw.js'), false);
  assert.equal(shouldIncludeInSwShell('sw-config.json'), false);

  assert.notEqual(
    computeSwBuildId(['/assets/index-1.js']),
    computeSwBuildId(['/assets/index-2.js'])
  );

  const swSrc = buildServiceWorkerSource({
    buildId: 'b123',
    shellUrls: ['/index.html', '/brand/option-1.svg', '/assets/index-1.js']
  });
  assert.match(swSrc, /pathname\.startsWith\('\/api\/'\)/);
  assert.match(swSrc, /pathname\.startsWith\('\/admin\/'\)/);
  assert.match(swSrc, /pathname\.startsWith\('\/brand\/'\)/);
  assert.match(swSrc, /cache:\s*'no-cache'/);
  assert.match(swSrc, /CLEAR_TRIP_PHOTOS/);
});

test('tripPdf strips home address/coords, detects Zalo/Facebook/Messenger WebViews, and formats 1..14 days in 5 locales', async () => {
  await Promise.all(['zh', 'ko', 'ja'].map((code) => loadLocaleDictionary(code)));

  // In-app browser detection
  const zaloIos = detectPrintCapability({
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) Mobile/15E148 Zalo/24.05.01',
    hasWindowPrint: true
  });
  assert.equal(zaloIos.canPrint, false);
  assert.equal(zaloIos.appName, 'Zalo');
  assert.equal(zaloIos.recommendedBrowser, 'Safari');

  const fbAndroid = detectPrintCapability({
    userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) [FBAN/FB4A;FBAV/450.0.0.0]',
    hasWindowPrint: true
  });
  assert.equal(fbAndroid.canPrint, false);
  assert.equal(fbAndroid.appName, 'Facebook');
  assert.equal(fbAndroid.recommendedBrowser, 'Chrome');

  const messenger = detectPrintCapability({
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) [FB_IAB/MESSENGER]',
    hasWindowPrint: true
  });
  assert.equal(messenger.canPrint, false);
  assert.equal(messenger.appName, 'Messenger');

  const normalSafari = detectPrintCapability({
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Version/17.5 Mobile/15E148 Safari/604.1',
    hasWindowPrint: true
  });
  assert.equal(normalSafari.canPrint, true);

  // Filename suggestion preserves Vietnamese + CJK and strips illegal path chars.
  assert.equal(
    buildSuggestedPdfTitle('Sài Gòn: Ẩm thực / Cà phê * 3 Ngày?'),
    'Sài Gòn Ẩm thực Cà phê 3 Ngày'
  );
  assert.equal(buildSuggestedPdfTitle('ホーチミン3日間'), 'ホーチミン3日間');

  // Privacy: home start_location and coordinates MUST be stripped.
  const sample = makeSampleTrip('pdf-1', 'Sài Gòn 3 Ngày');
  const { trip: cleanTrip, items: cleanItems } = sanitizeTripForPdf(
    sample.trip,
    sample.itinerary_items
  );
  assert.equal('start_location' in cleanTrip, false);
  assert.equal('start_lat' in cleanTrip, false);
  assert.equal('start_lng' in cleanTrip, false);
  assert.equal('origin_label' in cleanItems[0].transit_info, false);
  assert.equal('origin_lat' in cleanItems[0].transit_info, false);
  const serialized = JSON.stringify(groupPdfDays(sample.trip, sample.itinerary_items, 'vi'));
  assert.equal(serialized.includes('Đường Nhà Riêng Bí Mật'), false);
  assert.equal(serialized.includes('10.78123'), false);
  assert.equal(serialized.includes('106.68987'), false);

  // 1-day, 3-day (compact=false) and 14-day (compact=true) models across all 5 languages.
  for (const lang of ['vi', 'en', 'zh', 'ko', 'ja']) {
    const model3 = groupPdfDays(sample.trip, sample.itinerary_items, lang);
    assert.equal(model3.compact, false);
    assert.equal(model3.dayCount, 3);
    assert.ok(model3.dateRangeLabel && model3.dateRangeLabel.includes('2026'));
    assert.match(model3.days[0].stops[0].mapsUrl, /^https:\/\/www\.google\.com\/maps\//);
    assert.equal(model3.totals.activitiesCost, 130_000);
    assert.equal(model3.totals.transitCost, 32_000);
    assert.equal(model3.totals.totalEstimated, 162_000);
    const sumOfDays = model3.days.reduce((acc, d) => acc + d.dayEstimated, 0);
    assert.equal(sumOfDays, model3.totals.totalEstimated);
  }

  const trip14 = { ...sample.trip, days: 14 };
  const items14 = Array.from({ length: 42 }, (_, idx) => ({
    ...sample.itinerary_items[0],
    day_number: (idx % 14) + 1,
    order_index: Math.floor(idx / 14) + 1
  }));
  const model14 = groupPdfDays(trip14, items14, 'ja');
  assert.equal(model14.compact, true);
  assert.equal(model14.days.length, 14);

  // Bounded image wait never hangs when an external image stalls offline.
  const hangingImg = {
    complete: false,
    addEventListener() {},
    removeEventListener() {}
  };
  const fakeRoot = { querySelectorAll: () => [hangingImg] };
  const waited = await waitForPrintAssets(fakeRoot, { isOnline: false, timeoutMs: 40 });
  assert.equal(waited.timedOut, true);
  assert.equal(waited.totalImages, 1);
});

test('CI guard: print CSS forces light A4 layout without splitting stops, and Playwright blocks SW by default', () => {
  const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
  const css = read('src/styles.css');
  const printSheet = read('src/components/print/TripPrintSheet.jsx');
  const vercel = JSON.parse(read('vercel.json'));
  const nginx = read('nginx.conf');
  const pwConfig = readFileSync(
    new URL('../../e2e/playwright.config.js', import.meta.url),
    'utf8'
  );

  assert.match(css, /@page\s*\{\s*size:\s*A4 portrait;/);
  assert.match(css, /@media print[\s\S]*color-scheme:\s*only light\s*!important/);
  assert.match(css, /\.trip-print-stop\s*\{[\s\S]*break-inside:\s*avoid;/);
  assert.doesNotMatch(printSheet, /start_location|start_lat|start_lng|resolvedAnchors|returnLegs/);

  const swHeader = vercel.headers.find((h) => h.source === '/sw.js');
  const swCfgHeader = vercel.headers.find((h) => h.source === '/sw-config.json');
  assert.ok(swHeader?.headers?.some((h) => h.key === 'Cache-Control' && h.value.includes('no-store')));
  assert.ok(swCfgHeader?.headers?.some((h) => h.key === 'Cache-Control' && h.value.includes('no-store')));
  assert.match(nginx, /location = \/sw\.js/);
  assert.match(nginx, /location = \/sw-config\.json/);
  assert.match(pwConfig, /serviceWorkers:\s*'block'/);
});

function workerFixture(fetch, caches = createFakeCaches()) {
  const events = {};
  const origin = 'https://test.invalid';
  const self = {
    location: { origin },
    addEventListener: (name, fn) => { events[name] = fn; },
    skipWaiting: test.mock.fn(),
    registration: { unregister: test.mock.fn(async () => true) }
  };
  const source = buildServiceWorkerSource({
    buildId: 'new',
    shellUrls: ['/index.html', '/assets/trip.js', '/favicon.svg']
  });
  class WorkerRequest extends Request {
    constructor(path, options) { super(new URL(path, origin), options); }
  }
  runInNewContext(source, {
    self, caches, fetch, URL, Request: WorkerRequest, Response, AbortController, setTimeout, clearTimeout
  });
  return {
    self, caches,
    install() {
      let job;
      events.install({ waitUntil(promise) { job = promise; } });
      return job;
    },
    navigate() {
      const jobs = [];
      let response;
      events.fetch({
        request: { url: origin + '/trips', mode: 'navigate', method: 'GET' },
        waitUntil(promise) { jobs.push(promise); },
        respondWith(promise) { response = promise; }
      });
      return { response, jobs };
    }
  };
}

test('T-271 navigation returns HTML while a stalled config fetch is aborted in background', async () => {
  let signal;
  const worker = workerFixture(async (req, opts) => {
    if (req !== '/sw-config.json') return new Response('online');
    signal = opts.signal;
    return new Promise((_, reject) => signal?.addEventListener('abort', () => reject(Error('abort'))));
  });
  const { response, jobs } = worker.navigate();
  assert.equal(jobs.length, 1, 'kill switch must be attached to navigation lifetime');
  assert.equal(await (await response).text(), 'online');
  assert.equal(signal.aborted, false);
  await Promise.all(jobs);
  assert.equal(signal.aborted, true);
});

for (const failed of ['/index.html', '/assets/trip.js']) {
  test('T-271 failed install preserves old shell and can retry: ' + failed, async () => {
    let fail = true;
    const worker = workerFixture(async req => {
      const path = new URL(req.url).pathname;
      if (path === '/favicon.svg') throw Error('optional image unavailable');
      return new Response(path, { status: fail && path === failed ? 503 : 200 });
    });
    const old = await worker.caches.open('hcmc-shell-old');
    await old.put('/index.html', new Response('prior shell'));
    await assert.rejects(worker.install());
    assert.deepEqual(await worker.caches.keys(), ['hcmc-shell-old']);
    assert.equal(await (await old.match('/index.html')).text(), 'prior shell');
    assert.equal(worker.self.skipWaiting.mock.callCount(), 0);
    fail = false;
    await worker.install();
    assert.equal(worker.self.skipWaiting.mock.callCount(), 1);
  });
}

test('T-271 rejects an asset rewritten to the deployment HTML', async () => {
  const worker = workerFixture(async () => new Response('<html>', {
    headers: { 'Content-Type': 'text/html' }
  }));
  await assert.rejects(worker.install(), /trip\.js/);
  assert.deepEqual(await worker.caches.keys(), []);
});

test('T-271 disabled config purges the shell and unregisters on the same visit', async () => {
  const worker = workerFixture(async req => req === '/sw-config.json'
    ? Response.json({ enabled: false })
    : new Response('live page'));
  await worker.install();
  const visit = worker.navigate();
  assert.equal(await (await visit.response).text(), 'live page');
  await Promise.all(visit.jobs);
  assert.deepEqual(await worker.caches.keys(), []);
  assert.equal(worker.self.registration.unregister.mock.callCount(), 1);
  assert.equal(worker.navigate().response, undefined);
});

test('T-271 online navigation never replaces installed offline HTML', async () => {
  let offline = false;
  const worker = workerFixture(async req => {
    if (offline) throw Error('offline');
    if (req === '/sw-config.json') return Response.json({ enabled: true });
    return new Response(req.mode === 'navigate' ? 'new deploy' : 'installed', {
      headers: { 'Content-Type': req.url.endsWith('.js') ? 'text/javascript' : 'text/html' }
    });
  });
  await worker.install();
  const visit = worker.navigate();
  assert.equal(await (await visit.response).text(), 'new deploy');
  await Promise.all(visit.jobs);
  offline = true;
  assert.equal(await (await worker.navigate().response).text(), 'installed');
});

test('T-271 silent IndexedDB open falls back once and closes late success', { timeout: 3000 }, async t => {
  const request = {};
  const open = t.mock.fn(() => request);
  _setOfflineStoreEnvForTests({ indexedDB: { open }, localStorage: createMemoryStorage() });
  t.after(() => _setOfflineStoreEnvForTests(null));
  const scope = { scope: 'guest:test' };
  await readOfflineTrip('x', scope);
  request.result = { close: t.mock.fn() };
  request.onsuccess();
  assert.equal(request.result.close.mock.callCount(), 1);
  await listOfflineTrips(scope);
  assert.equal(open.mock.callCount(), 1);
});

for (const method of ['get', 'getAll', 'put']) {
  test('T-271 silent IndexedDB transaction falls back: ' + method, { timeout: 3000 }, async t => {
    const factory = createFakeIndexedDb();
    const request = factory.open();
    const db = request.result;
    const transaction = db.transaction.bind(db);
    db.transaction = (name, mode) => {
      if (method === 'put' && mode === 'readonly') return transaction(name, mode);
      return { objectStore: () => ({ [method]: () => ({}) }), abort() {} };
    };
    _setOfflineStoreEnvForTests({ indexedDB: factory, localStorage: createMemoryStorage() });
    t.after(() => _setOfflineStoreEnvForTests(null));
    const opts = { scope: 'guest:test', cachePhotos: false };
    if (method === 'get') assert.equal(await readOfflineTrip('x', opts), null);
    if (method === 'getAll') assert.equal(await listOfflineTrips(opts), null);
    if (method === 'put') {
      await saveOfflineTrip(makeSampleTrip('x'), opts);
      assert.equal((await readOfflineTrip('x', opts))?.trip.id, 'x');
    }
  });
}

for (const action of ['logout', 'switch', 'retry']) {
  test('T-271 missing offline module: ' + action, async t => {
    const storage = createMemoryStorage();
    const caches = createFakeCaches();
    const deleteDatabase = t.mock.fn();
    for (const [key, value] of Object.entries({ window: { localStorage: storage }, localStorage: storage,
      indexedDB: { deleteDatabase }, caches })) {
      const previous = Object.getOwnPropertyDescriptor(globalThis, key);
      Object.defineProperty(globalThis, key, { configurable: true, value });
      t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : delete globalThis[key]);
    }
    let attempts = 0;
    const hook = registerHooks({
      resolve(specifier, context, nextResolve) {
        if (specifier.endsWith('/tripOfflineStore.js') && context.parentURL?.endsWith('?t271=' + action)) {
          attempts++;
          if (attempts === 1) throw Error('offline chunk unavailable');
        }
        return nextResolve(specifier, context);
      }
    });
    t.after(() => hook.deregister());
    if (action === 'retry') {
      t.mock.method(globalThis, 'fetch', async () => Response.json({ trips: [] }));
      const { api } = await import('../src/lib/api.js?t271=retry');
      await api.listTrips();
      await api.listTrips();
      assert.equal(attempts, 2, 'loadOfflineStore must retry after import failure');
      return;
    }
    storage.setItem(OFFLINE_SCOPE_KEY, 'user:alice');
    storage.setItem('saigon_guide_offline_fallback_v1', 'private data');
    await caches.open(TRIP_PHOTO_CACHE_NAME);
    const scope = await import('../src/lib/offlineScope.js?t271=' + action);
    if (action === 'logout') await scope.wipeOfflineUserSession();
    else await scope.syncOfflineAuthUser({ id: 'bob' });
    assert.equal(attempts, 1);
    assert.equal(storage.getItem('saigon_guide_offline_fallback_v1'), null);
    assert.deepEqual(deleteDatabase.mock.calls.map(call => call.arguments), [['saigon_guide_offline_v1']]);
    assert.deepEqual(await caches.keys(), []);
    assert.equal(storage.getItem(OFFLINE_SCOPE_KEY), action === 'logout' ? null : 'user:bob');
  });
}

test('T-271 service worker photo and font origins are allowed by connect-src', () => {
  const config = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url)));
  const policy = config.headers.flatMap(rule => rule.headers)
    .find(header => header.key === 'Content-Security-Policy-Report-Only').value;
  const connect = policy.split(';').map(part => part.trim().split(/\s+/)).find(([name]) => name === 'connect-src');
  for (const url of ['https://*.googleusercontent.com', 'https://fonts.googleapis.com', 'https://fonts.gstatic.com']) {
    assert.ok(connect.includes(url), url);
  }
});

test('the PDF total equals the trip page total, with the private home legs on one row', async () => {
  const { pdfGrandTotal } = await import('../src/lib/tripPdf.js');
  assert.deepEqual(pdfGrandTotal({ totalEstimated: 3_979_936 }, 4_135_600), {
    homeLegsCost: 155_664,
    totalEstimated: 4_135_600
  });
  // No app total yet: fall back to what the sheet lists, never a negative row.
  for (const missing of [undefined, null, 0]) {
    assert.deepEqual(pdfGrandTotal({ totalEstimated: 500 }, missing), { homeLegsCost: 0, totalEstimated: 500 });
  }
  const page = readFileSync(new URL('../src/pages/TripPage.jsx', import.meta.url), 'utf8');
  assert.match(page, /appTotal=\{effectiveBudget\?\.total_estimated\}/);
});

test('the font preconnect matches the CORS mode of the stylesheet, or the connection is opened twice and text swaps late', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const tags = (html.match(/<link\b[^>]*>/g) || []).filter((tag) => tag.includes('https://fonts.googleapis.com'));
  const preconnect = tags.find((tag) => /rel="preconnect"/.test(tag));
  const stylesheet = tags.find((tag) => /rel="stylesheet"/.test(tag));
  assert.ok(preconnect && stylesheet);
  assert.equal(/\bcrossorigin\b/.test(preconnect), /\bcrossorigin\b/.test(stylesheet));
});
