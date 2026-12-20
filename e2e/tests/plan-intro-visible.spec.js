import { expect, test } from './fixtures.js';

// T-243: Trang /plan phải thấy ngay hai nút bắt đầu (scrollY = 0) ở mọi cỡ màn hình,
// không tràn ngang ở 360px với cả 5 ngôn ngữ, và ô ngày/giờ cho phép gõ tay + báo lỗi badInput.
const VIEWPORTS = [
  { width: 360, height: 640 },
  { width: 390, height: 664 },
  { width: 390, height: 844 },
  { width: 820, height: 1180 },
  { width: 1366, height: 640 },
  { width: 1440, height: 760 },
  { width: 1920, height: 950 }
];

const INTRO_BUTTONS_BY_LANG = [
  { lang: 'vi', quick: 'Tạo nhanh', manual: 'Tự chọn từng bước' },
  { lang: 'en', quick: 'Quick create', manual: 'Choose step by step' },
  { lang: 'zh', quick: '快速生成', manual: '逐步选择' },
  { lang: 'ko', quick: '빠른 생성', manual: '단계별 선택' },
  { lang: 'ja', quick: 'クイック作成', manual: '順番に選ぶ' }
];

function pickSymmetricFutureDate(now = new Date()) {
  const minTime = now.getTime() + 2 * 24 * 60 * 60 * 1000;
  for (const year of [now.getUTCFullYear(), now.getUTCFullYear() + 1]) {
    for (let month = 1; month <= 12; month += 1) {
      const candidate = Date.UTC(year, month - 1, month);
      if (candidate >= minTime) {
        const mm = String(month).padStart(2, '0');
        return {
          iso: `${year}-${mm}-${mm}`,
          typed: `${mm}${mm}${year}`,
          viPart: `${mm}/${mm}/${year}`
        };
      }
    }
  }
  return { iso: '2027-01-01', typed: '01012027', viPart: '01/01/2027' };
}

for (const viewport of VIEWPORTS) {
  test(`plan intro primary buttons stay fully above the fold at ${viewport.width}x${viewport.height}`, async ({
    page
  }) => {
    await page.setViewportSize(viewport);
    await page.addInitScript(() => window.localStorage.setItem('hcmc_lang', 'vi'));
    await page.goto('/plan', { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready);

    const plan = page.locator('#plan');
    const quickBtn = plan.getByRole('button', { name: 'Tạo nhanh', exact: true });
    const manualBtn = plan.getByRole('button', { name: 'Tự chọn từng bước', exact: true });
    const quickFill = plan.locator('#trip-quickfill');
    const applyBtn = plan.getByRole('button', { name: 'Tự điền từ mô tả', exact: true });

    await expect(quickBtn).toBeVisible();
    await expect(manualBtn).toBeVisible();
    await expect(quickFill).toBeVisible();
    await expect(applyBtn).toBeVisible();

    const metrics = await page.evaluate(() => {
      const buttons = [...document.querySelectorAll('#plan button')];
      const quick = buttons.find((el) => el.textContent?.trim() === 'Tạo nhanh');
      const manual = buttons.find((el) => el.textContent?.trim() === 'Tự chọn từng bước');
      const input = document.getElementById('trip-quickfill');
      const samples = buttons.filter((el) => el.textContent?.trim().startsWith('“'));
      return {
        scrollY: window.scrollY,
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        quickRect: quick?.getBoundingClientRect().toJSON() ?? null,
        manualRect: manual?.getBoundingClientRect().toJSON() ?? null,
        inputRect: input?.getBoundingClientRect().toJSON() ?? null,
        sampleCount: samples.length
      };
    });

    expect(metrics.scrollY, 'must stay at scrollY=0').toBe(0);
    expect(metrics.scrollWidth, 'no horizontal overflow').toBeLessThanOrEqual(viewport.width);
    expect(metrics.sampleCount, 'all 3 sample prompts remain available').toBe(3);

    for (const [label, rect] of [
      ['Tạo nhanh', metrics.quickRect],
      ['Tự chọn từng bước', metrics.manualRect]
    ]) {
      expect(rect, `${label} rect`).not.toBeNull();
      expect(rect.top, `${label} top`).toBeGreaterThanOrEqual(0);
      expect(rect.left, `${label} left`).toBeGreaterThanOrEqual(0);
      expect(rect.right, `${label} right`).toBeLessThanOrEqual(viewport.width);
      expect(rect.bottom, `${label} bottom inside viewport`).toBeLessThanOrEqual(viewport.height);
      expect(rect.height, `${label} touch target height`).toBeGreaterThanOrEqual(44);
      expect(rect.bottom, `${label} sits above #trip-quickfill`).toBeLessThanOrEqual(metrics.inputRect.top);
    }

    if (viewport.width <= 640) {
      expect(Math.abs(metrics.quickRect.top - metrics.manualRect.top), 'same row on mobile').toBeLessThanOrEqual(2);
      expect(Math.abs(metrics.quickRect.width - metrics.manualRect.width), 'equal width on mobile').toBeLessThanOrEqual(
        2
      );
      expect(
        Math.abs(metrics.quickRect.height - metrics.manualRect.height),
        'equal height on mobile'
      ).toBeLessThanOrEqual(2);
    }

    if (viewport.height >= 664) {
      expect(metrics.inputRect.top, '#trip-quickfill top').toBeGreaterThanOrEqual(0);
      expect(metrics.inputRect.bottom, '#trip-quickfill bottom inside viewport').toBeLessThanOrEqual(viewport.height);
      expect(metrics.inputRect.right, '#trip-quickfill right').toBeLessThanOrEqual(viewport.width);
    }
  });
}

for (const { lang, quick, manual } of INTRO_BUTTONS_BY_LANG) {
  test(`plan intro buttons fit on one row with zero overflow at 360x640 (${lang})`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 640 });
    await page.addInitScript((code) => window.localStorage.setItem('hcmc_lang', code), lang);
    await page.goto('/plan', { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready);

    const plan = page.locator('#plan');
    const quickBtn = plan.getByRole('button', { name: quick, exact: true });
    const manualBtn = plan.getByRole('button', { name: manual, exact: true });
    await expect(quickBtn).toBeVisible();
    await expect(manualBtn).toBeVisible();

    const check = await page.evaluate(
      ({ quickLabel, manualLabel }) => {
        const buttons = [...document.querySelectorAll('#plan button')];
        const q = buttons.find((el) => el.textContent?.trim() === quickLabel);
        const m = buttons.find((el) => el.textContent?.trim() === manualLabel);
        return {
          scrollY: window.scrollY,
          scrollWidth: document.documentElement.scrollWidth,
          qRect: q?.getBoundingClientRect().toJSON() ?? null,
          mRect: m?.getBoundingClientRect().toJSON() ?? null,
          qOverflow: q ? q.scrollWidth - q.clientWidth : 999,
          mOverflow: m ? m.scrollWidth - m.clientWidth : 999
        };
      },
      { quickLabel: quick, manualLabel: manual }
    );

    expect(check.scrollY).toBe(0);
    expect(check.scrollWidth, `${lang} horizontal overflow at 360px`).toBeLessThanOrEqual(360);
    expect(check.qOverflow, `${lang} quick button text overflow`).toBeLessThanOrEqual(1);
    expect(check.mOverflow, `${lang} manual button text overflow`).toBeLessThanOrEqual(1);
    expect(Math.abs(check.qRect.top - check.mRect.top), `${lang} same row`).toBeLessThanOrEqual(2);
    expect(check.qRect.height, `${lang} quick height`).toBeGreaterThanOrEqual(44);
    expect(check.mRect.height, `${lang} manual height`).toBeGreaterThanOrEqual(44);
    expect(check.qRect.bottom, `${lang} quick inside 640px`).toBeLessThanOrEqual(640);
    expect(check.mRect.bottom, `${lang} manual inside 640px`).toBeLessThanOrEqual(640);
  });
}

test.describe('StepWhenWhere manual date/time typing (en-US browser locale)', () => {
  test.use({ locale: 'en-US', viewport: { width: 1280, height: 800 } });

  test('clicking #trip-travel-date allows direct keyboard typing and incomplete #trip-day-start shows error on blur', async ({
    page
  }) => {
    const targetDate = pickSymmetricFutureDate();
    await page.addInitScript(() => window.localStorage.setItem('hcmc_lang', 'vi'));
    await page.goto('/plan', { waitUntil: 'load' });

    const plan = page.locator('#plan');
    await plan.getByRole('button', { name: 'Tự chọn từng bước', exact: true }).click();

    const dateInput = plan.locator('#trip-travel-date');
    const timeInput = plan.locator('#trip-day-start');
    await expect(dateInput).toBeVisible();
    await expect(timeInput).toBeVisible();

    // 1. Click into #trip-travel-date (to the right of the left Calendar icon) and type digits directly.
    // Regression guard: showPicker() on click previously stole keyboard focus from the input.
    const dateBox = await dateInput.boundingBox();
    expect(dateBox).not.toBeNull();
    await dateInput.click({ position: { x: 52, y: Math.round(dateBox.height / 2) } });
    await page.keyboard.type(targetDate.typed);
    await expect(dateInput).toHaveValue(targetDate.iso);

    // Formatted localized date appears in hint and in desktop TripSummary (not raw YYYY-MM-DD).
    await expect(plan.locator('#trip-travel-date-hint')).toContainText(targetDate.viPart);
    await expect(plan.locator('aside[aria-labelledby="trip-summary-title"]')).toContainText(targetDate.viPart);

    // 2. Type incomplete time (missing AM/PM in en-US 12-hour input) into #trip-day-start, then blur.
    const timeBox = await timeInput.boundingBox();
    expect(timeBox).not.toBeNull();
    await timeInput.click({ position: { x: 24, y: Math.round(timeBox.height / 2) } });
    await page.keyboard.type('0830');

    // Blur by clicking the page heading outside the input.
    await page.locator('#plan-heading').click();

    const hoursError = plan.locator('#trip-day-hours-error');
    await expect(hoursError).toBeVisible();
    await expect(hoursError).toContainText(/AM\/PM|SA\/CH/i);
    await expect(timeInput).toHaveAttribute('aria-invalid', 'true');
    await expect(timeInput).toHaveAttribute('aria-describedby', /trip-day-hours-error/);

    // 3. Completing the time clears the error and updates the input value.
    await timeInput.click({ position: { x: 24, y: Math.round(timeBox.height / 2) } });
    await page.keyboard.type('0830a');
    await expect(timeInput).toHaveValue('08:30');
    await expect(hoursError).toBeHidden();
    await expect(timeInput).not.toHaveAttribute('aria-invalid', 'true');
  });
});

// T-245: an open activity list must stay between the sticky header and the viewport bottom,
// scroll under the pointer, and leave the page where it was.
test('activity lists open fully in view and scroll without moving the page at 1366x640', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 640 });
  await page.addInitScript(() => window.localStorage.setItem('hcmc_lang', 'vi'));
  await page.goto('/plan', { waitUntil: 'load' });
  const plan = page.locator('#plan');
  await plan.getByRole('button', { name: 'Tự chọn từng bước', exact: true }).click();
  await plan.getByRole('button', { name: 'Tiếp', exact: true }).click();
  await expect(plan.getByRole('heading', { level: 3, name: 'Lịch từng buổi', exact: true })).toBeVisible();

  const triggers = plan.getByRole('button', { name: /^Hoạt động 1, / });
  await expect(triggers).toHaveCount(3);
  for (let index = 0; index < 3; index += 1) {
    await triggers.nth(index).scrollIntoViewIfNeeded();
    await triggers.nth(index).click();
    const list = page.getByRole('listbox');
    await expect(list.getByRole('option', { name: /^Ẩm thực/ })).toHaveCount(1);
    await expect
      .poll(() =>
        list.evaluate((el) => {
          const box = el.getBoundingClientRect();
          const header = document.querySelector('header').getBoundingClientRect().bottom;
          return box.top >= header && box.bottom <= window.innerHeight && el.scrollHeight > el.clientHeight;
        })
      )
      .toBe(true);

    await list.evaluate((el) => { el.scrollTop = 0; });
    const pageTop = await page.evaluate(() => window.scrollY);
    await list.hover();
    await page.mouse.wheel(0, 90);
    await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    expect(await page.evaluate(() => window.scrollY)).toBe(pageTop);
    await page.keyboard.press('Escape');
    await expect(list).toHaveCount(0);
  }
});

// T-245: address suggestions can open under a resting mouse; Enter must still pick the first one.
test('Enter picks the first address suggestion when the list opens under a resting mouse', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1200 });
  await page.addInitScript(() => window.localStorage.setItem('hcmc_lang', 'vi'));
  const labels = ['1 Nguyễn Trãi, Quận 1', '2 Lê Lợi, Quận 1', '3 Hai Bà Trưng, Quận 3'];
  await page.route('**/api/v1/geo/search**', (route) =>
    route.fulfill({
      json: {
        results: labels.map((label, index) => ({
          label,
          street: label.slice(2, -8),
          housenumber: String(index + 1),
          district: label.slice(-6),
          city: 'TP. Hồ Chí Minh',
          lat: 10.77 + index / 100,
          lng: 106.69
        }))
      }
    })
  );
  await page.goto('/plan', { waitUntil: 'load' });
  const plan = page.locator('#plan');
  await plan.getByRole('button', { name: 'Tự chọn từng bước', exact: true }).click();
  const input = plan.locator('#trip-start');
  const options = plan.getByRole('listbox', { name: 'Gợi ý địa chỉ' }).getByRole('option');

  await input.fill('Nguyễn');
  await expect(options).toHaveCount(3);
  // The step change scrolls the page smoothly: measure only once the row stops moving.
  let second = null;
  await expect
    .poll(async () => {
      const previous = second?.y;
      second = await options.nth(1).boundingBox();
      return second?.y === previous;
    }, { intervals: [300] })
    .toBe(true);
  await page.keyboard.press('Escape');
  await expect(options).toHaveCount(0);
  await page.mouse.move(second.x + second.width / 2, second.y + second.height / 2);

  await input.fill('Nguyễn Trãi');
  await expect(options).toHaveCount(3);
  await page.waitForTimeout(300); // let the browser send its synthetic pointer events
  expect(await options.nth(1).evaluate((el) => el.matches(':hover'))).toBe(true);
  await input.press('Enter');
  await expect(input).toHaveValue(labels[0]);
});
