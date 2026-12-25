import { expect, test } from './fixtures.js';

// T-243 / T-248: Trang /plan phải thấy ngay hai nút bắt đầu (scrollY = 0) ở mọi cỡ màn hình,
// không tràn ngang ở 360px với cả 5 ngôn ngữ, và ô ngày/giờ dạng ô chữ bấm vào đâu cũng gõ được.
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

function pickUpcomingDec25(now = new Date()) {
  const todayIso = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(now);
  const year = Number(todayIso.slice(0, 4));
  const targetYear = `${year}-12-25` >= todayIso ? year : year + 1;
  return {
    year: targetYear,
    iso: `${targetYear}-12-25`,
    formatted: `25/12/${targetYear}`,
    compact: `2512${targetYear}`
  };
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
      // GĐ 21/12: the start buttons close the form, below the one-sentence box.
      expect(rect.top, `${label} sits below #trip-quickfill`).toBeGreaterThanOrEqual(metrics.inputRect.bottom);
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

  test('typing dates/times works naturally, validates on blur while keeping typed text, and accepts 9pm in en-US', async ({
    page
  }) => {
    const targetDate = pickUpcomingDec25();
    await page.addInitScript(() => window.localStorage.setItem('hcmc_lang', 'vi'));
    await page.goto('/plan', { waitUntil: 'load' });

    const plan = page.locator('#plan');
    await plan.getByRole('button', { name: 'Tự chọn từng bước', exact: true }).click();

    const dateInput = plan.locator('#trip-travel-date');
    const startInput = plan.locator('#trip-day-start');
    const endInput = plan.locator('#trip-day-end');
    const calendarBtn = plan.getByRole('button', { name: 'Chọn ngày từ lịch', exact: true });
    await expect(dateInput).toBeVisible();
    await expect(startInput).toBeVisible();
    await expect(endInput).toBeVisible();
    await expect(calendarBtn).toBeVisible();

    const calBox = await calendarBtn.boundingBox();
    expect(calBox).not.toBeNull();
    expect(calBox.height).toBeGreaterThanOrEqual(44);

    // 1. Type compact date digits directly into #trip-travel-date and blur -> canonical DD/MM/YYYY.
    await dateInput.click();
    await page.keyboard.type(targetDate.compact);
    await page.locator('#plan-heading').click();
    await expect(dateInput).toHaveValue(targetDate.formatted);
    await expect(plan.locator('#trip-travel-date-hint')).toContainText(targetDate.formatted);
    await expect(plan.locator('aside[aria-labelledby="trip-summary-title"]')).toContainText(targetDate.formatted);

    // 2. Invalid date (31/02) keeps typed text and shows guidance error on blur.
    await dateInput.fill('31/02/2026');
    await page.locator('#plan-heading').click();
    const dateError = plan.locator('#trip-travel-date-error');
    await expect(dateError).toBeVisible();
    await expect(dateError).toContainText('25/12/2026');
    await expect(dateInput).toHaveValue('31/02/2026');
    await expect(dateInput).toHaveAttribute('aria-invalid', 'true');
    await expect(dateInput).toHaveAttribute('aria-describedby', /trip-travel-date-error/);

    // Clearing the date removes the error cleanly.
    await dateInput.fill('');
    await page.locator('#plan-heading').click();
    await expect(dateError).toBeHidden();
    await expect(dateInput).not.toHaveAttribute('aria-invalid', 'true');

    // 3. Invalid time (25:00) shows error on blur and preserves typed text.
    await startInput.click();
    await page.keyboard.type('25:00');
    await page.locator('#plan-heading').click();
    const hoursError = plan.locator('#trip-day-hours-error');
    await expect(hoursError).toBeVisible();
    await expect(startInput).toHaveValue('25:00');
    await expect(startInput).toHaveAttribute('aria-invalid', 'true');
    await expect(startInput).toHaveAttribute('aria-describedby', /trip-day-hours-error/);

    // 4. Fixing start time with natural Vietnamese notation clears error and formats to 08:30 on blur.
    await startInput.fill('8h30');
    await page.locator('#plan-heading').click();
    await expect(startInput).toHaveValue('08:30');
    await expect(hoursError).toBeHidden();
    await expect(startInput).not.toHaveAttribute('aria-invalid', 'true');

    // 5. en-US locale typing '9pm' into #trip-day-end formats to 24h '21:00' on blur.
    await endInput.click();
    await page.keyboard.type('9pm');
    await page.locator('#plan-heading').click();
    await expect(endInput).toHaveValue('21:00');
    await expect(hoursError).toBeHidden();
  });

  test('digits flow through day, month, year and hour, minute like a segmented field', async ({ page }) => {
    const targetDate = pickUpcomingDec25();
    const year = targetDate.formatted.slice(6);
    await page.addInitScript(() => window.localStorage.setItem('hcmc_lang', 'vi'));
    await page.goto('/plan', { waitUntil: 'load' });
    const plan = page.locator('#plan');
    await plan.getByRole('button', { name: 'Tự chọn từng bước', exact: true }).click();
    const dateInput = plan.locator('#trip-travel-date');
    const startInput = plan.locator('#trip-day-start');
    const heading = page.locator('#plan-heading');
    const clickAt = async (input, ratio) => {
      const box = await input.boundingBox();
      await input.click({ position: { x: box.width * ratio, y: box.height / 2 } });
    };
    const caret = (input) => input.evaluate((el) => [el.selectionStart, el.selectionEnd]);

    await dateInput.click();
    await page.keyboard.type('25');
    await expect(dateInput).toHaveValue('25/');
    await page.keyboard.type('12');
    await expect(dateInput).toHaveValue('25/12/');
    // Day and month are enough: the coming date is understood and spelled out at once.
    await expect(plan.locator('#trip-travel-date-hint')).toContainText(targetDate.formatted);
    // One Backspace steps back over the slash into the month; retyping continues to the year.
    await page.keyboard.press('Backspace');
    await expect(dateInput).toHaveValue('25/1');
    await page.keyboard.type(`2${year}`);
    await expect(dateInput).toHaveValue(targetDate.formatted);

    // Coming back to a full date selects it, wherever the click lands, so typing starts at the day.
    await heading.click();
    await clickAt(dateInput, 0.2);
    await page.keyboard.type('5');
    await expect(dateInput).toHaveValue('05/');
    await page.keyboard.type('12');
    await expect(dateInput).toHaveValue('05/12/');
    await page.keyboard.type(year);

    // Correcting only the month: digits overwrite in place and the caret stays there.
    await dateInput.evaluate((el) => el.setSelectionRange(3, 3));
    await page.keyboard.type('11');
    await expect(dateInput).toHaveValue(`05/11/${year}`);
    expect(await caret(dateInput)).toEqual([6, 6]);

    // An unfinished date continues at its end after leaving the field.
    await dateInput.fill('');
    await dateInput.click();
    await page.keyboard.type('25');
    await heading.click();
    await clickAt(dateInput, 0.05);
    await page.keyboard.type('12');
    await heading.click();
    await expect(dateInput).toHaveValue(targetDate.formatted);

    await startInput.click();
    await page.keyboard.type('8');
    await expect(startInput).toHaveValue('08:');
    await page.keyboard.type('30');
    await expect(startInput).toHaveValue('08:30');
    await heading.click();
    await clickAt(startInput, 0.1);
    await page.keyboard.type('1015');
    await expect(startInput).toHaveValue('10:15');
  });

  test('clicking at 10%, 30%, 60%, and 90% width of each date/time text box allows keyboard typing', async ({
    page
  }) => {
    const targetDate = pickUpcomingDec25();
    await page.addInitScript(() => window.localStorage.setItem('hcmc_lang', 'vi'));
    await page.goto('/plan', { waitUntil: 'load' });

    const plan = page.locator('#plan');
    await plan.getByRole('button', { name: 'Tự chọn từng bước', exact: true }).click();

    const heading = page.locator('#plan-heading');
    const fields = [
      { id: '#trip-travel-date', typed: targetDate.formatted, expected: targetDate.formatted },
      { id: '#trip-day-start', typed: '8h30', expected: '08:30' },
      { id: '#trip-day-end', typed: '21:00', expected: '21:00' }
    ];

    for (const ratio of [0.1, 0.3, 0.6, 0.9]) {
      for (const field of fields) {
        const input = plan.locator(field.id);
        await input.fill('');
        await heading.click();
        await expect(input).toHaveValue('');

        const box = await input.boundingBox();
        expect(box, `${field.id} bounding box at ${ratio * 100}%`).not.toBeNull();
        await input.click({
          position: { x: Math.round(box.width * ratio), y: Math.round(box.height / 2) }
        });
        await page.keyboard.type(field.typed);
        await heading.click();
        await expect(input, `${field.id} clicked at ${ratio * 100}%`).toHaveValue(field.expected);
      }
    }
  });
});

for (const { lang, manual } of INTRO_BUTTONS_BY_LANG) {
  test(`StepWhenWhere date/time inputs have zero horizontal overflow at 360px (${lang})`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 640 });
    await page.addInitScript((code) => window.localStorage.setItem('hcmc_lang', code), lang);
    await page.goto('/plan', { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready);

    const plan = page.locator('#plan');
    await plan.getByRole('button', { name: manual, exact: true }).click();
    await expect(plan.locator('#trip-travel-date')).toBeVisible();
    await expect(plan.locator('#trip-day-start')).toBeVisible();
    await expect(plan.locator('#trip-day-end')).toBeVisible();

    const overflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth
    }));
    expect(overflow.scrollWidth, `${lang} StepWhenWhere horizontal overflow at 360px`).toBeLessThanOrEqual(360);
  });
}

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
