import { expect, test } from './fixtures.js';

const MOCK_CONCEPT = {
  source: 'gemini',
  summary: 'Two relaxed days exploring Saigon street food and heritage alleys.',
  highlights: ['Bến Thành street food', 'Đa Kao retro café', 'District 3 night snacks'],
  recommended_districts: ['Quận 1', 'Quận 3'],
  route_overview: 'Quận 1 → Quận 3',
  confirmation_question: 'Ready to generate the full schedule?',
};

// T-213: the quick-fill sentence only pre-fills the form. The wizard opens its first page and the
// traveler walks every page with "Next" (before T-213 it jumped straight to the last step).
async function walkQuickFillToOptions(page) {
  await expect(page.getByRole('heading', { level: 3, name: 'Time & starting point', exact: true })).toBeVisible();
  const nextBtn = page.getByRole('button', { name: 'Next', exact: true });
  await nextBtn.click();
  await expect(page.getByRole('heading', { level: 3, name: 'Day plan', exact: true })).toBeVisible();
  await nextBtn.click();
  await expect(page.getByRole('heading', { level: 3, name: 'Your travel party', exact: true })).toBeVisible();
  await nextBtn.click();
  await expect(page.getByRole('heading', { level: 3, name: 'Budget', exact: true })).toBeVisible();
  await nextBtn.click();
  await expect(page.getByRole('heading', { level: 3, name: 'Options', exact: true })).toBeVisible();
}

test('cancel concept stage via button (VI): closes overlay, shows toast, keeps form & focus, ignores late response', async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.localStorage.setItem('hcmc_lang', 'vi');
  });

  let releaseConcept;
  const conceptGate = new Promise((resolve) => {
    releaseConcept = resolve;
  });
  let createTripRequests = 0;

  await page.route('**/api/v1/trips/', async (route) => {
    if (route.request().method() === 'POST') createTripRequests += 1;
    await route.continue();
  });

  await page.route('**/api/v1/ai/concept', async (route) => {
    await conceptGate;
    try {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(MOCK_CONCEPT),
      });
    } catch {
      // Request was aborted by AbortController on the client, which is expected.
    }
  });

  await page.goto('/plan', { waitUntil: 'load' });

  const introHeading = page.getByRole('heading', {
    level: 3,
    name: 'Mô tả chuyến đi',
    exact: true,
  });
  await introHeading.scrollIntoViewIfNeeded();
  await expect(introHeading).toBeVisible();

  await page.getByRole('button', { name: 'Tự chọn từng bước', exact: true }).click();
  await expect(page.getByRole('heading', { level: 3, name: 'Thời gian & điểm xuất phát', exact: true })).toBeVisible();

  const twoDaysBtn = page.getByRole('button', { name: '2N1Đ', exact: true });
  await twoDaysBtn.click();
  await expect(twoDaysBtn).toHaveAttribute('aria-pressed', 'true');

  const nextBtn = page.getByRole('button', { name: 'Tiếp', exact: true });
  await nextBtn.click();
  await expect(page.getByRole('heading', { level: 3, name: 'Lịch từng buổi', exact: true })).toBeVisible();
  await nextBtn.click();
  await expect(page.getByRole('heading', { level: 3, name: 'Thông tin đoàn', exact: true })).toBeVisible();

  await nextBtn.click();
  await expect(page.getByRole('heading', { level: 3, name: 'Ngân sách', exact: true })).toBeVisible();
  await nextBtn.click();
  await expect(page.getByRole('heading', { level: 3, name: 'Tuỳ chọn', exact: true })).toBeVisible();

  const submitBtn = page.getByRole('button', { name: 'Tạo lịch trình ngay', exact: true });
  await submitBtn.click();

  const waitingDialog = page.getByRole('dialog', { name: 'Đang lên lịch trình cho bạn' });
  await expect(waitingDialog).toBeVisible();
  await expect(waitingDialog.getByText('Thường mất 10–30 giây')).toBeVisible();
  await expect(waitingDialog.getByText(/Đã chờ \d+ giây/)).toBeVisible();

  const cancelBtn = waitingDialog.getByRole('button', { name: 'Huỷ tạo lịch', exact: true });
  await expect(cancelBtn).toBeEnabled();
  const box = await cancelBtn.boundingBox();
  expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);

  // Confirm live 1-second elapsed timer increments before cancelling
  await expect(waitingDialog.getByText(/Đã chờ [1-9]\d* giây/)).toBeVisible({ timeout: 5_000 });

  await cancelBtn.click();
  await expect(waitingDialog).toBeHidden();

  await expect(
    page.getByRole('status').filter({ hasText: 'Đã huỷ, thông tin của bạn vẫn còn nguyên' })
  ).toBeVisible();
  await expect(page.locator('#trip-form-error')).toHaveCount(0);
  await expect(submitBtn).toBeFocused();
  await expect(page.getByRole('heading', { level: 3, name: 'Tuỳ chọn', exact: true })).toBeVisible();

  // Release any late server response and verify ConceptDialog does NOT open
  releaseConcept();
  await page.waitForTimeout(300);
  await expect(page.getByRole('dialog', { name: 'Concept chuyến đi của bạn' })).toHaveCount(0);
  expect(createTripRequests).toBe(0);

  // Verify user's form choice (2N1Đ) stayed intact
  await page.getByRole('button', { name: 'Quay lại', exact: true }).click();
  await page.getByRole('button', { name: 'Quay lại', exact: true }).click();
  await page.getByRole('button', { name: 'Quay lại', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Lịch từng buổi', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Quay lại', exact: true }).click();
  await expect(page.getByRole('button', { name: '2N1Đ', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true'
  );
});

test('cancel concept stage via Escape (EN) keeps form intact and returns focus to submit button', async ({
  page,
}) => {
  let releaseConcept;
  const conceptGate = new Promise((resolve) => {
    releaseConcept = resolve;
  });

  await page.route('**/api/v1/ai/concept', async (route) => {
    await conceptGate;
    try {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(MOCK_CONCEPT),
      });
    } catch {
      // Aborted by client
    }
  });

  await page.goto('/plan', { waitUntil: 'load' });
  const introHeading = page.getByRole('heading', {
    level: 3,
    name: 'Describe your trip',
    exact: true,
  });
  await introHeading.scrollIntoViewIfNeeded();
  await page.locator('#trip-quickfill').fill('2 days in District 1 with family of 4, 3 million, love food and coffee');
  await page.getByRole('button', { name: 'Fill in from my description', exact: true }).click();

  await walkQuickFillToOptions(page);
  const submitBtn = page.getByRole('button', { name: 'Build my itinerary now', exact: true });
  await submitBtn.click();

  const waitingDialog = page.getByRole('dialog', { name: 'Building your Saigon trip' });
  await expect(waitingDialog).toBeVisible();
  await expect(waitingDialog.getByText('Usually takes 10–30 seconds')).toBeVisible();
  await expect(waitingDialog.getByText(/Elapsed: \d+s/)).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(waitingDialog).toBeHidden();

  await expect(
    page.getByRole('status').filter({ hasText: 'Cancelled — your trip details are still intact' })
  ).toBeVisible();
  await expect(submitBtn).toBeFocused();
  await expect(page.locator('#trip-form-error')).toHaveCount(0);

  // T-207: "love food and coffee" filled the Day plan (afternoon snacks, evening cafe) and it stays intact.
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(page.getByRole('heading', { level: 3, name: 'Day plan', exact: true })).toBeVisible();
  await expect(
    page.getByRole('region', { name: 'Afternoon' }).getByRole('button', { name: /^Activity 1, Afternoon/ })
  ).toContainText('Snacks & dessert');
  await expect(
    page.getByRole('region', { name: 'Evening' }).getByRole('button', { name: /^Activity 1, Evening/ })
  ).toContainText('Cafe');

  releaseConcept();
});

test('cancel generate stage inside ConceptDialog (button and Esc) never posts /api/v1/trips/', async ({
  page,
}) => {
  let createTripRequests = 0;
  const pendingReleases = [];

  await page.route('**/api/v1/trips/', async (route) => {
    if (route.request().method() === 'POST') createTripRequests += 1;
    await route.continue();
  });

  await page.route('**/api/v1/ai/concept', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(MOCK_CONCEPT),
    });
  });

  await page.route('**/api/v1/ai/generate', async (route) => {
    await new Promise((resolve) => {
      pendingReleases.push(resolve);
    });
    try {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ source: 'gemini', itinerary_items: [] }),
      });
    } catch {
      // Aborted by client
    }
  });

  await page.goto('/plan', { waitUntil: 'load' });
  const introHeading = page.getByRole('heading', {
    level: 3,
    name: 'Describe your trip',
    exact: true,
  });
  await introHeading.scrollIntoViewIfNeeded();
  await page.locator('#trip-quickfill').fill('2 days in District 1 with family of 4, 3 million, love food and coffee');
  await page.getByRole('button', { name: 'Fill in from my description', exact: true }).click();
  const nextBtn = page.getByRole('button', { name: 'Next', exact: true });
  await nextBtn.click();
  await nextBtn.click();
  await nextBtn.click();
  await nextBtn.click();

  await walkQuickFillToOptions(page);
  const submitBtn = page.getByRole('button', { name: 'Build my itinerary now', exact: true });

  // 1. Cancel generate via "Cancel generation" button
  await submitBtn.click();
  const conceptDialog = page.getByRole('dialog', { name: 'Your trip concept' });
  await expect(conceptDialog).toBeVisible();
  await expect(conceptDialog.getByRole('button', { name: 'Not now', exact: true })).toBeVisible();

  await conceptDialog.getByRole('button', { name: 'Approve and create itinerary' }).click();

  await expect(conceptDialog.getByText('Usually takes 10–30 seconds')).toBeVisible();
  await expect(conceptDialog.getByText(/Elapsed: \d+s/)).toBeVisible();

  const cancelBtn = conceptDialog.getByRole('button', { name: 'Cancel generation', exact: true });
  await expect(cancelBtn).toBeEnabled();
  const closeIconBtn = conceptDialog.getByRole('button', {
    name: 'Close and cancel generation',
    exact: true,
  });
  await expect(closeIconBtn).toBeEnabled();

  await cancelBtn.click();
  await expect(conceptDialog).toBeHidden();
  await expect(
    page.getByRole('status').filter({ hasText: 'Cancelled — your trip details are still intact' })
  ).toBeVisible();
  await expect(submitBtn).toBeFocused();
  await expect(page).toHaveURL(/\/plan$/);
  expect(createTripRequests).toBe(0);

  // 2. Cancel generate via Escape key
  await submitBtn.click();
  await expect(conceptDialog).toBeVisible();
  await conceptDialog.getByRole('button', { name: 'Approve and create itinerary' }).click();
  await expect(conceptDialog.getByRole('button', { name: 'Cancel generation', exact: true })).toBeEnabled();

  await page.keyboard.press('Escape');
  await expect(conceptDialog).toBeHidden();
  await expect(submitBtn).toBeFocused();
  await expect(page.locator('#trip-form-error')).toHaveCount(0);

  for (const release of pendingReleases) release();
  await page.waitForTimeout(300);
  expect(createTripRequests).toBe(0);
  await expect(page).toHaveURL(/\/plan$/);
});
