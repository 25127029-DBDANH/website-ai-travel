import { getSessionId, hasSessionHint } from './auth.js';

export const OFFLINE_IDB_NAME = 'saigon_guide_offline_v1';
export const TRIP_PHOTO_CACHE_NAME = 'hcmc-trip-photos-v1';
export const FALLBACK_LS_KEY = 'saigon_guide_offline_fallback_v1';
export const OFFLINE_SCOPE_KEY = 'hcmc_offline_scope';
export const OFFLINE_PURGE_SIGNAL_KEY = 'hcmc_offline_purged_at';
export const GCAL_STORAGE_PREFIX = 'hcmc_gcal_v1:';
const LOCAL_BACKEND_CACHE_KEY = 'saigon-guide-local-data-v2';
const sessionWipeCallbacks = new Set();

export function registerSessionWipeCallback(callback) {
  if (typeof callback !== 'function') return () => {};
  sessionWipeCallbacks.add(callback);
  return () => sessionWipeCallbacks.delete(callback);
}

function runSessionWipeCallbacks() {
  for (const callback of sessionWipeCallbacks) {
    try {
      callback();
    } catch {
      // Ignore cleanup listener errors.
    }
  }
}

export function normalizeGoogleCalendarTripKey(tripId) {
  const clean = tripId !== undefined && tripId !== null ? String(tripId).trim() : '';
  return clean || 'draft';
}

export function hasStoredGoogleCalendar(tripId, store = safeStorage()) {
  if (!store) return false;
  try {
    const raw = store.getItem(`${GCAL_STORAGE_PREFIX}${normalizeGoogleCalendarTripKey(tripId)}`);
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    return Boolean(
      parsed &&
        typeof parsed.calendarId === 'string' &&
        parsed.calendarId.trim() &&
        parsed.completedOnce !== false
    );
  } catch {
    return false;
  }
}

function safeStorage() {
  try {
    return globalThis.window?.localStorage ?? globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function readStoredUserScope(store = safeStorage()) {
  try {
    const raw = store?.getItem(OFFLINE_SCOPE_KEY) || '';
    return raw.startsWith('user:') && raw.length > 5 ? raw : null;
  } catch {
    return null;
  }
}

/**
 * Resolve the current viewer scope for offline trip storage.
 * - Signed-in hint active: returns `user:<id>` once known, or `null` while GET /auth/me is still settling
 *   (so we never read or write under another person's or guest scope).
 * - Guest (no session hint): returns `guest:<sessionId>`.
 */
export function getActiveOfflineScope(store = safeStorage()) {
  if (hasSessionHint()) {
    return readStoredUserScope(store);
  }
  const sessionId = getSessionId();
  return sessionId ? `guest:${sessionId}` : null;
}

function scrubLegacyTripKeys(store, { clearLocalBackendCache = true } = {}) {
  if (!store) return;
  try {
    if (clearLocalBackendCache) {
      store.removeItem(LOCAL_BACKEND_CACHE_KEY);
    }
    for (let idx = store.length - 1; idx >= 0; idx -= 1) {
      const key = store.key(idx);
      if (
        key &&
        (key.startsWith('saigon-guide-adaptive-') ||
          key.startsWith('saigon-guide-day-anchors-v1:') ||
          key.startsWith(GCAL_STORAGE_PREFIX))
      ) {
        store.removeItem(key);
      }
    }
  } catch {
    // Storage unavailable or read-only.
  }
}

function notifyServiceWorkerClearPhotos() {
  try {
    const sw = globalThis.navigator?.serviceWorker;
    if (sw?.controller) {
      sw.controller.postMessage({ type: 'CLEAR_TRIP_PHOTOS' });
    }
  } catch {
    // Service worker unavailable.
  }
}

async function purgeWithoutStoreModule(storage) {
  // Each storage API can be denied independently in private browsing.
  try {
    storage?.removeItem(FALLBACK_LS_KEY);
  } catch { /* Storage unavailable. */ }
  try {
    // Queue deletion before another open; existing connections receive versionchange.
    globalThis.indexedDB?.deleteDatabase(OFFLINE_IDB_NAME);
  } catch { /* IndexedDB unavailable. */ }
  try {
    await globalThis.caches?.delete(TRIP_PHOTO_CACHE_NAME);
  } catch { /* Cache Storage unavailable. */ }
}

function signalOtherTabsPurge(store) {
  try {
    if (!store) return;
    store.setItem(OFFLINE_PURGE_SIGNAL_KEY, String(Date.now()));
    store.removeItem(OFFLINE_PURGE_SIGNAL_KEY);
  } catch {
    // Ignore storage errors.
  }
}

/**
 * Synchronize offline storage scope when authentication state settles or changes.
 * Purges any previous account's offline trips when switching accounts or dropping to guest.
 */
export async function syncOfflineAuthUser(
  user,
  { claimedTrips = 0, clearLocalBackendCache = true } = {}
) {
  const store = safeStorage();
  const prevUserScope = readStoredUserScope(store);

  if (user && user.id !== undefined && user.id !== null && String(user.id).trim() !== '') {
    const nextScope = `user:${String(user.id).trim()}`;
    try {
      store?.setItem(OFFLINE_SCOPE_KEY, nextScope);
    } catch {
      // Storage blocked; in-memory session continues cleanly.
    }

    const storeMod = await import('./tripOfflineStore.js').catch(() => null);

    if (prevUserScope && prevUserScope !== nextScope) {
      scrubLegacyTripKeys(store, { clearLocalBackendCache });
      runSessionWipeCallbacks();
      notifyServiceWorkerClearPhotos();
      signalOtherTabsPurge(store);
      if (storeMod) await storeMod.purgeOfflineTripsExceptScope(nextScope);
      else await purgeWithoutStoreModule(store);
      return nextScope;
    }

    if (!prevUserScope && storeMod) {
      const guestScope = `guest:${getSessionId()}`;
      if (Number(claimedTrips) > 0) {
        await storeMod.migrateOfflineScope(guestScope, nextScope);
      }
      await storeMod.purgeOfflineTripsExceptScope(nextScope);
    }
    return nextScope;
  }

  // Resolved as guest (e.g. session cookie gone / 401 on startup)
  if (prevUserScope) {
    await wipeOfflineUserSession({ clearLocalBackendCache });
  }
  return getActiveOfflineScope(store);
}

/**
 * Immediately wipe all cached offline trips, thumbnails, and legacy local copies.
 * Called on logout, account deletion, account ban, and session expiry.
 */
export async function wipeOfflineUserSession({ clearLocalBackendCache = true } = {}) {
  const store = safeStorage();
  try {
    store?.removeItem(OFFLINE_SCOPE_KEY);
  } catch {
    // Ignore storage errors.
  }
  scrubLegacyTripKeys(store, { clearLocalBackendCache });
  runSessionWipeCallbacks();
  notifyServiceWorkerClearPhotos();
  signalOtherTabsPurge(store);

  const storeMod = await import('./tripOfflineStore.js').catch(() => null);
  if (storeMod) {
    await storeMod.clearAllOfflineTrips();
  } else {
    await purgeWithoutStoreModule(store);
  }
}
