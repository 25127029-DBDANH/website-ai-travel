import { OFFLINE_IDB_NAME, TRIP_PHOTO_CACHE_NAME, FALLBACK_LS_KEY } from './offlineScope.js';
import { sizedPhotoUrl } from './itineraryPhoto.js';

export { OFFLINE_IDB_NAME, TRIP_PHOTO_CACHE_NAME, FALLBACK_LS_KEY };
export const MAX_OFFLINE_TRIPS = 20;
export const MAX_OFFLINE_PHOTO_BYTES = 12 * 1024 * 1024; // 12 MB total thumbnail budget
export const MAX_SINGLE_PHOTO_BYTES = 250 * 1024; // 250 KB max per cached thumbnail
export const MAX_FALLBACK_LS_TRIPS = 5;
export const MAX_FALLBACK_LS_CHARS = 380_000;

export const OFFLINE_IDB_VERSION = 1;
export const TRIP_STORE_NAME = 'trips';
export const PHOTO_STORE_NAME = 'photos';

/**
 * Decide whether a failed trip read should use the saved offline copy.
 * Network drops, timeouts, and 5xx (including sleeping Render 502/503/504) use the saved copy.
 * Auth/permission/missing errors (401, 403, 404, and other 4xx except 408) NEVER show a cached copy.
 */
export function shouldUseOfflineFallback(error) {
  if (!error) return false;
  if (error.name === 'AbortError' && error.code !== 'OFFLINE_TIMEOUT') return false;
  const status = Number(error.status);
  if (status === 401 || status === 403 || status === 404) return false;
  if (status >= 400 && status < 500 && status !== 408) return false;
  if (
    error.code === 'NETWORK_ERROR' ||
    error.code === 'OFFLINE_TIMEOUT' ||
    status === 0 ||
    status === 408 ||
    (status >= 500 && status < 600)
  ) {
    return true;
  }
  return false;
}

function isDemoTrip(trip, tripId) {
  const id = String(trip?.id ?? tripId ?? '');
  return !id || id === 'demo' || id.startsWith('demo') || trip?.source === 'demo';
}

function getDefaultEnv() {
  return {
    indexedDB: (() => {
      try {
        return globalThis.indexedDB || null;
      } catch {
        return null;
      }
    })(),
    localStorage: (() => {
      try {
        return globalThis.window?.localStorage ?? globalThis.localStorage ?? null;
      } catch {
        return null;
      }
    })(),
    caches: (() => {
      try {
        return globalThis.caches || null;
      } catch {
        return null;
      }
    })(),
    fetch: (() => {
      try {
        return typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null;
      } catch {
        return null;
      }
    })()
  };
}

let activeEnvOverride = null;

export function _setOfflineStoreEnvForTests(envOrNull) {
  activeEnvOverride = envOrNull || null;
  cachedDbPromise = null;
}

function env() {
  return activeEnvOverride ? { ...getDefaultEnv(), ...activeEnvOverride } : getDefaultEnv();
}

const IDB_TIMEOUT_MS = 1500;
let cachedDbPromise = null;

function openOfflineDb(idbFactory) {
  if (!idbFactory || typeof idbFactory.open !== 'function') {
    return Promise.resolve(null);
  }
  if (cachedDbPromise) return cachedDbPromise;

  let timedOut = false;
  const promise = new Promise((resolve) => {
    let settled = false;
    const finish = (db) => {
      if (settled) {
        db?.close();
        return;
      }
      clearTimeout(timer);
      settled = true;
      resolve(db);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      finish(null);
    }, IDB_TIMEOUT_MS);
    try {
      const req = idbFactory.open(OFFLINE_IDB_NAME, OFFLINE_IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(TRIP_STORE_NAME)) {
          db.createObjectStore(TRIP_STORE_NAME, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(PHOTO_STORE_NAME)) {
          db.createObjectStore(PHOTO_STORE_NAME, { keyPath: 'url' });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          try {
            db.close();
          } catch {
            // Ignore close failure.
          }
          if (cachedDbPromise === promise) cachedDbPromise = null;
        };
        finish(db);
      };
      req.onerror = () => finish(null);
      req.onblocked = () => finish(null);
    } catch {
      finish(null);
    }
  });

  cachedDbPromise = promise;
  promise.then(db => {
    if (!db && !timedOut && cachedDbPromise === promise) cachedDbPromise = null;
  });
  return promise;
}

function runIdbTransaction(db, storeName, mode, fallback, start) {
  if (!db) return Promise.resolve(fallback);
  return new Promise(resolve => {
    let tx;
    const finish = value => {
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => {
      finish(fallback);
      try { tx?.abort(); } catch { /* Transaction already inactive. */ }
    }, IDB_TIMEOUT_MS);
    const fail = error => finish(mode === 'readwrite'
      ? { ok: false, quota: error?.name === 'QuotaExceededError' }
      : fallback);
    try {
      tx = db.transaction(storeName, mode);
      tx.onerror = tx.onabort = () => fail(tx.error);
      start(tx.objectStore(storeName), tx, finish);
    } catch (error) {
      fail(error);
    }
  });
}

function idbGetAll(db, storeName) {
  return runIdbTransaction(db, storeName, 'readonly', null, (store, tx, finish) => {
    const req = store.getAll();
    req.onsuccess = () => finish(Array.isArray(req.result) ? req.result : []);
    req.onerror = () => finish(null);
  });
}

function idbGet(db, storeName, key) {
  return runIdbTransaction(db, storeName, 'readonly', undefined, (store, tx, finish) => {
    const req = store.get(key);
    req.onsuccess = () => finish(req.result || null);
    req.onerror = () => finish(undefined);
  });
}

function idbWrite(db, storeName, fn) {
  return runIdbTransaction(db, storeName, 'readwrite', { ok: false, quota: false }, (store, tx, finish) => {
    tx.oncomplete = () => finish({ ok: true, quota: false });
    fn(store);
  });
}

// ---------------- Fallback localStorage (when IndexedDB is blocked in private/WebView) ----------------
function readFallbackMap(storage) {
  if (!storage) return {};
  try {
    const raw = storage.getItem(FALLBACK_LS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function writeFallbackMap(storage, recordsMap) {
  if (!storage) return false;
  const entries = Object.values(recordsMap || {}).filter((item) => item && item.id);
  entries.sort((a, b) => Number(b.lastAccessedAt || 0) - Number(a.lastAccessedAt || 0));

  let trimmed = entries.slice(0, MAX_FALLBACK_LS_TRIPS);
  while (trimmed.length > 0) {
    const nextObj = {};
    for (const item of trimmed) {
      nextObj[item.id] = item;
    }
    const serialized = JSON.stringify(nextObj);
    if (serialized.length <= MAX_FALLBACK_LS_CHARS || trimmed.length === 1) {
      try {
        storage.setItem(FALLBACK_LS_KEY, serialized);
        return true;
      } catch {
        trimmed = trimmed.slice(0, trimmed.length - 1);
      }
    } else {
      trimmed = trimmed.slice(0, trimmed.length - 1);
    }
  }

  try {
    storage.removeItem(FALLBACK_LS_KEY);
  } catch {
    // Storage completely denied.
  }
  return false;
}

function sanitizeStopItem(item) {
  if (!item || typeof item !== 'object') return null;
  const copy = { ...item };
  // Never duplicate large base64 data-URI check-in photos inside the JSON itinerary record.
  if (typeof copy.checkin_photo === 'string' && copy.checkin_photo.startsWith('data:')) {
    delete copy.checkin_photo;
  }
  return copy;
}

function buildStoredTripRecord(tripData, { scope, now = Date.now() }) {
  const trip = tripData?.trip;
  if (!trip || isDemoTrip(trip, trip.id) || !scope) return null;
  const scopeStr = String(scope);
  const hasAccountOwner =
    trip.user_id !== undefined && trip.user_id !== null && String(trip.user_id).trim() !== '';
  // Hard privacy invariant: an account-owned trip can NEVER be stored under a guest:* scope.
  if (hasAccountOwner && !scopeStr.startsWith('user:')) return null;
  if (hasAccountOwner && scopeStr !== `user:${String(trip.user_id).trim()}`) return null;
  const items = Array.isArray(tripData.itinerary_items)
    ? tripData.itinerary_items.map(sanitizeStopItem).filter(Boolean)
    : [];
  return {
    id: String(trip.id),
    ownerScope: String(scope),
    savedAt: new Date(now).toISOString(),
    savedAtMs: Number(now),
    lastAccessedAt: Number(now),
    trip: { ...trip },
    itinerary_items: items,
    budget_summary: tripData.budget_summary ? { ...tripData.budget_summary } : null,
    companion: tripData.companion ? { ...tripData.companion } : null
  };
}

export function collectTripThumbnailUrls(trip, items = []) {
  const urls = [];
  const seen = new Set();
  const pushUrl = (raw) => {
    if (typeof raw !== 'string') return;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('data:') || trimmed.startsWith('blob:')) return;
    const sized = sizedPhotoUrl(trimmed, 240, 180) || trimmed;
    if (!seen.has(sized)) {
      seen.add(sized);
      urls.push(sized);
    }
  };
  pushUrl(trip?.cover_photo);
  if (Array.isArray(items)) {
    for (const item of items) {
      pushUrl(item?.photo_url);
    }
  }
  return urls;
}

async function pruneOrphanAndExcessPhotos(db, cachesApi, activeTrips, extraBytesNeeded = 0) {
  if (!db || !cachesApi) return;
  const allPhotos = (await idbGetAll(db, PHOTO_STORE_NAME)) || [];
  if (allPhotos.length === 0) return;

  const referencedUrls = new Set();
  for (const record of activeTrips) {
    for (const url of collectTripThumbnailUrls(record.trip, record.itinerary_items)) {
      referencedUrls.add(url);
    }
  }

  const cache = await cachesApi.open(TRIP_PHOTO_CACHE_NAME).catch(() => null);
  const toDelete = [];
  const kept = [];
  for (const entry of allPhotos) {
    if (!entry?.url || !referencedUrls.has(entry.url)) {
      toDelete.push(entry.url);
    } else {
      kept.push(entry);
    }
  }

  kept.sort((a, b) => Number(a.lastAccessedAt || 0) - Number(b.lastAccessedAt || 0));
  let totalBytes = kept.reduce((sum, item) => sum + (Number(item.bytes) || 0), 0);
  const maxAllowed = Math.max(0, MAX_OFFLINE_PHOTO_BYTES - Math.max(0, Number(extraBytesNeeded) || 0));

  while (kept.length > 0 && totalBytes > maxAllowed) {
    const oldest = kept.shift();
    totalBytes -= Number(oldest.bytes) || 0;
    toDelete.push(oldest.url);
  }

  if (toDelete.length === 0) return;

  if (cache) {
    await Promise.all(toDelete.map((url) => cache.delete(url).catch(() => false)));
  }
  await idbWrite(db, PHOTO_STORE_NAME, (store) => {
    for (const url of toDelete) {
      if (url) store.delete(url);
    }
  });
}

export async function cacheTripThumbnails(
  trip,
  items = [],
  {
    now = Date.now(),
    maxTotalBytes = MAX_OFFLINE_PHOTO_BYTES,
    maxSingleBytes = MAX_SINGLE_PHOTO_BYTES
  } = {}
) {
  const { indexedDB: idbFactory, caches: cachesApi, fetch: fetchFn } = env();
  if (!cachesApi || !fetchFn || !trip?.id) return { cached: 0, totalBytes: 0 };

  const urls = collectTripThumbnailUrls(trip, items);
  if (urls.length === 0) return { cached: 0, totalBytes: 0 };

  const db = await openOfflineDb(idbFactory);
  const cache = await cachesApi.open(TRIP_PHOTO_CACHE_NAME).catch(() => null);
  if (!cache) return { cached: 0, totalBytes: 0 };

  const existingMeta = db ? (await idbGetAll(db, PHOTO_STORE_NAME)) || [] : [];
  const metaMap = new Map(existingMeta.map((row) => [row.url, { ...row }]));
  let totalBytes = existingMeta.reduce((sum, row) => sum + (Number(row.bytes) || 0), 0);
  let cachedCount = 0;

  for (const url of urls) {
    const known = metaMap.get(url);
    const alreadyInCache = await cache.match(url).catch(() => null);
    if (known && alreadyInCache) {
      known.lastAccessedAt = now;
      metaMap.set(url, known);
      continue;
    }

    let response;
    try {
      const isSameOrigin = url.startsWith('/');
      response = await fetchFn(url, {
        method: 'GET',
        mode: isSameOrigin ? 'same-origin' : 'cors',
        credentials: 'omit'
      });
    } catch {
      response = null;
    }
    if (!response || !response.ok || response.type === 'opaque') continue;

    let blob;
    try {
      blob = await response.blob();
    } catch {
      blob = null;
    }
    const size = Number(blob?.size) || 0;
    if (!blob || size <= 0 || size > maxSingleBytes || size > maxTotalBytes) continue;

    // Evict oldest photos before inserting if we would exceed maxTotalBytes.
    if (totalBytes + size > maxTotalBytes) {
      const candidates = Array.from(metaMap.values()).sort(
        (a, b) => Number(a.lastAccessedAt || 0) - Number(b.lastAccessedAt || 0)
      );
      while (candidates.length > 0 && totalBytes + size > maxTotalBytes) {
        const victim = candidates.shift();
        metaMap.delete(victim.url);
        totalBytes -= Number(victim.bytes) || 0;
        await cache.delete(victim.url).catch(() => false);
        if (db) {
          await idbWrite(db, PHOTO_STORE_NAME, (store) => store.delete(victim.url));
        }
      }
    }

    if (totalBytes + size > maxTotalBytes) continue;

    const cleanRes = new Response(blob, {
      status: 200,
      headers: {
        'Content-Type': blob.type || response.headers?.get?.('content-type') || 'image/jpeg',
        'X-Offline-Bytes': String(size)
      }
    });

    let stored = false;
    try {
      await cache.put(url, cleanRes);
      stored = true;
    } catch {
      stored = false;
    }
    if (!stored) continue;

    totalBytes += size;
    cachedCount += 1;
    metaMap.set(url, {
      url,
      bytes: size,
      savedAt: new Date(now).toISOString(),
      lastAccessedAt: now
    });
  }

  if (db && metaMap.size > 0) {
    await idbWrite(db, PHOTO_STORE_NAME, (store) => {
      for (const row of metaMap.values()) {
        store.put(row);
      }
    });
  }

  return { cached: cachedCount, totalBytes };
}

function scheduleBackgroundPhotoCache(trip, items) {
  const run = () => {
    cacheTripThumbnails(trip, items).catch(() => {});
  };
  if (typeof globalThis.requestIdleCallback === 'function') {
    globalThis.requestIdleCallback(run, { timeout: 2500 });
  } else {
    setTimeout(run, 350);
  }
}

/**
 * Save a trip automatically when viewed or updated online.
 * Enforces MAX_OFFLINE_TRIPS (evicts oldest) and degrades to no-op if storage is blocked.
 */
export async function saveOfflineTrip(
  tripData,
  { scope, now = Date.now(), cachePhotos = true, maxTrips = MAX_OFFLINE_TRIPS } = {}
) {
  const record = buildStoredTripRecord(tripData, { scope, now });
  if (!record) return null;

  const { indexedDB: idbFactory, localStorage: ls, caches: cachesApi } = env();

  // 1. Always update compact localStorage fallback for browsers where IDB is unavailable.
  const fallbackMap = readFallbackMap(ls);
  fallbackMap[record.id] = record;
  writeFallbackMap(ls, fallbackMap);

  // 2. Primary IndexedDB storage with LRU eviction over maxTrips.
  const db = await openOfflineDb(idbFactory);
  if (db) {
    const existing = (await idbGetAll(db, TRIP_STORE_NAME)) || [];
    const byId = new Map(existing.map((item) => [String(item.id), item]));
    byId.set(record.id, record);

    const allRecords = Array.from(byId.values());
    allRecords.sort((a, b) => Number(b.lastAccessedAt || 0) - Number(a.lastAccessedAt || 0));
    const kept = allRecords.slice(0, Math.max(1, Number(maxTrips) || MAX_OFFLINE_TRIPS));
    const evicted = allRecords.slice(kept.length);

    let writeResult = await idbWrite(db, TRIP_STORE_NAME, (store) => {
      store.put(record);
      for (const old of evicted) {
        store.delete(old.id);
      }
    });

    // QuotaExceededError recovery: drop oldest half and retry once.
    if (!writeResult.ok && writeResult.quota && kept.length > 1) {
      const tighterKept = kept.slice(0, Math.max(1, Math.floor(kept.length / 2)));
      const tighterEvicted = allRecords.slice(tighterKept.length);
      await pruneOrphanAndExcessPhotos(db, cachesApi, tighterKept, MAX_OFFLINE_PHOTO_BYTES / 2);
      writeResult = await idbWrite(db, TRIP_STORE_NAME, (store) => {
        for (const old of tighterEvicted) {
          store.delete(old.id);
        }
        store.put(record);
      });
    }

    if (evicted.length > 0) {
      const syncedFallback = readFallbackMap(ls);
      for (const old of evicted) {
        delete syncedFallback[old.id];
      }
      writeFallbackMap(ls, syncedFallback);
      await pruneOrphanAndExcessPhotos(db, cachesApi, kept);
    }
  }

  if (cachePhotos) {
    scheduleBackgroundPhotoCache(record.trip, record.itinerary_items);
  }

  return record;
}

/**
 * Read a single offline trip only if it belongs to the active owner scope.
 */
export async function readOfflineTrip(tripId, { scope, now = Date.now() } = {}) {
  const cleanId = String(tripId || '').trim();
  if (!cleanId || !scope) return null;

  const { indexedDB: idbFactory, localStorage: ls } = env();
  const db = await openOfflineDb(idbFactory);
  let record = db ? await idbGet(db, TRIP_STORE_NAME, cleanId) : undefined;

  if (!record) {
    const fallbackMap = readFallbackMap(ls);
    record = fallbackMap[cleanId] || null;
  }

  if (!record || record.ownerScope !== scope || !record.trip) {
    return null;
  }

  const touched = { ...record, lastAccessedAt: Number(now) };
  if (db) {
    idbWrite(db, TRIP_STORE_NAME, (store) => store.put(touched)).catch(() => {});
  } else if (ls) {
    const fallbackMap = readFallbackMap(ls);
    if (fallbackMap[cleanId]) {
      fallbackMap[cleanId] = touched;
      writeFallbackMap(ls, fallbackMap);
    }
  }

  return {
    trip: record.trip,
    itinerary_items: Array.isArray(record.itinerary_items) ? record.itinerary_items : [],
    budget_summary: record.budget_summary || null,
    companion: record.companion || null,
    offlineMeta: {
      fromCache: true,
      savedAt: record.savedAt
    }
  };
}

/**
 * List saved offline trips belonging to the active owner scope, newest first.
 */
export async function listOfflineTrips({ scope } = {}) {
  if (!scope) return null;
  const { indexedDB: idbFactory, localStorage: ls } = env();
  const db = await openOfflineDb(idbFactory);

  const mergedById = new Map();
  const fallbackMap = readFallbackMap(ls);
  for (const item of Object.values(fallbackMap)) {
    if (item && item.id && item.ownerScope === scope && item.trip) {
      mergedById.set(String(item.id), item);
    }
  }

  if (db) {
    const idbRows = await idbGetAll(db, TRIP_STORE_NAME);
    if (Array.isArray(idbRows)) {
      for (const item of idbRows) {
        if (item && item.id && item.ownerScope === scope && item.trip) {
          mergedById.set(String(item.id), item);
        }
      }
    }
  }

  const records = Array.from(mergedById.values());
  if (records.length === 0) return null;

  records.sort((a, b) => {
    const aCreated = Date.parse(a.trip?.created_at || '') || Number(a.savedAtMs || 0);
    const bCreated = Date.parse(b.trip?.created_at || '') || Number(b.savedAtMs || 0);
    return bCreated - aCreated;
  });

  let latestSavedMs = 0;
  let latestSavedAt = records[0].savedAt;
  for (const rec of records) {
    const ms = Date.parse(rec.savedAt || '') || Number(rec.savedAtMs || 0);
    if (ms >= latestSavedMs) {
      latestSavedMs = ms;
      latestSavedAt = rec.savedAt;
    }
  }

  return {
    trips: records.map((rec) => rec.trip),
    offlineMeta: {
      fromCache: true,
      savedAt: latestSavedAt,
      count: records.length
    }
  };
}

export async function removeOfflineTrip(tripId) {
  const cleanId = String(tripId || '').trim();
  if (!cleanId) return;
  const { indexedDB: idbFactory, localStorage: ls, caches: cachesApi } = env();

  const fallbackMap = readFallbackMap(ls);
  if (cleanId in fallbackMap) {
    delete fallbackMap[cleanId];
    writeFallbackMap(ls, fallbackMap);
  }

  const db = await openOfflineDb(idbFactory);
  if (db) {
    await idbWrite(db, TRIP_STORE_NAME, (store) => store.delete(cleanId));
    const remaining = (await idbGetAll(db, TRIP_STORE_NAME)) || [];
    await pruneOrphanAndExcessPhotos(db, cachesApi, remaining);
  }
}

/**
 * Patch an already-saved offline trip record after an online edit (swap, check-in, rename, companion),
 * keeping its offline snapshot fresh without needing another full GET /trips/:id.
 */
export async function updateSavedOfflineTrip(
  tripId,
  patch = {},
  { scope, now = Date.now(), cachePhotos = false } = {}
) {
  const cleanId = String(tripId || '').trim();
  if (!cleanId || !scope || !patch || typeof patch !== 'object') return null;

  const existing = await readOfflineTrip(cleanId, { scope, now });
  if (!existing?.trip) return null;

  const mergedTrip = patch.trip ? { ...existing.trip, ...patch.trip } : existing.trip;
  const mergedItems = Array.isArray(patch.itinerary_items)
    ? patch.itinerary_items
    : existing.itinerary_items;
  const mergedBudget =
    patch.budget_summary !== undefined ? patch.budget_summary : existing.budget_summary;
  const mergedCompanion =
    patch.companion !== undefined
      ? { ...(existing.companion || {}), ...patch.companion }
      : existing.companion;

  return saveOfflineTrip(
    {
      trip: mergedTrip,
      itinerary_items: mergedItems,
      budget_summary: mergedBudget,
      companion: mergedCompanion
    },
    { scope, now, cachePhotos }
  );
}

/**
 * Reconcile saved offline trips when GET /api/v1/trips/me succeeds online:
 * removes deleted trips in the current scope and refreshes summary fields on already-saved trips.
 */
export async function reconcileOfflineTripList(serverTrips = [], { scope } = {}) {
  if (!scope || !Array.isArray(serverTrips)) return;
  const serverById = new Map();
  for (const trip of serverTrips) {
    if (trip?.id) serverById.set(String(trip.id), trip);
  }

  const { indexedDB: idbFactory, localStorage: ls, caches: cachesApi } = env();

  const fallbackMap = readFallbackMap(ls);
  let fallbackChanged = false;
  for (const [id, rec] of Object.entries(fallbackMap)) {
    if (rec?.ownerScope !== scope) continue;
    const fresh = serverById.get(id);
    if (!fresh) {
      delete fallbackMap[id];
      fallbackChanged = true;
    } else {
      fallbackMap[id] = { ...rec, trip: { ...rec.trip, ...fresh } };
      fallbackChanged = true;
    }
  }
  if (fallbackChanged) writeFallbackMap(ls, fallbackMap);

  const db = await openOfflineDb(idbFactory);
  if (!db) return;
  const allRows = (await idbGetAll(db, TRIP_STORE_NAME)) || [];
  const toDelete = [];
  const toUpdate = [];
  const kept = [];

  for (const rec of allRows) {
    if (rec?.ownerScope !== scope) {
      kept.push(rec);
      continue;
    }
    const fresh = serverById.get(String(rec.id));
    if (!fresh) {
      toDelete.push(rec.id);
    } else {
      const updated = { ...rec, trip: { ...rec.trip, ...fresh } };
      toUpdate.push(updated);
      kept.push(updated);
    }
  }

  if (toDelete.length > 0 || toUpdate.length > 0) {
    await idbWrite(db, TRIP_STORE_NAME, (store) => {
      for (const id of toDelete) store.delete(id);
      for (const row of toUpdate) store.put(row);
    });
    if (toDelete.length > 0) {
      await pruneOrphanAndExcessPhotos(db, cachesApi, kept);
    }
  }
}

export async function migrateOfflineScope(fromScope, toScope) {
  if (!fromScope || !toScope || fromScope === toScope) return;
  const { indexedDB: idbFactory, localStorage: ls } = env();

  const fallbackMap = readFallbackMap(ls);
  let changed = false;
  for (const [id, rec] of Object.entries(fallbackMap)) {
    if (rec?.ownerScope === fromScope) {
      fallbackMap[id] = { ...rec, ownerScope: toScope };
      changed = true;
    }
  }
  if (changed) writeFallbackMap(ls, fallbackMap);

  const db = await openOfflineDb(idbFactory);
  if (!db) return;
  const rows = (await idbGetAll(db, TRIP_STORE_NAME)) || [];
  const migrated = rows.filter((row) => row?.ownerScope === fromScope);
  if (migrated.length > 0) {
    await idbWrite(db, TRIP_STORE_NAME, (store) => {
      for (const row of migrated) {
        store.put({ ...row, ownerScope: toScope });
      }
    });
  }
}

export async function purgeOfflineTripsExceptScope(keepScope) {
  const { indexedDB: idbFactory, localStorage: ls, caches: cachesApi } = env();

  const fallbackMap = readFallbackMap(ls);
  const nextFallback = {};
  for (const [id, rec] of Object.entries(fallbackMap)) {
    if (keepScope && rec?.ownerScope === keepScope) {
      nextFallback[id] = rec;
    }
  }
  writeFallbackMap(ls, nextFallback);

  const db = await openOfflineDb(idbFactory);
  if (db) {
    const rows = (await idbGetAll(db, TRIP_STORE_NAME)) || [];
    const kept = [];
    const removeIds = [];
    for (const row of rows) {
      if (keepScope && row?.ownerScope === keepScope) kept.push(row);
      else if (row?.id) removeIds.push(row.id);
    }
    if (removeIds.length > 0) {
      await idbWrite(db, TRIP_STORE_NAME, (store) => {
        for (const id of removeIds) store.delete(id);
      });
    }
    await pruneOrphanAndExcessPhotos(db, cachesApi, kept);
  }
}

export async function clearAllOfflineTrips() {
  const { indexedDB: idbFactory, localStorage: ls, caches: cachesApi } = env();

  try {
    ls?.removeItem(FALLBACK_LS_KEY);
  } catch {
    // Ignore blocked storage.
  }

  if (cachesApi && typeof cachesApi.delete === 'function') {
    await cachesApi.delete(TRIP_PHOTO_CACHE_NAME).catch(() => false);
  }

  const db = await openOfflineDb(idbFactory);
  if (db) {
    await idbWrite(db, TRIP_STORE_NAME, (store) => store.clear());
    await idbWrite(db, PHOTO_STORE_NAME, (store) => store.clear());
  }
}
