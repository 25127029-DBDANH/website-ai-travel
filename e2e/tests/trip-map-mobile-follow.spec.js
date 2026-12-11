import { expect, test } from './fixtures.js';

const trip = { id: 't129', title: 'District 1', days: 2, member_count: 1,
  status: 'generated', transport_mode: 'self_drive', budget: 300000 };
const stops = [1, 2].flatMap(day => [1, 2, 3].map(order => ({
  day_number: day, order_index: order, place_id: `p-${day}-${order}`,
  place_name: `Place ${day}.${order}`, estimated_cost: 0,
  latitude: 10.77 + order * 0.003, longitude: 106.69 + day * 0.005 + order * 0.002
})));

async function visit(page, items = stops) {
  await page.addInitScript(() => localStorage.setItem('hcmc_lang', 'en'));
  await page.route('**/api/v1/trips/t129', route => route.request().method() === 'OPTIONS'
    ? route.fallback() : route.fulfill({ json: { trip, itinerary_items: items } }));
  await page.route('**/geo/route', route => {
    if (route.request().method() === 'OPTIONS') return route.fallback();
    const { points } = route.request().postDataJSON();
    const coordinates = points.map(({ lat, lng }) => [lat, lng]);
    return route.fulfill({ json: { source: 'osrm', legs: coordinates.slice(1).map((end, i) => ({
      geometry: [coordinates[i], end], distance_km: 1, duration_min: 4
    })) } });
  });
  await page.goto('/trip/t129');
}

test.describe('mobile day map', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test('timeline moves the camera, first map tap opens overview, outside tap collapses', async ({ page }) => {
    // Keep the full OSM France credit mounted even when external tiles are offline.
    await page.addInitScript(() => {
      localStorage.setItem('hcmc_quick_settings', JSON.stringify({ mapTileProvider: 'osmfr' }));
    });
    await page.route('https://*.tile.openstreetmap.fr/**', route => route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"/>'
    }));
    await visit(page);
    const open = page.getByRole('button', { name: 'Show full route', exact: true });
    const close = page.getByRole('button', { name: 'Collapse', exact: true });
    await expect(open).toHaveAttribute('aria-expanded', 'false');
    const map = page.locator('section[data-map-mode]');
    const leaflet = map.locator('.leaflet-container');
    // Unvisited OSRM legs are rendered as animated dashed polylines; wait for OSRM route load.
    await expect(map.getByText('Estimated route')).toHaveCount(0);
    await expect(leaflet.locator('.trip-leg-line')).toHaveCount(2);
    const credit = leaflet.locator('.leaflet-control-attribution');
    async function expectCompactCredit() {
      await expect(credit).toBeVisible();
      await expect(credit).toContainText('Leaflet');
      await expect(credit).toContainText('OpenStreetMap France');
      await expect(credit).toContainText('OpenStreetMap contributors');
      expect((await credit.boundingBox()).height).toBeLessThanOrEqual(20);
    }
    await expectCompactCredit();
    const compactHeight = (await map.boundingBox()).height;
    expect(compactHeight).toBeLessThanOrEqual(844 * 0.35);
    const pinOffset = () => leaflet.evaluate(container =>
      container.querySelector('.trip-map-marker').getBoundingClientRect().top - container.getBoundingClientRect().top);
    const start = await pinOffset();
    await page.locator('#stop-1-3').evaluate(card => {
      const list = card.closest('.overflow-y-auto');
      list.scrollTop = list.scrollHeight;
    });
    await expect.poll(async () => Math.abs(await pinOffset() - start)).toBeGreaterThan(30);
    await map.locator('.touch-pan-y').tap();
    await expect(close).toHaveAttribute('aria-expanded', 'true');
    await expectCompactCredit();
    await expect(map.locator('.leaflet-control-zoom-in')).toBeVisible();
    await expect(page.locator('.leaflet-popup')).toHaveCount(0);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect((await map.boundingBox()).height).toBeGreaterThan(compactHeight);
    await page.getByRole('navigation', { name: 'Select day' }).getByRole('button').first().tap();
    await expect(open).toHaveAttribute('aria-expanded', 'false');
    await open.press('Enter');
    await expect(close).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(open).toBeFocused();
  });

  test('locating a stop opens its popup and changing day starts at the first stop', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await visit(page);
    await expect(page.locator('[data-map-mode="follow"]')).toBeVisible();
    await page.locator('#stop-1-3').getByRole('button', { name: 'Details', exact: true }).click();
    const drawer = page.getByRole('dialog');
    await expect(drawer).toBeVisible();
    await drawer.getByRole('button', { name: 'Show on map', exact: true }).click();
    await expect(drawer).toBeHidden();
    await expect(page.locator('[data-map-mode="overview"] .leaflet-popup')).toContainText('Place 1.3');
    await page.getByRole('navigation', { name: 'Select day' }).getByRole('button').nth(1).click();
    await expect(page.locator('[data-map-mode="follow"]')).toBeVisible();
    await expect(page.locator('.leaflet-popup')).toHaveCount(0);
    await expect.poll(() => page.locator('#stop-2-1').evaluate(card =>
      card.closest('.overflow-y-auto').scrollTop)).toBe(0);
  });

  test('incomplete coordinates keep the standard map with available pins', async ({ page }) => {
    await visit(page, [stops[0], { ...stops[1], latitude: null }]);
    await expect(page.locator('.trip-map-marker')).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'Zoom in' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Show full route' })).toHaveCount(0);
  });
});

test('desktop keeps the interactive map beside the timeline', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await visit(page);
  const map = page.locator('.leaflet-container');
  await expect(map.locator('.trip-map-marker')).toHaveCount(3);
  await expect(page.getByRole('button', { name: 'Zoom in' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Show full route' })).toHaveCount(0);
  const bounds = await map.boundingBox();
  expect((await page.locator('#stop-1-1').boundingBox()).x).toBeGreaterThan(bounds.x + bounds.width);
});
