import { expect, test } from './fixtures.js';

// T-207/T-209: bước "Lịch từng buổi" — gợi ý điền sẵn, ô hoạt động mở danh sách, mẫu chung + sửa ngày 2.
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
    food: { morning: 15, afternoon: 20, evening: 18 },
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

// T-209: mỗi ô hoạt động là 1 nút; bấm → danh sách (listbox) → chọn → danh sách đóng, focus về nút.
const activity = (region, n, session) => region.getByRole('button', { name: new RegExp(`^Hoạt động ${n}, ${session}`) });

async function choose(page, button, kind) {
  await button.click();
  const list = page.getByRole('listbox');
  await expect(list).toBeVisible();
  await list.getByRole('option', { name: new RegExp(`^${kind}`) }).click();
  await expect(list).toBeHidden();
  await expect(button).toBeFocused();
  await expect(button).toContainText(kind);
}

for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 800 }]) {
  test(`day plan: minimal by default, activity list, unavailable kinds and a day-2 override at ${viewport.width}px`, async ({ page }) => {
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

    await page.goto('/plan');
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

    // Mặc định tối giản: công tắc bữa ăn + 1 nút hoạt động; món/khu vực, thêm ô, sửa từng ngày đều ẩn.
    await expect(afternoon.getByRole('switch', { name: 'Bữa trưa', exact: true })).toBeChecked();
    await expect(afternoon.getByRole('combobox', { name: 'Ăn gì' })).toBeHidden();
    await expect(afternoon.getByRole('button', { name: /^Thêm hoạt động/ })).toBeHidden();
    await expect(page.getByRole('button', { name: 'Ngày 2', exact: true })).toBeHidden();
    await expect(page.getByRole('radio', { name: /^Tham quan/ })).toHaveCount(0);

    // Gợi ý: sáng Tham quan, chiều Cà phê, tối Đi chơi đêm.
    const morning1 = activity(morning, 1, 'Buổi sáng');
    await expect(morning1).toContainText('Tham quan');
    await expect(activity(afternoon, 1, 'Buổi chiều')).toContainText('Cà phê');
    await expect(activity(evening, 1, 'Buổi tối')).toContainText('Đi chơi đêm');
    const box = await morning1.boundingBox();
    expect(Math.round(box?.height ?? 0)).toBeGreaterThanOrEqual(44);

    // Danh sách buổi sáng: không có "Đi chơi đêm"; "Xem phim" 0 điểm → mờ + lý do, không chọn được.
    await morning1.click();
    const list = page.getByRole('listbox');
    await expect(list).toBeVisible();
    await expect(list.getByRole('option', { name: /^Tham quan/ })).toHaveAttribute('aria-selected', 'true');
    await expect(list.getByRole('option', { name: /^Tham quan/ })).toContainText('40 địa điểm ở Quận 1');
    await expect(list.getByRole('option', { name: /^Đi chơi đêm/ })).toHaveCount(0);
    const cinema = list.getByRole('option', { name: /^Xem phim/ });
    await expect(cinema).toHaveAttribute('aria-disabled', 'true');
    await expect(cinema).toContainText('Quận đã chọn không có vào buổi này');
    const optionBox = await list.getByRole('option', { name: /^Cà phê/ }).boundingBox();
    expect(Math.round(optionBox?.height ?? 0)).toBeGreaterThanOrEqual(44);
    await cinema.click({ force: true });
    await expect(list).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(list).toBeHidden();
    await expect(morning1).toBeFocused();
    await expect(morning1).toContainText('Tham quan');

    // Bàn phím: Enter mở, mũi tên di chuyển, Esc đóng; bấm ra ngoài cũng đóng.
    await page.keyboard.press('Enter');
    await expect(list).toBeVisible();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Escape');
    await expect(list).toBeHidden();
    await expect(morning1).toContainText('Tham quan');
    await activity(afternoon, 1, 'Buổi chiều').click();
    await expect(list.getByRole('option', { name: /^Xem phim/ })).not.toHaveAttribute('aria-disabled', 'true');
    await page.locator('#trip-day-plan').click({ position: { x: 2, y: 2 } });
    await expect(list).toBeHidden();

    // "Tuỳ chỉnh thêm" của buổi chiều: thấy chọn món + thêm hoạt động 2 = Xem phim (không chặn trùng loại).
    await afternoon.locator('summary', { hasText: 'Tuỳ chỉnh thêm' }).click();
    await expect(afternoon.getByRole('combobox', { name: 'Ăn gì' })).toBeVisible();
    await afternoon.getByRole('button', { name: /^Thêm hoạt động/ }).click();
    const afternoon2 = activity(afternoon, 2, 'Buổi chiều');
    await expect(afternoon2).toBeFocused();
    await expect(afternoon2).toContainText('Để AI chọn');
    await choose(page, afternoon2, 'Xem phim');
    await expect(afternoon.getByRole('button', { name: /^Thêm hoạt động/ })).toHaveCount(0);
    await expect(afternoon.getByRole('button', { name: /^Bỏ “Xem phim”/ })).toBeVisible();

    await choose(page, morning1, 'Ẩm thực');

    // Ngày 2: mở "Sửa riêng từng ngày", sửa buổi sáng = Công viên.
    await page.locator('summary', { hasText: 'Sửa riêng từng ngày' }).click();
    await page.getByRole('button', { name: 'Ngày 2', exact: true }).click();
    await expect(page.getByText(/Ngày 2 đang theo mẫu chung/)).toBeVisible();
    await choose(page, morning1, 'Công viên');
    await expect(page.getByText('Ngày 2 đã sửa riêng.')).toBeVisible();
    await expect(page.getByText('Đã sửa riêng: ngày 2')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Dùng lại mẫu chung' })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Ngày 2/ })).toHaveAttribute('aria-pressed', 'true');

    // Quay lại bước: phần đã tuỳ chỉnh tự mở, không giấu thay đổi.
    await next.click();
    await expect(page.getByRole('heading', { level: 3, name: 'Thông tin đoàn', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Quay lại', exact: true }).click();
    await expect(page.getByRole('heading', { level: 3, name: 'Lịch từng buổi', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Ngày 2/ })).toBeVisible();
    await expect(activity(afternoon, 2, 'Buổi chiều')).toContainText('Xem phim');

    await next.click();
    await expect(page.getByRole('heading', { level: 3, name: 'Thông tin đoàn', exact: true })).toBeVisible();
    await next.click();
    await expect(page.getByRole('heading', { level: 3, name: 'Ngân sách', exact: true })).toBeVisible();
    await next.click();
    await expect(page.getByRole('heading', { level: 3, name: 'Tuỳ chọn', exact: true })).toBeVisible();
    // Sở thích / nhịp độ đã bỏ khỏi form; tuỳ chọn nâng cao mở thẳng.
    await expect(page.getByText('Bạn mê gì ở Sài Gòn?')).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Nhịp độ mỗi ngày/ })).toHaveCount(0);

    await page.getByRole('button', { name: 'Tạo lịch trình ngay', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Concept chuyến đi của bạn' })).toBeVisible();
    expect(conceptBody.activity_slots).toEqual([
      { day: null, session: 'morning', kind: 'food' },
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
  await page.goto('/plan');
  await page.getByRole('button', { name: 'Tự chọn từng bước', exact: true }).click();
  await page.getByRole('button', { name: 'Tiếp', exact: true }).click();
  const morning = page.getByRole('region', { name: 'Buổi sáng' });
  await activity(morning, 1, 'Buổi sáng').click();
  const list = page.getByRole('listbox');
  await expect(list.getByRole('option', { name: 'Xem phim', exact: true })).not.toHaveAttribute('aria-disabled', 'true');
  await expect(list.getByText(/Quận đã chọn không có/)).toHaveCount(0);
  await expect(list.getByText(/địa điểm/)).toHaveCount(0);
});
