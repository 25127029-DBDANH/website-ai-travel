import { expect, test } from './fixtures.js';

// T-207: bước "Lịch từng buổi" — gợi ý điền sẵn, chip disabled theo số điểm, mẫu chung + sửa ngày 2.
const MOCK_CONCEPT = {
  source: 'gemini',
  summary: 'Hai ngày quanh Quận 1.',
  highlights: ['Bến Thành'],
  recommended_districts: ['Quận 1'],
  route_overview: 'Quận 1',
  confirmation_question: 'Tạo lịch chi tiết nhé?',
};

// Không phụ thuộc backend có endpoint hay chưa: trả số đếm cố định (Q1 không có rạp phim buổi sáng).
const AVAILABILITY = {
  kinds: {
    sightseeing: { morning: 40, afternoon: 42, evening: 12 },
    cafe: { morning: 31, afternoon: 40, evening: 28 },
    dessert: { morning: 5, afternoon: 20, evening: 18 },
    cinema: { morning: 0, afternoon: 2, evening: 2 },
    shopping: { morning: 9, afternoon: 15, evening: 10 },
    park: { morning: 6, afternoon: 6, evening: 3 },
    fun: { morning: 0, afternoon: 0, evening: 0 },
    night: { morning: 0, afternoon: 0, evening: 14 },
  },
};

for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 800 }]) {
  test(`day plan: suggestion, unavailable kinds and a day-2 override at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.addInitScript(() => localStorage.setItem('hcmc_lang', 'vi'));
    let conceptBody = null;
    await page.route('**/api/v1/places/activity-availability**', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(AVAILABILITY) })
    );
    await page.route('**/api/v1/ai/concept', async (route) => {
      conceptBody = route.request().postDataJSON();
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(MOCK_CONCEPT) });
    });

    await page.goto('/');
    await page.getByRole('button', { name: 'Tự chọn từng bước', exact: true }).click();
    await page.getByRole('button', { name: '2N1Đ', exact: true }).click();
    const next = page.getByRole('button', { name: 'Tiếp', exact: true });
    await next.click();
    await expect(page.getByRole('heading', { level: 3, name: 'Lịch từng buổi', exact: true })).toBeVisible();
    await expect(page.getByText('Đã điền sẵn gợi ý. Bạn đổi tuỳ ý.')).toBeVisible();

    // Thứ tự thời gian: Buổi sáng → Buổi chiều → Buổi tối, mỗi buổi có bữa ăn rồi tới hoạt động.
    const titles = await page.locator('#trip-day-plan h4').allTextContents();
    expect(titles).toEqual(['Buổi sáng', 'Buổi chiều', 'Buổi tối']);
    const morning = page.getByRole('region', { name: 'Buổi sáng' });
    const afternoon = page.getByRole('region', { name: 'Buổi chiều' });
    const evening = page.getByRole('region', { name: 'Buổi tối' });
    await expect(afternoon.getByRole('group', { name: 'Bữa trưa', exact: true })).toBeVisible();

    // Gợi ý: sáng Tham quan, chiều Cà phê, tối Đi chơi đêm. "Đi chơi đêm" chỉ có ở buổi tối.
    await expect(morning.getByRole('radio', { name: /^Tham quan/ })).toBeChecked();
    await expect(afternoon.getByRole('radio', { name: /^Cà phê/ })).toBeChecked();
    await expect(evening.getByRole('radio', { name: /^Đi chơi đêm/ })).toBeChecked();
    await expect(morning.getByRole('radio', { name: /^Đi chơi đêm/ })).toHaveCount(0);

    // Kind 0 điểm ở buổi đó → disabled + lý do.
    await expect(morning.getByRole('radio', { name: /^Xem phim/ })).toBeDisabled();
    await expect(morning.getByText(/Không có ở quận đã chọn: .*Xem phim/)).toBeVisible();
    await expect(afternoon.getByRole('radio', { name: /^Xem phim/ })).toBeEnabled();

    // Mẫu chung: thêm hoạt động thứ 2 buổi chiều = Xem phim.
    await afternoon.getByRole('button', { name: /^Thêm hoạt động/ }).click();
    const second = afternoon.getByRole('group', { name: 'Hoạt động 2', exact: true });
    await second.locator('label', { hasText: 'Xem phim' }).click();
    await expect(second.getByRole('radio', { name: /^Xem phim/ })).toBeChecked();
    await expect(afternoon.getByRole('button', { name: /^Thêm hoạt động/ })).toHaveCount(0);

    // Vùng chạm chip ≥ 44px.
    const chip = await morning.locator('label', { hasText: 'Cà phê' }).boundingBox();
    expect(chip?.height ?? 0).toBeGreaterThanOrEqual(44);

    // Ngày 2: sửa riêng buổi sáng = Công viên, rồi kiểm "Dùng lại mẫu chung" xuất hiện.
    await page.getByRole('button', { name: 'Ngày 2', exact: true }).click();
    await expect(page.getByText(/Ngày 2 đang theo mẫu chung/)).toBeVisible();
    await morning.locator('label', { hasText: 'Công viên' }).click();
    await expect(page.getByText('Ngày 2 đã sửa riêng.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Dùng lại mẫu chung' })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Ngày 2/ })).toHaveAttribute('aria-pressed', 'true');

    await next.click();
    await expect(page.getByRole('heading', { level: 3, name: 'Thông tin đoàn', exact: true })).toBeVisible();
    await next.click();
    await expect(page.getByRole('heading', { level: 3, name: 'Ngân sách & tuỳ chọn', exact: true })).toBeVisible();
    // Sở thích / nhịp độ đã bỏ khỏi form.
    await expect(page.getByText('Bạn mê gì ở Sài Gòn?')).toHaveCount(0);
    await page.locator('#trip-advanced-toggle').click();
    await expect(page.getByRole('button', { name: /Nhịp độ mỗi ngày/ })).toHaveCount(0);

    await page.getByRole('button', { name: 'Tạo lịch trình ngay', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Concept chuyến đi của bạn' })).toBeVisible();
    expect(conceptBody.activity_slots).toEqual([
      { day: null, session: 'morning', kind: 'sightseeing' },
      { day: null, session: 'afternoon', kind: 'cafe' },
      { day: null, session: 'afternoon', kind: 'cinema' },
      { day: null, session: 'evening', kind: 'night' },
      { day: 2, session: 'morning', kind: 'park' },
      { day: 2, session: 'afternoon', kind: 'cafe' },
      { day: 2, session: 'afternoon', kind: 'cinema' },
      { day: 2, session: 'evening', kind: 'night' },
    ]);
    // 2 bữa (trưa, tối) + 4 khung mẫu chung = 6 điểm/ngày.
    expect(conceptBody.places_per_day).toBe(6);
    expect(conceptBody.pace).toBe('moderate');
    expect(conceptBody.preferences.length).toBeGreaterThan(0);
  });
}

test('day plan works when the availability endpoint is missing (404): every kind enabled, no counts', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('hcmc_lang', 'vi'));
  await page.route('**/api/v1/places/activity-availability**', (route) => route.fulfill({ status: 404, body: '{}' }));
  await page.goto('/');
  await page.getByRole('button', { name: 'Tự chọn từng bước', exact: true }).click();
  await page.getByRole('button', { name: 'Tiếp', exact: true }).click();
  const morning = page.getByRole('region', { name: 'Buổi sáng' });
  await expect(morning.getByRole('radio', { name: 'Xem phim', exact: true })).toBeEnabled();
  await expect(morning.getByText(/Không có ở quận đã chọn/)).toHaveCount(0);
});
