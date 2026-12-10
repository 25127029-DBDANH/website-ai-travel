import { expect, test } from './fixtures.js';

// T-123: on mobile, the Leaflet map of wizard page 2 must never paint over the sticky Back/Next bar.
const VIEWPORTS = [
  { width: 390, height: 844 },
  { width: 360, height: 740 },
];
const STEP = 80;

const transparentPng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
);

for (const viewport of VIEWPORTS) {
  test(`form page 2 map never covers Back/Next at ${viewport.width}x${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.addInitScript(() => window.localStorage.setItem('hcmc_lang', 'vi'));
    await page.route(
      /^https:\/\/(?:tile\.openstreetmap\.org|server\.arcgisonline\.com|[abc]\.tile\.openstreetmap\.fr)\//,
      (route) => route.fulfill({ status: 200, contentType: 'image/png', body: transparentPng })
    );
    await page.route('**/api/v1/geo/search**', async (route) => {
      if (route.request().method() === 'OPTIONS') return route.continue();
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'access-control-allow-origin': new URL(page.url()).origin },
        body: JSON.stringify({
          results: [
            {
              label: '51 Nguyễn Trãi, Quận 1, TP. Hồ Chí Minh',
              street: 'Nguyễn Trãi',
              housenumber: '51',
              ward: 'Phường Bến Thành',
              district: 'Quận 1',
              city: 'TP. Hồ Chí Minh',
              lat: 10.7711,
              lng: 106.6932,
            },
          ],
        }),
      });
    });

    await page.goto('/plan', { waitUntil: 'load' });
    const plan = page.locator('#plan');
    await plan.getByRole('heading', { level: 3, name: 'Mô tả chuyến đi', exact: true }).scrollIntoViewIfNeeded();
    await plan.getByRole('button', { name: 'Tự chọn từng bước', exact: true }).click();
    await expect(plan.locator('#trip-day-start')).toBeVisible();

    const addressInput = plan.locator('#trip-start');
    await addressInput.fill('51 Nguyễn Trãi');
    await expect(plan.getByRole('listbox', { name: 'Gợi ý địa chỉ' })).toBeVisible();
    await addressInput.press('Enter');
    await expect(plan.locator('[data-start-address-map="true"] .leaflet-container')).toBeVisible();
    await expect(plan.locator('[data-start-address-map="true"] .leaflet-marker-icon')).toBeVisible();

    const back = plan.getByRole('button', { name: 'Quay lại', exact: true });
    const next = plan.getByRole('button', { name: 'Tiếp', exact: true });

    const failures = [];
    const sampled = new Set();
    const probe = async (scrollY) => {
      await page.evaluate((y) => window.scrollTo({ top: y, behavior: 'instant' }), scrollY);
      await page.evaluate(() => new Promise(requestAnimationFrame));
      for (const [name, button] of [['Quay lại', back], ['Tiếp', next]]) {
        const hit = await button.evaluate((el) => {
          const r = el.getBoundingClientRect();
          const cx = r.left + r.width / 2;
          const cy = r.top + r.height / 2;
          // The fixed site header legitimately covers content scrolled beneath it.
          const headerBottom = document.querySelector('header')?.getBoundingClientRect().bottom ?? 0;
          if (cy < headerBottom || cy > window.innerHeight || cx < 0 || cx > window.innerWidth) return null;
          const top = document.elementFromPoint(cx, cy);
          return { ok: Boolean(top && (top === el || el.contains(top))), top: top ? top.className?.toString?.().slice(0, 60) || top.tagName : 'none' };
        });
        if (hit) sampled.add(name);
        if (hit && !hit.ok) failures.push(`${name} @scrollY=${scrollY} covered by ${hit.top}`);
      }
    };

    const maxY = await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight);
    for (let y = 0; y <= maxY; y += STEP) await probe(y);
    await probe(maxY);
    for (let y = maxY; y >= 0; y -= STEP) await probe(y);
    await probe(0);

    expect([...sampled].sort()).toEqual(['Quay lại', 'Tiếp']);
    expect(failures, failures.slice(0, 5).join('\n')).toEqual([]);
  });
}
