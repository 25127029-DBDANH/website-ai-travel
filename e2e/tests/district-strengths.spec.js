import { expect, test } from './fixtures.js';

const MOCK_DISTRICTS = [
  {
    district: 'Quận 1',
    count: 139,
    strengths: [
      { interest: 'french_architecture', place_count: 28 },
      { interest: 'museums_art', place_count: 19 },
      { interest: 'history', place_count: 16 }
    ]
  },
  {
    district: 'Quận 5',
    count: 101,
    strengths: [
      { interest: 'chinatown', place_count: 25 },
      { interest: 'temples_churches', place_count: 18 },
      { interest: 'local_classics', place_count: 15 }
    ]
  },
  {
    district: 'Quận 10',
    count: 107,
    strengths: [
      { interest: 'street_food', place_count: 31 },
      { interest: 'markets', place_count: 14 },
      { interest: 'local_life', place_count: 11 }
    ]
  },
  {
    district: 'Quận 11',
    count: 70,
    strengths: [
      { interest: 'family_fun', place_count: 12 },
      { interest: 'parks', place_count: 9 }
    ]
  }
];

test('form shows district strengths, interest match badge, and avoids horizontal overflow at 360×740', async ({ page }) => {
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));

  await page.setViewportSize({ width: 360, height: 740 });
  await page.addInitScript(() => {
    localStorage.setItem('hcmc_lang', 'vi');
    sessionStorage.clear();
  });

  await page.route('**/api/v1/places/districts', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(MOCK_DISTRICTS)
    });
  });

  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Tự chọn từng bước', exact: true }).click();

  const districts = page.getByRole('group', { name: 'Khu vực muốn đi', exact: true });
  await expect(districts).toBeVisible();

  await expect(districts).toContainText('Ăn vặt đường phố · Chợ & mua sắm địa phương · Đời sống địa phương');
  await expect(districts).toContainText('Chợ Lớn – người Hoa · Chùa, đình, nhà thờ · Quán lâu đời & đặc sản');

  const q10Label = districts.locator('label', { hasText: 'Quận 10' });
  await expect(q10Label).toContainText('Hợp sở thích');

  const q11Label = districts.locator('label', { hasText: 'Quận 11' });
  await expect(q11Label).not.toContainText('Hợp sở thích');

  // Verify checkbox touch target height >= 44px and zero horizontal overflow at 360×740
  const metrics = await page.evaluate(() => {
    const labels = [...document.querySelectorAll('#trip-districts label')];
    const minHeight = Math.min(...labels.map((el) => el.getBoundingClientRect().height));
    const maxRight = Math.max(...labels.map((el) => el.getBoundingClientRect().right));
    return {
      minHeight,
      maxRight,
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth
    };
  });
  expect(metrics.minHeight).toBeGreaterThanOrEqual(44);
  expect(metrics.maxRight).toBeLessThanOrEqual(metrics.innerWidth + 1);
  expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.innerWidth + 1);

  // Navigate to Step 4 (vibe) and verify district suggestions by interest
  const next = page.getByRole('button', { name: 'Tiếp', exact: true });
  await next.click();
  await next.click();
  await next.click();
  await expect(page.getByText('Quận nổi bật cho sở thích bạn chọn', { exact: true })).toBeVisible();

  const vibeOverflow = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth
  }));
  expect(vibeOverflow.scrollWidth).toBeLessThanOrEqual(vibeOverflow.innerWidth + 1);
  expect(pageErrors).toEqual([]);
});

test('/trip/demo displays itinerary match_reason line without errors', async ({ page }) => {
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));

  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    localStorage.setItem('hcmc_lang', 'vi');
  });

  await page.goto('/trip/demo', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();

  const itinerary = page.getByRole('region', { name: 'Lịch trình của bạn' });
  await expect(itinerary).toBeVisible();
  await expect(itinerary.getByText(/nổi bật về/).first()).toBeVisible();
  expect(pageErrors).toEqual([]);
});
