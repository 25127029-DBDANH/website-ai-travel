import { TRIP_PHOTO_CACHE_NAME } from './offlineScope.js';

// Pure generator for the production/dev Service Worker script (/sw.js).
// Emitted at build time by client/vite.config.js with the exact build hash and shell asset URLs.
// Privacy invariants (T-269):
// - NEVER intercepts or caches /api/*, /health, or /admin* routes/chunks.
// - Navigation is Network-First (cache: 'no-cache') so a new deploy is picked up on the very next online open.
// - Responds to CLEAR_TRIP_PHOTOS on logout/ban/account switch and respects remote kill-switch /sw-config.json.

export function computeSwBuildId(assetUrls = [], extraTag = '') {
  const input = `${String(extraTag || '')}|${[...assetUrls].sort().join('|')}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= ch + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

export function shouldIncludeInSwShell(fileName) {
  const clean = String(fileName || '').replace(/^\/+/, '');
  if (!clean) return false;
  if (clean === 'sw.js' || clean === 'sw-config.json' || clean.endsWith('.map')) return false;
  if (/^admin\b|\/admin[^/]*\./i.test(clean)) return false;
  if (/\/(?:BanDialog|StatTile|CsvExportButton|DataTable|useUrlTableState|recipients)-/i.test(clean)) {
    return false;
  }
  if (/vendor-three|Landmark81/i.test(clean)) return false;
  if (clean === 'index.html' || clean.startsWith('favicon')) return true;
  if (clean.startsWith('assets/') && /\.(?:js|css|woff2?|svg)$/i.test(clean)) return true;
  return false;
}

export function buildServiceWorkerSource({ buildId = 'dev', shellUrls = ['/'] } = {}) {
  const safeBuildId = String(buildId || 'dev').replace(/[^a-zA-Z0-9._-]/g, '_');
  const uniqueUrls = Array.from(
    new Set(
      ['/index.html', ...shellUrls]
        .map((u) => {
          if (typeof u !== 'string' || !u.trim()) return null;
          const trimmed = u.startsWith('/') ? u.trim() : `/${u.trim()}`;
          return trimmed === '/' ? '/index.html' : trimmed;
        })
        .filter(Boolean)
    )
  );

  return `/* Saigon Guide Offline Service Worker (build: ${safeBuildId}) */
'use strict';

const BUILD_ID = ${JSON.stringify(safeBuildId)};
const SHELL_CACHE = 'hcmc-shell-' + BUILD_ID;
const STATIC_IMG_CACHE = 'hcmc-static-img-v1';
const FONT_CACHE = 'hcmc-fonts-v1';
const PHOTO_CACHE = ${JSON.stringify(TRIP_PHOTO_CACHE_NAME)};
const SHELL_URLS = ${JSON.stringify(uniqueUrls)};
const NAV_TIMEOUT_MS = 4500;
const MAX_STATIC_IMG_BYTES = 180 * 1024;
const LH3_HOST_RE = /^https:\\/\\/lh3\\.googleusercontent\\.com\\//i;
const LH3_SUFFIX_RE = /=(?:[wshc]\\d+[^=/]*)$/i;
let isKilled = false;

function isForbiddenPath(pathname) {
  if (!pathname) return true;
  if (pathname === '/api' || pathname.startsWith('/api/')) return true;
  if (pathname === '/health') return true;
  if (pathname === '/admin' || pathname.startsWith('/admin/')) return true;
  if (pathname === '/sw.js' || pathname === '/sw-config.json') return true;
  if (/\\/Admin[^/]*\\.(?:js|css)$/i.test(pathname)) return true;
  return false;
}

async function toCleanResponse(res) {
  if (!res || !res.redirected) return res;
  const body = await res.arrayBuffer();
  return new Response(body, {
    status: res.status || 200,
    statusText: res.statusText || 'OK',
    headers: res.headers
  });
}

async function purgeAllHcmcCaches() {
  const keys = await caches.keys().catch(() => []);
  await Promise.all(
    keys.filter((k) => k.startsWith('hcmc-')).map((k) => caches.delete(k).catch(() => false))
  );
}

async function checkRemoteKillSwitch() {
  if (isKilled) return false;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    const res = await fetch('/sw-config.json', {
      cache: 'no-store', credentials: 'same-origin', signal: controller.signal
    });
    if (!res.ok) return true;
    const cfg = await res.json();
    if (cfg && cfg.enabled === false) {
      isKilled = true;
      await purgeAllHcmcCaches();
      await self.registration.unregister().catch(() => false);
      return false;
    }
  } catch (_err) {
    // Offline or transient failure: keep serving saved shell.
  } finally {
    clearTimeout(timer);
  }
  return true;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL_CACHE);
      const downloads = await Promise.allSettled(SHELL_URLS.map(async (url) => {
        const isHtml = url === '/index.html';
        const res = await fetch(new Request(url, {
          cache: isHtml ? 'no-cache' : 'default',
          credentials: 'same-origin'
        }));
        if (!res.ok || (url.startsWith('/assets/') && (res.headers.get('content-type') || '').includes('text/html'))) {
          throw new Error('Offline install failed: ' + url + ' (' + res.status + ')');
        }
        await cache.put(url, await toCleanResponse(res));
      }));
      const failed = downloads.find((result, i) =>
        result.status === 'rejected' && !SHELL_URLS[i].startsWith('/favicon') && !SHELL_URLS[i].startsWith('/brand/')
      );
      if (failed) {
        await caches.delete(SHELL_CACHE);
        throw failed.reason;
      }
      await self.skipWaiting();
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys.map((key) => {
          if (key.startsWith('hcmc-shell-') && key !== SHELL_CACHE) {
            return caches.delete(key).catch(() => false);
          }
          return Promise.resolve(true);
        })
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener('message', (event) => {
  const data = event && event.data;
  if (!data || typeof data !== 'object') return;
  if (data.type === 'CLEAR_TRIP_PHOTOS') {
    event.waitUntil(caches.delete(PHOTO_CACHE).catch(() => false));
  } else if (data.type === 'KILL_SW') {
    isKilled = true;
    event.waitUntil(
      (async () => {
        await purgeAllHcmcCaches();
        await self.registration.unregister().catch(() => false);
      })()
    );
  } else if (data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

async function matchCachedIndexHtml() {
  if (isKilled) return null;
  const current = await caches.open(SHELL_CACHE).catch(() => null);
  if (current) {
    const hit = (await current.match('/index.html')) || (await current.match('/'));
    if (hit) return toCleanResponse(hit);
  }
  return null;
}

async function handleNavigationRequest(request) {
  let timerId = null;
  try {
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    if (controller) {
      timerId = setTimeout(() => controller.abort(), NAV_TIMEOUT_MS);
    }
    const res = await fetch(request, {
      cache: 'no-cache',
      signal: controller ? controller.signal : undefined
    });
    if (timerId !== null) clearTimeout(timerId);

    if (res && res.status >= 500) {
      const cached = await matchCachedIndexHtml();
      if (cached) return cached;
    }
    return toCleanResponse(res);
  } catch (_err) {
    if (timerId !== null) clearTimeout(timerId);
    const cached = await matchCachedIndexHtml();
    if (cached) return cached;
    throw _err;
  }
}

async function handleSameOriginAsset(request, pathname) {
  const isShellAsset =
    pathname.startsWith('/assets/') ||
    pathname.startsWith('/favicon') ||
    pathname.startsWith('/brand/');
  const cacheName = isShellAsset ? SHELL_CACHE : STATIC_IMG_CACHE;
  const cache = await caches.open(cacheName).catch(() => null);
  if (cache) {
    const matchOpts = {
      ignoreVary: true,
      ignoreSearch: pathname.startsWith('/favicon')
    };
    const cached =
      (await cache.match(request, matchOpts)) || (await cache.match(pathname, matchOpts));
    if (cached) return toCleanResponse(cached);
  }

  const res = await fetch(request);
  if (cache && res && res.ok) {
    if (isShellAsset) {
      toCleanResponse(res.clone())
        .then((clean) => cache.put(pathname, clean))
        .catch(() => {});
    } else if (pathname.startsWith('/images/')) {
      const len = Number(res.headers.get('content-length') || 0);
      if (len >= 0 && len <= MAX_STATIC_IMG_BYTES) {
        toCleanResponse(res.clone())
          .then((clean) => cache.put(pathname, clean))
          .catch(() => {});
      }
    }
  }
  return res;
}

async function handleTripPhotoRequest(request) {
  const cache = await caches.open(PHOTO_CACHE).catch(() => null);
  if (cache) {
    const exact = await cache.match(request.url);
    if (exact) return exact;
  }

  try {
    return await fetch(request);
  } catch (err) {
    if (cache && LH3_HOST_RE.test(request.url)) {
      const thumbUrl = request.url.replace(LH3_SUFFIX_RE, '') + '=w240-h180-k-no';
      const fallback = await cache.match(thumbUrl);
      if (fallback) return fallback;
    }
    throw err;
  }
}

async function handleFontRequest(request) {
  const cache = await caches.open(FONT_CACHE).catch(() => null);
  if (cache) {
    const cached = await cache.match(request);
    if (cached) {
      fetch(request)
        .then((fresh) => {
          if (fresh && fresh.ok) cache.put(request, fresh.clone()).catch(() => {});
        })
        .catch(() => {});
      return cached;
    }
  }
  const res = await fetch(request);
  if (cache && res && res.ok) {
    cache.put(request, res.clone()).catch(() => {});
  }
  return res;
}

self.addEventListener('fetch', (event) => {
  if (isKilled) return;
  const request = event.request;
  if (!request || request.method !== 'GET') return;

  let url;
  try {
    url = new URL(request.url);
  } catch (_err) {
    return;
  }

  if (url.origin === self.location.origin) {
    if (isForbiddenPath(url.pathname)) return;

    if (request.mode === 'navigate') {
      event.waitUntil(checkRemoteKillSwitch());
      event.respondWith(handleNavigationRequest(request));
      return;
    }

    if (
      url.pathname.startsWith('/assets/') ||
      url.pathname.startsWith('/brand/') ||
      url.pathname.startsWith('/images/') ||
      url.pathname.startsWith('/favicon')
    ) {
      event.respondWith(handleSameOriginAsset(request, url.pathname));
    }
    return;
  }

  if (
    url.hostname === 'www.googleapis.com' ||
    url.hostname === 'googleapis.com' ||
    url.hostname === 'accounts.google.com'
  ) {
    return;
  }

  if (LH3_HOST_RE.test(request.url)) {
    event.respondWith(handleTripPhotoRequest(request));
    return;
  }

  if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    event.respondWith(handleFontRequest(request));
  }
});
`;
}
