import { expect, test } from './fixtures.js';

// Signed-in desktop header: the nav links (My trips, Pricing, Admin) must never run under the
// "Create itinerary" button. Lost space before: admin link, header language picker, logout and
// a long display name all sat in one row from 641px up (fix 12/12). Sign-out stays in the header.
const SIGNED_IN_ADMIN = {
  id: 1,
  username: 'phamgiahung',
  display_name: 'Phạm Gia Hưng Nguyễn',
  email: 'admin@example.com',
  is_admin: true,
  plan: 'free'
};

for (const lang of ['vi', 'en']) {
  test(`signed-in admin header nav stays clear of the plan button (${lang})`, async ({ page }) => {
    await page.addInitScript((code) => {
      localStorage.setItem('hcmc_session_hint', '1');
      localStorage.setItem('hcmc_lang', code);
    }, lang);
    await page.route('**/api/**', (route) =>
      route.request().url().includes('/auth/me')
        ? route.fulfill({ json: { user: SIGNED_IN_ADMIN } })
        : route.fulfill({ json: {} })
    );

    for (const width of [641, 700, 781, 900, 1024, 1180, 1280, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto('/trips', { waitUntil: 'load' });
      const cta = page.locator('header a[href="/plan"]').first();
      await expect(cta).toBeVisible();
      const gap = await page.evaluate(() => {
        const links = [...document.querySelectorAll('header nav a')].filter((a) => a.getBoundingClientRect().width);
        const lastRight = links.at(-1)?.getBoundingClientRect().right ?? 0;
        const ctaLeft = document.querySelector('header a[href="/plan"]').getBoundingClientRect().left;
        return { gap: ctaLeft - lastRight, overflow: document.documentElement.scrollWidth - window.innerWidth };
      });
      expect(gap.gap, `${width}px: nav overlaps plan button`).toBeGreaterThanOrEqual(0);
      expect(gap.overflow, `${width}px: page scrolls sideways`).toBeLessThanOrEqual(0);
      // The project owner wants sign-out one click away in the header at every desktop width.
      await expect(page.locator('header').getByRole('button', { name: /^(Sign out|Đăng xuất)$/ }).first(),
        `${width}px: sign-out button hidden`).toBeVisible();
    }
  });
}
