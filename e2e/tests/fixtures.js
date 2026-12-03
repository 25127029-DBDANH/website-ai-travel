import { test as base, expect } from '@playwright/test';

export const test = base.extend({
  page: async ({ page }, use) => {
    await page.addInitScript(() => {
      localStorage.setItem('hcmc_skip:welcome_auth', JSON.stringify({ forever: true }));
    });
    await use(page);
  }
});
export { expect };
