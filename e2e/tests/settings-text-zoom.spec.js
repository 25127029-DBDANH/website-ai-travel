import { expect, test } from './fixtures.js';

// A phone whose browser text size is doubled: long button labels used to push the settings page up to
// 117px sideways and the plan button covered the logo. The flag changes the browser default, so em media
// queries react as they do for a real reader; a font-size style on <html> would not move them.
const USER = {
  id: 1,
  username: 'phuonganh',
  display_name: 'Nguyễn Hoàng Phương Anh',
  email: 'nguyenhoangphuonganh1998@example.com',
  email_verified: false,
  has_password: true,
  has_recovery_code: true,
  plan: 'free'
};

test.use({ launchOptions: { args: ['--blink-settings=defaultFontSize=32'] }, reducedMotion: 'reduce' });

for (const lang of ['vi', 'en', 'ja']) {
  test(`settings fits a phone at 200% text (${lang})`, async ({ page }) => {
    await page.addInitScript((code) => {
      localStorage.setItem('hcmc_session_hint', '1');
      localStorage.setItem('hcmc_lang', code);
    }, lang);
    await page.route('**/api/v1/**', (route) => {
      const url = route.request().url();
      if (url.includes('/auth/me')) return route.fulfill({ json: { user: USER } });
      if (url.includes('/auth/config')) return route.fulfill({ json: { email_recovery_enabled: true } });
      if (url.includes('/settings')) {
        return route.fulfill({ json: { settings: { tone: 'friendly', ai_interaction: 'guided' } } });
      }
      return route.fulfill({ json: {} });
    });
    await page.setViewportSize({ width: 320, height: 740 });
    await page.goto('/settings');
    const recovery = page.locator('section', { has: page.locator('#settings-recovery-heading') });
    await expect(recovery).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).fontSize)).toBe('32px');

    const expectFits = async (state) => {
      for (const width of [320, 360, 390]) {
        await page.setViewportSize({ width, height: 740 });
        await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width);
        // The header button eases to its new size after a resize, so wait for the settled layout.
        await expect(async () => {
          const layout = await page.evaluate(() => {
            const right = document.documentElement.clientWidth;
            const logo = document.querySelector('header img').getBoundingClientRect();
            const plan = document.querySelector('header a[href="/plan"]').getBoundingClientRect();
            return {
              sideways: document.documentElement.scrollWidth - right,
              outside: [...document.querySelectorAll('main a, main button, main input, main select')]
                .filter((el) => {
                  const card = el.parentElement.closest('.rounded-xl, .rounded-2xl');
                  const limit = card ? card.getBoundingClientRect().right : right;
                  return el.getBoundingClientRect().right > limit + 0.5;
                })
                .map((el) => el.textContent.trim() || el.id),
              logoGap: plan.left - logo.right
            };
          });
          expect(layout.sideways, `${state} ${width}px: page scrolls sideways`).toBeLessThanOrEqual(0);
          expect(layout.outside, `${state} ${width}px: controls outside their card`).toEqual([]);
          expect(layout.logoGap, `${state} ${width}px: plan button covers the logo`).toBeGreaterThanOrEqual(0);
        }).toPass({ timeout: 5_000 });
      }
    };

    await expectFits('closed');
    await recovery.locator('button.control-pill').first().click();
    await expect(page.locator('#settings-regen-password')).toBeVisible();
    await expectFits('recovery form open');
  });
}
