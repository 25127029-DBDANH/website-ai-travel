import { expect, test } from './fixtures.js';

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6xkAAAAASUVORK5CYII=',
  'base64'
);

const TRIP_ID = 't262-e2e';

const BASE_TRIP = {
  id: TRIP_ID,
  title: 'Saigon Food & Culture',
  days: 1,
  member_count: 2,
  companion: 'couple',
  budget: 700000,
  status: 'completed',
  transport_mode: 'grab_bike',
  // Simulates an old saved trip whose start_location was saved as a raw coordinate pair.
  start_location: '10.7769, 106.7009',
  start_lat: 10.7769,
  start_lng: 106.7009,
  budget_warning:
    'Lịch trình ước tính vượt ngân sách nhóm 120.000 ₫. Chưa tìm được điểm thay thế phù hợp để giữ nguyên lịch trong ngân sách.',
  district_warning:
    '[SLOT_SKIPPED] Ngày 1, buổi sáng: bỏ khung ẩm thực. [DISTRICT_EXPANDED] Đã mở rộng sang Quận 10 vì các quận đã chọn thiếu điểm phù hợp.',
  meal_warning: '[MEAL_CUISINE] Ngày 1, bữa trưa tại Quận 5 dùng quán khác loại món đã chọn.'
};

const FIVE_STOPS = [
  {
    day_number: 1,
    order_index: 1,
    place_id: 's1',
    place_name: 'Dinh Độc Lập',
    address: '135 Nam Kỳ Khởi Nghĩa, Quận 1',
    district: 'Quận 1',
    category: 'sightseeing',
    latitude: 10.7769,
    longitude: 106.6953,
    estimated_cost: 40000,
    start_time: '08:00',
    end_time: '09:30',
    time_slot: '08:00 - 09:30',
    visited: false
  },
  {
    day_number: 1,
    order_index: 2,
    place_id: 's2',
    place_name: 'Cà Phê & Trà #2 | Sài Gòn',
    address: '109/36 Nguyễn Thiện Thuật, Quận 3',
    district: 'Quận 3',
    category: 'cafe',
    latitude: 10.7688,
    longitude: 106.6815,
    estimated_cost: 35000,
    start_time: '10:00',
    end_time: '11:00',
    time_slot: '10:00 - 11:00',
    visited: false,
    transit_info: { mode: 'grab_bike', distance_km: 2.1, duration_min: 8, estimated_fare_vnd: 14500 }
  },
  {
    day_number: 1,
    order_index: 3,
    place_id: 's3',
    place_name: 'Tiến Phát & Điểm tâm #1',
    address: '18 Đ. Ký Hoà, Phường 11, Quận 5',
    district: 'Quận 5',
    category: 'food',
    meal: 'lunch',
    is_lunch: true,
    latitude: 10.7544,
    longitude: 106.6632,
    estimated_cost: 120000,
    start_time: '11:30',
    end_time: '13:00',
    time_slot: '11:30 - 13:00',
    visited: false,
    transit_info: { mode: 'grab_bike', distance_km: 2.8, duration_min: 10, estimated_fare_vnd: 18000 }
  },
  {
    day_number: 1,
    order_index: 4,
    place_id: 's4',
    place_name: 'Bảo tàng Mỹ thuật TP.HCM',
    address: '97A Phó Đức Chính, Quận 1',
    district: 'Quận 1',
    category: 'sightseeing',
    latitude: 10.7699,
    longitude: 106.6995,
    estimated_cost: 30000,
    start_time: '14:00',
    end_time: '15:30',
    time_slot: '14:00 - 15:30',
    visited: false,
    transit_info: { mode: 'grab_bike', distance_km: 4.5, duration_min: 15, estimated_fare_vnd: 25800 }
  },
  {
    day_number: 1,
    order_index: 5,
    place_id: 's5',
    place_name: 'Bánh canh cua Út Lệ | Quận 10',
    address: '210 Tô Hiến Thành, Quận 10',
    district: 'Quận 10',
    category: 'food',
    meal: 'dinner',
    latitude: 10.7805,
    longitude: 106.6652,
    estimated_cost: 85000,
    start_time: '18:00',
    end_time: '19:30',
    time_slot: '18:00 - 19:30',
    visited: false,
    transit_info: { mode: 'grab_bike', distance_km: 4.2, duration_min: 14, estimated_fare_vnd: 24400 }
  }
];

async function installTripMocks(context, { reverseOk = true } = {}) {
  await context.route(
    /(?:tile\.openstreetmap\.org|tile\.openstreetmap\.fr|basemaps\.cartocdn\.com|arcgisonline\.com)\//,
    (route) => route.fulfill({ contentType: 'image/png', body: PNG_1X1 })
  );
  await context.route('**/api/v1/notifications**', (route) =>
    route.request().method() === 'OPTIONS'
      ? route.fallback()
      : route.fulfill({ json: { items: [], unread_count: 0, has_more: false } })
  );
  await context.route('**/api/v1/system/status', (route) =>
    route.request().method() === 'OPTIONS'
      ? route.fallback()
      : route.fulfill({ json: { ai: { state: 'ok', model_label: 'GPT' } } })
  );
  await context.route(`**/api/v1/trips/${TRIP_ID}`, (route) =>
    route.request().method() === 'OPTIONS'
      ? route.fallback()
      : route.fulfill({ json: { trip: BASE_TRIP, itinerary_items: FIVE_STOPS, companion: null } })
  );
  await context.route(`**/api/v1/trips/${TRIP_ID}/companion`, (route) =>
    route.request().method() === 'OPTIONS'
      ? route.fallback()
      : route.fulfill({ json: { companion: null } })
  );
  await context.route('**/api/v1/ai/swap-prefetch', (route) =>
    route.request().method() === 'OPTIONS'
      ? route.fallback()
      : route.fulfill({ json: { trip_id: TRIP_ID, items: [] } })
  );
  await context.route('**/api/v1/geo/reverse**', (route) => {
    if (route.request().method() === 'OPTIONS') return route.fallback();
    // What the real server does when it finds no address: 200, with the numbers as the label.
    if (!reverseOk) return route.fulfill({ json: { label: '10.77690, 106.70090', lat: 10.7769, lng: 106.7009 } });
    return route.fulfill({
      json: {
        label: '135 Nam Kỳ Khởi Nghĩa, Phường Bến Thành, Quận 1',
        lat: 10.7769,
        lng: 106.7009
      }
    });
  });
  await context.route('**/api/v1/geo/route', (route) => {
    if (route.request().method() === 'OPTIONS') return route.fallback();
    const { points } = route.request().postDataJSON();
    return route.fulfill({
      json: {
        source: 'osrm',
        legs: points.slice(1).map((end, i) => ({
          distance_km: 2.2,
          duration_min: 8,
          geometry: [
            [points[i].lat, points[i].lng],
            [end.lat, end.lng]
          ]
        }))
      }
    });
  });
  await context.route('**/api/v1/places/**', (route) =>
    route.request().method() === 'OPTIONS'
      ? route.fallback()
      : route.fulfill({ json: { id: 'p', name: 'Place', name_vi: 'Place', latitude: 10.77, longitude: 106.69 } })
  );
}

test('trip warnings move to bell across languages without duplicates on reload/new tab, route hint is removed, and Maps links carry names + addresses', async ({
  context,
  page
}) => {
  await installTripMocks(context, { reverseOk: true });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/trip/${TRIP_ID}`);

  // 1. No inline yellow warning strip in the itinerary panel, and no removed route hint copy.
  const itinerarySection = page.getByRole('region', { name: 'Your itinerary' });
  await expect(itinerarySection).toBeVisible();
  await expect(page.getByText(/\[DISTRICT_EXPANDED\]|\[SLOT_SKIPPED\]|\[MEAL_CUISINE\]/)).toHaveCount(0);
  await expect(page.getByText(/Open Google Maps for live traffic/i)).toHaveCount(0);

  // 2. Old saved coordinate pair "10.7769, 106.7009" is never shown; reverse-geocoded street address appears.
  await expect(page.getByText('10.7769, 106.7009')).toHaveCount(0);
  await expect(page.getByText('135 Nam Kỳ Khởi Nghĩa, Phường Bến Thành, Quận 1')).toBeVisible();

  // 3. Whole-day Google Maps link has compact inline 3-stop note and carries place names + addresses (&, #, |).
  const dayMapsLink = page.getByRole('link', { name: /Open the whole day in Google Maps/i });
  await expect(dayMapsLink).toBeVisible();
  await expect(dayMapsLink).toHaveAccessibleDescription(/first 3 stops in between/i);
  const dayHref = await dayMapsLink.getAttribute('href');
  expect(dayHref.length).toBeLessThanOrEqual(2048);
  const dayParams = new URL(dayHref).searchParams;
  expect(dayParams.get('origin')).toBe('135 Nam Kỳ Khởi Nghĩa, Phường Bến Thành, Quận 1, TP. Hồ Chí Minh');
  expect(dayParams.get('destination')).toBe('Bánh canh cua Út Lệ | Quận 10, 210 Tô Hiến Thành, Quận 10, TP. Hồ Chí Minh');
  const via = dayParams.get('waypoints').split('|');
  expect(via).toEqual([
    'Dinh Độc Lập, 135 Nam Kỳ Khởi Nghĩa, Quận 1, TP. Hồ Chí Minh',
    'Cà Phê & Trà #2, Sài Gòn, 109/36 Nguyễn Thiện Thuật, Quận 3, TP. Hồ Chí Minh',
    'Tiến Phát & Điểm tâm #1, 18 Đ. Ký Hoà, Phường 11, Quận 5, TP. Hồ Chí Minh'
  ]);

  // 4. Bell holds 1 clean English warning notification (zero [CODE], zero Vietnamese); clicking opens the trip.
  const bell = page.getByRole('button', { name: 'Notifications, 1 unread' });
  await expect(bell).toBeVisible();
  await bell.click();
  const dialog = page.getByRole('dialog', { name: 'Notifications' });
  await expect(dialog).toBeVisible();
  const itemBtn = dialog.getByRole('region', { name: 'Trips' }).getByRole('button').first();
  const enText = await itemBtn.innerText();
  expect(enText).not.toMatch(/\[[A-Z_]+\]/);
  expect(enText).toContain('Expanded to District 10');
  expect(enText).toContain('District 5');
  expect(enText).not.toMatch(/Quận|Ngày|Đã mở rộng/);

  // Navigate to home, then click the bell notification to confirm it navigates back to /trip/t262-e2e and marks read.
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await page.goto('/');
  await page.getByRole('button', { name: 'Notifications, 1 unread' }).click();
  await page.getByRole('dialog', { name: 'Notifications' }).getByRole('region', { name: 'Trips' }).getByRole('button').first().click();
  await expect(page).toHaveURL(new RegExp(`/trip/${TRIP_ID}$`));
  await expect(page.getByRole('button', { name: 'Notifications', exact: true })).toBeVisible();

  // 5. Reloading AND closing tab / opening a fresh tab (empty sessionStorage) neither duplicates nor marks unread again.
  await page.reload();
  await expect(page.getByRole('button', { name: 'Notifications', exact: true })).toBeVisible();

  const secondTab = await context.newPage();
  await secondTab.addInitScript(() => {
    localStorage.setItem('hcmc_skip:welcome_auth', JSON.stringify({ forever: true }));
    localStorage.setItem('hcmc_lang', 'ja');
  });
  await secondTab.goto(`/trip/${TRIP_ID}`);
  const jaBell = secondTab.getByRole('button', { name: '通知', exact: true });
  await expect(jaBell).toBeVisible();
  await jaBell.click();
  const jaDialog = secondTab.getByRole('dialog', { name: '通知' });
  const jaButtons = jaDialog.locator('ul button');
  await expect(jaButtons).toHaveCount(1);
  const jaText = await jaButtons.first().innerText();
  expect(jaText).not.toMatch(/\[[A-Z_]+\]/);
  expect(jaText).toContain('10区');
  expect(jaText).not.toMatch(/Quận|Ngày|District/);
  await secondTab.close();
});

test('when reverse geocoding fails, unnamed pins show friendly label on web and fall back to coordinates in Google Maps', async ({
  context,
  page
}) => {
  await installTripMocks(context, { reverseOk: false });
  await page.addInitScript(() => localStorage.setItem('hcmc_lang', 'vi'));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/trip/${TRIP_ID}`);

  await expect(page.getByText('10.7769, 106.7009')).toHaveCount(0);
  await expect(page.getByText('Điểm đã ghim trên bản đồ')).toBeVisible();

  const firstLegLink = page.getByRole('link', { name: /Dẫn đường bằng Google Maps/i }).first();
  const firstLegParams = new URL(await firstLegLink.getAttribute('href')).searchParams;
  expect(firstLegParams.get('origin')).toBe('10.7769,106.7009');
  expect(firstLegParams.get('destination')).toBe('Dinh Độc Lập, 135 Nam Kỳ Khởi Nghĩa, Quận 1, TP. Hồ Chí Minh');
});

test('signing in does not announce the same trip again', async ({ context, page }) => {
  await installTripMocks(context);
  let user = null;
  await context.route('**/api/v1/auth/me', (route) =>
    user ? route.fulfill({ json: { user } }) : route.fulfill({ status: 401, json: { detail: 'NOT_AUTHENTICATED' } })
  );
  await page.goto(`/trip/${TRIP_ID}`);
  await expect(page.getByRole('button', { name: 'Notifications, 1 unread' })).toBeVisible();

  user = { id: 7, username: 'traveler', display_name: 'Minh' };
  await page.evaluate((key) => localStorage.setItem(key, '1'), 'hcmc_session_hint');
  await page.reload();
  await expect(page.getByRole('link', { name: 'Minh' })).toBeVisible();
  // The note is still there to read, without a new badge.
  const bell = page.getByRole('button', { name: 'Notifications', exact: true });
  await expect(bell).toBeVisible();
  await bell.click();
  const trips = page.getByRole('dialog', { name: 'Notifications' }).getByRole('region', { name: 'Trips' });
  await expect(trips.getByRole('button')).toHaveCount(1);
});

test('editing the start point never shows numbers, and the Maps note stays beside its link on phones', async ({
  context,
  page
}) => {
  await installTripMocks(context, { reverseOk: false });
  for (const lang of ['vi', 'en', 'zh', 'ko', 'ja']) {
    await page.addInitScript((code) => localStorage.setItem('hcmc_lang', code), lang);
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto(`/trip/${TRIP_ID}`);
    const link = page.locator('a[aria-describedby][href*="waypoints="]');
    await expect(link).toBeVisible();
    const linkBox = await link.boundingBox();
    const noteBox = await page.locator(`[id="${await link.getAttribute('aria-describedby')}"]`).boundingBox();
    expect(noteBox.x, lang).toBeGreaterThanOrEqual(linkBox.x + linkBox.width);
    expect(noteBox.y, lang).toBeLessThan(linkBox.y + linkBox.height);
    expect(noteBox.x + noteBox.width, lang).toBeLessThanOrEqual(360);
  }

  await page.addInitScript(() => localStorage.setItem('hcmc_lang', 'en'));
  await page.goto(`/trip/${TRIP_ID}`);
  await page.getByRole('button', { name: /^(Edit|Change)/ }).first().click();
  const field = page.getByRole('dialog').getByRole('combobox');
  await expect(field).toHaveValue('Pinned spot on the map');
});
