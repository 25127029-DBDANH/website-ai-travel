import { Buffer } from 'node:buffer';
import { test, expect } from './fixtures.js';

// T-213: 3 việc nhỏ — câu mô tả chỉ điền sẵn rồi đi qua từng trang · bỏ tab "Tổng kết" ·
// ảnh check-in nhận ảnh lớn và tự thu về ≤ 1920×1080 trước khi lưu.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
);
const trip = { id: 't213', title: 'T-213 check-in', days: 1, member_count: 1, budget: 500000,
  status: 'generated', transport_mode: 'self_drive' };
const base = { day_number: 1, estimated_cost: 0, category: 'sightseeing', visited: false };
const stops = [
  { ...base, order_index: 1, place_id: 'a213', place_name: 'Stop A', latitude: 10.776, longitude: 106.700,
    photo_url: 'https://lh3.googleusercontent.com/gps-cs-s/a213=w800-h600-k-no' },
  { ...base, order_index: 2, place_id: 'b213', place_name: 'Stop B', latitude: 10.780, longitude: 106.704,
    photo_url: 'https://lh3.googleusercontent.com/gps-cs-s/b213=w800-h600-k-no' }
];

async function mockTripPage(page) {
  await page.addInitScript(() => window.localStorage.setItem('hcmc_lang', 'vi'));
  await page.route(/lh3\.googleusercontent\.com\//, (route) => route.fulfill({ contentType: 'image/png', body: PNG }));
  await page.route(/(?:tile\.openstreetmap\.org|basemaps\.cartocdn\.com|arcgisonline\.com)\//, (route) =>
    route.fulfill({ contentType: 'image/png', body: PNG }));
  await page.route('**/geo/route', (route) => route.request().method() === 'OPTIONS'
    ? route.fallback() : route.fulfill({ json: {} }));
  await page.route('**/api/v1/trips/t213', (route) => route.request().method() === 'OPTIONS'
    ? route.fallback() : route.fulfill({ json: { trip, itinerary_items: stops } }));
}

test('quick-fill sentence only pre-fills: the wizard opens page 1 and Next walks every page, no auto-submit', async ({
  page,
}) => {
  await page.addInitScript(() => window.localStorage.setItem('hcmc_lang', 'vi'));
  let conceptPosts = 0;
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().includes('/api/v1/ai/concept')) conceptPosts += 1;
  });

  // #141: form lập lịch nằm ở trang /plan riêng.
  await page.goto('/plan', { waitUntil: 'load' });
  const plan = page.locator('#plan');
  const intro = plan.getByRole('heading', { level: 3, name: 'Mô tả chuyến đi', exact: true });
  await intro.scrollIntoViewIfNeeded();
  await plan.locator('#trip-quickfill').fill('2 ngày ở Quận 1 với gia đình 4 người, 3 triệu, thích ăn uống và cà phê');
  await plan.getByRole('button', { name: 'Tự điền từ mô tả', exact: true }).click();

  // Trang đầu của wizard (không nhảy tới "Ngân sách"): banner đã điền, ô điền sẵn không bị đóng khung xanh (GĐ 29/12).
  await expect(plan.getByRole('heading', { level: 3, name: 'Thời gian & điểm xuất phát', exact: true })).toBeVisible();
  await expect(plan.getByText(/đã nắm được và điền \d+ mục/)).toBeVisible();
  await expect(plan.getByRole('button', { name: '2N1Đ', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(plan.locator('[class*="ring-emerald"]')).toHaveCount(0);

  const next = plan.getByRole('button', { name: 'Tiếp', exact: true });
  await next.click();
  await expect(plan.getByRole('heading', { level: 3, name: 'Lịch từng buổi', exact: true })).toBeVisible();
  await next.click();
  await expect(plan.getByRole('heading', { level: 3, name: 'Thông tin đoàn', exact: true })).toBeVisible();
  await expect(plan.locator('#trip-group-size')).toContainText('4 người');
  await next.click();
  await expect(plan.getByRole('heading', { level: 3, name: 'Ngân sách', exact: true })).toBeVisible();
  await expect(plan.locator('#trip-budget')).toHaveValue(/^3[.,]?000[.,]?000$/);
  await next.click();
  await expect(plan.getByRole('heading', { level: 3, name: 'Tuỳ chọn', exact: true })).toBeVisible();
  await expect(plan.getByRole('button', { name: 'Tạo lịch trình ngay', exact: true })).toBeVisible();
  expect(conceptPosts).toBe(0);
});

test('trip page has no "Tổng kết" tab; finishing the trip opens the recap card', async ({ page }) => {
  await mockTripPage(page);
  await page.goto('/trip/t213');

  const tabs = page.getByRole('tablist', { name: 'Chế độ xem chuyến đi' }).getByRole('tab');
  await expect(tabs).toHaveText(['Lịch trình', 'Đi thực tế', 'Chi tiêu']);
  await expect(page.getByRole('tab', { name: 'Tổng kết' })).toHaveCount(0);

  await page.getByRole('tab', { name: 'Đi thực tế', exact: true }).click();
  await page.getByRole('button', { name: 'Hoàn thành chuyến đi' }).click();
  await expect(page.getByRole('heading', { name: 'Thẻ ảnh tổng kết chuyến đi' })).toBeVisible();
  await expect(page.getByRole('tab', { selected: true })).toHaveText('Đi thực tế');
});

test('check-in accepts a large 4000×3000 photo and saves it resized to 1440×1080 under 1 MB', async ({ page }) => {
  await mockTripPage(page);
  let patchBody = null;
  await page.route('**/api/v1/trips/t213/items/1/1', async (route) => {
    if (route.request().method() === 'OPTIONS') return route.fallback();
    patchBody = route.request().postDataJSON();
    const items = stops.map((stop) => stop.order_index === 1
      ? { ...stop, visited: true, checkin_photo: patchBody.photo_url, checkin_time: '2026-12-10T08:00:00Z' }
      : stop);
    return route.fulfill({ json: { items } });
  });

  await page.goto('/trip/t213');
  await page.getByRole('tab', { name: 'Đi thực tế', exact: true }).click();
  await page.getByRole('button', { name: 'Chụp ảnh check-in' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Chụp ảnh check-in' });
  await expect(dialog).toBeVisible();

  const pick = async (file) => {
    const chooser = page.waitForEvent('filechooser');
    await dialog.getByRole('button', { name: 'Tải ảnh từ máy' }).click();
    await (await chooser).setFiles(file);
  };

  // Ảnh gốc > 20 MB bị chặn ngay; tệp HEIC trình duyệt không đọc được báo lỗi rõ.
  await pick({ name: 'huge.jpg', mimeType: 'image/jpeg', buffer: Buffer.alloc(21 * 1024 * 1024) });
  await expect(dialog.getByRole('alert')).toHaveText('Ảnh gốc không được vượt quá 20 MB.');
  await pick({ name: 'IMG_0001.HEIC', mimeType: 'image/heic', buffer: Buffer.from('not really a heic image') });
  await expect(dialog.getByRole('alert')).toContainText('Trình duyệt không xử lý được ảnh này');
  // Nút bị khoá lúc xử lý; lỗi xong thì focus quay lại đúng nút đã chọn ảnh, kèm mô tả lỗi.
  const uploadButton = dialog.getByRole('button', { name: 'Tải ảnh từ máy' });
  await expect(uploadButton).toBeFocused();
  await expect(uploadButton).toHaveAccessibleDescription(/Trình duyệt không xử lý được ảnh này/);

  // Ảnh chụp lớn 4000×3000 (> 2 MB, giới hạn cũ) tạo bằng canvas.
  const photo = Buffer.from(await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 4000;
    canvas.height = 3000;
    const ctx = canvas.getContext('2d');
    const image = ctx.createImageData(4000, 3000);
    for (let i = 0; i < image.data.length; i += 4) {
      const p = i / 4;
      image.data[i] = ((p % 4000) / 16 + Math.random() * 48) | 0;
      image.data[i + 1] = ((p / 4000) / 12 + Math.random() * 48) | 0;
      image.data[i + 2] = (128 + Math.random() * 48) | 0;
      image.data[i + 3] = 255;
    }
    ctx.putImageData(image, 0, 0);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92));
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(binary);
  }), 'base64');
  expect(photo.length).toBeGreaterThan(2 * 1024 * 1024);
  expect(photo.length).toBeLessThan(20 * 1024 * 1024);

  await pick({ name: 'big-4000x3000.jpg', mimeType: 'image/jpeg', buffer: photo });
  const preview = dialog.getByRole('img', { name: 'Ảnh check-in' });
  await expect(preview).toBeVisible({ timeout: 30_000 });
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  // Nút "Tải ảnh" đã biến mất nên focus chuyển sang bước kế tiếp, không rơi về body.
  await expect(dialog.getByRole('button', { name: 'Lưu check-in' })).toBeFocused();

  await dialog.getByRole('button', { name: 'Lưu check-in' }).click();
  await expect.poll(() => patchBody).not.toBeNull();
  expect(patchBody.visited).toBe(true);
  expect(patchBody.photo_url).toMatch(/^data:image\/(?:webp|jpeg);base64,/);
  expect(patchBody.photo_url.length).toBeLessThan(1_000_000);
  const size = await page.evaluate(async (src) => {
    const img = new Image();
    img.src = src;
    await img.decode();
    return [img.naturalWidth, img.naturalHeight];
  }, patchBody.photo_url);
  expect(size).toEqual([1440, 1080]);  await expect(page.getByText('Đã lưu ảnh check-in tại "Stop A".')).toBeVisible();
});
