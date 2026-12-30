import { expect, test } from '@playwright/test';

test('a guest can follow the privacy link and change language', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const welcome = page.getByRole('dialog', { name: 'Welcome to Saigon' });
  await welcome.getByRole('button', { name: 'Maybe later' }).click();
  await expect(welcome).toBeHidden();
  await page.getByRole('contentinfo').getByRole('link', { name: 'Privacy', exact: true }).click();
  await expect(page).toHaveURL(/\/privacy$/);
  await expect(page.getByRole('heading', { name: 'Privacy policy' })).toBeVisible();
  await page.evaluate(() => localStorage.removeItem('hcmc_skip:welcome_auth'));
  await page.clock.install();
  await page.reload();
  await page.getByRole('heading', { name: 'Privacy policy' }).waitFor();
  await page.clock.runFor(2500);
  await expect(welcome).toBeHidden();
  const languages = page.locator('[data-language-select="header"]');
  await languages.getByRole('button', { expanded: false }).click();
  await languages.getByRole('option', { name: 'Tiếng Việt' }).click();
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(page.getByRole('heading', { name: 'Chính sách quyền riêng tư' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});
