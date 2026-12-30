import { test as base, expect } from '@playwright/test';

const NOOP_GIS_SCRIPT =
  'window.google = window.google || { accounts: { id: { initialize() {}, renderButton() {} } } };';

export const test = base.extend({
  page: async ({ page }, use) => {
    await page.route('https://accounts.google.com/**', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/javascript; charset=utf-8',
        body: NOOP_GIS_SCRIPT
      })
    );
    await page.addInitScript(() => {
      localStorage.setItem('hcmc_skip:welcome_auth', JSON.stringify({ forever: true }));
    });
    await use(page);
  }
});
export { expect };
