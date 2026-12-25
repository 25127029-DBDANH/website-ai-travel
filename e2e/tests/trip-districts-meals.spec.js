import { expect, test } from './fixtures.js';

for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 800 }]) {
  test(`Q5 + Q10 with a Chinese dinner and no lunch at ${viewport.width}×${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.addInitScript(() => localStorage.setItem('hcmc_lang', 'vi'));
    const requests = {};
    await page.route('**/api/v1/ai/{concept,generate}', async route => {
      if (route.request().method() === 'POST') {
        const stage = new URL(route.request().url()).pathname.split('/').pop();
        requests[stage] = route.request().postDataJSON();
      }
      await route.continue();
    });

    await page.goto('/plan');
    await page.getByRole('button', { name: 'Tự chọn từng bước', exact: true }).click();
    await page.getByRole('button', { name: 'Trong ngày', exact: true }).click();
    await page.locator('#trip-day-start').fill('10:00');
    await page.locator('#trip-day-end').fill('21:00');
    const districts = page.getByRole('group', { name: 'Khu vực muốn đi', exact: true });
    await districts.getByRole('checkbox', { name: /^Quận 5 / }).check();
    await districts.getByRole('checkbox', { name: /^Quận 10 / }).check();
    await districts.getByRole('checkbox', { name: /^Quận 1 / }).uncheck();

    const next = page.getByRole('button', { name: 'Tiếp', exact: true });
    await next.click();
    // T-209: bữa ăn chỉ còn công tắc; món + khu vực nằm trong "Tuỳ chỉnh thêm" của buổi.
    await page.getByRole('switch', { name: 'Bữa trưa', exact: true }).uncheck();
    const evening = page.getByRole('region', { name: 'Buổi tối' });
    await evening.locator('summary', { hasText: 'Tuỳ chỉnh thêm' }).click();
    const dinner = evening.getByRole('group', { name: 'Bữa tối', exact: true });
    await dinner.getByRole('combobox', { name: 'Ăn gì' }).selectOption({ label: 'Món Hoa' });
    await dinner.getByRole('radio', { name: 'Ở quận…' }).check();
    const mealDistrict = dinner.getByRole('combobox', { name: 'Quận cho bữa ăn' });
    await mealDistrict.selectOption('Quận 5');
    await expect(mealDistrict).toHaveAccessibleDescription(/^Chỉ áp dụng cho bữa này/);
    await next.click();
    await expect(page.getByRole('heading', { name: 'Thông tin đoàn', exact: true })).toBeVisible();
    await next.click();
    await expect(page.getByRole('heading', { name: 'Ngân sách', exact: true })).toBeVisible();
    await next.click();
    await page.getByRole('button', { name: 'Tạo lịch trình ngay', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Concept chuyến đi của bạn' });
    await expect(dialog).toBeVisible();
    const generation = page.waitForResponse(response => response.url().endsWith('/ai/generate') && response.request().method() === 'POST');
    await dialog.getByRole('button', { name: 'Đồng ý, tạo lịch trình' }).click();
    const response = await generation;
    expect(response.ok()).toBeTruthy();
    for (const stage of ['concept', 'generate']) {
      expect(requests[stage].districts).toEqual(['Quận 5', 'Quận 10']);
      expect(requests[stage].meals).toEqual([
        { meal: 'lunch', want: false, cuisine: 'any', area: 'near_route' },
        { meal: 'dinner', want: true, cuisine: 'chinese', area: 'district', district: 'Quận 5' }
      ]);
      // T-207: bước "Lịch từng buổi" gửi khung gợi ý điền sẵn cho mẫu chung.
      expect(requests[stage].activity_slots.length).toBeGreaterThan(0);
      expect(requests[stage].activity_slots.every(row => row.day === null)).toBeTruthy();
    }
    const { itinerary_items: stops } = await response.json();
    expect(stops.length).toBe(requests.generate.places_per_day);
    for (const stop of stops) {
      expect(requests.generate.districts).toContain(stop.district);
      if (stop.category === 'food') expect(stop.end_time <= '11:00' || stop.start_time > '13:30').toBeTruthy();
    }
    const dinnerStop = stops.find(stop => stop.meal === 'dinner');
    expect(dinnerStop?.district).toBe('Quận 5');
    await expect(page).toHaveURL(/\/trip\/[^/]+$/);
    const card = page.locator(`#stop-${dinnerStop.day_number}-${dinnerStop.order_index}`);
    await expect(card.getByText('Bữa tối', { exact: true })).toBeVisible();
    await expect(card).toContainText(dinnerStop.place_name);
  });
}
