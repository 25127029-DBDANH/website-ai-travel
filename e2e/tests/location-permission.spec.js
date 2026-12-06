import { test, expect } from './fixtures.js';

test.use({ permissions: [], locale: 'vi-VN', reducedMotion: 'reduce' });

const enable = page => page.getByRole('button', { name: 'Bật vị trí', exact: true });
const mute = page => page.getByRole('button', { name: 'Không nhắc nữa', exact: true });

// Native permission bubbles are outside the DOM. Simulate only their result;
// the app, storage, actions, and (in the grant test) PermissionStatus are real.
async function dismissNativePrompt(context, { reset = true } = {}) {
  // Chromium treats an explicit empty grant list as denial. Reset to the native prompt state.
  if (reset) await context.clearPermissions();
  await context.addInitScript(() => {
    window.locationRequests = 0;
    Object.defineProperty(navigator.geolocation, 'getCurrentPosition', {
      value: (_success, fail) => {
        window.locationRequests++;
        fail({ code: 1 });
      }
    });
  });
}

async function visit(page) {
  await page.clock.install({ time: new Date('2026-01-15T08:00:00Z') });
  await page.clock.pauseAt(new Date('2026-01-15T08:00:02Z'));
  await page.goto('/forgot-password');
  await expect.poll(() => page.evaluate(() => window.locationRequests)).toBe(1);
}

test('first prompt on entry, three reminders at 30s intervals, still capped after reload', async ({ context, page }) => {
  await dismissNativePrompt(context);
  await visit(page);
  await page.clock.fastForward(29_999);
  await expect(enable(page)).toBeHidden();
  await page.clock.fastForward(1);
  for (let count = 1; count <= 3; count++) {
    if (count > 1) await page.clock.fastForward(30_000);
    await expect(page.getByRole('status').filter({ hasText: 'điểm khởi hành' })).toBeVisible();
    await enable(page).focus();
    await page.keyboard.press('Escape');
    await expect(enable(page)).toBeHidden();
  }
  await page.clock.fastForward(30_000);
  await expect(enable(page)).toBeHidden();
  await page.reload();
  await expect.poll(() => page.evaluate(() => window.locationRequests)).toBe(1);
  await page.clock.fastForward(30_000);
  await expect(enable(page)).toBeHidden();
});

test('permanent opt-out covers a new tab with fresh session storage', async ({ context, page }) => {
  await dismissNativePrompt(context);
  await visit(page);
  await page.clock.fastForward(30_000);
  await mute(page).click();
  await expect(enable(page)).toBeHidden();
  const next = await context.newPage();
  await next.goto('/reset-password');
  await expect(next.getByRole('heading').first()).toBeVisible();
  await next.clock.fastForward(90_000);
  await expect(enable(next)).toBeHidden();
  expect(await next.evaluate(() => window.locationRequests)).toBe(0);
});

test('turning on permission from browser settings immediately removes the visible reminder', async ({ context, page }) => {
  await dismissNativePrompt(context);
  await visit(page);
  await page.clock.fastForward(30_000);
  await expect(enable(page)).toBeVisible();
  await context.grantPermissions(['geolocation']);
  await expect(enable(page)).toBeHidden();
  await page.clock.fastForward(60_000);
  await expect(enable(page)).toBeHidden();
});

test('blocked location on mobile provides settings instructions and keeps the bottom controls clear', async ({ context, page }) => {
  // An explicit empty grant list denies location in Chromium.
  await dismissNativePrompt(context, { reset: false });
  await page.setViewportSize({ width: 320, height: 568 });
  await page.addInitScript(() => Object.defineProperty(navigator, 'userAgent', { value: 'Android Chrome' }));
  await page.clock.install();
  await page.goto('/forgot-password');
  await expect(page.getByRole('heading').first()).toBeVisible();
  await page.clock.fastForward(30_000);
  const instructions = page.getByRole('status').filter({ hasText: 'Trong Chrome' });
  await expect(instructions).toBeVisible();
  await enable(page).click();
  await expect(instructions).toContainText('tải lại trang');
  expect(await page.evaluate(() => window.locationRequests)).toBe(0);
  const action = await mute(page).boundingBox();
  expect(action.x).toBeGreaterThanOrEqual(0);
  expect(action.x + action.width).toBeLessThanOrEqual(320);
  expect(action.y + action.height).toBeLessThan(568 - 64);
});
