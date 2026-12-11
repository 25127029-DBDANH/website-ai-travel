import { Buffer } from 'node:buffer';
import { expect, test } from './fixtures.js';

function makeCredentials() {
  const suffix = `${Date.now().toString(36).slice(-6)}${Math.floor(Math.random() * 1000)
    .toString()
    .padStart(3, '0')}`;
  return {
    username: `e2e_${suffix}`,
    password: 'SaigonGuide2026!Pass',
  };
}

test('register, logout/login, create a trip via form, and verify it in My Trips', async ({
  page,
}) => {
  const { username, password } = makeCredentials();
  const authDialog = page.getByRole('dialog');

  let createdPath = '';
  let createdTitle = '';

  await test.step('Register a new account via UI', async () => {
    await page.goto('/', { waitUntil: 'load' });

    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(authDialog).toBeVisible();

    await authDialog.getByRole('button', { name: 'Create account', exact: true }).click();
    await expect(
      authDialog.getByRole('heading', { name: 'Create your account' })
    ).toBeVisible();

    await authDialog.getByLabel('Username').fill(username);
    await authDialog.getByLabel('Password', { exact: true }).fill(password);

    await authDialog
      .getByRole('button', { name: 'Create account', exact: true })
      .and(authDialog.locator('[type="submit"]'))
      .click();

    await expect(
      authDialog.getByRole('heading', { name: 'Save your recovery code' })
    ).toBeVisible();

    const recoveryCodePattern = /^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/;
    const recoveryCode = authDialog.getByText(recoveryCodePattern);
    await expect(recoveryCode).toBeVisible();
    expect((await recoveryCode.textContent()).trim()).toMatch(recoveryCodePattern);

    const continueButton = authDialog.getByRole('button', { name: 'Continue', exact: true });
    await expect(continueButton).toBeDisabled();

    await authDialog
      .getByRole('checkbox', { name: 'I have saved this code in a safe place' })
      .check();
    await expect(continueButton).toBeEnabled();
    await continueButton.click();

    await expect(authDialog).toBeHidden();
    await expect(page.getByRole('link', { name: username })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeHidden();
  });

  await test.step('Sign out and sign back in', async () => {
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
    await expect(page.getByRole('link', { name: username })).toBeHidden();

    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(authDialog).toBeVisible();
    await expect(authDialog.getByRole('heading', { name: 'Sign in' })).toBeVisible();

    await authDialog.getByLabel('Username').fill(username);
    await authDialog.getByLabel('Password', { exact: true }).fill(password);

    await authDialog
      .getByRole('button', { name: 'Sign in', exact: true })
      .and(authDialog.locator('[type="submit"]'))
      .click();

    await expect(authDialog).toBeHidden();
    await expect(page.getByRole('link', { name: username })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
  });

  await test.step('Create a trip through the wizard and verify itinerary stops', async () => {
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

    const twoDaysButton = page.getByRole('button', { name: '2 days, 1 night', exact: true });
    await twoDaysButton.click();
    await expect(twoDaysButton).toHaveAttribute('aria-pressed', 'true');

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
    createdPath = new URL(page.url()).pathname;

    // The URL changes before TripPage renders; wait for its view tabs so the landing hero h1 ("SAIGON") is gone.
    await expect(page.getByRole('tablist', { name: 'Trip views' })).toBeVisible({ timeout: 30_000 });
    const tripHeading = page.getByRole('heading', { level: 1 });
    await expect(tripHeading).toBeVisible();
    createdTitle = (await tripHeading.textContent()).trim();
    expect(createdTitle.length).toBeGreaterThan(0);

    const itinerary = page.getByRole('region', { name: 'Your itinerary' });
    await expect(itinerary).toBeVisible();
    const stops = itinerary.getByRole('article');
    await expect(stops.first()).toBeVisible();
    expect(await stops.count()).toBeGreaterThanOrEqual(1);
  });

  await test.step('Verify created trip appears in My Trips', async () => {
    await page.getByRole('link', { name: 'My Trips' }).click();
    await expect(page).toHaveURL(/\/trips$/);
    await expect(page.getByRole('heading', { level: 1, name: 'My Trips' })).toBeVisible();

    const savedTripLink = page.getByRole('link', { name: createdTitle }).first();
    await expect(savedTripLink).toBeVisible();
    await expect(savedTripLink).toHaveAttribute('href', createdPath);
  });
});

test('4-page compact wizard: sentence fill, address autocomplete + map pin, keyboard dropdowns with self_drive, multi-currency USD -> VND, and removed legacy blocks', async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.localStorage.setItem('hcmc_lang', 'vi');
    window.localStorage.removeItem('hcmc_budget_currency');
  });

  const transparentPng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
    'base64'
  );
  await page.route(
    /^https:\/\/(?:tile\.openstreetmap\.org|server\.arcgisonline\.com|[abc]\.tile\.openstreetmap\.fr)\//,
    (route) => route.fulfill({ status: 200, contentType: 'image/png', body: transparentPng })
  );

  await page.route('**/api/v1/geo/search**', async (route) => {
    if (route.request().method() === 'OPTIONS') {
      await route.continue();
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: { 'access-control-allow-origin': new URL(page.url()).origin },
      body: JSON.stringify({
        results: [
          {
            label: 'Hẻm 51/25/1 Nguyễn Trãi, Phường 2, Quận 5, TP. Hồ Chí Minh',
            street: 'Nguyễn Trãi',
            housenumber: '51/25/1',
            ward: 'Phường 2',
            district: 'Quận 5',
            city: 'TP. Hồ Chí Minh',
            lat: 10.7542,
            lng: 106.6784,
          },
          {
            label: 'Hẻm 51/25/1 Nguyễn Trãi, Phường 2, Quận 5, TP. Hồ Chí Minh',
            street: 'Nguyễn Trãi',
            housenumber: '51/25/1',
            ward: 'Phường 2',
            district: 'Quận 5',
            city: 'TP. Hồ Chí Minh',
            lat: 10.7543,
            lng: 106.6785,
          },
          {
            label: '51 Nguyễn Trãi, Quận 1, TP. Hồ Chí Minh',
            street: 'Nguyễn Trãi',
            housenumber: '51',
            ward: 'Phường Bến Thành',
            district: 'Quận 1',
            city: 'TP. Hồ Chí Minh',
            lat: 10.7711,
            lng: 106.6932,
          },
        ],
      }),
    });
  });

  await page.route('**/api/v1/fx/rates**', async (route) => {
    if (route.request().method() === 'OPTIONS') {
      await route.continue();
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: { 'access-control-allow-origin': new URL(page.url()).origin },
      body: JSON.stringify({
        base: 'VND',
        rates: { USD: 1 / 26300, EUR: 0.00003731, JPY: 0.005917, KRW: 0.05525 },
        updated_at: '2026-12-03T06:00:00Z',
        source: 'live',
      }),
    });
  });

  let capturedConceptBody = null;
  await page.route('**/api/v1/ai/concept', async (route) => {
    if (route.request().method() === 'OPTIONS') {
      await route.continue();
      return;
    }
    capturedConceptBody = route.request().postDataJSON();
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: { 'access-control-allow-origin': new URL(page.url()).origin },
      body: JSON.stringify({
        source: 'gemini',
        summary: '2 ngày ăn uống Quận 5',
        highlights: ['Chợ Lớn', 'Nguyễn Trãi'],
        recommended_districts: ['Quận 5'],
        route_overview: 'Quận 5 → Quận 1',
        confirmation_question: 'Bạn đồng ý chứ?',
      }),
    });
  });

  await page.goto('/plan', { waitUntil: 'load' });
  const plan = page.locator('#plan');

  // Page 1: no trip templates, has 1-sentence quick-fill + "Tự điền từ mô tả" + zero-input "Tạo nhanh"
  const p1Heading = plan.getByRole('heading', { level: 3, name: 'Mô tả chuyến đi', exact: true });
  await p1Heading.scrollIntoViewIfNeeded();
  await expect(p1Heading).toBeVisible();
  await expect(plan.getByText('Mẫu chuyến đi')).toHaveCount(0);
  await expect(plan.getByRole('button', { name: 'Tự điền từ mô tả', exact: true })).toBeVisible();
  await expect(plan.getByRole('button', { name: 'Tạo nhanh', exact: true })).toBeVisible();

  // Go to Page 2: Time & starting point
  await plan.getByRole('button', { name: 'Tự chọn từng bước', exact: true }).click();
  await expect(
    plan.getByRole('heading', { level: 3, name: 'Thời gian & điểm xuất phát', exact: true })
  ).toBeVisible();
  await expect(plan.locator('#trip-day-start')).toBeVisible();
  await expect(plan.locator('#trip-day-end')).toBeVisible();

  await plan.getByRole('button', { name: '2N1Đ', exact: true }).click();
  const dayHours = plan.getByRole('button', { name: 'Giờ riêng từng ngày' });
  await expect(dayHours).toHaveAttribute('aria-expanded', 'false');
  await dayHours.click();
  await plan.locator('#trip-day-2-start').fill('10:00');
  await plan.locator('#trip-day-2-end').fill('16:00');

  // Type address -> deduped combobox suggestions -> pick -> Leaflet mini-map with pin appears
  const addressInput = plan.locator('#trip-start');
  await expect(addressInput).toHaveAttribute('role', 'combobox');
  await addressInput.fill('Hẻm 51 Nguyễn Trãi');
  const addressListbox = plan.getByRole('listbox', { name: 'Gợi ý địa chỉ' });
  await expect(addressListbox).toBeVisible();
  await expect(addressListbox.getByRole('option')).toHaveCount(2);
  await addressInput.press('Enter');
  await expect(addressListbox).toBeHidden();
  await expect(addressInput).toHaveValue('Hẻm 51/25/1 Nguyễn Trãi, Phường 2, Quận 5, TP. Hồ Chí Minh');
  await expect(plan.locator('[data-start-address-map="true"] .leaflet-container')).toBeVisible();
  await expect(plan.locator('[data-start-address-map="true"] .leaflet-marker-icon')).toBeVisible();

  // Continue to Travel party (no member care needs, dropdowns open via keyboard, includes self_drive)
  const nextBtn = plan.getByRole('button', { name: 'Tiếp', exact: true });
  await nextBtn.click();
  await expect(plan.getByRole('heading', { level: 3, name: 'Lịch từng buổi', exact: true })).toBeVisible();
  await nextBtn.click();
  await expect(
    plan.getByRole('heading', { level: 3, name: 'Thông tin đoàn', exact: true })
  ).toBeVisible();
  await expect(plan.getByText('Lưu ý cho thành viên')).toHaveCount(0);
  await expect(plan.getByText('Hạn chế đi bộ')).toHaveCount(0);

  // Open group size dropdown via keyboard and pick 2 people
  const groupSizeTrigger = plan.locator('#trip-group-size');
  await groupSizeTrigger.focus();
  await groupSizeTrigger.press('ArrowDown');
  const groupListbox = plan.locator('[data-option-select="group-size"] [role="listbox"]');
  await expect(groupListbox).toBeVisible();
  await groupListbox.press('ArrowDown');
  await groupListbox.press('Enter');
  await expect(groupListbox).toBeHidden();
  await expect(groupSizeTrigger).toContainText('2 người');

  // Open transport dropdown via keyboard and select "Tự túc (xe riêng)" (self_drive)
  const transportTrigger = plan.locator('#trip-transport-mode');
  await transportTrigger.focus();
  await transportTrigger.press('ArrowDown');
  const transportListbox = plan.locator('[data-option-select="transport-mode"] [role="listbox"]');
  await expect(transportListbox).toBeVisible();
  await transportListbox.getByRole('option', { name: /Tự túc \(xe riêng\)/ }).click();
  await expect(transportListbox).toBeHidden();
  await expect(transportTrigger).toContainText('Tự túc (xe riêng)');

  // Continue to dedicated Multi-currency Budget step (interests removed in T-207)
  await nextBtn.click();
  await expect(
    plan.getByRole('heading', { level: 3, name: 'Ngân sách', exact: true })
  ).toBeVisible();
  await expect(plan.getByText('Tiết kiệm')).toHaveCount(0);
  await expect(plan.getByText('Thoải mái')).toHaveCount(0);
  await expect(plan.getByText('Sang chảnh')).toHaveCount(0);

  // Select USD, enter 100 -> shows ≈ 2.630.000 ₫ and sends VND integer + start_lat/lng + self_drive
  const currencyTrigger = page.locator('#trip-currency');
  await currencyTrigger.click();
  const currencyListbox = page.locator('[data-option-select="currency"] [role="listbox"]');
  await expect(currencyListbox).toBeVisible();
  await currencyListbox.getByRole('option', { name: /USD/ }).click();
  await expect(currencyListbox).toBeHidden();

  const budgetInput = page.locator('#trip-budget');
  await budgetInput.fill('100');
  await expect(page.locator('#trip-budget-approx')).toContainText('2.630.000');

  // Continue to dedicated Options step (panel directly open without collapsed disclosure)
  await nextBtn.click();
  await expect(
    plan.getByRole('heading', { level: 3, name: 'Tuỳ chọn', exact: true })
  ).toBeVisible();
  await expect(page.locator('#trip-advanced-panel')).toBeVisible();

  await page.getByRole('button', { name: 'Tạo lịch trình ngay', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Concept chuyến đi của bạn' })).toBeVisible({
    timeout: 20_000,
  });

  expect(capturedConceptBody).toBeTruthy();
  expect(capturedConceptBody.budget).toBe(2_630_000);
  expect(capturedConceptBody.start_lat).toBeCloseTo(10.7542, 4);
  expect(capturedConceptBody.start_lng).toBeCloseTo(106.6784, 4);
  expect(capturedConceptBody.transport_mode).toBe('self_drive');
  expect(capturedConceptBody.day_schedules).toEqual([
    { day_number: 2, day_start: '10:00', day_end: '16:00' }
  ]);
});
