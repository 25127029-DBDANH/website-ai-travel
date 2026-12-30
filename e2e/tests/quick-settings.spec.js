import { expect, test } from './fixtures.js';

const MOCK_BILLING_FREE = {
  plan: 'free',
  plan_name_vi: 'Đại Trà',
  plan_name_en: 'Standard',
  subscription: null,
  limits: { ai_trips_per_month: 30, max_days: 14, swaps_per_trip: null, saved_trips: null },
  usage: { ai_trips_per_month: 3, saved_trips: 1, period: '2026-12' },
  checkout_enabled: true
};

const QUICK_TITLES = {
  en: 'Settings',
  vi: 'Cài đặt',
  zh: '设置',
  ko: '설정',
  ja: '設定'
};

const MENU_OPEN_LABELS = {
  en: 'Open navigation menu',
  vi: 'Mở menu điều hướng'
};

async function openQuickSettings(page, width, lang = 'en') {
  const header = page.getByRole('banner').first();
  const title = QUICK_TITLES[lang] || 'Settings';
  if (width <= 640) {
    const menuTrigger = header.getByRole('button', {
      name: MENU_OPEN_LABELS[lang] || MENU_OPEN_LABELS.en
    });
    await menuTrigger.click();
    const drawer = page.getByRole('dialog', { name: 'Menu' });
    await expect(drawer).toBeVisible();
    await drawer.getByRole('button', { name: title, exact: true }).click();
    await expect(drawer).toBeHidden();
    return { returnTrigger: menuTrigger, panel: page.getByRole('dialog', { name: title }) };
  }
  const gear = header.getByRole('button', { name: title, exact: true });
  await gear.click();
  return { returnTrigger: gear, panel: page.getByRole('dialog', { name: title }) };
}

async function openSettingsGroup(panel, width, groupName) {
  if (width <= 640) {
    const trigger = panel.getByRole('button', { name: groupName, exact: true });
    await expect(trigger).toBeVisible();
    if ((await trigger.getAttribute('aria-expanded')) !== 'true') {
      await trigger.click();
    }
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    const panelId = await trigger.getAttribute('aria-controls');
    return panel.locator(`[id="${panelId}"]`);
  }
  const tab = panel.getByRole('tab', { name: groupName, exact: true });
  await tab.click();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  return panel.getByRole('tabpanel');
}

async function selectLanguageInContainer(container, optionLabel) {
  const selectRoot = container.locator('[data-language-select]').first();
  const trigger = selectRoot.locator('button[aria-haspopup="listbox"]');
  await expect(trigger).toBeVisible();
  await trigger.click();
  const listbox = selectRoot.getByRole('listbox');
  await expect(listbox).toBeVisible();
  await listbox.getByRole('option', { name: optionLabel, exact: true }).click();
  await expect(listbox).toBeHidden();
  return trigger;
}

for (const width of [1440, 390, 360]) {
  test('settings persist, reset per group, switch language via dropdown, and keep zero overflow at ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto('/');
    const { returnTrigger, panel } = await openQuickSettings(page, width, 'en');
    await expect(panel).toBeVisible();

    // Removed items must stay absent: no subtitle, no Font size, no Reduced motion, no Trip defaults.
    await expect(panel.getByText(/Changes apply right away|Thay đổi áp dụng ngay/i)).toHaveCount(0);
    await expect(panel.getByText(/^Font size$|^Cỡ chữ$/i)).toHaveCount(0);
    await expect(panel.getByText(/^Reduced motion$|^Giảm chuyển động$/i)).toHaveCount(0);

    // Group 1 uses dropdown LanguageSelect instead of old 2-column segmented control; 6 groups total.
    const langTrigger = panel.locator('[data-language-select="field"] button[aria-haspopup="listbox"]');
    await expect(langTrigger).toBeVisible();
    await expect(langTrigger).toContainText('English');
    await expect(langTrigger.locator('svg[aria-hidden="true"]')).toHaveCount(1);
    if (width <= 640) {
      await expect(panel.locator('.quick-accordion-trigger')).toHaveCount(6);
      await expect(panel.getByRole('button', { name: 'Trip defaults', exact: true })).toHaveCount(0);
    } else {
      await expect(panel.getByRole('tab')).toHaveCount(6);
      await expect(panel.getByRole('tab', { name: 'Trip defaults', exact: true })).toHaveCount(0);
    }

    // Open Group 2 (Homepage) and adjust opacity & blur sliders.
    const homepageGroup = await openSettingsGroup(panel, width, 'Homepage');
    const opacity = homepageGroup.getByRole('slider', { name: 'Backdrop opacity' });
    const blur = homepageGroup.getByRole('slider', { name: 'Backdrop blur' });
    await opacity.press('ArrowLeft');
    await blur.press('ArrowRight');
    const root = page.locator('html');
    await expect(root).toHaveCSS('--landing-bg-opacity', '0.95');
    await expect(root).toHaveCSS('--landing-bg-blur', '1px');

    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
    await expect(returnTrigger).toBeFocused();

    // Values persist after reload.
    await page.reload();
    await expect(root).toHaveCSS('--landing-bg-opacity', '0.95');
    await expect(root).toHaveCSS('--landing-bg-blur', '1px');

    const reopened = await openQuickSettings(page, width, 'en');
    await expect(reopened.panel).toBeVisible();
    const homepageReopened = await openSettingsGroup(reopened.panel, width, 'Homepage');
    await expect(homepageReopened.getByRole('slider', { name: 'Backdrop blur' })).toHaveAttribute(
      'aria-valuetext',
      '1px'
    );

    // Per-group Restore defaults resets Homepage sliders immediately.
    await homepageReopened.getByRole('button', { name: 'Restore defaults' }).click();
    await expect(root).toHaveCSS('--landing-bg-opacity', '1');
    await expect(root).toHaveCSS('--landing-bg-blur', '0px');

    // Switch language via Group 1 dropdown and verify zero horizontal overflow.
    const generalGroup = await openSettingsGroup(reopened.panel, width, 'Language & display');
    await selectLanguageInContainer(generalGroup, 'Tiếng Việt');
    const viDialog = page.getByRole('dialog', { name: 'Cài đặt' });
    await expect(viDialog).toBeVisible();
    expect(await root.evaluate((el) => el.scrollWidth <= window.innerWidth)).toBe(true);

    await page.keyboard.press('Escape');
    await expect(viDialog).toBeHidden();
    expect(await root.evaluate((el) => el.scrollWidth <= window.innerWidth)).toBe(true);
  });
}

test('language dropdown supports 5 flagged languages, switches to Japanese across reload, and restores focus on Escape', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');

  const { panel } = await openQuickSettings(page, 1440, 'en');
  await expect(panel).toBeVisible();

  const fieldSelect = panel.locator('[data-language-select="field"]');
  const trigger = fieldSelect.locator('button[aria-haspopup="listbox"]');
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');

  // Open dropdown and verify all 5 native language names + inline SVG flags.
  await trigger.click();
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  const listbox = fieldSelect.getByRole('listbox');
  await expect(listbox).toBeVisible();
  const options = listbox.getByRole('option');
  await expect(options).toHaveCount(5);
  await expect(options).toHaveText(['Tiếng Việt', 'English', '简体中文', '한국어', '日本語']);
  await expect(listbox.locator('svg[viewBox="0 0 24 16"][aria-hidden="true"]')).toHaveCount(5);

  // Escape closes ONLY the language dropdown, keeps Settings dialog open, and returns focus to the trigger.
  await page.keyboard.press('Escape');
  await expect(listbox).toBeHidden();
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await expect(panel).toBeVisible();
  await expect(trigger).toBeFocused();

  // Reopen via keyboard and select 日本語.
  await trigger.press('ArrowDown');
  await expect(listbox).toBeVisible();
  await listbox.getByRole('option', { name: '日本語', exact: true }).click();

  const jaPanel = page.getByRole('dialog', { name: '設定' });
  await expect(jaPanel).toBeVisible();
  const jaTrigger = jaPanel.locator('[data-language-select="field"] button[aria-haspopup="listbox"]');
  await expect(jaPanel.getByRole('listbox')).toHaveCount(0);
  await expect(jaTrigger).toBeFocused();
  await expect(jaTrigger).toContainText('日本語');

  await expect(page.locator('html')).toHaveAttribute('lang', 'ja');
  expect(await page.evaluate(() => localStorage.getItem('hcmc_lang'))).toBe('ja');

  // Close Settings and check header + main CTA updated to Japanese (no Vietnamese/English fallback).
  await page.keyboard.press('Escape');
  await expect(page.locator('dialog.quick-dialog[open]')).toHaveCount(0);

  const header = page.getByRole('banner').first();
  const headerLangTrigger = header.locator('[data-language-select="header"] button[aria-haspopup="listbox"]');
  await expect(headerLangTrigger).toContainText('日本語');
  const navText = await header.getByRole('navigation').innerText();
  expect(navText).not.toMatch(/My Trips|Pricing|Chuyến đi của tôi|Bảng giá/);
  const heroCtaText = await page.locator('main a[href="/plan"], main button').first().innerText();
  expect(heroCtaText.trim().length).toBeGreaterThan(0);

  // Reload persists 日本語 across page load.
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('lang', 'ja');
  await expect(header.locator('[data-language-select="header"] button[aria-haspopup="listbox"]')).toContainText('日本語');
  const reloadedNavText = await header.getByRole('navigation').innerText();
  expect(reloadedNavText).toBe(navText);

  // Header dropdown Escape restores focus to header trigger button.
  await headerLangTrigger.click();
  const headerListbox = header.locator('[data-language-select="header"]').getByRole('listbox');
  await expect(headerListbox).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(headerListbox).toBeHidden();
  await expect(headerLangTrigger).toBeFocused();

  // Switch to 简体中文 from header and verify zh-Hans lang attribute.
  await selectLanguageInContainer(header, '简体中文');
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-Hans');
  await expect(header.getByRole('link', { name: '我的行程' })).toBeVisible();

  // Mobile 390px: switch to 한국어 via drawer dropdown without horizontal overflow.
  await page.setViewportSize({ width: 390, height: 844 });
  await header.getByRole('button', { name: '打开导航菜单' }).click();
  const drawer = page.getByRole('dialog', { name: '菜单' });
  await expect(drawer).toBeVisible();
  await selectLanguageInContainer(drawer, '한국어');
  await expect(page.locator('html')).toHaveAttribute('lang', 'ko');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('settings omit removed controls and legacy preferences do not crash or override TripForm defaults', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem(
      'hcmc_quick_settings',
      JSON.stringify({
        fontSize: 'lg',
        reducedMotion: 'on',
        defaultVehicle: 'suv',
        defaultPace: 'relaxed',
        defaultBudgetPerPerson: 2_000_000,
        defaultStartTime: '09:00',
        defaultStayArea: 'd3',
        timeFormat: '24h'
      })
    );
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');

  await expect(page.locator('html')).not.toHaveAttribute('data-font-size', /.+/);
  await expect(page.locator('html')).not.toHaveAttribute('data-reduced-motion', /.+/);

  const { panel } = await openQuickSettings(page, 1440, 'en');
  await expect(panel).toBeVisible();
  await expect(panel.getByRole('tab')).toHaveCount(6);
  await expect(panel.getByRole('tab', { name: 'Trip defaults', exact: true })).toHaveCount(0);
  await expect(panel.getByText(/^Font size$|^Reduced motion$/i)).toHaveCount(0);

  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();

  // Open TripForm wizard step by step on /plan -> verify original baseline defaults are preserved.
  await page.goto('/plan');
  await page.getByRole('button', { name: 'Choose step by step' }).click();

  await expect(page.locator('#trip-start')).toHaveValue('Quận 1, TP. Hồ Chí Minh');
  await expect(page.locator('#trip-day-start')).toHaveValue('');
  await expect(page.locator('#trip-day-end')).toHaveValue('');

  // Time & starting point -> Day plan -> Your travel party -> Budget -> More options.
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Day plan', exact: true })).toBeVisible();
  // T-207: baseline day plan = suggestion (morning sightseeing, afternoon cafe, evening nightlife).
  await expect(page.locator('#trip-day-plan').getByText('About 5 stops a day, meals included.')).toBeVisible();
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(page.locator('#trip-budget-summary')).toContainText('₫3,000,000');

  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Options', exact: true })).toBeVisible();
  // T-207: pace is derived from the day plan, so the Daily pace section is gone.
  await expect(page.getByRole('button', { name: /Daily pace/ })).toHaveCount(0);
});

test('Map group omits vehicle selector, Map reset, 12h time format, and device deletion work across groups', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const gear = page.getByRole('banner').first().getByRole('button', { name: 'Settings', exact: true });
  const panel = page.getByRole('dialog', { name: 'Settings' });

  // Homepage route picker starts on scooter by default without a Settings vehicle selector.
  await expect(page.locator('input[name="day-vehicle-model"][value="scooter"]')).toBeChecked();

  await gear.click();
  await expect(panel).toBeVisible();

  // Switch time format to 12-hour and confirm DayRouteStory updates immediately.
  const generalGroup = await openSettingsGroup(panel, 1440, 'Language & display');
  await generalGroup.getByRole('button', { name: '12-hour', exact: true }).click();

  // Map group has tile provider only (no Map route vehicle selector).
  const mapGroup = await openSettingsGroup(panel, 1440, 'Map');
  await expect(mapGroup.getByLabel(/Map route vehicle|Loại xe/i)).toHaveCount(0);
  await mapGroup.getByRole('button', { name: /Esri/ }).click();
  await expect(mapGroup.getByRole('button', { name: /Esri/ })).toHaveAttribute('aria-pressed', 'true');

  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();

  await expect(page.locator('#mot-ngay time').first()).toContainText(/AM|PM/);

  // Map group Restore defaults resets provider to Auto.
  await gear.click();
  await expect(panel).toBeVisible();
  const mapBeforeReset = await openSettingsGroup(panel, 1440, 'Map');
  await mapBeforeReset.getByRole('button', { name: 'Restore defaults' }).click();
  await expect(mapBeforeReset.getByRole('button', { name: /Auto/ })).toHaveAttribute('aria-pressed', 'true');

  // Switch provider back to Esri to verify Privacy cancel vs confirm clear.
  await mapBeforeReset.getByRole('button', { name: /Esri/ }).click();
  await expect(mapBeforeReset.getByRole('button', { name: /Esri/ })).toHaveAttribute('aria-pressed', 'true');

  const privacyGroup = await openSettingsGroup(panel, 1440, 'Privacy');
  await privacyGroup.getByRole('button', { name: 'Clear data on this device' }).click();
  await privacyGroup.getByRole('button', { name: 'Cancel' }).click();
  const mapAfterCancel = await openSettingsGroup(panel, 1440, 'Map');
  await expect(mapAfterCancel.getByRole('button', { name: /Esri/ })).toHaveAttribute('aria-pressed', 'true');

  const privacyAgain = await openSettingsGroup(panel, 1440, 'Privacy');
  await privacyAgain.getByRole('button', { name: 'Clear data on this device' }).click();
  await privacyAgain.getByRole('button', { name: 'Confirm deletion' }).click();
  await expect(privacyAgain.locator('p[role="status"]')).toHaveText('Device data cleared.');

  const mapAfterClear = await openSettingsGroup(panel, 1440, 'Map');
  await expect(mapAfterClear.getByRole('button', { name: /Auto/ })).toHaveAttribute('aria-pressed', 'true');

  // Plan & account group: Account & security link navigates to /settings and closes dialog.
  const billingGroup = await openSettingsGroup(panel, 1440, 'Plan & account');
  await billingGroup.getByRole('link', { name: 'Account & security' }).click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(panel).toBeHidden();
  await expect(gear).toBeVisible();
});

test('signed-in billing summary, header controls, and clearing device data preserve auth session', async ({ page }) => {
  // T-227: signed-in state comes from GET /auth/me (cookie session), never from a stored token.
  // The hint only says "this browser signed in before", so the app asks /auth/me at start-up.
  await page.addInitScript(() => localStorage.setItem('hcmc_session_hint', '1'));
  await page.route('**/api/v1/auth/me', (route) =>
    route.fulfill({
      json: { user: { id: 42, username: 'traveller', display_name: 'Nguyễn Minh Anh', email: 'minhanh@saigonguide.vn' } }
    })
  );
  // Phiên giả: mọi API cần đăng nhập mà header/chuông/billing gọi phải được giả, nếu không 401 sẽ mở bảng "phiên hết hạn".
  await page.route('**/api/v1/notifications?*', (route) =>
    route.fulfill({
      json: { items: [], unread_count: 0, has_more: false }
    })
  );
  await page.route('**/api/v1/billing/me', (route) =>
    route.fulfill({
      json: MOCK_BILLING_FREE
    })
  );

  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto('/');
  const header = page.getByRole('banner').first();

  // Header must never expose an old EN/VI language toggle button.
  await expect(header.getByRole('button', { name: /^(EN|VI)/ })).toHaveCount(0);

  for (const width of [360, 390, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    for (const lang of ['en', 'vi']) {
      const metrics = await header.evaluate((el, vw) => {
        const boxes = Array.from(el.querySelectorAll('a,button'))
          .filter((node) => !node.closest('dialog'))
          .map((node) => node.getBoundingClientRect())
          .filter((r) => r.width > 1 && r.height > 1);
        return {
          count: boxes.length,
          allFit: boxes.every((b) => b.left >= 0 && b.right <= vw),
          allTouch: boxes.every((b) => b.width >= 44 && b.height >= 44),
          noOverflow: document.documentElement.scrollWidth <= vw
        };
      }, width);
      expect(metrics.count).toBeGreaterThanOrEqual(4);
      expect(metrics.allFit, `Header overflow at ${width}px (${lang})`).toBe(true);
      expect(metrics.allTouch, `Header target < 44px at ${width}px (${lang})`).toBe(true);
      expect(metrics.noOverflow, `Page horizontal overflow at ${width}px (${lang})`).toBe(true);

      const { panel } = await openQuickSettings(page, width, lang);
      await expect(panel).toBeVisible();

      const nextLangLabel = lang === 'en' ? 'Tiếng Việt' : 'English';
      await selectLanguageInContainer(panel, nextLangLabel);
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog', { name: lang === 'en' ? 'Cài đặt' : 'Settings' })).toBeHidden();
    }
  }

  // Back in English at 1440px: verify Plan & account group shows user + Standard badge + 3/30 quota.
  const { panel } = await openQuickSettings(page, 1440, 'en');
  await expect(panel).toBeVisible();
  const billingGroup = await openSettingsGroup(panel, 1440, 'Plan & account');
  await expect(billingGroup).toContainText('Nguyễn Minh Anh');
  await expect(billingGroup).toContainText('Standard');
  await expect(billingGroup).toContainText('3/30');
  await expect(billingGroup.getByRole('link', { name: 'View plans' })).toBeVisible();
  await expect(billingGroup.getByRole('button', { name: 'Sign out' })).toBeVisible();

  // Clear device data and confirm the sign-in survives (no JWT in storage, the session hint stays).
  const privacyGroup = await openSettingsGroup(panel, 1440, 'Privacy');
  await privacyGroup.getByRole('button', { name: 'Clear data on this device' }).click();
  await privacyGroup.getByRole('button', { name: 'Confirm deletion' }).click();
  await expect(privacyGroup.locator('p[role="status"]')).toHaveText('Device data cleared.');
  expect(await page.evaluate(() => localStorage.getItem('hcmc_auth_token'))).toBeNull();
  expect(await page.evaluate(() => localStorage.getItem('hcmc_session_hint'))).toBe('1');
  const accountAfterClear = await openSettingsGroup(panel, 1440, 'Plan & account');
  await expect(accountAfterClear).toContainText('Nguyễn Minh Anh');
  await expect(accountAfterClear.getByRole('button', { name: 'Sign out' })).toBeVisible();
});
