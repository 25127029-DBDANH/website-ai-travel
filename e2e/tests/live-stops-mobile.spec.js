import { test, expect } from './fixtures.js';

// 29/12: on phones the long "self-drive" label squeezed the stop name to 0px and the
// buttons covered the time. The name must stay readable and nothing may overlap.
const NAMES = ['Bưu điện Trung tâm Sài Gòn', 'Phở Phú Vương', 'Dinh Độc Lập'];
const trip = { id: 'live-m', title: 'Self-drive day', days: 1, member_count: 3, budget: 900000,
  status: 'completed', transport_mode: 'self_drive', created_at: '2026-12-20T08:00:00Z' };
const stops = NAMES.map((place_name, i) => ({
  day_number: 1, order_index: i + 1, time_slot: `${10 + i}:00 - ${10 + i}:35`, place_id: `live-${i}`, place_name,
  address: '2 Công xã Paris, Bến Nghé, Quận 1', category: 'culture', district: 'Quận 1',
  latitude: 10.77 + i / 500, longitude: 106.7, estimated_cost: 0, photo_url: '', visited: i === 2
}));

for (const width of [320, 390]) {
  test(`live stops keep name, time and buttons apart at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.addInitScript(() => localStorage.setItem('hcmc_lang', 'vi'));
    await page.route('**/geo/route', (route) => route.request().method() === 'OPTIONS'
      ? route.fallback() : route.fulfill({ json: {} }));
    await page.route('**/api/v1/trips/live-m', (route) => route.request().method() === 'OPTIONS'
      ? route.fallback() : route.fulfill({ json: { trip, itinerary_items: stops } }));
    await page.goto('/trip/live-m');
    await page.getByRole('tab', { name: 'Đi thực tế', exact: true }).click();

    for (const [i, name] of NAMES.entries()) {
      const label = page.locator(`p[title="${name}"]`).last();
      await expect(label).toBeVisible();
      const box = await label.evaluate((el) => {
        const info = el.parentElement.parentElement;
        const actions = info.nextElementSibling.getBoundingClientRect();
        const time = el.parentElement.querySelector('.tabular-nums');
        const hits = (node) => {
          const r = node.getBoundingClientRect();
          return r.right > actions.left && r.left < actions.right && r.bottom > actions.top && r.top < actions.bottom;
        };
        return { slot: time.textContent.trim(), name: el.getBoundingClientRect().width,
          lines: Math.round(time.getBoundingClientRect().height / parseFloat(getComputedStyle(time).lineHeight)),
          covered: hits(el) || hits(time) };
      });
      expect(box.slot).toBe(stops[i].time_slot);
      expect(box.name).toBeGreaterThan(120);
      expect(box.lines).toBe(1);
      expect(box.covered).toBe(false);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  });
}
