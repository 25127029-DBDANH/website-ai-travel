import { expect, test } from '@playwright/test';

const title = 'Welcome to Saigon';
const benefits = ['Keep your itineraries for good', 'Get suggestions based on your interests',
  'Sync across devices', 'Get alerts during your trip'];

async function expectNoWelcome(page) {
  await page.clock.runFor(1800);
  await expect(page.getByRole('dialog', { name: title })).toBeHidden();
}

test.beforeEach(async ({ page }) => {
  await page.route('https://accounts.google.com/**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/javascript; charset=utf-8',
      body: 'window.google = window.google || { accounts: { id: { initialize() {}, renderButton() {} } } };'
    })
  );
  await page.clock.install();
});

for (const action of ['Maybe later', 'Escape', 'Close', 'Backdrop']) {
  test(`welcome remembers dismissal via ${action}`, async ({ page }) => {
    await page.goto('/');
    const dialog = page.getByRole('dialog', { name: title });
    await expect(dialog).toBeVisible();
    for (const benefit of benefits) await expect(dialog.getByText(benefit)).toBeVisible();
    await expect(dialog.locator('input[autocomplete="username"]')).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Maybe later' })).toBeVisible();
    if (action === 'Escape') await page.keyboard.press('Escape');
    else if (action === 'Backdrop') await page.mouse.click(5, 5);
    else await dialog.getByRole('button', { name: action, exact: true }).last().click();
    await expect(dialog).toBeHidden();
    await page.reload();
    await expectNoWelcome(page);
  });
}

for (const path of ['/forgot-password', '/reset-password', '/s/demo']) {
  test(`welcome stays closed on ${path}`, async ({ page }) => {
    await page.goto(path);
    await expectNoWelcome(page);
  });
}

test('configured Google Sign-In renders inside the welcome dialog', async ({ page }) => {
  test.skip(!process.env.VITE_GOOGLE_CLIENT_ID, 'Run Vite and Playwright with VITE_GOOGLE_CLIENT_ID set');
  await page.addInitScript(() => {
    window.google = { accounts: { id: {
      initialize() {},
      renderButton(container) {
        const button = document.createElement('button');
        button.textContent = 'Continue with Google';
        container.appendChild(button);
      }
    } } };
  });
  await page.goto('/');
  await expect(page.getByRole('dialog', { name: title })
    .getByRole('button', { name: 'Continue with Google' })).toBeVisible();
});

for (const lang of ['vi', 'en']) {
  for (const width of [360, 390, 1440]) {
    test(`welcome fits ${width}px in ${lang}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      await page.addInitScript(language => localStorage.setItem('hcmc_lang', language), lang);
      await page.goto('/');
      const dialog = page.getByRole('dialog', { name: lang === 'vi' ? 'Chào mừng bạn đến Sài Gòn' : title });
      const later = dialog.getByRole('button', { name: lang === 'vi' ? 'Để sau' : 'Maybe later' });
      await expect(later).toBeVisible();
      await expect
        .poll(async () => (await later.boundingBox())?.height ?? 0)
        .toBeGreaterThanOrEqual(44);
      expect(await dialog.evaluate(node => Array.from(node.querySelectorAll('*')).every(el =>
        el.getBoundingClientRect().right <= innerWidth + 1 && el.getBoundingClientRect().left >= -1
      ))).toBe(true);
    });
  }
}
