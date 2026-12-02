import { expect, test } from './fixtures.js';

for (const width of [1440, 390, 360]) {
  test('quick settings persist and support keyboard at ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto('/');
    const gear = page.getByRole('button', { name: 'Quick settings' });
    const panel = page.getByRole('dialog', { name: 'Quick settings' });
    await gear.click();
    await expect(panel).toBeVisible();
    const opacity = panel.getByRole('slider', { name: 'Opacity' });
    const blur = panel.getByRole('slider', { name: 'Blur' });
    await opacity.press('ArrowLeft');
    await blur.press('ArrowRight');
    const root = page.locator('html');
    await expect(root).toHaveCSS('--landing-bg-opacity', '0.95');
    await expect(root).toHaveCSS('--landing-bg-blur', '1px');
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
    await expect(gear).toBeFocused();
    await page.reload();
    await expect(root).toHaveCSS('--landing-bg-opacity', '0.95');
    await expect(root).toHaveCSS('--landing-bg-blur', '1px');
    await gear.click();
    await expect(blur).toHaveAttribute('aria-valuetext', '1px');
    await panel.getByRole('button', { name: 'Restore defaults' }).click();
    await expect(root).toHaveCSS('--landing-bg-opacity', '1');
    await expect(root).toHaveCSS('--landing-bg-blur', '0px');
    await panel.getByRole('button', { name: 'Tiếng Việt' }).click();
    await expect(page.getByRole('dialog', { name: 'Cài đặt nhanh' })).toBeVisible();
    expect(await root.evaluate(el => el.scrollWidth <= innerWidth)).toBe(true);
  });
}

test('vehicle changes reach the map and device deletion requires confirmation', async ({ page }) => {
  await page.goto('/');
  const gear = page.getByRole('button', { name: 'Quick settings' });
  const panel = page.getByRole('dialog', { name: 'Quick settings' });
  await gear.click();
  await panel.getByRole('combobox').selectOption('suv');
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect(page.locator('input[name="day-vehicle-model"][value="suv"]')).toBeChecked();
  await page.locator('input[name="day-vehicle-model"][value="sedan"]').check();
  await gear.click();
  await expect(panel.getByRole('combobox')).toHaveValue('sedan');
  await panel.getByRole('button', { name: 'Clear data on this device' }).click();
  await panel.getByRole('button', { name: 'Cancel' }).click();
  await expect(panel.getByRole('combobox')).toHaveValue('sedan');
  await panel.getByRole('button', { name: 'Clear data on this device' }).click();
  await panel.getByRole('button', { name: 'Confirm deletion' }).click();
  await expect(panel.locator('p[role="status"]')).toHaveText('Device data cleared.');
  await expect(panel.getByRole('combobox')).toHaveValue('scooter');
  await panel.getByRole('link', { name: 'Account & security' }).click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(gear).toBeVisible();
});

test('signed-in header controls fit and clearing preferences preserves the session', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('hcmc_auth_token', 'fixture-session'));
  await page.route('**/api/v1/auth/me', route => route.fulfill({
    json: { user: { id: 42, username: 'traveller', display_name: 'Nguyễn Minh Anh' } }
  }));
  // Token giả: mọi API cần đăng nhập mà chuông gọi phải được giả, nếu không 401 sẽ mở bảng "phiên hết hạn".
  await page.route('**/api/v1/notifications?*', route => route.fulfill({
    json: { items: [], unread_count: 0, has_more: false }
  }));
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto('/');
  const header = page.getByRole('banner').first();
  await expect(header.getByRole('link', { name: 'Nguyễn Minh Anh' })).toBeVisible();
  for (const width of [360, 390, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    for (const name of ['Quick settings', 'Cài đặt nhanh']) {
      const gear = header.getByRole('button', { name, exact: true });
      await expect(gear).toBeInViewport();
      const boxes = await header.locator('a:visible,button:visible').evaluateAll(nodes =>
        nodes.filter(el => el.getBoundingClientRect().width > 1).map(el => el.getBoundingClientRect().toJSON()));
      expect(boxes.every(box => box.left >= 0 && box.right <= width)).toBe(true);
      await header.getByRole('button', { name: /English|Tiếng Việt/ }).click();
    }
  }
  await header.getByRole('button', { name: 'Quick settings' }).click();
  const panel = page.getByRole('dialog', { name: 'Quick settings' });
  await panel.getByRole('button', { name: 'Clear data on this device' }).click();
  await panel.getByRole('button', { name: 'Confirm deletion' }).click();
  expect(await page.evaluate(() => localStorage.getItem('hcmc_auth_token'))).toBe('fixture-session');
});
