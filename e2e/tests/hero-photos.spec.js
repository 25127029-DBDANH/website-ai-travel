import { test, expect } from './fixtures.js';
import { heroPhotoPool } from '../../client/src/data/heroPhotoPool.js';

// Frames load a resized copy (=w480-h360…, T-221): compare photos without the size suffix.
const photoKey = url => String(url).replace(/=[wsh]\d+[^=/]*$/, '');
const firstPhotoUrls = new Set(heroPhotoPool.map(photo => photoKey(photo.photo_url)));

const viewports = [{ width: 390, height: 844 }, { width: 1280, height: 800 }];
const photos = page => page.locator('[aria-labelledby="hero-heading"] .hero-photo-button');
const sources = page => photos(page).locator('.hero-photo-current').evaluateAll(images => images.map(img => img.src));
const frames = page => photos(page).evaluateAll(buttons => buttons.map(button => {
  const { x, y, width, height } = button.getBoundingClientRect();
  return [x, y, width, height];
}));

for (const viewport of viewports) {
  test.describe(`hero photos at ${viewport.width}×${viewport.height}`, () => {
    test.use({ viewport, reducedMotion: 'no-preference' });
    test.beforeEach(async ({ page }) => {
      await page.addInitScript(() => localStorage.setItem('hcmc_lang', 'vi'));
    });

    test('four loaded photos change in place after ten seconds and open the named place', async ({ page }) => {
      await page.goto('/');
      const buttons = photos(page);
      await expect(buttons.locator('.hero-photo-current')).toHaveCount(4);
      await page.mouse.move(0, 0);
      await page.evaluate(() => document.fonts.ready.then(() => true));
      const before = await sources(page);
      const layout = await frames(page);
      await page.waitForTimeout(10500);
      await expect.poll(() => sources(page), { timeout: 4500 }).not.toEqual(before);
      const after = await sources(page);
      expect(after.every(src => !before.includes(src))).toBe(true);
      expect(await frames(page)).toEqual(layout);

      const button = buttons.first();
      const name = await button.locator('.hero-photo-caption').textContent();
      await expect(button).toHaveAccessibleName(`Xem ${name}`);
      if (viewport.width === 390) await button.click();
      else {
        await button.focus();
        await page.clock.install();
        await page.clock.fastForward(11000);
        expect(await sources(page)).toEqual(after);
        await button.press('Space');
      }
      await expect(page.getByRole('dialog').getByRole('heading', { name, exact: true })).toBeVisible();
    });

    test('a broken URL is replaced and reduced motion keeps the initial selection', async ({ page }) => {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.clock.install();
      let brokenUrl;
      await page.route('https://lh3.googleusercontent.com/**', async route => {
        const key = photoKey(route.request().url());
        if (!firstPhotoUrls.has(key)) return route.continue();
        brokenUrl ??= key;
        if (key === brokenUrl) return route.abort();
        return route.continue();
      });
      await page.goto('/');
      await expect(photos(page).locator('.hero-photo-current')).toHaveCount(4);
      const initial = await sources(page);
      expect(brokenUrl).toBeTruthy();
      expect(initial.map(photoKey)).not.toContain(brokenUrl);
      await page.clock.fastForward(21000);
      expect(await sources(page)).toEqual(initial);
    });
  });
}
