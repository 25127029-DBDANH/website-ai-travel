import { expect, test } from './fixtures.js';

// T-249: Bước đầu /plan giữ thứ tự tiêu đề -> khung mô tả 1 câu -> thanh nút cuối form dính đáy ở mọi độ rộng.
const VIEWPORTS = [
  { width: 360, height: 640 },
  { width: 390, height: 844 },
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

function rectsOverlap(a, b, tolerance = 1) {
  return (
    a.left < b.right - tolerance &&
    a.right > b.left + tolerance &&
    a.top < b.bottom - tolerance &&
    a.bottom > b.top + tolerance
  );
}

async function measureIntroLayout(page, quickLabel, manualLabel) {
  return page.evaluate(
    ({ qLabel, mLabel }) => {
      const form = document.querySelector('#plan form');
      const footer = form?.querySelector('[data-wizard-footer="true"]');
      const buttons = [...(form?.querySelectorAll('button') ?? [])];
      const quick = buttons.find((el) => el.textContent?.trim() === qLabel);
      const manual = buttons.find((el) => el.textContent?.trim() === mLabel);
      const input = document.getElementById('trip-quickfill');
      const samples = buttons.filter((el) => el.textContent?.trim().startsWith('“'));

      // Enabled, visible interactive elements inside the form card in DOM/Tab order.
      const focusable = [
        ...(form?.querySelectorAll(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        ) ?? [])
      ].filter((el) => {
        const style = getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        return style.visibility !== 'hidden' && style.display !== 'none' && rect.width > 0 && rect.height > 0;
      });

      const lastTwoLabels = focusable.slice(-2).map((el) => el.textContent?.trim() || '');

      return {
        scrollY: window.scrollY,
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        footerRect: footer?.getBoundingClientRect().toJSON() ?? null,
        footerPosition: footer ? getComputedStyle(footer).position : null,
        quickRect: quick?.getBoundingClientRect().toJSON() ?? null,
        manualRect: manual?.getBoundingClientRect().toJSON() ?? null,
        quickOverflow: quick ? quick.scrollWidth - quick.clientWidth : 999,
        manualOverflow: manual ? manual.scrollWidth - manual.clientWidth : 999,
        inputRect: input?.getBoundingClientRect().toJSON() ?? null,
        sampleRects: samples.map((el) => el.getBoundingClientRect().toJSON()),
        lastTwoLabels
      };
    },
    { qLabel: quickLabel, mLabel: manualLabel }
  );
}

for (const viewport of VIEWPORTS) {
  test(`plan intro footer buttons stay visible at bottom of form and non-overlapping at ${viewport.width}x${viewport.height}`, async ({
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

    const initial = await measureIntroLayout(page, 'Tạo nhanh', 'Tự chọn từng bước');

    expect(initial.scrollY, 'page starts at scrollY=0').toBe(0);
    expect(initial.scrollWidth, 'no horizontal overflow').toBeLessThanOrEqual(viewport.width);
    expect(initial.footerPosition, 'intro footer stays sticky at every viewport').toBe('sticky');
    expect(initial.sampleRects.length, 'all 3 sample prompts remain rendered').toBe(3);

    // (a) Both buttons stay fully inside the viewport at scrollY=0 with >= 44px height.
    for (const [label, rect] of [
      ['Tạo nhanh', initial.quickRect],
      ['Tự chọn từng bước', initial.manualRect]
    ]) {
      expect(rect, `${label} rect`).not.toBeNull();
      expect(rect.top, `${label} top`).toBeGreaterThanOrEqual(0);
      expect(rect.left, `${label} left`).toBeGreaterThanOrEqual(0);
      expect(rect.right, `${label} right`).toBeLessThanOrEqual(viewport.width);
      expect(rect.bottom, `${label} bottom inside viewport`).toBeLessThanOrEqual(viewport.height);
      expect(rect.height, `${label} touch target height`).toBeGreaterThanOrEqual(44);
    }

    // (b) Both buttons sit below the last sample OR the footer bar is stuck to the viewport bottom,
    // and they are the last two interactive elements in the form card in Tab order.
    const lastSampleBottom = Math.max(...initial.sampleRects.map((r) => r.bottom));
    const isStuckToViewportBottom = Math.abs(initial.footerRect.bottom - viewport.height) <= 2;
    const isBelowLastSample =
      initial.quickRect.top >= lastSampleBottom - 1 && initial.manualRect.top >= lastSampleBottom - 1;
    expect(
      isBelowLastSample || isStuckToViewportBottom,
      `buttons must sit below last sample (${lastSampleBottom}) or stick to viewport bottom (${viewport.height}); footerBottom=${initial.footerRect.bottom}, quickTop=${initial.quickRect.top}`
    ).toBe(true);

    expect(initial.lastTwoLabels, 'start buttons are the last interactive items in form Tab order').toEqual([
      'Tạo nhanh',
      'Tự chọn từng bước'
    ]);

    // At 1920x950 the entire form fits on screen so the footer rests right at the end of the form, not over samples.
    if (viewport.width === 1920 && viewport.height === 950) {
      expect(initial.footerRect.top, 'at 1920x950 footer sits below last sample at scrollY=0').toBeGreaterThanOrEqual(
        lastSampleBottom - 1
      );
      expect(initial.footerRect.bottom, 'at 1920x950 full form fits inside viewport').toBeLessThanOrEqual(
        viewport.height
      );
    }

    // Mobile vs Desktop layout checks.
    if (viewport.width < 640) {
      expect(Math.abs(initial.quickRect.top - initial.manualRect.top), 'same row on mobile').toBeLessThanOrEqual(2);
      expect(Math.abs(initial.quickRect.width - initial.manualRect.width), 'equal width on mobile').toBeLessThanOrEqual(
        2
      );
      expect(
        Math.abs(initial.quickRect.height - initial.manualRect.height),
        'equal height on mobile'
      ).toBeLessThanOrEqual(2);
    } else {
      expect(initial.quickRect.right, 'desktop: Tạo nhanh on left, Tự chọn từng bước on right').toBeLessThan(
        initial.manualRect.left
      );
    }

    // (c) Scroll to the bottom of the page: footer sits cleanly below every sample prompt without overlapping.
    await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }));
    const scrolled = await measureIntroLayout(page, 'Tạo nhanh', 'Tự chọn từng bước');
    const scrolledLastSampleBottom = Math.max(...scrolled.sampleRects.map((r) => r.bottom));

    expect(scrolled.footerRect.top, 'footer bar sits below last sample when scrolled to bottom').toBeGreaterThanOrEqual(
      scrolledLastSampleBottom - 1
    );
    for (const [idx, sampleRect] of scrolled.sampleRects.entries()) {
      expect(rectsOverlap(scrolled.footerRect, sampleRect), `footer overlaps sample #${idx + 1}`).toBe(false);
      expect(rectsOverlap(scrolled.quickRect, sampleRect), `Tạo nhanh overlaps sample #${idx + 1}`).toBe(false);
      expect(rectsOverlap(scrolled.manualRect, sampleRect), `Tự chọn từng bước overlaps sample #${idx + 1}`).toBe(
        false
      );
    }
  });
}

for (const { lang, quick, manual } of INTRO_BUTTONS_BY_LANG) {
  test(`plan intro footer has zero overflow at 360x640 (${lang})`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 640 });
    await page.addInitScript((code) => window.localStorage.setItem('hcmc_lang', code), lang);
    await page.goto('/plan', { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready);

    const plan = page.locator('#plan');
    await expect(plan.getByRole('button', { name: quick, exact: true })).toBeVisible();
    await expect(plan.getByRole('button', { name: manual, exact: true })).toBeVisible();

    const check = await measureIntroLayout(page, quick, manual);

    expect(check.scrollY).toBe(0);
    expect(check.scrollWidth, `${lang} horizontal overflow at 360px`).toBeLessThanOrEqual(360);
    expect(check.quickOverflow, `${lang} quick button text overflow`).toBeLessThanOrEqual(1);
    expect(check.manualOverflow, `${lang} manual button text overflow`).toBeLessThanOrEqual(1);
    expect(Math.abs(check.quickRect.top - check.manualRect.top), `${lang} same row`).toBeLessThanOrEqual(2);
    expect(Math.abs(check.quickRect.width - check.manualRect.width), `${lang} equal width`).toBeLessThanOrEqual(2);
    expect(Math.abs(check.quickRect.height - check.manualRect.height), `${lang} equal height`).toBeLessThanOrEqual(2);
    expect(check.quickRect.height, `${lang} quick height`).toBeGreaterThanOrEqual(44);
    expect(check.manualRect.height, `${lang} manual height`).toBeGreaterThanOrEqual(44);
    expect(check.quickRect.bottom, `${lang} quick inside 640px`).toBeLessThanOrEqual(640);
    expect(check.manualRect.bottom, `${lang} manual inside 640px`).toBeLessThanOrEqual(640);

    await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }));
    const scrolled = await measureIntroLayout(page, quick, manual);
    for (const [idx, sampleRect] of scrolled.sampleRects.entries()) {
      expect(rectsOverlap(scrolled.footerRect, sampleRect), `${lang} footer overlaps sample #${idx + 1}`).toBe(false);
    }
  });
}

test('Tab order ends on Tạo nhanh then Tự chọn từng bước and both advance to step 2', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 760 });
  await page.addInitScript(() => window.localStorage.setItem('hcmc_lang', 'vi'));
  await page.goto('/plan', { waitUntil: 'load' });
  await page.evaluate(() => document.fonts.ready);

  const plan = page.locator('#plan');
  const quickFill = plan.locator('#trip-quickfill');
  await quickFill.focus();

  // Tab from #trip-quickfill -> Tự điền từ mô tả -> 3 sample buttons -> Tạo nhanh -> Tự chọn từng bước
  const visited = [];
  for (let i = 0; i < 6; i += 1) {
    await page.keyboard.press('Tab');
    const text = await page.evaluate(() => document.activeElement?.textContent?.trim() || '');
    visited.push(text);
  }
  expect(visited.slice(-2)).toEqual(['Tạo nhanh', 'Tự chọn từng bước']);

  // Pressing Enter on the focused primary button ("Tự chọn từng bước") opens step 2.
  await page.keyboard.press('Enter');
  await expect(plan.getByRole('heading', { level: 3, name: 'Thời gian & điểm xuất phát', exact: true })).toBeVisible();
});
