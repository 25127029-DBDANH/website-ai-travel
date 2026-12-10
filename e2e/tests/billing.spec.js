import { expect, test } from './fixtures.js';

function makeCredentials() {
  const suffix = `${Date.now().toString(36).slice(-6)}${Math.floor(Math.random() * 1000)
    .toString()
    .padStart(3, '0')}`;
  return {
    username: `e2e_bill_${suffix}`,
    password: 'SaigonGuide2026!Pass',
  };
}

async function openStepByStepWizard(page) {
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
}

async function advanceFromWhenWhereToVibe(page) {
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
    page.getByRole('heading', { level: 3, name: 'More options', exact: true })
  ).toBeVisible();
}

test('402 IP-scope paywall displays sign-in guidance and preserves form state after dismiss', async ({
  page,
}) => {
  test.setTimeout(90_000);

  await page.goto('/plan', { waitUntil: 'load' });
  await openStepByStepWizard(page);

  const twoDaysButton = page.getByRole('button', { name: '2 days, 1 night', exact: true });
  await twoDaysButton.click();
  await expect(twoDaysButton).toHaveAttribute('aria-pressed', 'true');

  const addressInput = page.locator('#trip-start');
  await addressInput.fill('District 3, Ho Chi Minh City');
  await expect(addressInput).toHaveValue('District 3, Ho Chi Minh City');

  await advanceFromWhenWhereToVibe(page);

  // Mock a single POST 402 PLAN_LIMIT_REACHED (scope: 'ip') response on /ai/concept.
  let mockedOnce = false;
  await page.route('**/api/v1/ai/concept', async (route) => {
    if (route.request().method() !== 'POST' || mockedOnce) {
      await route.continue();
      return;
    }
    mockedOnce = true;
    await route.fulfill({
      status: 402,
      contentType: 'application/json',
      headers: {
        'access-control-allow-origin': new URL(page.url()).origin,
      },
      body: JSON.stringify({
        code: 'PLAN_LIMIT_REACHED',
        metric: 'ai_trips_per_month',
        scope: 'ip',
        limit: 30,
        used: 30,
        plan: 'free',
        upgrade_to: 'plus',
      }),
    });
  });

  await page.getByRole('button', { name: 'Build my itinerary now', exact: true }).click();

  const paywall = page.getByRole('dialog', { name: 'Plan limit reached' });
  await expect(paywall).toBeVisible({ timeout: 20_000 });
  await expect(
    paywall.getByText(
      'This network has used all free itinerary generations this month. Sign in to use your own personal quota.'
    )
  ).toBeVisible();
  await expect(paywall.getByText('30/30', { exact: true })).toBeVisible();
  await expect(paywall.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
  await expect(paywall.getByRole('button', { name: 'View plans', exact: true })).toBeVisible();
  await expect(paywall.getByRole('button', { name: 'Maybe later', exact: true })).toBeVisible();

  await paywall.getByRole('button', { name: 'Maybe later', exact: true }).click();
  await expect(paywall).toBeHidden();

  // Form stays on /plan with District 3 and 2 days preserved.
  await expect(page).toHaveURL(/\/plan(?:#.*)?$/);
  await expect(
    page.getByRole('heading', { level: 3, name: 'More options', exact: true })
  ).toBeVisible();

  const back = page.getByRole('button', { name: 'Back', exact: true });
  await back.click();
  await expect(page.getByRole('heading', { level: 3, name: 'Budget', exact: true })).toBeVisible();
  await back.click();
  await expect(page.getByRole('heading', { level: 3, name: 'Your travel party', exact: true })).toBeVisible();
  await back.click();
  await expect(page.getByRole('heading', { level: 3, name: 'Day plan', exact: true })).toBeVisible();
  await back.click();
  await expect(page.getByRole('heading', { level: 3, name: 'Time & starting point', exact: true })).toBeVisible();
  await expect(twoDaysButton).toHaveAttribute('aria-pressed', 'true');
  await expect(addressInput).toHaveValue('District 3, Ho Chi Minh City');
});

test('register, upgrade to Plus via mock checkout, verify Settings + header badge, and create a 10-day trip', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const { username, password } = makeCredentials();
  const authDialog = page.getByRole('dialog');

  await test.step('Register a fresh user account', async () => {
    await page.goto('/', { waitUntil: 'load' });
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(authDialog).toBeVisible();

    await authDialog.getByRole('button', { name: 'Create account', exact: true }).click();
    await authDialog.getByLabel('Username').fill(username);
    await authDialog.getByLabel('Password', { exact: true }).fill(password);
    await authDialog
      .getByRole('button', { name: 'Create account', exact: true })
      .and(authDialog.locator('[type="submit"]'))
      .click();

    await expect(
      authDialog.getByRole('heading', { name: 'Save your recovery code' })
    ).toBeVisible();
    await authDialog
      .getByRole('checkbox', { name: 'I have saved this code in a safe place' })
      .check();
    await authDialog.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(authDialog).toBeHidden();
    await expect(page.getByRole('link', { name: new RegExp(username) })).toBeVisible();
  });

  await test.step('Verify 2-plan /pricing, Monthly/Yearly toggle savings, and complete Plus checkout', async () => {
    await page.getByRole('link', { name: /Pricing/i }).click();
    await expect(page).toHaveURL(/\/pricing$/);
    await expect(page.getByText('Test environment: no real payment is charged')).toBeVisible();

    // Exactly 2 plan cards (Standard + High Quality) and dynamic comparison table.
    await expect(page.locator('main article')).toHaveCount(2);
    await expect(page.getByRole('article', { name: 'Standard' })).toBeVisible();
    const plusCard = page.getByRole('article', { name: 'High Quality' });
    await expect(plusCard).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Compare plans in detail' })).toBeVisible();

    // Monthly default -> switch to Yearly and verify dynamic savings.
    await expect(plusCard.getByText('₫99,000')).toBeVisible();
    const yearlyBtn = page.getByRole('button', { name: /^Yearly/i });
    await yearlyBtn.click();
    await expect(yearlyBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(plusCard.getByText('₫799,000')).toBeVisible();
    await expect(plusCard.getByText(/₫389,000/)).toBeVisible();
    await expect(plusCard.getByText(/33%/)).toBeVisible();

    await plusCard.getByRole('button', { name: 'Upgrade to High Quality' }).click();

    await expect(page).toHaveURL(/\/billing\/checkout\/[^/]+$/, { timeout: 15_000 });
    await expect(page.getByText('Test environment: no real payment is charged')).toBeVisible();
    await expect(page.getByText('₫799,000')).toBeVisible();

    await page.getByRole('button', { name: 'Simulate successful payment' }).click();
    await expect(page.getByRole('heading', { name: 'Upgrade active' })).toBeVisible({
      timeout: 15_000,
    });

    await page.getByRole('link', { name: 'View your plan' }).click();
    await expect(page).toHaveURL(/\/settings$/);
  });

  await test.step('Verify Plus plan in Settings and Plus badge in header', async () => {
    const planSection = page.getByRole('region', { name: 'Your plan' });
    await expect(planSection).toBeVisible();
    await expect(planSection.getByText('High Quality', { exact: true }).first()).toBeVisible();
    await expect(planSection.getByText(/Unlimited/i)).toBeVisible();
    await expect(planSection.getByText('Paid')).toBeVisible();

    const accountLink = page.locator('header').getByRole('link', { name: new RegExp(username) });
    await expect(accountLink).toContainText('High Quality');
  });

  await test.step('Create a 10-day trip successfully on Plus plan (Free allows up to 7 days)', async () => {
    await page.goto('/plan', { waitUntil: 'load' });
    await openStepByStepWizard(page);

    await page.getByRole('button', { name: '2 days, 1 night', exact: true }).click();
    await page.getByRole('button', { name: 'Custom', exact: true }).click();
    const increaseDays = page.getByRole('button', { name: 'Increase days' });
    for (let i = 0; i < 8; i += 1) {
      await increaseDays.click();
    }
    await expect(page.locator('#trip-days output')).toHaveText('10 days');
    await expect(page.getByText('High Quality plan supports up to 14 days')).toBeHidden();

    await advanceFromWhenWhereToVibe(page);
    await page.getByRole('button', { name: 'Build my itinerary now', exact: true }).click();

    const conceptDialog = page.getByRole('dialog', { name: 'Your trip concept' });
    await expect(conceptDialog).toBeVisible({ timeout: 30_000 });
    await conceptDialog.getByRole('button', { name: 'Approve and create itinerary' }).click();

    await expect(page).toHaveURL(/\/trip\/(?!demo$)[^/]+$/, { timeout: 30_000 });
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByText('10 days').first()).toBeVisible();
  });
});
