import { test, expect } from './fixtures.js';

const origin = [10.77, 106.69];
const destination = [10.78, 106.70];
const geometry = [origin, [10.776, 106.6905], [10.774, 106.697], destination];
const trip = { id: 't114', title: 'District 1', days: 1, member_count: 1, budget: 300000,
  status: 'generated', transport_mode: 'self_drive', start_lat: origin[0], start_lng: origin[1] };
const stop = { day_number: 1, order_index: 1, place_id: 'market', place_name: 'Market',
  latitude: destination[0], longitude: destination[1], estimated_cost: 0 };

for (const source of ['osrm', 'straight', 'unavailable']) {
  test(`trip map renders ${source} geometry and self-drive actions`, async ({ page }) => {
    const errors = [];
    const fareRequests = [];
    page.on('request', request => {
      if (request.url().endsWith('/transit/estimate')) fareRequests.push(request.url());
    });
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => {
      if (message.type() === 'error') errors.push(message.text());
    });
    // Keep third-party map tiles and their network errors out of this routing test.
    await page.route(/(?:tile\.openstreetmap\.org|basemaps\.cartocdn\.com|arcgisonline\.com)\//, route =>
      route.fulfill({ contentType: 'image/png', body: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6xkAAAAASUVORK5CYII=', 'base64') }));
    await page.route('**/api/v1/trips/t114', route => route.request().method() === 'OPTIONS'
      ? route.fallback() : route.fulfill({ json: { trip, itinerary_items: [stop] } }));
    // T-216: the trip page prefetches swap options in the background; t114 only exists in this mock.
    await page.route('**/api/v1/ai/swap-prefetch', route => route.request().method() === 'OPTIONS'
      ? route.fallback() : route.fulfill({ json: { trip_id: 't114', items: [] } }));
    await page.route('**/api/v1/places/nearby**', route => route.request().method() === 'OPTIONS'
      ? route.fallback() : route.fulfill({ json: { places: [] } }));
    // The stop has no photo, so its timeline card asks the catalog once (T-144).
    await page.route('**/api/v1/places/market', route => route.request().method() === 'OPTIONS'
      ? route.fallback() : route.fulfill({ json: {
        id: 'market', name: 'Market', name_vi: 'Market', latitude: destination[0], longitude: destination[1]
      } }));
    // The start point has no name. The server answers with the numbers when it finds no address,
    // and only then does Google Maps get coordinates.
    await page.route('**/geo/reverse**', route => route.request().method() === 'OPTIONS'
      ? route.fallback() : route.fulfill({ json: { label: '10.77000, 106.69000', lat: origin[0], lng: origin[1] } }));
    let calls = 0;
    await page.route('**/geo/route', route => {
      if (route.request().method() === 'OPTIONS') return route.fallback();
      calls++;
      expect(route.request().postDataJSON()).toEqual({ mode: 'self_drive', points: [
        { lat: origin[0], lng: origin[1] }, { lat: destination[0], lng: destination[1] }
      ] });
      // A broken upstream payload exercises the failure path without Chromium's HTTP error log.
      return route.fulfill({ json: source === 'unavailable' ? {} : {
        source, legs: [{ distance_km: 2.75, duration_min: 8,
          geometry: source === 'osrm' ? geometry : [origin, destination] }]
      } });
    });
    await page.goto('/trip/t114');
    const path = page.locator('.trip-leg-line');
    const markers = page.locator('.trip-map-marker');
    await expect(markers).toHaveCount(2);
    await expect(path).toHaveCount(1);
    const vertices = async () => ((await path.getAttribute('d'))?.match(/[ML]/gi) || []).length;
    await expect.poll(() => calls).toBe(1);
    if (source === 'osrm') {
      await expect.poll(vertices).toBeGreaterThan(await markers.count());
      await expect(page.getByText(/2\.75 km/)).toBeVisible();
    } else {
      await expect.poll(vertices).toBe(2);
      await expect(page.getByText('Estimated route', { exact: true })).toBeVisible();
    }
    const link = page.getByRole('link', { name: /Directions on Google Maps/i });
    const params = new URL(await link.getAttribute('href')).searchParams;
    expect(params.get('origin')).toBe(origin.join(','));
    expect(params.get('destination')).toBe(destination.join(','));
    expect(params.get('travelmode')).toBe('driving');
    await page.locator('#stop-1-1').getByRole('button', { name: /Details/i }).click();
    const drawer = page.getByRole('dialog');
    await expect(drawer).toBeVisible();
    await expect(drawer.getByRole('button', { name: /Book ride|Book a ride/i })).toHaveCount(0);
    const placeMapsHref = await drawer.getByRole('link', { name: /Directions/i }).getAttribute('href');
    expect(new URL(placeMapsHref).searchParams.get('query')).toContain('Market');
    expect(fareRequests).toEqual([]);
    expect(errors).toEqual([]);
  });
}

test('three legs share numbers and colors between map and itinerary', async ({ page }) => {
  const points = [origin, destination, [10.785, 106.709], [10.79, 106.705]];
  const stops = points.slice(1).map(([latitude, longitude], i) => ({
    ...stop, latitude, longitude, order_index: i + 1, place_id: String(i), place_name: 'Stop ' + (i + 1)
  }));
  await page.route('**/api/v1/trips/t114', route => route.request().method() === 'OPTIONS'
    ? route.fallback() : route.fulfill({ json: { trip, itinerary_items: stops } }));
  await page.route('**/geo/route', route => route.request().method() === 'OPTIONS'
    ? route.fallback() : route.fulfill({ json: {
      source: 'osrm', legs: stops.map((_, i) => ({
        geometry: [points[i], points[i + 1]], distance_km: 1, duration_min: 3
      }))
    } }));
  await page.goto('/trip/t114');
  const paths = page.locator('.trip-leg-line');
  const mapBadges = page.locator('.trip-leg-marker .trip-leg-badge');
  await expect(paths).toHaveCount(3);
  await expect(page.locator('.trip-leg-line[data-leg-index="0"]')).toHaveAttribute('stroke-dasharray', /.+/);
  // T-234: map shows only the active next leg badge by default (numeric, no "→"); other legs reveal on hover/highlight.
  await expect(page.locator('.trip-leg-marker[data-leg-badge-index="0"] .trip-leg-badge')).toBeVisible();
  await expect(page.locator('.trip-leg-marker[data-leg-badge-index="0"] .trip-leg-badge')).toHaveText('1');
  await expect(page.locator('.trip-leg-marker[data-leg-badge-index="1"]')).toBeHidden();
  await expect(page.locator('.trip-leg-marker[data-leg-badge-index="2"]')).toBeHidden();
  const strokes = [];
  for (let i = 0; i < 3; i++) {
    strokes.push(
      await page.locator(`.trip-leg-line[data-leg-index="${i}"]`).evaluate((node) => getComputedStyle(node).stroke)
    );
  }
  expect(new Set(strokes).size).toBe(2);
  for (const [i, color] of strokes.entries()) {
    const badge = page.locator(`#stop-1-${i + 1} .trip-leg-badge`);
    await expect(badge.locator('[aria-hidden]')).toHaveText(String(i + 1));
    await expect(mapBadges.nth(i)).toHaveText(String(i + 1));
    await expect(badge).toHaveCSS('background-color', color);
    await expect(mapBadges.nth(i)).toHaveCSS('background-color', color);
  }
  await page.locator('#stop-1-2 .trip-leg-badge').hover();
  await expect(page.locator('.trip-leg-marker[data-leg-badge-index="1"] .trip-leg-badge')).toBeVisible();
  await expect(page.locator('.trip-leg-marker[data-leg-badge-index="1"] .trip-leg-badge')).toHaveText('2');
});

test('hovering the second list badge highlights its map leg', async ({ page }) => {
  const points = [origin, destination, [10.785, 106.709], [10.79, 106.705]];
  const stops = points.slice(1).map(([latitude, longitude], i) => ({
    ...stop, latitude, longitude, order_index: i + 1, place_id: String(i), place_name: 'Stop ' + (i + 1)
  }));
  await page.route('**/api/v1/trips/t114', route => route.request().method() === 'OPTIONS'
    ? route.fallback() : route.fulfill({ json: { trip, itinerary_items: stops } }));
  await page.route('**/geo/route', route => route.request().method() === 'OPTIONS'
    ? route.fallback() : route.fulfill({ json: {
      source: 'osrm', legs: stops.map((_, i) => ({
        geometry: [points[i], points[i + 1]], distance_km: 1, duration_min: 3
      }))
    } }));
  await page.goto('/trip/t114');
  const paths = page.locator('.trip-leg-line');
  await expect(paths).toHaveCount(3);
  const badge = page.locator('#stop-1-2 .trip-leg-badge');
  await badge.scrollIntoViewIfNeeded();
  const topmost = await badge.evaluate(el => {
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return hit === el || el.contains(hit) ? 'badge' : hit?.outerHTML.slice(0, 120);
  });
  expect(topmost).toBe('badge');
  await badge.hover({ timeout: 5000 });
  await expect(page.locator('.trip-leg-line[data-leg-index="1"]')).toHaveAttribute('stroke-width', '5');
  await expect(page.locator('.trip-leg-line[data-leg-index="0"]')).toHaveAttribute('stroke-width', '5.5');
});

test('a very short leg hides its map badge so it does not cover the pins', async ({ page }) => {
  const near = [origin[0] + 0.0002, origin[1]];
  const shortStop = { ...stop, latitude: near[0], longitude: near[1] };
  await page.route('**/api/v1/trips/t114', route => route.request().method() === 'OPTIONS'
    ? route.fallback() : route.fulfill({ json: { trip, itinerary_items: [shortStop] } }));
  await page.route('**/geo/route', route => route.request().method() === 'OPTIONS'
    ? route.fallback() : route.fulfill({ json: {
      source: 'osrm', legs: [{ geometry: [origin, near], distance_km: 0.02, duration_min: 1 }]
    } }));
  await page.goto('/trip/t114');
  await expect(page.locator('.trip-leg-line')).toHaveCount(1);
  await expect(page.locator('.trip-leg-marker')).toBeHidden();
});
