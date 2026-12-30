import http from 'node:http';
import { Buffer } from 'node:buffer';
import { expect, test } from './fixtures.js';

// Enable real Service Workers ONLY in this spec (all legacy specs keep serviceWorkers: 'block').
test.use({ serviceWorkers: 'allow' });

const API_BASE = (process.env.E2E_API_URL || 'http://127.0.0.1:8000').replace(/\/$/, '');
const WEB_BASE = (process.env.E2E_BASE_URL || 'http://127.0.0.1:4173').replace(/\/$/, '');
const SESSION_COOKIE = 'sg_session';

const TINY_JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=',
  'base64'
);

function makeStops() {
  return [
    {
      day_number: 1,
      order_index: 1,
      place_id: 't269-d1-1',
      place_name: 'Dinh Độc Lập',
      category: 'culture',
      address: '135 Nam Kỳ Khởi Nghĩa, Quận 1',
      district: 'Quận 1',
      latitude: 10.777,
      longitude: 106.6953,
      start_time: '08:30',
      end_time: '10:00',
      time_slot: '08:30 - 10:00',
      estimated_cost: 65000,
      description: 'Di tích lịch sử biểu tượng trung tâm Sài Gòn.',
      is_indoor: true
    },
    {
      day_number: 1,
      order_index: 2,
      place_id: 't269-d1-2',
      place_name: 'Bưu điện Trung tâm Sài Gòn',
      category: 'culture',
      address: '02 Công xã Paris, Quận 1',
      district: 'Quận 1',
      latitude: 10.7798,
      longitude: 106.6999,
      start_time: '10:20',
      end_time: '11:30',
      time_slot: '10:20 - 11:30',
      estimated_cost: 0,
      description: 'Kiến trúc cổ điển với mái vòm cao.',
      is_indoor: true,
      transit_info: {
        mode: 'grab_bike',
        distance_km: 1.1,
        duration_min: 6,
        estimated_fare_vnd: 14000
      }
    },
    {
      day_number: 2,
      order_index: 1,
      place_id: 't269-d2-1',
      place_name: 'Chợ Bến Thành',
      category: 'food',
      address: 'Lê Lợi, Phường Bến Thành, Quận 1',
      district: 'Quận 1',
      latitude: 10.7725,
      longitude: 106.698,
      start_time: '09:00',
      end_time: '10:45',
      time_slot: '09:00 - 10:45',
      estimated_cost: 120000,
      description: 'Thưởng thức ẩm thực chợ truyền thống.',
      is_indoor: true
    }
  ];
}

async function registerUserAndTrip(request, prefix, title = 'Saigon Offline Itinerary') {
  const username = `${prefix}_${Date.now().toString(36).slice(-5)}${Math.floor(Math.random() * 1e4)}`;
  const password = 'SaigonOffline2026!';
  const reg = await request.post(`${API_BASE}/api/v1/auth/register`, {
    headers: { 'X-Requested-With': 'saigonguide' },
    data: { username, password }
  });
  expect(reg.status(), await reg.text()).toBe(201);
  const { token, user } = await reg.json();

  const created = await request.post(`${API_BASE}/api/v1/trips/`, {
    headers: {
      Authorization: `Bearer ${token}`,
      'X-Requested-With': 'saigonguide'
    },
    data: {
      title,
      days: 2,
      budget: 3_500_000,
      member_count: 2,
      companion: 'couple',
      transport_mode: 'grab_bike',
      travel_date: '2026-12-24',
      start_location: '999 Hem Bi Mat Nha Rieng, Quan 3',
      start_lat: 10.78321,
      start_lng: 106.68432,
      special_notes: 'Less spicy, local coffee stops',
      itinerary_items: makeStops()
    }
  });
  expect(created.status(), await created.text()).toBe(201);
  const trip = await created.json();
  return { username, password, token, user, tripId: trip.id };
}

async function stubExternalMapTiles(context) {
  await context.route(
    /^https:\/\/(?:tile\.openstreetmap\.org|server\.arcgisonline\.com|[abc]\.tile\.openstreetmap\.fr|[a-d]\.basemaps\.cartocdn\.com)\//,
    (route) => route.fulfill({ status: 200, contentType: 'image/jpeg', body: TINY_JPEG })
  );
}

async function waitForActiveServiceWorker(page) {
  await page.evaluate(async () => {
    if (!('serviceWorker' in navigator)) throw new Error('SW unsupported');
    const reg = await navigator.serviceWorker.ready;
    if (!reg.active) throw new Error('SW not active');
    if (!navigator.serviceWorker.controller) {
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 2500);
        navigator.serviceWorker.addEventListener(
          'controllerchange',
          () => {
            clearTimeout(timer);
            resolve();
          },
          { once: true }
        );
      });
    }
  });
}

test('T-269 #1-#3, #6, #8-#10, #13: auto-saves trip online, opens /trip/:id and /trips in new tab offline, guards mutations, exports privacy-safe PDF offline, and auto-refreshes when back online', async ({
  browser,
  request
}) => {
  test.setTimeout(120_000);
  const { token, user, tripId } = await registerUserAndTrip(request, 't269a', 'Saigon Street Walk 2D');

  const context = await browser.newContext();
  await stubExternalMapTiles(context);
  await context.addCookies([
    { name: SESSION_COOKIE, value: token, url: WEB_BASE, httpOnly: true, sameSite: 'Lax' }
  ]);
  await context.addInitScript(() => {
    localStorage.setItem('hcmc_skip:welcome_auth', JSON.stringify({ forever: true }));
    localStorage.setItem('hcmc_lang', 'en');
    if (!sessionStorage.getItem('t269_seeded')) {
      localStorage.setItem('hcmc_session_hint', '1');
      sessionStorage.setItem('t269_seeded', '1');
    }
  });

  // 1. Open trip while online: auto-saves and installs Service Worker; no offline banner shown.
  const tab1 = await context.newPage();
  await tab1.goto(`/trip/${tripId}`, { waitUntil: 'load' });
  await expect(tab1.getByRole('heading', { name: 'Saigon Street Walk 2D' })).toBeVisible();
  await expect(tab1.getByText('Dinh Độc Lập').first()).toBeVisible();
  await expect(tab1.getByTestId('offline-saved-banner')).toHaveCount(0);
  await waitForActiveServiceWorker(tab1);
  // Ensure user scope settled in storage before closing tab.
  await expect
    .poll(() => tab1.evaluate(() => localStorage.getItem('hcmc_offline_scope')))
    .toBe(`user:${user.id}`);

  // Verify Service Worker did NOT cache any /api/ or /admin entry.
  const cachedUrls = await tab1.evaluate(async () => {
    const names = await caches.keys();
    const urls = [];
    for (const name of names) {
      const c = await caches.open(name);
      const reqs = await c.keys();
      for (const r of reqs) urls.push(new URL(r.url).pathname);
    }
    return urls;
  });
  expect(cachedUrls.filter((p) => p.startsWith('/api/') || p.startsWith('/admin'))).toEqual([]);

  await tab1.close();

  // 2. Go completely offline, open a brand-new tab directly to /trip/:id.
  await context.setOffline(true);
  const tab2 = await context.newPage();
  await tab2.goto(`/trip/${tripId}`, { waitUntil: 'domcontentloaded' });

  await expect(tab2.getByRole('heading', { name: 'Saigon Street Walk 2D' })).toBeVisible();
  const banner = tab2.getByTestId('offline-saved-banner');
  await expect(banner).toBeVisible();
  await expect(banner).toContainText('Viewing copy saved on this device');
  await expect(banner).toContainText('Temporary browser copy');

  // Verify brand logo and full stop details (day, hours, name, cost, transit) render intact offline.
  const logoLoadedOffline = await tab2.evaluate(() => {
    const img = document.querySelector('header img[src="/brand/option-1.svg"]');
    return Boolean(img && img.complete && img.naturalWidth > 0);
  });
  expect(logoLoadedOffline).toBe(true);

  await expect(tab2.getByText('Dinh Độc Lập').first()).toBeVisible();
  await expect(tab2.getByText('08:30 - 10:00').first()).toBeVisible();
  await expect(tab2.getByText('Bưu điện Trung tâm Sài Gòn').first()).toBeVisible();
  await tab2.getByRole('button', { name: /Day 2/i }).click();
  await expect(tab2.getByText('Chợ Bến Thành').first()).toBeVisible();
  await tab2.getByRole('button', { name: /Day 1/i }).click();

  // 3. Action buttons NEVER disappear offline, and network writes clearly warn instead of faking saves.
  await expect(tab2.getByRole('button', { name: 'Share' })).toBeVisible();
  await expect(tab2.getByRole('button', { name: 'Export', exact: true })).toBeVisible();
  // PDF lives in exactly one place: the Export dialog. No duplicate in the toolbar or the trip menu.
  await expect(tab2.getByRole('button', { name: /PDF/ })).toHaveCount(0);

  await tab2.getByRole('button', { name: 'Trip options' }).click();
  await expect(tab2.getByRole('menuitem', { name: /PDF/ })).toHaveCount(0);
  await tab2.getByRole('menuitem', { name: 'Duplicate trip' }).click();
  await expect(tab2.getByText('An internet connection is required to save this change.')).toBeVisible();

  // 4. Export PDF works while offline, sets suggested filename, strips home address/coords, includes Google Maps links.
  await tab2.evaluate(() => {
    window.__printRecords = [];
    window.print = () => {
      window.__printRecords.push({ title: document.title });
    };
  });
  await tab2.getByRole('button', { name: 'Export', exact: true }).click();
  const exportDialog = tab2.getByRole('dialog', { name: 'Export', exact: true });
  await expect(exportDialog.getByRole('button', { name: /PDF/ })).toHaveCount(1);
  await exportDialog.getByRole('button', { name: /PDF/ }).dblclick(); // must still print once
  await expect(exportDialog).toHaveCount(0);
  await expect
    .poll(() => tab2.evaluate(() => window.__printRecords.length))
    .toBe(1);
  const printedTitle = await tab2.evaluate(() => window.__printRecords[0].title);
  expect(printedTitle).toBe('Saigon Street Walk 2D');

  const printInspection = await tab2.evaluate(() => {
    const sheet = document.querySelector('[data-testid="trip-print-sheet"]');
    if (!sheet) return null;
    const text = sheet.textContent || '';
    const html = sheet.innerHTML || '';
    const mapLinks = Array.from(sheet.querySelectorAll('a.trip-print-map-link')).map((a) => a.href);
    return { text, html, mapLinks };
  });
  expect(printInspection).toBeTruthy();
  expect(printInspection.text).toContain('Saigon Street Walk 2D');
  expect(printInspection.text).toContain('Dinh Độc Lập');
  expect(printInspection.text).toContain('135 Nam Kỳ Khởi Nghĩa');
  expect(printInspection.text).toContain('Chợ Bến Thành');
  expect(printInspection.text).toContain('Estimated Cost Summary');
  // Privacy invariant: NEVER leak home start_location or coordinates!
  expect(printInspection.html).not.toContain('999 Hem Bi Mat Nha Rieng');
  expect(printInspection.html).not.toContain('10.78321');
  expect(printInspection.html).not.toContain('106.68432');
  expect(printInspection.mapLinks.length).toBe(3);
  for (const href of printInspection.mapLinks) {
    expect(href).toMatch(/^https:\/\/www\.google\.com\/maps\//);
  }

  // 5. Navigate to /trips in a new offline tab: saved trips list renders cleanly.
  const tab3 = await context.newPage();
  await tab3.goto('/trips', { waitUntil: 'domcontentloaded' });
  await expect(tab3.getByTestId('offline-saved-banner')).toBeVisible();
  await expect(tab3.getByRole('link', { name: 'Saigon Street Walk 2D' })).toBeVisible();
  await tab3.close();

  // 6. Update title on backend, restore network -> tab2 automatically refreshes to latest version and clears banner!
  const updatedRes = await request.put(`${API_BASE}/api/v1/trips/${tripId}`, {
    headers: {
      Authorization: `Bearer ${token}`,
      'X-Requested-With': 'saigonguide'
    },
    data: { title: 'Saigon Street Walk 2D (Updated Live)' }
  });
  expect(updatedRes.ok()).toBeTruthy();

  await context.setOffline(false);
  await tab2.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(tab2.getByRole('heading', { name: 'Saigon Street Walk 2D (Updated Live)' })).toBeVisible();
  await expect(tab2.getByTestId('offline-saved-banner')).toHaveCount(0);

  await context.close();
});

test('T-269 #3-#4: sleeping server 503 uses saved copy while 403/404 do not; logout and account switch wipe private saved trips', async ({
  browser,
  request
}) => {
  test.setTimeout(120_000);
  const userA = await registerUserAndTrip(request, 't269u1', 'Private Trip Alice');
  const userB = await registerUserAndTrip(request, 't269u2', 'Private Trip Bob');

  const context = await browser.newContext();
  await stubExternalMapTiles(context);
  await context.addCookies([
    { name: SESSION_COOKIE, value: userA.token, url: WEB_BASE, httpOnly: true, sameSite: 'Lax' }
  ]);
  await context.addInitScript(() => {
    localStorage.setItem('hcmc_skip:welcome_auth', JSON.stringify({ forever: true }));
    localStorage.setItem('hcmc_lang', 'en');
    if (!sessionStorage.getItem('t269_seeded')) {
      localStorage.setItem('hcmc_session_hint', '1');
      sessionStorage.setItem('t269_seeded', '1');
    }
  });

  const page = await context.newPage();
  await page.goto(`/trip/${userA.tripId}`, { waitUntil: 'load' });
  await expect(page.getByRole('heading', { name: 'Private Trip Alice' })).toBeVisible();
  await waitForActiveServiceWorker(page);

  // 1. Server returns 503 (sleeping Render): saved copy IS displayed with server-busy banner.
  let overrideStatus = 503;
  await page.route(`**/api/v1/trips/${userA.tripId}`, (route) => {
    if (!overrideStatus) return route.continue();
    return route.fulfill({
      status: overrideStatus,
      contentType: 'application/json',
      body: JSON.stringify({ detail: `Simulated ${overrideStatus}` })
    });
  });

  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: 'Private Trip Alice' })).toBeVisible();
  await expect(page.getByTestId('offline-saved-banner')).toContainText('Server is busy');

  // 2. Server returns 404 -> saved copy MUST NOT be shown.
  overrideStatus = 404;
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.getByTestId('offline-saved-banner')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Private Trip Alice' })).toHaveCount(0);

  // 3. Server returns 403 -> saved copy MUST NOT be shown.
  overrideStatus = 403;
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.getByTestId('offline-saved-banner')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Private Trip Alice' })).toHaveCount(0);

  overrideStatus = 0;
  await page.unroute(`**/api/v1/trips/${userA.tripId}`);

  // Re-open Alice's trip online so it is cached, then Sign out -> go offline -> zero trips accessible!
  await page.goto(`/trip/${userA.tripId}`, { waitUntil: 'load' });
  await expect(page.getByRole('heading', { name: 'Private Trip Alice' })).toBeVisible();

  const logoutDone = page.waitForResponse((res) => res.url().endsWith('/api/v1/auth/logout'));
  await page.getByRole('button', { name: 'Sign out' }).click();
  await logoutDone;
  await expect(page.getByRole('banner').getByRole('button', { name: 'Sign in' })).toBeVisible();

  await context.setOffline(true);
  await page.goto(`/trip/${userA.tripId}`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: 'Private Trip Alice' })).toHaveCount(0);
  await expect(page.getByTestId('offline-saved-banner')).toHaveCount(0);

  // 4. Account switch on shared machine: Alice saves trip, then Bob signs in -> Alice's cache purged!
  await context.setOffline(false);
  await context.addCookies([
    { name: SESSION_COOKIE, value: userA.token, url: WEB_BASE, httpOnly: true, sameSite: 'Lax' }
  ]);
  await page.evaluate(() => localStorage.setItem('hcmc_session_hint', '1'));
  await page.goto(`/trip/${userA.tripId}`, { waitUntil: 'load' });
  await expect(page.getByRole('heading', { name: 'Private Trip Alice' })).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('hcmc_offline_scope')))
    .toBe(`user:${userA.user.id}`);

  // Bob's session replaces cookie on the same browser profile without Alice clicking Sign out.
  await context.addCookies([
    { name: SESSION_COOKIE, value: userB.token, url: WEB_BASE, httpOnly: true, sameSite: 'Lax' }
  ]);
  await page.goto('/trips', { waitUntil: 'load' });
  await expect(page.getByRole('link', { name: 'Private Trip Bob' })).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('hcmc_offline_scope')))
    .toBe(`user:${userB.user.id}`);

  await context.setOffline(true);
  await page.goto(`/trip/${userA.tripId}`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: 'Private Trip Alice' })).toHaveCount(0);

  await context.close();
});

test('T-269 #5: second build deploy updates immediately without sticking on old HTML, and remote kill-switch disables SW in one deploy', async ({
  browser
}) => {
  test.setTimeout(90_000);
  let activeBuild = 'build-v1';
  let swEnabled = true;

  const upstream = new URL(WEB_BASE);
  const server = http.createServer(async (req, res) => {
    const pathname = (req.url || '/').split('?')[0];
    if (pathname === '/sw-config.json') {
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-cache, no-store, must-revalidate'
      });
      res.end(JSON.stringify({ enabled: swEnabled, version: activeBuild }));
      return;
    }

    const upstreamRes = await fetch(`${upstream.origin}${req.url}`, {
      method: req.method,
      headers: { accept: req.headers.accept || '*/*' }
    });
    const buf = Buffer.from(await upstreamRes.arrayBuffer());
    const contentType = upstreamRes.headers.get('content-type') || 'application/octet-stream';

    if (pathname === '/sw.js') {
      const patched = buf
        .toString('utf8')
        .replace(/const BUILD_ID = "[^"]+";/, `const BUILD_ID = ${JSON.stringify(activeBuild)};`);
      res.writeHead(200, {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Cache-Control': 'no-cache, no-store, must-revalidate',
        'Service-Worker-Allowed': '/'
      });
      res.end(patched);
      return;
    }

    if (contentType.includes('text/html')) {
      const patchedHtml = buf
        .toString('utf8')
        .replace('<html ', `<html data-deploy-version="${activeBuild}" `);
      res.writeHead(upstreamRes.status, {
        'Content-Type': contentType,
        'Cache-Control': 'no-cache, must-revalidate'
      });
      res.end(patchedHtml);
      return;
    }

    res.writeHead(upstreamRes.status, { 'Content-Type': contentType });
    res.end(buf);
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const deployOrigin = `http://127.0.0.1:${port}`;

  const context = await browser.newContext();
  await stubExternalMapTiles(context);
  await context.addInitScript(() => {
    localStorage.setItem('hcmc_skip:welcome_auth', JSON.stringify({ forever: true }));
  });

  try {
    const page = await context.newPage();
    await page.goto(`${deployOrigin}/`, { waitUntil: 'load' });
    await expect(page.locator('html')).toHaveAttribute('data-deploy-version', 'build-v1');
    await waitForActiveServiceWorker(page);
    await expect
      .poll(() => page.evaluate(() => caches.keys()))
      .toContain('hcmc-shell-build-v1');

    // Deploy Build v2: the VERY NEXT online visit must receive build-v2 HTML and clean up build-v1 cache!
    activeBuild = 'build-v2';
    const nextTab = await context.newPage();
    await nextTab.goto(`${deployOrigin}/`, { waitUntil: 'load' });
    await expect(nextTab.locator('html')).toHaveAttribute('data-deploy-version', 'build-v2');
    await expect
      .poll(() => nextTab.evaluate(() => caches.keys()))
      .toContain('hcmc-shell-build-v2');
    await expect
      .poll(() => nextTab.evaluate(async () => (await caches.keys()).includes('hcmc-shell-build-v1')))
      .toBe(false);

    // Remote kill-switch deploy (sw-config.json -> enabled: false): focusing or opening tab unregisters SW & deletes caches!
    swEnabled = false;
    await nextTab.reload({ waitUntil: 'load' });
    await expect
      .poll(() =>
        nextTab.evaluate(async () => {
          const regs = await navigator.serviceWorker.getRegistrations();
          return regs.length;
        })
      )
      .toBe(0);
    await expect
      .poll(() =>
        nextTab.evaluate(async () => {
          const keys = await caches.keys();
          return keys.filter((k) => k.startsWith('hcmc-'));
        })
      )
      .toEqual([]);
  } finally {
    await context.close();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('T-269 #1, #7, #12: blocked storage degrades without errors, saved trips evict past 20 limit, and Zalo WebView shows Safari guide', async ({
  browser,
  request
}) => {
  test.setTimeout(90_000);
  const { token, user, tripId } = await registerUserAndTrip(request, 't269edge', 'Saigon Edge Cases');

  // 1. Storage denied + Zalo in-app browser User-Agent: zero uncaught errors & clear Open-in-Safari guide.
  const zaloCtx = await browser.newContext({
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Zalo/24.06.01'
  });
  await stubExternalMapTiles(zaloCtx);
  await zaloCtx.addCookies([
    { name: SESSION_COOKIE, value: token, url: WEB_BASE, httpOnly: true, sameSite: 'Lax' }
  ]);
  await zaloCtx.addInitScript(() => {
    // Simulate broken IndexedDB & full/denied localStorage writes after initial language hint.
    Object.defineProperty(window, 'indexedDB', {
      configurable: true,
      get() {
        throw new DOMException('Blocked in private WebView', 'SecurityError');
      }
    });
    const origSetItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function patchedSetItem(key, val) {
      if (key === 'hcmc_lang' || key === 'hcmc_skip:welcome_auth') {
        return origSetItem.call(this, key, val);
      }
      throw new DOMException('QuotaExceededError', 'QuotaExceededError');
    };
    localStorage.setItem('hcmc_lang', 'en');
    localStorage.setItem('hcmc_skip:welcome_auth', JSON.stringify({ forever: true }));
  });

  const zaloPage = await zaloCtx.newPage();
  const pageErrors = [];
  zaloPage.on('pageerror', (err) => pageErrors.push(err.message));

  await zaloPage.goto(`/trip/${tripId}`, { waitUntil: 'load' });
  await expect(zaloPage.getByRole('heading', { name: 'Saigon Edge Cases' })).toBeVisible();
  expect(pageErrors).toEqual([]);

  // Clicking PDF inside Zalo opens the Safari help modal instead of doing nothing.
  await zaloPage.getByRole('button', { name: 'Export', exact: true }).click();
  await zaloPage.getByRole('dialog').getByRole('button', { name: /PDF/ }).click();
  const helpDialog = zaloPage.getByRole('dialog', { name: 'Open in browser to save PDF' });
  await expect(helpDialog).toBeVisible();
  await expect(helpDialog).toContainText('Zalo');
  await expect(helpDialog).toContainText('Safari');
  await expect(zaloPage.getByRole('dialog')).toHaveCount(1);
  await zaloCtx.close();

  // 2. Eviction over 20-trip limit in real IndexedDB: seed 22 old records, visit /trip/:id -> total capped at 20.
  const capCtx = await browser.newContext();
  await stubExternalMapTiles(capCtx);
  await capCtx.addCookies([
    { name: SESSION_COOKIE, value: token, url: WEB_BASE, httpOnly: true, sameSite: 'Lax' }
  ]);
  await capCtx.addInitScript(() => {
    localStorage.setItem('hcmc_skip:welcome_auth', JSON.stringify({ forever: true }));
    localStorage.setItem('hcmc_lang', 'en');
  });

  const capPage = await capCtx.newPage();
  await capPage.goto('/', { waitUntil: 'load' });
  await capPage.evaluate(async (scope) => {
    await new Promise((resolve, reject) => {
      const req = indexedDB.open('saigon_guide_offline_v1', 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('trips')) db.createObjectStore('trips', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('photos')) db.createObjectStore('photos', { keyPath: 'url' });
      };
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction('trips', 'readwrite');
        const store = tx.objectStore('trips');
        for (let i = 1; i <= 22; i += 1) {
          store.put({
            id: `old-seed-${i}`,
            ownerScope: scope,
            savedAt: new Date(1_700_000_000_000 + i * 1000).toISOString(),
            savedAtMs: 1_700_000_000_000 + i * 1000,
            lastAccessedAt: 1_700_000_000_000 + i * 1000,
            trip: { id: `old-seed-${i}`, title: `Old Trip ${i}`, days: 1 },
            itinerary_items: []
          });
        }
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => reject(tx.error);
      };
      req.onerror = () => reject(req.error);
    });
  }, `user:${user.id}`);

  await capPage.goto(`/trip/${tripId}`, { waitUntil: 'load' });
  await expect(capPage.getByRole('heading', { name: 'Saigon Edge Cases' })).toBeVisible();

  const storedIds = await capPage.evaluate(
    () =>
      new Promise((resolve) => {
        const req = indexedDB.open('saigon_guide_offline_v1', 1);
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction('trips', 'readonly');
          const allReq = tx.objectStore('trips').getAll();
          allReq.onsuccess = () => {
            const rows = allReq.result || [];
            db.close();
            resolve(rows.map((r) => r.id));
          };
        };
      })
  );
  expect(storedIds.length).toBe(20);
  expect(storedIds).toContain(tripId);
  expect(storedIds).not.toContain('old-seed-1');
  expect(storedIds).not.toContain('old-seed-2');
  expect(storedIds).not.toContain('old-seed-3');

  await capCtx.close();
});
