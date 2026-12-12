import { test, expect } from './fixtures.js';

// T-218 (T-215 #1, #10, #11): expenses, day anchors and the packing list are stored with the
// trip on the backend, so they survive a tab switch, a reload and another browser.
const API_BASE = process.env.E2E_API_URL || 'http://127.0.0.1:8000';
// T-227: the web keeps the session in the backend's httpOnly cookie ("sg_session" outside production).
const WEB_BASE = process.env.E2E_BASE_URL || 'http://127.0.0.1:4173';
const SESSION_COOKIE = 'sg_session';
const transparentPng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
);

function stop(day, order, name, lat, lng, start, end, cost, transit = null) {
  return {
    day_number: day,
    order_index: order,
    place_id: `t218-${day}-${order}`,
    place_name: name,
    category: 'culture',
    district: 'Quận 1',
    estimated_cost: cost,
    latitude: lat,
    longitude: lng,
    start_time: start,
    end_time: end,
    time_slot: `${start} - ${end}`,
    ...(transit ? { transit_info: transit } : {})
  };
}

const ITEMS = [
  stop(1, 1, 'Dinh Độc Lập', 10.7769, 106.6956, '09:00', '10:00', 40000),
  stop(1, 2, 'Chợ Bến Thành', 10.7726, 106.6982, '10:30', '11:30', 0, {
    mode: 'grab_bike', distance_km: 0.8, duration_min: 5, estimated_fare_vnd: 13800
  }),
  stop(2, 1, 'Bảo tàng Mỹ thuật', 10.7698, 106.6995, '09:00', '10:00', 30000),
  stop(2, 2, 'Phố đi bộ Nguyễn Huệ', 10.7741, 106.703, '10:30', '11:30', 0, {
    mode: 'grab_bike', distance_km: 0.9, duration_min: 5, estimated_fare_vnd: 13800
  })
];

const LEGACY_ANCHORS = {
  1: {
    start: { mode: 'custom', label: 'Khách sạn E2E T218', lat: 10.7795, lng: 106.699 },
    end: { mode: 'return_start' }
  }
};

async function setupAccountAndTrip(request) {
  const username = `t218_${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
  const reg = await request.post(`${API_BASE}/api/v1/auth/register`, {
    data: { username, password: 'SaigonTrip!2026' }
  });
  expect(reg.status(), await reg.text()).toBe(201);
  const token = (await reg.json()).token;
  const created = await request.post(`${API_BASE}/api/v1/trips/`, {
    // Playwright keeps the session cookie from register, so send the CSRF header too.
    headers: { Authorization: `Bearer ${token}`, 'X-Requested-With': 'saigonguide' },
    data: {
      title: 'T-218 lưu dữ liệu chuyến',
      days: 2,
      budget: 3_000_000,
      member_count: 1,
      companion: 'solo',
      transport_mode: 'grab_bike',
      start_location: 'Quận 1, TP. Hồ Chí Minh',
      start_lat: 10.7769,
      start_lng: 106.7009,
      itinerary_items: ITEMS
    }
  });
  expect(created.status(), await created.text()).toBe(201);
  return { token, tripId: (await created.json()).id };
}

async function openAs(browser, token, extraInit = null) {
  const context = await browser.newContext();
  if (token) {
    await context.addCookies([{ name: SESSION_COOKIE, value: token, url: WEB_BASE, httpOnly: true, sameSite: 'Lax' }]);
  }
  await context.addInitScript(
    ({ init }) => {
      localStorage.setItem('hcmc_skip:welcome_auth', JSON.stringify({ forever: true }));
      localStorage.setItem('hcmc_lang', 'en');
      if (init && !sessionStorage.getItem('t218-init-done')) {
        localStorage.setItem(init.key, init.value);
        sessionStorage.setItem('t218-init-done', '1');
      }
    },
    { init: extraInit }
  );
  const page = await context.newPage();
  await page.route(
    /^https:\/\/(?:tile\.openstreetmap\.org|server\.arcgisonline\.com|[abc]\.tile\.openstreetmap\.fr|[a-d]\.basemaps\.cartocdn\.com)\//,
    (route) => route.fulfill({ status: 200, contentType: 'image/png', body: transparentPng })
  );
  return { context, page };
}

const isCompanionPatch = (res) =>
  res.request().method() === 'PATCH' && /\/api\/v1\/trips\/[^/]+\/companion$/.test(res.url()) && res.ok();

async function tripPageTotal(page) {
  const amount = page
    .getByRole('button', { name: /budget breakdown/i })
    .locator('span.tabular-nums')
    .first();
  await expect(amount).toHaveText(/₫|VND|\d/);
  return (await amount.textContent()).trim();
}

test('T-218: expenses, anchors and packing persist across tabs, reloads and browsers', async ({ browser, request }) => {
  test.setTimeout(120_000);
  const { token, tripId } = await setupAccountAndTrip(request);
  const legacyKey = `saigon-guide-day-anchors-v1:${tripId}`;

  // ---- Browser A: old build left anchors in localStorage -> uploaded once, key removed.
  const a = await openAs(browser, token, { key: legacyKey, value: JSON.stringify(LEGACY_ANCHORS) });
  const migrated = a.page.waitForResponse(isCompanionPatch);
  await a.page.goto(`/trip/${tripId}`);
  await migrated;
  await expect(a.page.getByText('Khách sạn E2E T218').first()).toBeVisible();
  await expect.poll(() => a.page.evaluate((key) => localStorage.getItem(key), legacyKey)).toBeNull();

  // #11 packing: nothing pre-ticked; tick one item.
  await a.page.getByRole('button', { name: 'Itinerary tools' }).click();
  await a.page.getByRole('menuitem', { name: 'Packing checklist' }).click();
  const packingDialog = a.page.getByRole('dialog', { name: 'Packing checklist' });
  const boxes = packingDialog.getByRole('checkbox');
  await expect(boxes.first()).toBeVisible();
  const boxCount = await boxes.count();
  for (let i = 0; i < boxCount; i += 1) await expect(boxes.nth(i)).not.toBeChecked();
  const packed = a.page.waitForResponse(isCompanionPatch);
  await boxes.nth(1).check();
  await packed;
  await packingDialog.getByRole('button', { name: 'Done' }).click();

  // #1 expense: add on Day 2 -> switch tab -> back -> reload.
  await a.page.getByRole('tab', { name: 'Expenses', exact: true }).click();
  await a.page.getByRole('button', { name: 'Add expense' }).click();
  await a.page.locator('#expense-custom-name').fill('Nước suối E2E');
  await a.page.locator('#expense-custom-day').selectOption('2');
  await a.page.locator('#expense-custom-amount').fill('120000');
  const added = a.page.waitForResponse(isCompanionPatch);
  await a.page.getByRole('button', { name: 'Add', exact: true }).click();
  await added;
  const customRow = a.page.locator('table').getByText('Nước suối E2E (Day 2)');
  await expect(customRow).toBeVisible();

  await a.page.getByRole('tab', { name: 'Itinerary', exact: true }).click();
  await a.page.getByRole('tab', { name: 'Expenses', exact: true }).click();
  await expect(customRow).toBeVisible();
  await a.page.reload();
  await a.page.getByRole('tab', { name: 'Expenses', exact: true }).click();
  await expect(a.page.locator('table').getByText('Nước suối E2E (Day 2)')).toBeVisible();
  await a.context.close();

  // ---- Browser B (new context, same account): anchors, packing, expenses still there.
  const b = await openAs(browser, token);
  await b.page.goto(`/trip/${tripId}`);
  await expect(b.page.getByText('Khách sạn E2E T218').first()).toBeVisible();
  const pageTotal = await tripPageTotal(b.page);

  await b.page.getByRole('button', { name: 'Itinerary tools' }).click();
  await b.page.getByRole('menuitem', { name: 'Packing checklist' }).click();
  const dialogB = b.page.getByRole('dialog', { name: 'Packing checklist' });
  await expect(dialogB.getByRole('checkbox').nth(1)).toBeChecked();
  await expect(dialogB.getByRole('checkbox').nth(0)).not.toBeChecked();
  await dialogB.getByRole('button', { name: 'Done' }).click();

  await b.page.getByRole('tab', { name: 'Expenses', exact: true }).click();
  await expect(b.page.locator('table').getByText('Nước suối E2E (Day 2)')).toBeVisible();

  // #10 My Trips shows the same total as the trip page (anchor legs included).
  await b.page.goto('/trips');
  await expect(b.page.getByText(`${pageTotal} /`, { exact: false }).first()).toBeVisible();
  await b.context.close();

  // ---- Share link: no expenses, budget or anchors for viewers.
  const share = await request.post(`${API_BASE}/api/v1/trips/${tripId}/share`, {
    headers: { Authorization: `Bearer ${token}`, 'X-Requested-With': 'saigonguide' }
  });
  expect(share.ok()).toBeTruthy();
  const shareToken = (await share.json()).token;
  const publicRes = await request.get(`${API_BASE}/api/v1/trips/shared/${shareToken}`);
  const publicText = await publicRes.text();
  expect(publicRes.ok()).toBeTruthy();
  expect(JSON.parse(publicText).companion).toBeNull();
  expect(publicText).not.toContain('Nước suối E2E');
  expect(publicText).not.toContain('Khách sạn E2E T218');

  const viewer = await openAs(browser, null);
  await viewer.page.goto(`/s/${shareToken}`);
  await expect(viewer.page.getByText('Dinh Độc Lập').first()).toBeVisible();
  await expect(viewer.page.getByText('Nước suối E2E')).toHaveCount(0);
  await expect(viewer.page.getByText('Khách sạn E2E T218')).toHaveCount(0);
  await viewer.context.close();
});

test('T-218 #9: a typed start address is geocoded on blur, or the step warns before moving on', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('hcmc_lang', 'vi'));
  let found = false;
  await page.route('**/api/v1/geo/search**', async (route) => {
    if (route.request().method() === 'OPTIONS') return route.continue();
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: { 'access-control-allow-origin': new URL(page.url()).origin },
      body: JSON.stringify({
        results: found
          ? [{ label: '51 Nguyễn Trãi, Quận 1, TP. Hồ Chí Minh', district: 'Quận 1', city: 'TP. Hồ Chí Minh', lat: 10.7711, lng: 106.6932 }]
          : []
      })
    });
  });
  await page.route(
    /^https:\/\/(?:tile\.openstreetmap\.org|server\.arcgisonline\.com|[abc]\.tile\.openstreetmap\.fr|[a-d]\.basemaps\.cartocdn\.com)\//,
    (route) => route.fulfill({ status: 200, contentType: 'image/png', body: transparentPng })
  );

  // #141: form lập lịch nằm ở trang /plan riêng.
  await page.goto('/plan', { waitUntil: 'load' });
  const plan = page.locator('#plan');
  await plan.getByRole('heading', { level: 3, name: 'Mô tả chuyến đi', exact: true }).scrollIntoViewIfNeeded();
  await plan.getByRole('button', { name: 'Tự chọn từng bước', exact: true }).click();
  const address = plan.locator('#trip-start');
  await expect(address).toHaveValue('Quận 1, TP. Hồ Chí Minh');
  // The default start already has a pin (it used to have no coordinates at all).
  await expect(plan.locator('[data-start-address-map="true"] .leaflet-marker-icon')).toBeVisible();

  // Not found: inline warning, and "Tiếp" stays on this step with an error.
  await address.fill('Nhà riêng không tìm thấy');
  await plan.locator('#trip-day-start').focus();
  await expect(plan.getByText('Không tìm thấy địa chỉ này trên bản đồ', { exact: false })).toBeVisible();
  await plan.getByRole('button', { name: 'Tiếp', exact: true }).click();
  await expect(plan.getByText('Chưa định vị được địa chỉ này trên bản đồ', { exact: false })).toBeVisible();
  await expect(address).toHaveAttribute('aria-invalid', 'true');

  // Found on blur: the typed text stays and the pin appears without picking a suggestion.
  found = true;
  await address.fill('51 Nguyễn Trãi');
  await plan.locator('#trip-day-start').focus();
  await expect(plan.getByText('Đã định vị trên bản đồ', { exact: false })).toBeVisible();
  await expect(address).toHaveValue('51 Nguyễn Trãi');
  await expect(plan.locator('[data-start-address-map="true"] .leaflet-marker-icon')).toBeVisible();
  await expect(address).not.toHaveAttribute('aria-invalid', 'true');
});
