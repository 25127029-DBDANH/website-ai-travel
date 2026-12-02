import { expect, test } from '@playwright/test';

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
    name: 'Start from a trip idea',
    exact: true,
  });
  await introHeading.scrollIntoViewIfNeeded();
  await expect(introHeading).toBeVisible();

  await page.getByRole('button', { name: 'Choose step by step', exact: true }).click();
  await expect(
    page.getByRole('heading', { level: 3, name: 'When & where', exact: true })
  ).toBeVisible();
}

async function advanceFromWhenWhereToVibe(page) {
  const nextButton = page.getByRole('button', { name: 'Next', exact: true });
  await nextButton.click();
  await expect(
    page.getByRole('heading', { level: 3, name: "Who's coming", exact: true })
  ).toBeVisible();

  await nextButton.click();
  await expect(
    page.getByRole('heading', { level: 3, name: 'Your vibe', exact: true })
  ).toBeVisible();
}

async function createTwoDayTripViaWizard(page) {
  await openStepByStepWizard(page);

  const twoDaysButton = page.getByRole('button', { name: '2 days, 1 night', exact: true });
  await twoDaysButton.click();
  await expect(twoDaysButton).toHaveAttribute('aria-pressed', 'true');

  await advanceFromWhenWhereToVibe(page);
  await page.getByRole('button', { name: 'Build my itinerary now', exact: true }).click();

  const conceptDialog = page.getByRole('dialog', { name: 'Your trip concept' });
  await expect(conceptDialog).toBeVisible({ timeout: 30_000 });
  await conceptDialog.getByRole('button', { name: 'Approve and create itinerary' }).click();

  await expect(page).toHaveURL(/\/trip\/(?!demo$)[^/]+$/, { timeout: 30_000 });
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
}

test('guest hits Free limit on 3rd trip, sees Paywall 402, and keeps form data after dismissing', async ({
  page,
}) => {
  test.setTimeout(120_000);

  await test.step('Create 1st and 2nd 2-day trips as Free guest', async () => {
    await page.goto('/', { waitUntil: 'load' });
    await createTwoDayTripViaWizard(page);

    await page.goto('/', { waitUntil: 'load' });
    await createTwoDayTripViaWizard(page);
  });

  await test.step('3rd trip attempt triggers 402 Paywall and preserves form after Maybe later', async () => {
    await page.goto('/', { waitUntil: 'load' });
    await openStepByStepWizard(page);

    // Free plan locks days > 2 with hint while remaining clickable.
    await expect(page.getByText('Plus plan supports up to 7 days')).toBeVisible();

    const twoDaysButton = page.getByRole('button', { name: '2 days, 1 night', exact: true });
    await twoDaysButton.click();
    await expect(twoDaysButton).toHaveAttribute('aria-pressed', 'true');

    // Pick a distinctive stay area so we can verify form state survives Paywall dismiss.
    await page.getByRole('button', { name: /^District 3/i }).click();

    await advanceFromWhenWhereToVibe(page);
    await page.getByRole('button', { name: 'Build my itinerary now', exact: true }).click();

    const paywall = page.getByRole('dialog', { name: 'Plan limit reached' });
    const conceptDialog = page.getByRole('dialog', { name: 'Your trip concept' });

    // Depending on whether Gemini key is configured, 402 fires at /ai/concept (ai_trips_per_month)
    // or at POST /trips/ (saved_trips) right after approving the fallback concept.
    await expect(paywall.or(conceptDialog)).toBeVisible({ timeout: 30_000 });
    if (await conceptDialog.isVisible()) {
      await conceptDialog.getByRole('button', { name: 'Approve and create itinerary' }).click();
      await expect(conceptDialog).toBeHidden();
    }

    await expect(paywall).toBeVisible({ timeout: 30_000 });
    await expect(paywall.getByText('2/2', { exact: true })).toBeVisible();
    await expect(paywall.getByRole('button', { name: 'View plans' })).toBeVisible();

    await paywall.getByRole('button', { name: 'Maybe later' }).click();
    await expect(paywall).toBeHidden();

    // Still on landing page wizard at 'Your vibe' step with District 3 and 2 days preserved.
    await expect(page).toHaveURL(/\/(?:#.*)?$/);
    await expect(
      page.getByRole('heading', { level: 3, name: 'Your vibe', exact: true })
    ).toBeVisible();
    const back = page.getByRole('button', { name: 'Back', exact: true });
    await back.click();
    await expect(page.getByRole('heading', { name: "Who's coming", exact: true })).toBeVisible();
    await back.click();
    await expect(twoDaysButton).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('button', { name: /^District 3/i })).toHaveAttribute('aria-pressed', 'true');
  });
});

test('register, upgrade to Plus via mock checkout, verify Settings plan, and create a 5-day trip', async ({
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
    await expect(page.getByRole('link', { name: username })).toBeVisible();
  });

  await test.step('Open /pricing, start Plus checkout, and simulate successful payment', async () => {
    await page.getByRole('link', { name: /Pricing/i }).click();
    await expect(page).toHaveURL(/\/pricing$/);
    await expect(page.getByText('Test environment: no real payment is charged')).toBeVisible();

    const plusCard = page.getByRole('article', { name: 'Plus' });
    await expect(plusCard).toBeVisible();
    await plusCard.getByRole('button', { name: 'Upgrade to Plus' }).click();

    await expect(page).toHaveURL(/\/billing\/checkout\/[^/]+$/, { timeout: 15_000 });
    await expect(page.getByText('Test environment: no real payment is charged')).toBeVisible();
    await expect(page.getByText('₫49,000')).toBeVisible();

    await page.getByRole('button', { name: 'Simulate successful payment' }).click();
    await expect(page.getByRole('heading', { name: 'Upgrade active' })).toBeVisible({
      timeout: 15_000,
    });

    await page.getByRole('link', { name: 'View your plan' }).click();
    await expect(page).toHaveURL(/\/settings$/);
  });

  await test.step('Verify Plus plan, usage, and payment history in Settings', async () => {
    const planSection = page.getByRole('region', { name: 'Your plan' });
    await expect(planSection).toBeVisible();
    await expect(planSection.getByText('Plus', { exact: true }).first()).toBeVisible();
    await expect(planSection.getByText(/Unlimited/i)).toBeVisible();
    await expect(planSection.getByText('Paid')).toBeVisible();
    await expect(page.locator('header').getByRole('link', { name: /Pricing/i })).toContainText(
      'Plus'
    );
  });

  await test.step('Create a 5-day trip successfully on Plus plan', async () => {
    await page.goto('/', { waitUntil: 'load' });
    await openStepByStepWizard(page);

    // On Plus (max_days=7), 3 days is unlocked and 5 days is allowed without 402.
    await page.getByRole('button', { name: '2 days, 1 night', exact: true }).click();
    await page.getByRole('button', { name: 'Custom', exact: true }).click();
    const increaseDays = page.getByRole('button', { name: 'Increase days' });
    // Start from the explicit two-day preset.
    await increaseDays.click();
    await increaseDays.click();
    await increaseDays.click();
    await expect(page.locator('#trip-days output')).toHaveText('5 days');
    await expect(page.getByText('Plus plan supports up to 7 days')).toBeHidden();

    await advanceFromWhenWhereToVibe(page);
    await page.getByRole('button', { name: 'Build my itinerary now', exact: true }).click();

    const conceptDialog = page.getByRole('dialog', { name: 'Your trip concept' });
    await expect(conceptDialog).toBeVisible({ timeout: 30_000 });
    await conceptDialog.getByRole('button', { name: 'Approve and create itinerary' }).click();

    await expect(page).toHaveURL(/\/trip\/(?!demo$)[^/]+$/, { timeout: 30_000 });
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByText('5 days').first()).toBeVisible();
  });
});
