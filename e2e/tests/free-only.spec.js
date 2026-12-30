import { expect, test } from './fixtures.js';

const MOCK_BILLING_ME_FREE_OFF = {
  plan: 'free',
  plan_name_vi: 'Đại Trà',
  plan_name_en: 'Standard',
  subscription: null,
  limits: {
    ai_trips_per_month: 30,
    max_days: 14,
    swaps_per_trip: null,
    saved_trips: null,
    guest_ip_ai_trips_per_month: 90
  },
  features: {
    adaptive_rain_budget: true,
    pdf_export: true,
    offline: true
  },
  usage: {
    ai_trips_per_month: 4,
    ai_trips_per_month_ip: 4,
    saved_trips: 2,
    period: '2026-12'
  },
  checkout_enabled: false
};

const MOCK_BILLING_PLANS_OFF = {
  plans: [
    {
      code: 'free',
      name_vi: 'Đại Trà',
      name_en: 'Standard',
      tagline_vi: 'Lập lịch cá nhân đến 14 ngày, 30 chuyến AI/tháng, có PDF và chế độ ngoại tuyến',
      tagline_en: 'Plan personal trips up to 14 days, 30 AI trips/month, with PDF export and offline access',
      prices: {},
      limits: {
        ai_trips_per_month: 30,
        max_days: 14,
        swaps_per_trip: null,
        saved_trips: null,
        guest_ip_ai_trips_per_month: 90
      },
      features: { adaptive_rain_budget: true, pdf_export: true, offline: true }
    },
    {
      code: 'plus',
      name_vi: 'Chất lượng cao',
      name_en: 'High Quality',
      tagline_vi: 'Tối đa 100 lịch trình AI/tháng, chuyến đến 14 ngày, đổi điểm và lưu không giới hạn',
      tagline_en: 'Up to 100 AI trips/month, 14-day routes, unlimited swaps and saved trips',
      prices: {
        monthly: { amount_vnd: 99000, duration_days: 30 },
        yearly: { amount_vnd: 799000, duration_days: 365 }
      },
      limits: { ai_trips_per_month: 100, max_days: 14, swaps_per_trip: null, saved_trips: null },
      features: { adaptive_rain_budget: true, pdf_export: true, offline: true }
    }
  ],
  payment_provider: 'mock',
  is_mock: true,
  checkout_enabled: false
};

const MOCK_USER = {
  id: 99,
  username: 'free_public_user',
  display_name: 'Minh Khôi',
  email: 'khoi@saigonguide.vn',
  has_password: true,
  has_recovery_code: true
};

async function mockFreeOnlyApi(page, { billingMeStatus = 200, billingMeBody = MOCK_BILLING_ME_FREE_OFF, signedIn = false, payments = [] } = {}) {
  if (signedIn) {
    await page.addInitScript(() => localStorage.setItem('hcmc_session_hint', '1'));
    await page.route('**/api/v1/auth/me', (route) => route.fulfill({ json: { user: MOCK_USER } }));
    await page.route('**/api/v1/users/me/settings', (route) =>
      route.fulfill({ json: { settings: { tone: 'friendly', ai_interaction: 'guided' } } })
    );
    await page.route('**/api/v1/auth/config', (route) =>
      route.fulfill({ json: { email_recovery_enabled: false } })
    );
    await page.route('**/api/v1/notifications?*', (route) =>
      route.fulfill({ json: { items: [], unread_count: 0, has_more: false } })
    );
    await page.route('**/api/v1/billing/payments', (route) =>
      route.fulfill({ json: { payments, total: payments.length } })
    );
  }

  await page.route('**/api/v1/billing/me', (route) =>
    billingMeStatus === 200
      ? route.fulfill({ json: billingMeBody })
      : route.fulfill({ status: billingMeStatus, json: { detail: 'INTERNAL_SERVER_ERROR' } })
  );
  await page.route('**/api/v1/billing/plans', (route) =>
    route.fulfill({ json: MOCK_BILLING_PLANS_OFF })
  );
}

for (const viewport of [
  { width: 1280, height: 800 },
  { width: 390, height: 844 }
]) {
  test(`checkout_enabled=false hides all /pricing links across header, menu, quick settings, and Settings at ${viewport.width}px`, async ({
    page
  }) => {
    await page.setViewportSize(viewport);
    await mockFreeOnlyApi(page, { signedIn: true });

    await page.goto('/settings', { waitUntil: 'load' });
    await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();

    // Zero /pricing links anywhere on the page (header + main).
    await expect(page.locator('a[href="/pricing"]')).toHaveCount(0);
    await expect(page.getByRole('link', { name: /Pricing|View plans|Upgrade/i })).toHaveCount(0);

    // Settings usage section keeps monthly AI usage, omits plan badge, expiry line, and empty payment history.
    const usageSection = page.getByRole('region', { name: 'Monthly usage' });
    await expect(usageSection).toBeVisible();
    await expect(usageSection).toContainText('4/30');
    await expect(usageSection).not.toContainText(/Standard|High Quality|Default plan|Payment history|Upgrade/i);
    await expect(page.getByRole('banner').first()).not.toContainText(/Standard|High Quality|Pricing/i);

    // Open mobile drawer (at 390px) and QuickSettingsMenu, confirm zero /pricing links and account-only label.
    if (viewport.width <= 640) {
      await page.getByRole('button', { name: 'Open navigation menu' }).click();
      const drawer = page.getByRole('dialog', { name: 'Menu' });
      await expect(drawer).toBeVisible();
      await expect(drawer.locator('a[href="/pricing"]')).toHaveCount(0);
      await expect(drawer).not.toContainText(/Pricing|Standard|High Quality/i);
      await drawer.getByRole('button', { name: 'Settings', exact: true }).click();
      await expect(drawer).toBeHidden();
    } else {
      await page.getByRole('banner').first().getByRole('button', { name: 'Settings', exact: true }).click();
    }

    const quickDialog = page.getByRole('dialog', { name: 'Settings' });
    await expect(quickDialog).toBeVisible();

    if (viewport.width <= 640) {
      const accountAcc = quickDialog.getByRole('button', { name: 'Account', exact: true });
      await expect(accountAcc).toBeVisible();
      await accountAcc.click();
      await expect(accountAcc).toHaveAttribute('aria-expanded', 'true');
    } else {
      const accountTab = quickDialog.getByRole('tab', { name: 'Account', exact: true });
      await expect(accountTab).toBeVisible();
      await accountTab.click();
      await expect(accountTab).toHaveAttribute('aria-selected', 'true');
    }

    await expect(quickDialog.locator('a[href="/pricing"]')).toHaveCount(0);
    await expect(quickDialog).toContainText('4/30');
    await expect(quickDialog).not.toContainText(/View plans|Standard|High Quality|Current plan/i);

    // Zero horizontal overflow.
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
  });
}

test('checkout_enabled=false redirects /pricing and /billing/checkout/* to home, unlocks 14-day trips, and renders free paywall without upgrade wording', async ({
  page
}) => {
  test.setTimeout(90_000);
  await mockFreeOnlyApi(page);

  // Direct visit to /pricing redirects to home with replace.
  await page.goto('/pricing', { waitUntil: 'load' });
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator('a[href="/pricing"]')).toHaveCount(0);

  // Direct visit to /billing/checkout/... redirects to home as well.
  await page.goto('/billing/checkout/pay-demo-123', { waitUntil: 'load' });
  await expect(page).toHaveURL(/\/$/);

  // 14-day trip is allowed on /plan without lock or upgrade banner.
  await page.goto('/plan', { waitUntil: 'load' });
  await page.getByRole('button', { name: 'Choose step by step', exact: true }).click();
  await expect(
    page.getByRole('heading', { level: 3, name: 'Time & starting point', exact: true })
  ).toBeVisible();

  await page.getByRole('button', { name: 'Custom', exact: true }).click();
  const increaseDays = page.getByRole('button', { name: 'Increase days' });
  // Default is 3 days -> click 11 times to reach 14 days.
  for (let i = 0; i < 11; i += 1) {
    await increaseDays.click();
  }
  await expect(page.locator('#trip-days output')).toHaveText('14 days');
  await expect(page.locator('a[href="/pricing"]')).toHaveCount(0);

  const nextButton = page.getByRole('button', { name: 'Next', exact: true });
  await nextButton.click();
  await expect(page.getByRole('heading', { level: 3, name: 'Day plan', exact: true })).toBeVisible();
  await nextButton.click();
  await expect(page.getByRole('heading', { level: 3, name: 'Your travel party', exact: true })).toBeVisible();
  await nextButton.click();
  await expect(page.getByRole('heading', { level: 3, name: 'Budget', exact: true })).toBeVisible();
  await nextButton.click();
  await expect(page.getByRole('heading', { level: 3, name: 'Options', exact: true })).toBeVisible();

  // Mock 402 PLAN_LIMIT_REACHED -> PaywallModal shows usage + reset notice, zero upgrade/plan wording, only Close button.
  await page.route('**/api/v1/ai/concept', (route) =>
    route.fulfill({
      status: 402,
      contentType: 'application/json',
      body: JSON.stringify({
        code: 'PLAN_LIMIT_REACHED',
        metric: 'ai_trips_per_month',
        scope: 'session',
        limit: 30,
        used: 30,
        plan: 'free',
        upgrade_to: 'plus'
      })
    })
  );

  await page.getByRole('button', { name: 'Build my itinerary now', exact: true }).click();
  const limitDialog = page.getByRole('dialog', { name: 'Monthly limit reached' });
  await expect(limitDialog).toBeVisible({ timeout: 15_000 });
  await expect(limitDialog).toContainText('30/30');
  await expect(limitDialog).toContainText(/next month/i);
  await expect(limitDialog).not.toContainText(/upgrade|plan|pricing|High Quality|Standard|99,000/i);
  await expect(limitDialog.getByRole('button', { name: /View plans|Upgrade/i })).toHaveCount(0);
  await expect(limitDialog.getByRole('button', { name: 'Sign in', exact: true })).toHaveCount(0);

  const footerCloseBtn = limitDialog.getByRole('button', { name: 'Close', exact: true }).last();
  await expect(footerCloseBtn).toHaveText('Close');
  await footerCloseBtn.click();
  await expect(limitDialog).toBeHidden();
});

test('when /billing/me returns HTTP 500, pricing stays hidden and /pricing redirects to home', async ({
  page
}) => {
  await mockFreeOnlyApi(page, { billingMeStatus: 500 });

  await page.goto('/pricing', { waitUntil: 'load' });
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator('a[href="/pricing"]')).toHaveCount(0);
  await expect(page.getByRole('banner').first().getByRole('link', { name: /Pricing/i })).toHaveCount(0);
});

test('checkout_enabled=false still shows active paid subscription and expiry in Settings while hiding /pricing', async ({
  page
}) => {
  await mockFreeOnlyApi(page, {
    signedIn: true,
    billingMeBody: {
      ...MOCK_BILLING_ME_FREE_OFF,
      plan: 'plus',
      plan_name_vi: 'Chất lượng cao',
      plan_name_en: 'High Quality',
      subscription: {
        id: 'sub-active-1',
        plan_code: 'plus',
        status: 'active',
        started_at: '2026-12-01T00:00:00Z',
        expires_at: '2027-01-31T00:00:00Z',
        payment_id: 'pay-1'
      },
      limits: { ai_trips_per_month: 100, max_days: 14, swaps_per_trip: null, saved_trips: null }
    },
    payments: [
      {
        id: 'pay-1',
        plan_code: 'plus',
        billing: 'monthly',
        amount_vnd: 99000,
        provider: 'mock',
        status: 'paid',
        checkout_url: '/billing/checkout/pay-1',
        created_at: '2026-12-01T00:00:00Z',
        paid_at: '2026-12-01T00:01:00Z'
      }
    ]
  });

  await page.goto('/settings', { waitUntil: 'load' });
  const planSection = page.getByRole('region', { name: 'Your plan' });
  await expect(planSection).toBeVisible();
  await expect(planSection).toContainText('High Quality');
  await expect(planSection).toContainText(/Expires on/i);
  await expect(planSection).toContainText('Payment history');
  await expect(page.locator('a[href="/pricing"]')).toHaveCount(0);
});
