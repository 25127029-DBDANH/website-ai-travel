import { Buffer } from 'node:buffer';
import { expect, test } from './fixtures.js';

// T-216: modal đổi điểm hiện ngay phương án tìm sẵn (POST /ai/swap-prefetch), không gọi /ai/swap.
// "Thêm lựa chọn" mới gọi /ai/swap cho đúng điểm, loại phương án đã hiện, nối thêm vào cuối danh sách.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
);
const TRIP_ID = 't216';
const trip = { id: TRIP_ID, title: 'Đổi điểm', days: 1, member_count: 1, budget: 600000,
  status: 'generated', transport_mode: 'self_drive' };
const base = { day_number: 1, estimated_cost: 0, photo_url: '' };
const STOPS = [
  { ...base, order_index: 1, place_id: 'cafe-a', place_name: 'Cà phê A', category: 'cafe',
    latitude: 10.776, longitude: 106.7, start_time: '08:00', end_time: '09:00' },
  { ...base, order_index: 2, place_id: 'lunch-b', place_name: 'Quán trưa B', category: 'food', meal: 'lunch',
    latitude: 10.778, longitude: 106.702, start_time: '11:30', end_time: '12:30' },
  { ...base, order_index: 3, place_id: 'museum-c', place_name: 'Bảo tàng C', category: 'sightseeing',
    latitude: 10.78, longitude: 106.704, start_time: '14:00', end_time: '15:30' }
];
const place = (id, name) => ({
  place_id: id, place_name: name, category: 'food', description: 'Gần điểm cũ', address: '1 Lê Lợi',
  district: 'Quận 1', latitude: 10.777, longitude: 106.701, estimated_cost: 50000, photo_url: '',
  editorial_score: 4.5, is_indoor: true, opening_hours: ['07:00 - 22:00'], suggested_duration: 60,
  replacement_reason: 'Cùng loại, mở cửa đúng giờ'
});
const PREFETCH = {
  trip_id: TRIP_ID,
  ai_called: true,
  items: STOPS.map((stop) => ({
    day_number: 1, order_index: stop.order_index, place_id: stop.place_id, source: 'gemini',
    alternatives: [1, 2, 3].map((n) => place(`${stop.place_id}-alt${n}`, `${stop.place_name} thay ${n}`))
  }))
};
const skipPreflight = (handler) => (route) =>
  route.request().method() === 'OPTIONS' ? route.fallback() : handler(route);

async function mockTripPage(page, { prefetch }) {
  const state = { stops: STOPS.map((stop) => ({ ...stop })), puts: 0 };
  await page.addInitScript(() => localStorage.setItem('hcmc_lang', 'vi'));
  await page.route(/(?:tile\.openstreetmap\.org|basemaps\.cartocdn\.com|arcgisonline\.com)\//, (route) =>
    route.fulfill({ contentType: 'image/png', body: PNG }));
  await page.route('**/geo/route', skipPreflight((route) => route.fulfill({ json: {} })));
  await page.route('**/api/v1/places/nearby**', skipPreflight((route) => route.fulfill({ json: { places: [] } })));
  // Thẻ không có ảnh hỏi danh mục 1 lần (T-144): trả bản ghi tối thiểu, không ảnh.
  await page.route(/\/api\/v1\/places\/[\w-]+$/, skipPreflight((route) => {
    const id = new URL(route.request().url()).pathname.split('/').pop();
    return route.fulfill({ json: { id, name_vi: id } });
  }));
  await page.route(`**/api/v1/trips/${TRIP_ID}`, skipPreflight((route) => {
    if (route.request().method() === 'PUT') {
      state.puts += 1;
      state.stops = route.request().postDataJSON().itinerary_items;
      return route.fulfill({ json: trip });
    }
    return route.fulfill({ json: { trip, itinerary_items: state.stops } });
  }));
  const prefetchBodies = [];
  await page.route('**/api/v1/ai/swap-prefetch', skipPreflight(async (route) => {
    prefetchBodies.push(route.request().postDataJSON());
    return prefetch(route, prefetchBodies.length);
  }));
  return { state, prefetchBodies };
}

for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 800 }]) {
  test(`swap modal: prefetched options at once, "Thêm lựa chọn" appends new ones at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const { state, prefetchBodies } = await mockTripPage(page, {
      prefetch: (route) => route.fulfill({ json: PREFETCH })
    });
    const swapBodies = [];
    await page.route('**/api/v1/ai/swap', skipPreflight((route) => {
      swapBodies.push(route.request().postDataJSON());
      if (swapBodies.length === 1) {
        // Một phương án trùng cái đã hiện (lunch-b-alt2): giao diện phải bỏ qua.
        return route.fulfill({ json: { source: 'gemini', alternatives: [
          place('lunch-b-alt2', 'Quán trưa B thay 2'),
          place('lunch-b-more1', 'Quán thêm 1'),
          place('lunch-b-more2', 'Quán thêm 2')
        ] } });
      }
      return route.fulfill({ status: 404, json: { detail: 'SWAP_NO_ALTERNATIVES' } });
    }));

    await page.goto(`/trip/${TRIP_ID}`);
    await expect.poll(() => prefetchBodies.length).toBe(1);
    expect(prefetchBodies[0]).toEqual({ trip_id: TRIP_ID, language: 'vi' });

    const card = page.locator('article').filter({ hasText: 'Quán trưa B' });
    const openButton = card.getByRole('button', { name: 'Đổi địa điểm' });
    await openButton.click();
    const dialog = page.getByRole('dialog', { name: 'Đổi điểm dừng' });
    await expect(dialog).toBeVisible();
    const list = dialog.getByRole('group', { name: 'Các điểm thay thế' });
    const options = list.getByRole('button');
    const optionIds = () => options.evaluateAll((nodes) => nodes.map((node) => node.dataset.placeId));

    // Có sẵn → hiện ngay, focus lựa chọn đầu, không gọi /ai/swap.
    await expect(options).toHaveCount(3);
    await expect(options.first()).toBeFocused();
    await expect(options.first()).toHaveAttribute('aria-pressed', 'true');
    await expect(list).toHaveAttribute('aria-busy', 'false');
    expect(await optionIds()).toEqual(['lunch-b-alt1', 'lunch-b-alt2', 'lunch-b-alt3']);
    expect(swapBodies).toHaveLength(0);

    // "Thêm lựa chọn": gửi lý do + phương án đã hiện + các điểm khác, chỉ nối phương án mới.
    await dialog.getByLabel('Lý do muốn đổi (không bắt buộc)').fill('gần hơn');
    const more = dialog.getByRole('button', { name: 'Thêm lựa chọn' });
    await more.click();
    await expect(options).toHaveCount(5);
    expect(await optionIds()).toEqual(['lunch-b-alt1', 'lunch-b-alt2', 'lunch-b-alt3', 'lunch-b-more1', 'lunch-b-more2']);
    await expect(dialog.getByRole('status').filter({ hasText: 'Đã thêm 2 lựa chọn mới.' })).toHaveCount(1);
    await expect(more).toBeFocused();
    expect(swapBodies).toHaveLength(1);
    expect(swapBodies[0]).toMatchObject({ trip_id: TRIP_ID, reason: 'gần hơn', language: 'vi' });
    expect(swapBodies[0].current_item.place_id).toBe('lunch-b');
    expect(swapBodies[0].exclude_place_ids).toEqual(
      ['lunch-b', 'lunch-b-alt1', 'lunch-b-alt2', 'lunch-b-alt3', 'cafe-a', 'museum-c']
    );

    // Hết điểm cùng loại → báo, ẩn nút, danh sách giữ nguyên.
    await more.click();
    await expect(dialog.getByText('Hết địa điểm cùng loại.')).toBeVisible();
    await expect(more).toHaveCount(0);
    await expect(options).toHaveCount(5);
    await expect(options.first()).toBeFocused();
    expect(swapBodies[1].exclude_place_ids).toEqual(expect.arrayContaining(['lunch-b-more1', 'lunch-b-more2']));

    // Đổi sang phương án mới → lịch đổi → tìm sẵn lại ở nền (không gọi /ai/swap).
    await options.filter({ hasText: 'Quán thêm 1' }).click();
    await dialog.getByRole('button', { name: 'Đổi sang điểm này' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.locator('article').filter({ hasText: 'Quán thêm 1' })).toBeVisible();
    expect(state.puts).toBe(1);
    await expect.poll(() => prefetchBodies.length).toBe(2);
    expect(swapBodies).toHaveLength(2);
  });
}

test('swap modal: skeleton while the prefetch runs, error with retry, then options', async ({ page }) => {
  let release;
  const firstResponse = new Promise((resolve) => { release = resolve; });
  const { prefetchBodies } = await mockTripPage(page, {
    prefetch: async (route, count) => {
      if (count === 1) {
        await firstResponse;
        return route.fulfill({ status: 500, json: { detail: 'boom' } });
      }
      return route.fulfill({ json: PREFETCH });
    }
  });
  let swapCalls = 0;
  await page.route('**/api/v1/ai/swap', skipPreflight((route) => {
    swapCalls += 1;
    return route.fulfill({ status: 500, json: {} });
  }));

  await page.goto(`/trip/${TRIP_ID}`);
  await expect.poll(() => prefetchBodies.length).toBe(1);
  await page.locator('article').filter({ hasText: 'Bảo tàng C' }).getByRole('button', { name: 'Đổi địa điểm' }).click();
  const dialog = page.getByRole('dialog', { name: 'Đổi điểm dừng' });
  const list = dialog.getByRole('group', { name: 'Các điểm thay thế' });

  // Đang tải → khung xương đúng ô, aria-busy, focus ở khung danh sách, chưa đổi được.
  await expect(list).toHaveAttribute('aria-busy', 'true');
  await expect(list).toBeFocused();
  await expect(list.getByRole('button')).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Đổi sang điểm này' })).toBeDisabled();
  await expect(dialog.getByRole('button', { name: 'Thêm lựa chọn' })).toHaveCount(0);

  // Lỗi → thông báo + "Thử lại".
  release();
  await expect(list.getByRole('alert')).toHaveText('Không tải được gợi ý đổi điểm.');
  await list.getByRole('button', { name: 'Thử lại' }).click();

  // Thử lại thành công → có lựa chọn, focus vào lựa chọn đầu; vẫn không gọi /ai/swap.
  await expect(list.getByRole('button')).toHaveCount(3);
  await expect(list).toHaveAttribute('aria-busy', 'false');
  await expect(list.getByRole('button').first()).toBeFocused();
  await expect(list.getByRole('button').first()).toContainText('Bảo tàng C thay 1');
  await expect(dialog.getByRole('button', { name: 'Đổi sang điểm này' })).toBeEnabled();
  expect(prefetchBodies).toHaveLength(2);
  expect(swapCalls).toBe(0);
});
