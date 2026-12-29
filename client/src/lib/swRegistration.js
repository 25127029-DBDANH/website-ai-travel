const CHUNK_RELOAD_AT_KEY = 'chunk-reload-at';
const CHUNK_RELOAD_PATH_KEY = 'chunk-reload-path';
const CHUNK_RELOAD_COOLDOWN_MS = 15_000;
const CHUNK_SAME_PATH_COOLDOWN_MS = 60_000;

/**
 * Decide whether a Vite lazy-chunk preload failure should reload the page.
 * When offline (`navigator.onLine === false`) or when we just reloaded on this route,
 * prevent reload loops completely.
 */
export function shouldReloadOnChunkError({
  isOnline = true,
  pathname = '/',
  now = Date.now(),
  storage = null
} = {}) {
  if (!isOnline) return false;
  let lastAt = 0;
  let lastPath = '';
  try {
    lastAt = Number(storage?.getItem(CHUNK_RELOAD_AT_KEY) || 0);
    lastPath = String(storage?.getItem(CHUNK_RELOAD_PATH_KEY) || '');
  } catch {
    // Session storage blocked: never risk an infinite reload loop without state tracking.
    return false;
  }

  if (now - lastAt < CHUNK_RELOAD_COOLDOWN_MS) return false;
  if (lastPath === pathname && now - lastAt < CHUNK_SAME_PATH_COOLDOWN_MS) return false;

  try {
    storage.setItem(CHUNK_RELOAD_AT_KEY, String(now));
    storage.setItem(CHUNK_RELOAD_PATH_KEY, pathname);
    return true;
  } catch {
    return false;
  }
}

export async function unregisterAllServiceWorkersAndCaches({
  swContainer = globalThis.navigator?.serviceWorker,
  cachesApi = globalThis.caches
} = {}) {
  let unregistered = 0;
  try {
    swContainer?.controller?.postMessage?.({ type: 'KILL_SW' });
  } catch {
    // Ignore message errors.
  }
  if (swContainer && typeof swContainer.getRegistrations === 'function') {
    try {
      const regs = await swContainer.getRegistrations();
      for (const reg of regs) {
        try {
          reg.active?.postMessage?.({ type: 'KILL_SW' });
          reg.waiting?.postMessage?.({ type: 'KILL_SW' });
        } catch {
          // Ignore worker postMessage errors.
        }
        const ok = await reg.unregister().catch(() => false);
        if (ok) unregistered += 1;
      }
    } catch {
      // Ignore WebView / security errors.
    }
  }
  if (cachesApi && typeof cachesApi.keys === 'function') {
    try {
      const names = await cachesApi.keys();
      await Promise.all(
        names
          .filter((name) => name.startsWith('hcmc-'))
          .map((name) => cachesApi.delete(name).catch(() => false))
      );
    } catch {
      // Ignore blocked Cache API.
    }
  }
  return unregistered;
}

export async function checkRemoteSwConfig(fetchFn = globalThis.fetch) {
  if (typeof fetchFn !== 'function') return { enabled: true };
  try {
    const res = await fetchFn('/sw-config.json', {
      method: 'GET',
      cache: 'no-store',
      credentials: 'same-origin'
    });
    if (!res.ok) return { enabled: true };
    const data = await res.json();
    return { enabled: data?.enabled !== false, version: data?.version || null };
  } catch {
    // Offline or unreachable: keep existing service worker alive!
    return { enabled: true, offline: true };
  }
}

export function registerOfflineServiceWorker() {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return;
  if (!('serviceWorker' in navigator)) return;

  const isProd = Boolean(import.meta.env?.PROD) || Boolean(window.__HCMC_ENABLE_SW__);
  if (!isProd) return;

  const proto = window.location?.protocol;
  const host = window.location?.hostname;
  const isLocal = host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
  if (proto !== 'https:' && !isLocal) return;

  let activeRegistration = null;
  let checking = false;

  const syncSwState = async () => {
    if (checking) return;
    checking = true;
    try {
      if (navigator.onLine !== false) {
        const cfg = await checkRemoteSwConfig();
        if (!cfg.enabled) {
          activeRegistration = null;
          await unregisterAllServiceWorkersAndCaches();
          return;
        }
      }
      if (!activeRegistration) {
        activeRegistration = await navigator.serviceWorker.register('/sw.js', {
          scope: '/',
          updateViaCache: 'none'
        });
      } else if (navigator.onLine !== false) {
        await activeRegistration.update().catch(() => {});
      }
    } catch {
      // Private mode, restricted WebView, or blocked SW: app continues as normal web app.
    } finally {
      checking = false;
    }
  };

  const startAfterLoad = () => {
    if (typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(() => {
        syncSwState();
      }, { timeout: 2000 });
    } else {
      window.setTimeout(syncSwState, 300);
    }
  };

  if (document.readyState === 'complete') {
    startAfterLoad();
  } else {
    window.addEventListener('load', startAfterLoad, { once: true });
  }

  // Open tabs across deploys check for new SW / remote kill switch on focus or reconnect.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && navigator.onLine !== false) {
      syncSwState();
    }
  });
  window.addEventListener('online', () => {
    syncSwState();
  });
}
