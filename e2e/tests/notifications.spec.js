import { expect, test } from '@playwright/test';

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
  const introHeading = page.getByRole('heading', {
    level: 3,
    name: 'Start from a trip idea',
    exact: true,
  });
  await introHeading.scrollIntoViewIfNeeded();
  await expect(introHeading).toBeVisible();

  await page.getByRole('button', { name: 'Choose step by step', exact: true }).click();
  await expect(
    page.getByRole('heading', { level: 3, name: 'When & where', exact: true })
  ).toBeVisible();

  await page.getByRole('button', { name: '2 days, 1 night', exact: true }).click();
  const nextButton = page.getByRole('button', { name: 'Next', exact: true });
  await nextButton.click();
  await expect(
    page.getByRole('heading', { level: 3, name: "Who's coming", exact: true })
  ).toBeVisible();
  await nextButton.click();
  await expect(
    page.getByRole('heading', { level: 3, name: 'Your vibe', exact: true })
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
    expect(await unreadCount(bell)).toBeGreaterThanOrEqual(2);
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
