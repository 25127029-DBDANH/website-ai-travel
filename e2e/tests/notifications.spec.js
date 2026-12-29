import { expect, test } from './fixtures.js';

// T-069d: notification bell (guest), badge after creating a trip, read / read-all,
// and the full-screen panel on a 390×844 phone viewport.

// T-079: local items are scoped per owner (`…_v1:<user id>`); this spec runs as a guest.
const LOCAL_KEY = 'hcmc_local_notifications_v1:guest';

function bellButton(page) {
  return page.getByRole('button', { name: /^Notifications(, .+ unread)?$/ });
}

async function unreadCount(bell) {
  const label = (await bell.getAttribute('aria-label')) || '';
  const match = /, (\d+)\+? unread$/.exec(label);
  return match ? Number(match[1]) : 0;
}

async function createTripAsGuest(page) {
  await page.goto('/plan', { waitUntil: 'load' });
  const introHeading = page.getByRole('heading', {
    level: 3,
    name: 'Describe your trip',
    exact: true,
  });
  await introHeading.scrollIntoViewIfNeeded();
  await expect(introHeading).toBeVisible();

  await page.getByRole('button', { name: 'Choose step by step', exact: true }).click();
  await expect(
    page.getByRole('heading', { level: 3, name: 'Time & starting point', exact: true })
  ).toBeVisible();

  await page.getByRole('button', { name: '2 days, 1 night', exact: true }).click();
  const nextButton = page.getByRole('button', { name: 'Next', exact: true });
  await nextButton.click();
  await expect(page.getByRole('heading', { level: 3, name: 'Day plan', exact: true })).toBeVisible();
  await nextButton.click();
  await expect(
    page.getByRole('heading', { level: 3, name: 'Your travel party', exact: true })
  ).toBeVisible();
  await nextButton.click();
  await expect(
    page.getByRole('heading', { level: 3, name: 'Budget', exact: true })
  ).toBeVisible();
  await nextButton.click();
  await expect(
    page.getByRole('heading', { level: 3, name: 'Options', exact: true })
  ).toBeVisible();

  await page.getByRole('button', { name: 'Build my itinerary now', exact: true }).click();
  const conceptDialog = page.getByRole('dialog', { name: 'Your trip concept' });
  await expect(conceptDialog).toBeVisible({ timeout: 30_000 });
  await conceptDialog.getByRole('button', { name: 'Approve and create itinerary' }).click();

  await expect(page).toHaveURL(/\/trip\/(?!demo$)[^/]+$/, { timeout: 30_000 });
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
}

test('guest sees the bell, gets a trip notification, reads one and then all', async ({ page }) => {
  test.setTimeout(120_000);
  const bell = bellButton(page);
  const panel = page.getByRole('dialog', { name: 'Notifications' });

  await test.step('Bell is in the header for a guest', async () => {
    await page.goto('/', { waitUntil: 'load' });
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
    await expect(bell).toBeVisible();
  });

  await test.step('Creating a trip produces an unread notification', async () => {
    await createTripAsGuest(page);
    // An on-device reminder (same shape the companion hooks push) so read-all has work left.
    await page.evaluate((key) => {
      sessionStorage.setItem(
        key,
        JSON.stringify([
          {
            id: 'local-e2e-reminder',
            type: 'trip_reminder',
            title: 'Your next stop is coming up',
            body: 'E2E reminder',
            createdAt: new Date().toISOString(),
            local: true,
          },
        ])
      );
    }, LOCAL_KEY);
    // The provider polls every 60 s; a reload fetches the inbox at once.
    await page.reload({ waitUntil: 'load' });
    await expect(bell).toHaveAttribute('aria-label', /^Notifications, \d+\+? unread$/, {
      timeout: 30_000,
    });
    // The on-device reminder shows first; the inbox count joins it when the request returns.
    await expect.poll(() => unreadCount(bell), { timeout: 15_000 }).toBeGreaterThanOrEqual(2);
  });

  await test.step('Open the panel and read one notification', async () => {
    const before = await unreadCount(bell);
    await bell.click();
    await expect(panel).toBeVisible();
    await expect(bell).toHaveAttribute('aria-expanded', 'true');

    const tripGroup = panel.getByRole('region', { name: 'Trips' });
    const tripItem = tripGroup.getByRole('button').first();
    await expect(tripItem).toBeVisible();
    await expect(tripItem).toContainText('Unread');
    await tripItem.click();

    await expect
      .poll(() => unreadCount(bell), { timeout: 15_000 })
      .toBe(before - 1);
  });

  await test.step('Mark all as read', async () => {
    // A linked item closes the panel and navigates; wait for the exit animation
    // to finish, otherwise isVisible() races it and the click hits a detached node.
    await expect(panel).toBeHidden();
    await bell.click();
    await expect(panel).toBeVisible();
    const markAll = panel.getByRole('button', { name: 'Mark all as read' });
    await expect(markAll).toBeEnabled();
    await markAll.click();
    await expect(bell).toHaveAttribute('aria-label', 'Notifications');
    await expect(panel.getByText('You’re all caught up')).toBeVisible();
    await expect(markAll).toBeDisabled();
    await expect(markAll).toBeFocused();

    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
    await expect(bell).toBeFocused();
  });
});

test.describe('phone viewport 390×844', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test('panel covers the screen and Escape closes it', async ({ page }) => {
    await page.goto('/', { waitUntil: 'load' });
    const bell = bellButton(page);
    await expect(bell).toBeVisible();

    const bellBox = await bell.boundingBox();
    expect(bellBox.width).toBeGreaterThanOrEqual(44);
    expect(bellBox.height).toBeGreaterThanOrEqual(44);

    await bell.click();
    const panel = page.getByRole('dialog', { name: 'Notifications' });
    await expect(panel).toBeVisible();
    await expect(panel).toHaveAttribute('aria-modal', 'true');
    await expect(page.locator('#root')).toHaveJSProperty('inert', true);
    await expect(panel.getByRole('button', { name: 'Mark all as read' })).toBeVisible();

    // Wait for the entry animation to settle before measuring.
    await expect
      .poll(async () => {
        const box = await panel.boundingBox();
        return box && [Math.round(box.x), Math.round(box.y), Math.round(box.width), Math.round(box.height)];
      })
      .toEqual([0, 0, 390, 844]);

    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
    await expect(bell).toBeFocused();
  });
});

test('desktop keyboard can leave and dismiss an empty inbox', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.route('**/api/v1/notifications?*', route => route.fulfill({
    json: { items: [], unread_count: 0, has_more: false }
  }));
  await page.goto('/');
  const bell = bellButton(page);
  const panel = page.getByRole('dialog', { name: 'Notifications' });
  const markAll = panel.getByRole('button', { name: 'Mark all as read' });
  await bell.press('Enter');
  await expect(panel.getByText('No notifications yet')).toBeVisible();
  await expect(markAll).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(panel).toBeHidden();
  await expect(bell).toBeFocused();
  await bell.press('Enter');
  await expect(markAll).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(panel.getByRole('button', { name: 'Close', exact: true })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(panel).toBeHidden();
  await bell.press('Enter');
  await expect(markAll).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect(bell).toBeFocused();
});

test.describe('touch tablet', () => {
  test.use({ viewport: { width: 820, height: 900 }, hasTouch: true });
  test('bell has a 44px touch target on both axes', async ({ page }) => {
    await page.goto('/');
    const bell = bellButton(page);
    await expect(bell).toBeVisible();
    const box = await bell.boundingBox();
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
  });
});

test('live mode keeps the distance visible when GPS accuracy overlaps the arrival radius', async ({ page, context }) => {
  const id = 't091-near';
  await context.grantPermissions(['geolocation']);
  // 100 m from the stop, with 30 m uncertainty on either side.
  await context.setGeolocation({ latitude: 10.7509, longitude: 106.7, accuracy: 30 });
  await page.route('**/api/v1/trips/t091-near', route => route.fulfill({
    json: {
      trip: { id, title: 'Near stop', days: 1, budget: 100000 },
      itinerary_items: [{
        id: 1, trip_id: id, day_number: 1, order_index: 1, place_name: 'Museum',
        latitude: 10.75, longitude: 106.7, visited: false, start_time: '09:00'
      }]
    }
  }));
  await page.goto('/trip/' + id);
  await page.getByRole('tab', { name: 'Live mode' }).click();
  await page.getByRole('button', { name: 'Turn on location' }).click();
  await expect(page.getByText('About 100 m to Museum.', { exact: true })).toBeVisible();
});
