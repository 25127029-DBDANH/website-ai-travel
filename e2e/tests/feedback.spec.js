import { Buffer } from 'node:buffer';
import { expect, test } from './fixtures.js';

// T-257: a visitor sends feedback without signing in, and the CRM shows exactly those words.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
);
const trip = { id: 't257', title: 'T-257', days: 1, member_count: 1, budget: 500000, status: 'generated',
  transport_mode: 'self_drive' };
const base = { day_number: 1, estimated_cost: 0, category: 'sightseeing', visited: false };
const stops = [
  { ...base, order_index: 1, place_id: 'a257', place_name: 'Stop A', latitude: 10.776, longitude: 106.7 },
  { ...base, order_index: 2, place_id: 'b257', place_name: 'Stop B', latitude: 10.78, longitude: 106.704 }
];

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('hcmc_lang', 'vi'));
});

async function openTrip(page, items = stops) {
  await page.route(/(?:lh3\.googleusercontent\.com|tile\.openstreetmap\.org|basemaps\.cartocdn\.com|arcgisonline\.com)\//,
    (route) => route.fulfill({ contentType: 'image/png', body: PNG }));
  await page.route('**/geo/route', (route) => route.fulfill({ json: {} }));
  await page.route('**/api/v1/trips/t257', (route) => route.fulfill({ json: { trip, itinerary_items: items } }));
  await page.clock.install();
  await page.goto('/trip/t257', { waitUntil: 'load' });
  await expect(page.getByText('Stop B').first()).toBeVisible();
}

const tripCard = (page) => page.getByRole('region', { name: 'Lịch này dùng được không?' });

async function reachEndOfPlan(page) {
  await page.locator('.fb-slot').scrollIntoViewIfNeeded();
  await page.clock.runFor(13_000);
}

test('a guest sends feedback from the footer and it appears in the CRM', async ({ page }) => {
  await page.goto('/pricing', { waitUntil: 'load' });
  const opener = page.getByRole('contentinfo').getByRole('button', { name: 'Góp ý' });
  await opener.click();
  const dialog = page.getByRole('dialog', { name: 'Góp ý cho Sài Gòn Guide' });
  await expect(dialog).toBeVisible();

  // Nothing filled in: explain, do not send.
  await dialog.getByRole('button', { name: 'Gửi góp ý' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('Chấm sao, chọn một mục hoặc viết vài chữ rồi gửi.');

  await dialog.getByRole('radio', { name: /^4 sao/ }).check({ force: true });
  await dialog.getByRole('checkbox', { name: 'Giá sai' }).check({ force: true });
  await dialog.getByLabel(/^Viết thêm/).fill('Giá vé Dinh Độc Lập đã đổi');

  // The real API accepts it. Two quick presses send one request.
  let posts = 0;
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/api/v1/feedback')) posts += 1;
  });
  const accepted = page.waitForResponse((response) => response.url().endsWith('/api/v1/feedback') && response.ok());
  await dialog.getByRole('button', { name: 'Gửi góp ý' }).dblclick();
  const response = await accepted;
  const sent = response.request().postDataJSON();
  const { id } = await response.json();
  await expect(dialog.getByText('Đã nhận góp ý, cảm ơn bạn.')).toBeFocused();
  expect(posts).toBe(1);
  expect(sent).toMatchObject({ kind: 'general', rating: 4, issues: ['wrong_price'], page: '/pricing', trip_id: null });

  await dialog.locator('.fb-body').getByRole('button', { name: 'Đóng' }).click();
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();

  // CI has no admin account, so the admin API is played back from what the visitor really sent.
  const row = { ...sent, id, user_id: null, status: 'new', admin_note: null, created_at: '2026-12-28T03:00:00Z' };
  await page.route('**/api/v1/admin/me', (route) => route.fulfill({ json: { is_admin: true, email: 'admin@example.com' } }));
  await page.route(/\/api\/v1\/admin\/feedback(\?|$)/, (route) => route.fulfill({ json: { items: [row], total: 1 } }));
  await page.route(/\/api\/v1\/admin\/feedback\/summary/, (route) => route.fulfill({ json: {
    total: 1, average_rating: 4, distribution: { 1: 0, 2: 0, 3: 0, 4: 1, 5: 0 }, reuse_rate: null, issues: { wrong_price: 1 }
  } }));
  let failOnce = true;
  await page.route(`**/api/v1/admin/feedback/${id}`, (route) => {
    if (failOnce) {
      failOnce = false;
      return route.fulfill({ status: 500, json: {} });
    }
    Object.assign(row, route.request().postDataJSON());
    return route.fulfill({ json: { id, status: row.status, admin_note: row.admin_note } });
  });

  await page.goto('/admin/feedback', { waitUntil: 'load' });
  await expect(page.getByRole('heading', { level: 1, name: 'Ý kiến người dùng' })).toBeVisible();
  await expect(page.getByRole('note')).toContainText('Mẫu còn nhỏ');
  await expect(page.getByRole('cell', { name: /Giá vé Dinh Độc Lập đã đổi/ })).toBeVisible();

  // On a phone only the table scrolls sideways, never the page.
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.setViewportSize({ width: 1280, height: 800 });

  // A chart row filters the table through the URL.
  await page.getByRole('button', { name: /Giá sai/ }).click();
  await expect(page).toHaveURL(/issue=wrong_price/);

  await page.getByRole('button', { name: 'Xem và xử lý' }).click();
  const detail = page.getByRole('dialog', { name: 'Chi tiết góp ý' });
  await detail.getByRole('radio', { name: 'Đã xử lý' }).check();
  await detail.getByLabel('Ghi chú nội bộ').fill('Đã sửa giá vé');
  await detail.getByRole('button', { name: 'Lưu' }).click();
  await expect(detail.getByRole('alert')).toContainText('Chưa lưu được');
  await expect(detail.getByLabel('Ghi chú nội bộ')).toHaveValue('Đã sửa giá vé');
  await detail.getByRole('button', { name: 'Lưu' }).click();
  await expect(detail).toBeHidden();
  await expect(page.getByRole('cell', { name: 'Đã xử lý', exact: true })).toBeVisible();
});

test('failed sends keep every word and say what to do next', async ({ page }) => {
  await page.clock.install();
  await page.goto('/pricing', { waitUntil: 'load' });
  const send = page.getByRole('contentinfo').getByRole('button', { name: 'Góp ý' });
  await send.click();
  const dialog = page.getByRole('dialog', { name: 'Góp ý cho Sài Gòn Guide' });
  const words = dialog.getByLabel(/^Viết thêm/);
  await words.fill('Chữ này không được mất');

  let answer = (route) => route.abort('internetdisconnected');
  await page.route('**/api/v1/feedback', (route) => answer(route));
  await dialog.getByRole('button', { name: 'Gửi góp ý' }).click();
  await expect(dialog.getByRole('alert')).toContainText('mất kết nối');
  await expect(words).toHaveValue('Chữ này không được mất');

  answer = (route) => route.fulfill({ status: 429, headers: { 'Retry-After': '20' }, json: {} });
  await dialog.getByRole('button', { name: 'Gửi lại' }).click();
  await expect(dialog.getByRole('alert')).toContainText('đợi 20 giây');
  await expect(dialog.getByRole('button', { name: 'Gửi lại' })).toHaveAttribute('aria-disabled', 'true');
  for (let second = 0; second < 21; second += 1) await page.clock.runFor(1000);
  await expect(dialog.getByRole('button', { name: 'Gửi lại' })).toHaveAttribute('aria-disabled', 'false');

  // A sleeping server: say so after a few seconds, and survive a reload in the middle.
  let release;
  const awake = new Promise((resolve) => { release = resolve; });
  answer = async (route) => {
    await awake;
    await route.fulfill({ json: { id: 'late' } }).catch(() => {});
  };
  await dialog.getByRole('button', { name: 'Gửi lại' }).click();
  await page.clock.runFor(6000);
  await expect(dialog.getByRole('status')).toContainText('Máy chủ đang khởi động');
  await page.reload();
  release();
  await send.click();
  await expect(words).toHaveValue('Chữ này không được mất');
});

test('the trip card waits, asks once per trip and never covers the plan', async ({ page }) => {
  await openTrip(page);
  await expect(tripCard(page)).toHaveCount(0);
  await reachEndOfPlan(page);
  await expect(tripCard(page)).toBeVisible();
  await expect(tripCard(page).getByRole('checkbox')).toHaveCount(0);
  // The card scrolls with the stops (last in the same list) instead of taking room from them.
  const placement = await page.locator('.fb-slot').evaluate((slot) => {
    const list = slot.parentElement;
    const lastStop = [...list.querySelectorAll('[data-stop-order-badge]')].at(-1);
    return {
      scrolls: getComputedStyle(list).overflowY,
      last: list.lastElementChild === slot,
      belowStops: Boolean(lastStop) && slot.getBoundingClientRect().top >= lastStop.getBoundingClientRect().bottom
    };
  });
  expect(placement).toEqual({ scrolls: 'auto', last: true, belowStops: true });

  let body;
  await page.route('**/api/v1/feedback', (route) => {
    body = route.request().postDataJSON();
    return route.fulfill({ json: { id: 'f257' } });
  });
  await tripCard(page).getByRole('radio', { name: /^2 sao/ }).check({ force: true });
  await tripCard(page).getByRole('checkbox', { name: 'Đi lại quá xa' }).check({ force: true });
  await tripCard(page).getByRole('radio', { name: 'Chưa chắc' }).check({ force: true });
  await tripCard(page).getByRole('button', { name: 'Gửi góp ý' }).click();
  await expect(page.getByText('Đã nhận góp ý, cảm ơn bạn.')).toBeVisible();
  expect(body).toMatchObject({ kind: 'trip', trip_id: 't257', rating: 2, issues: ['too_far'], would_reuse: 'maybe', page: '/trip/:id' });

  await page.reload();
  await expect(page.getByText('Stop B').first()).toBeVisible();
  await reachEndOfPlan(page);
  await expect(tripCard(page)).toHaveCount(0);
});

test('closing the trip card is remembered; a trip under way is not interrupted', async ({ page }) => {
  await openTrip(page);
  await reachEndOfPlan(page);
  await tripCard(page).getByRole('button', { name: 'Đóng, không hỏi lại cho lịch này' }).click();
  await expect(tripCard(page)).toHaveCount(0);
  await page.reload();
  await expect(page.getByText('Stop B').first()).toBeVisible();
  await reachEndOfPlan(page);
  await expect(tripCard(page)).toHaveCount(0);

  await page.evaluate(() => localStorage.removeItem('hcmc_skip:feedback:t257'));
  await page.unroute('**/api/v1/trips/t257');
  await openTrip(page, [{ ...stops[0], visited: true }, stops[1]]);
  await expect(page.locator('.fb-slot')).toHaveCount(0);
});

test('quick settings opens the form on pages without a footer, by keyboard', async ({ page }) => {
  await page.goto('/trips', { waitUntil: 'load' });
  await page.getByRole('button', { name: 'Cài đặt', exact: true }).first().click();
  const entry = page.getByRole('dialog').getByRole('button', { name: 'Góp ý' });
  await entry.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Góp ý cho Sài Gòn Guide' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('radio', { name: /^1 sao/ }).focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(dialog.getByRole('radio', { name: /^3 sao/ })).toBeChecked();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('button', { name: 'Cài đặt', exact: true }).first()).toBeFocused();
});

test('on a phone the menu has its own Feedback row', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/trips', { waitUntil: 'load' });
  const menu = page.getByRole('button', { name: 'Mở menu' });
  await menu.click();
  await page.getByRole('dialog').getByRole('button', { name: 'Góp ý' }).click();
  const dialog = page.getByRole('dialog', { name: 'Góp ý cho Sài Gòn Guide' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Đóng' }).click();
  await expect(menu).toBeFocused();
});

test('the CRM says so when there is no feedback yet', async ({ page }) => {
  await page.route('**/api/v1/admin/me', (route) => route.fulfill({ json: { is_admin: true, email: 'admin@example.com' } }));
  await page.route(/\/api\/v1\/admin\/feedback(\?|$)/, (route) => route.fulfill({ json: { items: [], total: 0 } }));
  await page.route(/\/api\/v1\/admin\/feedback\/summary/, (route) => route.fulfill({ json: {
    total: 0, average_rating: null, distribution: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 }, reuse_rate: null, issues: {}
  } }));
  await page.goto('/admin/feedback', { waitUntil: 'load' });
  await expect(page.getByText('Chưa có góp ý nào')).toBeVisible();
  await expect(page.getByText('Điểm trung bình')).toHaveCount(0);
});
