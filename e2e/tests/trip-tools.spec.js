// T-264: rush hour, rain, budget, packing and reminders act on the real itinerary.
import { expect, test } from './fixtures.js';

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6xkAAAAASUVORK5CYII=',
  'base64'
);
const TRIP_ID = 't264-e2e';
const hcmcDay = (offset) => new Date(Date.now() + 7 * 3_600_000 + offset * 86_400_000).toISOString().slice(0, 10);
const TOMORROW = hcmcDay(1);

const TRIP = {
  id: TRIP_ID, title: 'Trip tools', days: 2, member_count: 2, companion: 'couple', budget: 1_000_000,
  status: 'completed', transport_mode: 'grab_bike', start_location: 'Quận 1, TP. Hồ Chí Minh',
  start_lat: 10.7721, start_lng: 106.6983, travel_date: TOMORROW
};
const stop = (day, order, name, lat, lng, start, end, extra = {}) => ({
  day_number: day, order_index: order, place_id: `t264-${day}-${order}`, place_name: name, address: 'Quận 1', district: 'Quận 1',
  category: 'culture', latitude: lat, longitude: lng, start_time: start, end_time: end, time_slot: `${start} - ${end}`,
  estimated_cost: 0, is_indoor: true, visited: false,
  ...(order > 1 ? { transit_info: { mode: 'grab_bike', distance_km: 2.1, duration_min: 8, estimated_fare_vnd: 14500 } } : {}),
  ...extra
});
const ITEMS = [
  stop(1, 1, 'Chùa Ngọc Hoàng', 10.7919, 106.6983, '09:00', '10:30'),
  stop(1, 2, 'Công viên Tao Đàn', 10.7744, 106.6925, '15:00', '17:10', { is_indoor: false, category: 'park', estimated_cost: 90_000 }),
  stop(1, 3, 'Nhà hàng Hoa Túc', 10.7797, 106.7042, '17:20', '18:50', { category: 'food', estimated_cost: 600_000, meal: 'dinner' }),
  stop(2, 1, 'Dinh Độc Lập', 10.777, 106.6953, '09:00', '10:30', { estimated_cost: 40_000 })
];
const block = (from, to, rain_mm) => ({
  start: `${TOMORROW}T${from}:00+07:00`, end: `${TOMORROW}T${to}:00+07:00`, hours: 6, rain_mm, raining: rain_mm > 0, temperature_c: 30
});
const forecast = (mm) => {
  const afternoon = block('13:00', '19:00', mm);
  return {
    source: 'MET Norway', license: 'CC BY 4.0', updated_at: new Date().toISOString(), stale: false,
    days: [{ date: TOMORROW, available: true, periods: { morning: [block('07:00', '13:00', 0)], noon: [afternoon], afternoon: [afternoon], evening: [afternoon] } }]
  };
};

async function openTrip(context, page, { trip = {}, weather = (route) => route.fulfill({ json: forecast(9.4) }), wait = true } = {}) {
  let items = structuredClone(ITEMS);
  let companion = null;
  let saves = 0;
  const answer = (pattern, handler) =>
    context.route(pattern, (route) => (route.request().method() === 'OPTIONS' ? route.fallback() : handler(route)));
  await context.addInitScript(() => localStorage.setItem('hcmc_lang', 'en'));
  await context.route(
    /(?:tile\.openstreetmap\.org|tile\.openstreetmap\.fr|basemaps\.cartocdn\.com|arcgisonline\.com)\//,
    (route) => route.fulfill({ contentType: 'image/png', body: PNG_1X1 })
  );
  await answer('**/api/v1/notifications**', (route) => route.fulfill({ json: { items: [], unread_count: 0, has_more: false } }));
  await answer('**/api/v1/ai/swap-prefetch', (route) => route.fulfill({ json: { trip_id: TRIP_ID, items: [] } }));
  await answer('**/api/v1/geo/route', (route) => route.fulfill({ status: 503, json: { detail: 'off' } }));
  await answer('**/api/v1/places/**', (route) => route.fulfill({ status: 404, json: { detail: 'none' } }));
  await answer('**/api/v1/weather**', weather);
  await answer(`**/api/v1/trips/${TRIP_ID}`, (route) => {
    if (route.request().method() !== 'GET') {
      saves += 1;
      items = route.request().postDataJSON().itinerary_items || items;
    }
    return route.fulfill({ json: { trip: { ...TRIP, ...trip }, itinerary_items: items, companion } });
  });
  await answer(`**/api/v1/trips/${TRIP_ID}/companion`, (route) => {
    if (route.request().method() === 'PATCH') companion = { ...companion, ...route.request().postDataJSON() };
    return route.fulfill({ json: { companion } });
  });
  await page.goto(`/trip/${TRIP_ID}`);
  if (wait) await expect(page.locator('#stop-1-3')).toBeVisible();
  return { times: () => items.filter((it) => it.day_number === 1).map((it) => it.time_slot), saves: () => saves, companion: () => companion };
}
const openMenu = (page) => page.getByRole('button', { name: 'Itinerary tools' }).click();

test('a leg in the jam window offers the buffer in place; off again restores the exact times', async ({ context, page }) => {
  const trip = await openTrip(context, page);
  const planned = trip.times();
  const legStop = page.locator('#stop-1-3');
  await expect(legStop).toContainText('This leg falls in the 17:00–19:00 rush hour.');
  await expect(legStop).toContainText(/arrival moves 17:20 → 17:\d\d/);
  await expect(page.locator('#stop-1-2')).not.toContainText('rush hour');
  expect(trip.times()).toEqual(planned);

  // An impatient double tap applies it once.
  await legStop.getByRole('button', { name: 'Add 20 min' }).dblclick();
  await expect.poll(() => trip.times()[2]).not.toBe(planned[2]);
  await expect(legStop.getByRole('button', { name: 'Add 20 min' })).toHaveCount(0);
  expect(trip.times().slice(0, 2)).toEqual(planned.slice(0, 2));
  expect(trip.saves()).toBe(1);

  await page.getByRole('button', { name: 'Turn off', exact: true }).click();
  await expect.poll(() => trip.times()).toEqual(planned);
});

test('a late rain forecast lands on the outdoor stop without moving the page, then opens its swap', async ({ context, page }) => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  await openTrip(context, page, {
    weather: async (route) => {
      await gate;
      await route.fulfill({ json: forecast(9.4) });
    }
  });
  const park = page.locator('#stop-1-2');
  await expect(park).toContainText('Checking the rain forecast');
  await expect(page.locator('#stop-1-1')).not.toContainText('rain');
  const offset = () => page.evaluate(() => document.querySelector('#stop-1-3').offsetTop);
  const before = await offset();
  release();
  await expect(park).toContainText('Rain possible between 13:00 - 19:00');
  expect(await offset()).toBe(before);
  await expect(page.locator('body')).not.toContainText(/\d\s?% (chance|rain)|\bmm\b/i);
  await expect(page.getByRole('link', { name: /MET Norway/ })).toHaveAttribute('href', /met\.no/);

  await park.getByRole('button', { name: /Rain possible/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Rain mode' });
  await expect(dialog).toContainText('Công viên Tao Đàn');
  await expect(dialog).toContainText(/rides cost about ₫?[\d.,]+.* → /);
});

test('light rain is not an alert, and a failed source stays silent while rain mode still works', async ({ context, page, browser }) => {
  await openTrip(context, page, { weather: (route) => route.fulfill({ json: forecast(0.3) }) });
  await expect(page.locator('#stop-1-2')).toContainText('No significant rain forecast');
  await expect(page.getByRole('button', { name: /Rain possible/ })).toHaveCount(0);

  const other = await browser.newContext();
  await other.addInitScript(() => localStorage.setItem('hcmc_skip:welcome_auth', JSON.stringify({ forever: true })));
  const second = await other.newPage();
  const failed = second.waitForResponse((res) => res.url().includes('/api/v1/weather'));
  await openTrip(other, second, { weather: (route) => route.fulfill({ status: 503, json: { detail: 'down' } }) });
  await failed;
  await expect(second.locator('#stop-1-2')).not.toContainText(/rain/i);
  await expect(second.getByRole('link', { name: /MET Norway/ })).toHaveCount(0);
  await expect(second.getByRole('alert')).toHaveCount(0);
  await openMenu(second);
  await second.getByRole('menuitem', { name: 'Rain mode' }).click();
  await expect(second.getByRole('dialog', { name: 'Rain mode' }).getByRole('button', { name: 'Keep stops and switch to GrabCar' })).toBeEnabled();
  await other.close();
});

test('no travel date: no forecast request; self-drive rain advice is useful and free', async ({ context, page }) => {
  let asked = 0;
  await openTrip(context, page, {
    trip: { travel_date: null, transport_mode: 'self_drive' },
    weather: (route) => { asked += 1; return route.fulfill({ json: forecast(9.4) }); }
  });
  await expect(page.locator('#stop-1-2')).not.toContainText(/rain/i);
  await openMenu(page);
  await page.getByRole('menuitem', { name: 'Rain mode' }).click();
  const dialog = page.getByRole('dialog', { name: 'Rain mode' });
  await expect(dialog).toContainText('carry a raincoat, avoid streets that flood, park under cover');
  await expect(dialog).toContainText('does not change ride costs');
  expect(asked).toBe(0);
});

test('budget says how the day stands, retries after a failure, and lists more than one stop', async ({ context, page }) => {
  let calls = 0;
  const target = (order, cost, alt, latitude, longitude) => ({
    order_index: order, estimated_cost: cost,
    alternatives: [{ place_id: `alt-${order}`, place_name: alt, address: 'Quận 1', district: 'Quận 1', latitude, longitude,
      estimated_cost: 50_000, editorial_score: 4.4, distance_km: 0.2, category: 'food', is_indoor: true, savings_vnd: (cost - 50_000) * 2 }]
  });
  await context.route('**/api/v1/transit/alternatives', (route) => {
    if (route.request().method() === 'OPTIONS') return route.fallback();
    calls += 1;
    return calls === 1
      ? route.fulfill({ status: 503, json: { detail: 'down' } })
      : route.fulfill({ json: { mode: 'budget', targets: [target(3, 600_000, 'Cheaper dinner', 10.7797, 106.7042), target(2, 90_000, 'Cheaper garden', 10.7744, 106.6925)] } });
  });
  await openTrip(context, page);
  await openMenu(page);
  await page.getByRole('menuitem', { name: 'Optimize budget' }).click();
  const dialog = page.getByRole('dialog', { name: 'Optimize budget' });
  await expect(dialog).toContainText(/Day 1 is .+ over/);
  await expect(dialog.getByRole('alert')).toContainText('Could not load suggestions');
  await expect(dialog).not.toContainText('No cheaper place');
  await dialog.getByRole('button', { name: 'Try again' }).click();
  await expect(dialog.getByRole('button', { name: /Cheaper dinner.*Savings/s })).toBeVisible();
  // 2 × (90,000 − 50,000), less the dearer ride: the saving is what the group really keeps.
  await expect(dialog.getByRole('button', { name: /Cheaper garden.*Savings ₫76,464/s })).toBeVisible();
});

test('tools menu is grouped, complete, on screen on a phone, and duplicate stays in the page menu', async ({ context, page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openTrip(context, page);
  // Only the list scrolls. If the clipped panel around it can scroll too, jumping to a stop blanks the screen.
  const park = page.locator('#stop-1-2');
  await expect(park.getByRole('button', { name: /Rain possible/ })).toBeAttached();
  await park.evaluate((el) => el.scrollIntoView({ block: 'start' }));
  expect(await park.evaluate((el) => {
    const panel = el.closest('section');
    return { extra: panel.scrollHeight - panel.clientHeight, scrolled: panel.scrollTop };
  })).toEqual({ extra: 0, scrolled: 0 });
  await page.evaluate(() => window.scrollTo(0, 0));

  await openMenu(page);
  const menu = page.getByRole('menu', { name: 'Itinerary tools' });
  await expect(menu.getByRole('group', { name: 'On the road' }).getByRole('menuitem')).toHaveCount(2);
  await expect(menu.getByRole('group', { name: 'Before you go' }).getByRole('menuitem')).toHaveCount(2);
  await expect(menu.getByRole('menuitem', { name: 'Rain mode' })).toHaveAccessibleDescription(/ride cost in the rain/);
  await expect(menu.getByRole('menuitem', { name: /Duplicate/ })).toHaveCount(0);
  const box = await menu.boundingBox();
  expect(box.x).toBeGreaterThanOrEqual(12);
  expect(box.x + box.width).toBeLessThanOrEqual(378);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByRole('menuitem', { name: 'Optimize budget' })).toBeFocused();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Trip options', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: 'Duplicate trip' })).toBeVisible();
});

test('packing explains each item and keeps what was ticked', async ({ context, page }) => {
  const trip = await openTrip(context, page);
  const open = async () => {
    await openMenu(page);
    await page.getByRole('menuitem', { name: 'Packing checklist' }).click();
    return page.getByRole('dialog', { name: 'Packing checklist' });
  };
  let dialog = await open();
  await expect(dialog).toContainText('You visit Chùa Ngọc Hoàng');
  await expect(dialog).toContainText(/Rain possible on \d/);
  await dialog.getByRole('checkbox', { name: /Sleeved top/ }).check();
  await expect.poll(() => trip.companion()?.packing).toEqual(['temple-wear']);
  await page.reload();
  await expect(page.locator('#stop-1-3')).toBeVisible();
  dialog = await open();
  await expect(dialog.getByRole('checkbox', { name: /Sleeved top/ })).toBeChecked();
});

test('departure reminder arrives while the Expenses tab is open, once', async ({ context, page }) => {
  await page.clock.install({ time: new Date(`${TOMORROW}T08:43:00+07:00`) });
  await openTrip(context, page);
  await page.getByRole('tab', { name: 'Expenses', exact: true }).click();
  await expect(page.locator('#stop-1-3')).toHaveCount(0);
  const bell = page.getByRole('button', { name: /^Notifications/ });
  await expect(bell).toHaveAccessibleName('Notifications');
  await page.clock.runFor(3 * 60_000);
  await expect(bell).toHaveAccessibleName('Notifications, 1 unread');
  await page.getByRole('tab', { name: 'Itinerary', exact: true }).click();
  await page.getByRole('tab', { name: 'Live mode', exact: true }).click();
  await page.clock.runFor(5 * 60_000);
  await expect(bell).toHaveAccessibleName('Notifications, 1 unread');
  await bell.click();
  await page.clock.runFor(1000);
  await expect(page.getByText('Your visit to Chùa Ngọc Hoàng starts at 09:00.')).toHaveCount(1);
});
