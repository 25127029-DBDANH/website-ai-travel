import { Buffer } from 'node:buffer';
import { test, expect } from './fixtures.js';

// T-144: a saved trip keeps a snapshot photo_url per stop. When that snapshot is
// empty or dead, the timeline card must fall back to the live catalog photo
// (the same one the place drawer shows) instead of losing the image.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
);
const photo = (id) => `https://lh3.googleusercontent.com/gps-cs-s/${id}=w800-h600-k-no`;
const trip = { id: 't144', title: 'Photos', days: 1, member_count: 1, budget: 300000,
  status: 'generated', transport_mode: 'self_drive' };
const base = { day_number: 1, estimated_cost: 0, category: 'sightseeing' };
const stops = [
  { ...base, order_index: 1, place_id: 'ok', place_name: 'Stop OK',
    latitude: 10.776, longitude: 106.700, photo_url: photo('good-snapshot') },
  { ...base, order_index: 2, place_id: 'dead', place_name: 'Stop Dead',
    latitude: 10.778, longitude: 106.702, photo_url: photo('dead-snapshot') },
  { ...base, order_index: 3, place_id: 'empty', place_name: 'Stop Empty',
    latitude: 10.780, longitude: 106.704, photo_url: '' }
];
const catalog = {
  dead: { id: 'dead', name_vi: 'Stop Dead', photo_url: photo('catalog-dead'),
    photos: [{ url: photo('catalog-dead'), source: 'Google Maps' }] },
  empty: { id: 'empty', name_vi: 'Stop Empty', photo_url: photo('catalog-empty'),
    photos: [{ url: photo('catalog-empty'), source: 'Google Maps' }] }
};

test('timeline keeps a photo when the saved snapshot is dead or empty', async ({ page }) => {
  const detailRequests = [];
  const photoStatus = new Map();
  page.on('requestfinished', async (request) => {
    if (request.url().includes('lh3.googleusercontent.com')) {
      photoStatus.set(request.url(), (await request.response())?.status());
    }
  });
  await page.route(/lh3\.googleusercontent\.com\//, (route) =>
    route.request().url().includes('dead-snapshot')
      ? route.fulfill({ status: 404, body: '' })
      : route.fulfill({ contentType: 'image/png', body: PNG }));
  await page.route(/(?:tile\.openstreetmap\.org|basemaps\.cartocdn\.com|arcgisonline\.com)\//, (route) =>
    route.fulfill({ contentType: 'image/png', body: PNG }));
  await page.route('**/geo/route', (route) => route.request().method() === 'OPTIONS'
    ? route.fallback() : route.fulfill({ json: {} }));
  await page.route('**/api/v1/trips/t144', (route) => route.request().method() === 'OPTIONS'
    ? route.fallback() : route.fulfill({ json: { trip, itinerary_items: stops } }));
  await page.route(/\/api\/v1\/places\/(ok|dead|empty)$/, (route) => {
    if (route.request().method() === 'OPTIONS') return route.fallback();
    const id = route.request().url().split('/').pop();
    detailRequests.push(id);
    return catalog[id] ? route.fulfill({ json: catalog[id] }) : route.fulfill({ status: 404, json: {} });
  });

  await page.goto('/trip/t144');
  const card = (name) => page.locator('article').filter({ hasText: name }).locator('img');

  await expect(card('Stop OK')).toHaveAttribute('src', /good-snapshot=w480-h360-k-no/);
  await expect(card('Stop OK')).toHaveAttribute('srcset', /=w240-h180-k-no 240w/);
  await expect(card('Stop OK')).toHaveAttribute('fetchpriority', 'high');
  await expect(card('Stop Dead')).toHaveAttribute('src', /catalog-dead=w480-h360-k-no/);
  await expect(card('Stop Dead')).toHaveAttribute('loading', 'lazy');
  await expect(card('Stop Empty')).toHaveAttribute('src', /catalog-empty=w480-h360-k-no/);
  // The variant the browser actually picked from srcset was downloaded successfully.
  for (const name of ['Stop OK', 'Stop Dead', 'Stop Empty']) {
    await card(name).scrollIntoViewIfNeeded();
    await expect.poll(async () => photoStatus.get(await card(name).evaluate((img) => img.currentSrc))).toBe(200);
  }
  expect([...photoStatus].filter(([url]) => url.includes('dead-snapshot')).map(([, s]) => s)).toEqual([404]);
  // Only stops without a working photo hit the catalog; the healthy one costs no request.
  expect(detailRequests.sort()).toEqual(['dead', 'empty']);
});

test('my trips replaces a dead saved cover with the current catalog photo', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('hcmc_lang', 'vi'));
  await page.route(/lh3\.googleusercontent\.com\//, (route) =>
    route.request().url().includes('dead-cover')
      ? route.fulfill({ status: 403, body: '' })
      : route.fulfill({ contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"/>' }));
  const card = (id, title, place, url) => ({ ...trip, id, title, cover_place_name: place, cover_photo: url,
    place_count: 3, total_estimated: 0, created_at: '2026-12-20T08:00:00Z' });
  await page.route('**/api/v1/trips/me', (route) => route.request().method() === 'OPTIONS'
    ? route.fallback() : route.fulfill({ json: { trips: [
      card('a', 'Trip dead', 'Quán Đã Đổi Link', photo('dead-cover')),
      card('b', 'Trip empty', 'Quán Đã Đổi Link', null),
      card('c', 'Trip fresh', 'Quán Còn Ảnh', photo('live-cover')),
      card('d', 'Trip gone', 'Phở Không Còn', photo('dead-cover-2'))
    ] } }));
  const searches = [];
  await page.route(/\/api\/v1\/places\/search/, (route) => {
    if (route.request().method() === 'OPTIONS') return route.fallback();
    const q = new URL(route.request().url()).searchParams.get('q');
    searches.push(q);
    return route.fulfill({ json: { results: [
      // Never borrow a photo from a place that is only similar.
      { id: 'x', name: 'Other', name_vi: 'Phở Không Còn Nữa', photo_url: photo('wrong-place') },
      { id: 'y', name: 'Moved', name_vi: 'Quán Đã Đổi Link', photo_url: photo('catalog-cover') }
    ], total: 2 } });
  });

  await page.goto('/trips');
  const cover = (title) => page.locator('article').filter({ hasText: title }).locator('img');
  await expect(cover('Trip dead')).toHaveAttribute('src', /catalog-cover=/);
  await expect(cover('Trip empty')).toHaveAttribute('src', /catalog-cover=/);
  await expect(cover('Trip fresh')).toHaveAttribute('src', /live-cover=/);
  await expect(page.locator('article').filter({ hasText: 'Trip gone' }).locator('[data-photo-fallback="pho"]')).toBeVisible();
  await expect(cover('Trip gone')).toHaveCount(0);
  await expect.poll(() => cover('Trip dead').evaluate((img) => img.naturalWidth)).toBeGreaterThan(0);
  // One shared lookup per place, none for a cover that still works.
  expect(searches.sort()).toEqual(['Phở Không Còn', 'Quán Đã Đổi Link']);
});
