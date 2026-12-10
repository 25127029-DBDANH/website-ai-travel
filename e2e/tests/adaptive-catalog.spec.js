// T-220 (T-215 #6, #7, #8): rain, rush-hour and budget suggestions come from the real catalog
// (SQLite + seeded places), keep the stop's type and meal slot, and never point at a 404 place.
import { test, expect } from './fixtures.js';

const API = (process.env.E2E_API_URL || 'http://127.0.0.1:8000').replace(/\/$/, '');
const SESSION = '5b0c6f3e-2b7a-4c1e-9d55-7e2201220220';

async function catalogPlace(request, name) {
  const res = await request.get(`${API}/api/v1/places/search?limit=5&q=${encodeURIComponent(name)}`);
  expect(res.ok()).toBeTruthy();
  const { results } = await res.json();
  const place = results.find((p) => (p.name_vi || p.name) === name) || results[0];
  expect(place, `catalog has ${name}`).toBeTruthy();
  return place;
}

const leg = (km, min) => ({ mode: 'grab_bike', distance_km: km, duration_min: min, estimated_fare_vnd: 13800,
  is_rain_mode: false, is_rush_hour: false });

function stop(place, order, start, end, extra = {}) {
  return {
    day_number: 1, order_index: order, place_id: place.id, place_name: place.name_vi || place.name,
    category: place.category === 'culture' ? 'sightseeing' : place.category, district: place.district,
    latitude: place.latitude, longitude: place.longitude, start_time: start, end_time: end,
    time_slot: `${start} - ${end}`, estimated_cost: place.entry_fee_vnd || 0, is_indoor: place.is_indoor,
    address: place.address, ...extra
  };
}

async function createTrip(request) {
  const [museum, dinner, books, bar] = await Promise.all([
    catalogPlace(request, 'Bảo tàng Thành phố Hồ Chí Minh'),
    catalogPlace(request, 'Bếp Mẹ Ỉn - Nguyễn Thái Bình'),
    catalogPlace(request, 'Đường sách TP.HCM'),
    catalogPlace(request, 'East West Brewing Co.')
  ]);
  const items = [
    stop(museum, 1, '15:00', '17:20'),
    stop(dinner, 2, '17:30', '18:40', { meal: 'dinner', transit_info: leg(1.2, 5) }),
    stop(books, 3, '19:40', '20:40', { transit_info: leg(1.9, 8) }),
    stop(bar, 4, '21:00', '22:00', { transit_info: leg(1.6, 7) })
  ];
  const res = await request.post(`${API}/api/v1/trips/`, {
    headers: { 'x-session-id': SESSION },
    data: {
      title: 'T-220 adaptive', start_location: 'Quận 1, TP. Hồ Chí Minh', budget: 6_000_000, days: 1,
      member_count: 4, transport_mode: 'grab_bike', preferences: ['văn hóa'], source: 'form',
      itinerary_items: items
    }
  });
  expect(res.status(), await res.text()).toBe(201);
  const body = await res.json();
  return body.trip?.id || body.id;
}

async function savedDay(request, tripId) {
  const res = await request.get(`${API}/api/v1/trips/${tripId}`, { headers: { 'x-session-id': SESSION } });
  expect(res.ok()).toBeTruthy();
  const items = (await res.json()).itinerary_items.filter((it) => it.day_number === 1);
  return items.sort((a, b) => a.order_index - b.order_index);
}

function expectNoBackToBackMeals(day) {
  for (let i = 1; i < day.length; i += 1) {
    expect(Boolean(day[i - 1].meal && day[i].meal), `${day[i - 1].place_name} -> ${day[i].place_name}`).toBe(false);
  }
}

async function expectCatalogIds(request, alternatives) {
  for (const alt of alternatives) {
    const res = await request.get(`${API}/api/v1/places/${alt.place_id}`);
    expect(res.status(), alt.place_id).toBe(200);
  }
}

async function openTool(page, name) {
  const wait = page.waitForResponse((r) => r.url().includes('/api/v1/transit/alternatives') && r.request().method() === 'POST');
  await page.getByRole('button', { name: 'Itinerary tools' }).click();
  await page.getByRole('menuitem', { name }).click();
  const res = await wait;
  expect(res.status()).toBe(200);
  return res.json();
}

test.describe('adaptive suggestions from the catalog', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript((sid) => {
      localStorage.setItem('saigon_guide_session_id', sid);
      localStorage.setItem('hcmc_lang', 'en');
    }, SESSION);
  });

  test('rain, rush hour and budget use real places, real times and real savings', async ({ page, request }) => {
    const missingPlaces = [];
    page.on('response', (res) => {
      if (res.url().includes('/api/v1/places/') && res.status() === 404) missingPlaces.push(res.url());
    });
    const tripId = await createTrip(request);
    await page.goto(`/trip/${tripId}`);
    await expect(page.locator('#stop-1-4')).toBeVisible();

    // Rain (T-215 #8): the outdoor book street becomes an indoor place, never a second dinner.
    const rain = await openTool(page, 'Rain mode');
    const rainAlts = rain.targets[0].alternatives;
    expect(rain.targets[0].order_index).toBe(3);
    expect(rainAlts.length).toBeGreaterThan(0);
    for (const alt of rainAlts) {
      expect(alt.is_indoor).toBe(true);
      expect(['food', 'cafe']).not.toContain(alt.category);
    }
    await expectCatalogIds(request, rainAlts);
    const rainDialog = page.getByRole('dialog');
    await rainDialog.getByRole('button', { name: new RegExp(rainAlts[0].place_name.slice(0, 12)) }).click();
    await expect.poll(async () => (await savedDay(request, tripId))[2].place_id).toBe(rainAlts[0].place_id);
    let day = await savedDay(request, tripId);
    expect(day[2].start_time).toBe('19:40');
    expectNoBackToBackMeals(day);

    // Rush hour (T-215 #7): +20 min on the 17:30 leg really moves dinner past 17:30.
    const legBefore = Number(day[1].transit_info.duration_min);
    const clock = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    const expectedStart = clock(Math.max(17 * 60 + 30, 17 * 60 + 20 + legBefore + 20));
    expect(expectedStart > '17:30').toBe(true);
    const rush = await openTool(page, /Rush hour/);
    expect(rush.targets[0].order_index).toBe(2);
    await expectCatalogIds(request, rush.targets[0].alternatives);
    await page.getByRole('dialog').getByRole('button', { name: 'Keep the route and add a 20-minute buffer' }).click();
    await expect.poll(async () => (await savedDay(request, tripId))[1].start_time).toBe(expectedStart);
    day = await savedDay(request, tripId);
    expect(day[1].transit_info.is_rush_hour).toBe(true);
    expect(day[1].transit_info.duration_min).toBe(legBefore + 20);
    expect(day[0].start_time).toBe('15:00');
    expect(day[2].transit_info.is_rush_hour).toBe(false);
    // Turning the mode off puts dinner back at its planned time.
    await page.getByRole('button', { name: 'Itinerary tools' }).click();
    await page.getByRole('menuitem', { name: /Rush hour/ }).click();
    await expect.poll(async () => (await savedDay(request, tripId))[1].start_time).toBe('17:30');

    // Budget (T-215 #6): a cheaper place of the same type; the saving shown is positive.
    const budget = await openTool(page, 'Optimize budget');
    expect(budget.targets.length).toBeGreaterThan(0);
    for (const target of budget.targets) {
      await expectCatalogIds(request, target.alternatives);
      for (const alt of target.alternatives) {
        expect(alt.savings_vnd).toBe((target.estimated_cost - alt.estimated_cost) * 4);
        expect(alt.savings_vnd).toBeGreaterThan(0);
      }
    }
    const budgetDialog = page.getByRole('dialog');
    await expect(budgetDialog.getByText(/Savings/).first()).toBeVisible();
    await expect(budgetDialog).not.toContainText('-₫');
    await expect(budgetDialog).not.toContainText(/Savings\s*[-−]/);
    for (const text of await budgetDialog.getByText(/^Savings/).allTextContents()) {
      expect(Number(text.replace(/\D/g, ''))).toBeGreaterThan(0);
    }
    const before = await savedDay(request, tripId);
    const choice = budgetDialog.getByRole('button').filter({ hasText: /Savings/ }).first();
    await choice.click();
    await expect.poll(async () => JSON.stringify((await savedDay(request, tripId)).map((it) => it.place_id)))
      .not.toBe(JSON.stringify(before.map((it) => it.place_id)));
    day = await savedDay(request, tripId);
    const changed = day.findIndex((it, i) => it.place_id !== before[i].place_id);
    expect(changed).toBeGreaterThanOrEqual(0);
    expect(day[changed].category).toBe(before[changed].category);
    expect(day[changed].start_time).toBe(before[changed].start_time);
    expect(Number(day[changed].estimated_cost)).toBeLessThan(Number(before[changed].estimated_cost));
    expect(Boolean(day[changed].meal)).toBe(Boolean(before[changed].meal));
    await expectCatalogIds(request, [day[changed]]);
    expectNoBackToBackMeals(day);

    expect(missingPlaces).toEqual([]);
  });
});
