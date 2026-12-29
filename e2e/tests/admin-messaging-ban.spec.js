import { expect, test } from './fixtures.js';

// T-263: what an admin does reaches the person on the other side. CI has no admin account, so
// there the admin API is a small stand-in shared by both browsers. With E2E_ADMIN_USERNAME and
// E2E_ADMIN_PASSWORD set (an account in ADMIN_EMAILS), the same steps run against the real API.
const ADMIN = { username: process.env.E2E_ADMIN_USERNAME, password: process.env.E2E_ADMIN_PASSWORD };
const REAL = Boolean(ADMIN.username && ADMIN.password);
const PASSWORD = 'SaigonGuide2026!Pass';
const CSRF = { 'X-Requested-With': 'saigonguide' };
const BANNED = (state) => ({ status: 403, json: { detail: 'AUTH_ACCOUNT_BANNED', ban_reason: state.reason } });

async function newPage(browser) {
  const context = await browser.newContext({ locale: 'vi-VN' });
  await context.addInitScript(() => {
    localStorage.setItem('hcmc_skip:welcome_auth', JSON.stringify({ forever: true }));
    localStorage.setItem('hcmc_lang', 'vi');
  });
  return context.newPage();
}

async function signIn(page, username, password = PASSWORD) {
  await page.goto('/pricing', { waitUntil: 'load' });
  await page.getByRole('button', { name: 'Đăng nhập' }).first().click();
  await submitSignIn(page, username, password);
}

async function submitSignIn(page, username, password = PASSWORD) {
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Tên đăng nhập').fill(username);
  await dialog.getByLabel('Mật khẩu', { exact: true }).fill(password);
  await dialog.getByRole('button', { name: 'Đăng nhập', exact: true }).and(dialog.locator('[type="submit"]')).click();
}

async function setUp(browser) {
  const username = `t263_${Date.now().toString(36).slice(-6)}${Math.floor(Math.random() * 1e4)}`;
  const person = await newPage(browser);
  const res = await person.request.post('/api/v1/auth/register', { data: { username, password: PASSWORD }, headers: CSRF });
  expect(res.status()).toBe(201);
  await person.context().clearCookies();
  await signIn(person, username);
  await expect(person.getByRole('link', { name: username })).toBeVisible();
  const { id } = (await (await person.request.get('/api/v1/auth/me')).json()).user;
  expect(id).toBeTruthy();

  const admin = await newPage(browser);
  const user = { id, username, email: null, full_name: null, plan: 'free', trips_count: 0, is_active: true,
    ban_reason: null, banned_at: null, email_verified: false, created_at: '2026-12-29T01:00:00Z' };
  const state = { user, reason: null, banned: false, cookie: true, sent: [] };
  if (REAL) {
    await signIn(admin, ADMIN.username, ADMIN.password);
    await expect(admin.getByRole('link', { name: ADMIN.username })).toBeVisible();
  } else {
    await playAdminApi(admin, state);
    await playPersonApi(person, state);
  }
  return { admin, person, username, state };
}

async function playAdminApi(page, state) {
  const api = (path, handler) => page.route((url) => url.pathname === `/api/v1/admin${path}`, handler);
  await api('/me', (route) => route.fulfill({ json: { is_admin: true, email: 'admin@example.com' } }));
  await api('/users', (route) => {
    const params = new URL(route.request().url()).searchParams;
    const q = (params.get('q') || '').toLowerCase();
    const active = params.get('active');
    const match = state.user.username.includes(q) && (!active || String(state.user.is_active) === active);
    return route.fulfill({ json: { items: match ? [state.user] : [], total: match ? 1 : 0 } });
  });
  await api(`/users/${state.user.id}/ban`, (route) => {
    const { banned, reason = null } = route.request().postDataJSON();
    Object.assign(state, { banned, reason });
    Object.assign(state.user, { is_active: !banned, ban_reason: reason, banned_at: banned ? '2026-12-29T02:00:00Z' : null });
    return route.fulfill({ json: state.user });
  });
  await api('/notifications/preview', (route) => route.fulfill({ json: { recipient_count: 1 } }));
  await api('/notifications', (route) => {
    if (route.request().method() === 'GET') {
      return route.fulfill({ json: { items: state.sent, total: state.sent.length } });
    }
    const { recipients, title, body, link, request_key: key } = route.request().postDataJSON();
    let row = state.sent.find((item) => item.key === key);
    if (!row) {
      row = { key, id: key, type: 'admin_message', title, body, link, mode: recipients.mode, keyword: recipients.q ?? null,
        recipient_count: 1, read_count: 0, created_at: '2026-12-29T02:00:00Z' };
      state.sent.unshift(row);
    }
    return route.fulfill({ status: 201, json: row });
  });
  await page.route(/\/api\/v1\/admin\/notifications\/(?!preview)/, (route) => {
    state.sent = state.sent.filter((item) => !route.request().url().endsWith(item.id));
    return route.fulfill({ status: 204 });
  });
}

/** The person's own session is real; only the ban and the admin's message are played back. */
async function playPersonApi(page, state) {
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/v1/auth/logout') state.cookie = false;
    if (path === '/api/v1/auth/login') {
      if (state.banned) return route.fulfill(BANNED(state));
      state.cookie = true;
    }
    const readsSession = /\/(auth|billing|notifications|trips)(\/|$)/.test(path) && !/login|logout/.test(path);
    if (state.banned && state.cookie && readsSession) return route.fulfill(BANNED(state));
    if (/^\/api\/v1\/notifications\/?$/.test(path) && request.method() === 'GET') {
      const items = state.cookie
        ? state.sent.map((row) => ({ ...row, audience: 'user', meta: {}, read_at: null, is_read: false }))
        : [];
      return route.fulfill({ json: { items, total: items.length, unread_count: items.length, limit: 20, offset: 0, has_more: false } });
    }
    return route.continue();
  });
}

test('an admin finds one person, sends a message, they see it in the bell, and deleting removes it', async ({ browser }) => {
  const { admin, person, username } = await setUp(browser);
  const title = `Tin cho ${username}`;

  await admin.goto('/admin/notifications', { waitUntil: 'load' });
  const search = admin.getByLabel('Tìm người nhận');
  await search.fill('khong-ai-co-ten-nay');
  await expect(admin.getByText('Không có tài khoản nào khớp “khong-ai-co-ten-nay”.')).toBeVisible();

  await search.fill(username);
  await admin.getByRole('checkbox', { name: new RegExp(username) }).check();
  await expect(admin.getByText('Sẽ gửi cho 1 người.')).toBeVisible();
  await admin.getByLabel(/^Tiêu đề/).fill(title);
  await admin.getByLabel(/^Nội dung/).fill('Quán bạn hỏi đã mở lại rồi nhé.');

  // The connection drops after the first attempt left; pressing twice on the retry sends one message.
  const attempts = [];
  await admin.route((url) => url.pathname === '/api/v1/admin/notifications', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    attempts.push(route.request().postDataJSON());
    if (attempts.length === 1) return route.abort('internetdisconnected');
    return route.fallback();
  });
  await admin.getByRole('button', { name: 'Xem lại & gửi' }).click();
  const confirm = admin.getByRole('dialog', { name: 'Gửi cho 1 người?' });
  await expect(confirm).toContainText(username);
  expect(attempts).toHaveLength(0);
  await confirm.getByRole('button', { name: 'Xác nhận gửi' }).click();
  await expect(confirm.getByRole('alert')).toContainText('Mất kết nối');
  await confirm.getByRole('button', { name: 'Gửi lại' }).dblclick();
  await expect(confirm).toBeHidden();
  await expect(admin.getByText('Đã gửi cho 1 người.')).toBeVisible();
  expect(attempts).toHaveLength(2);
  expect(attempts[1]).toEqual(attempts[0]);
  expect(attempts[0]).toMatchObject({ recipients: { mode: 'selected' }, expected_count: 1 });
  const row = admin.getByRole('row').filter({ hasText: title });
  await expect(row).toContainText('Người được chọn');

  await person.reload({ waitUntil: 'load' });
  const bell = person.getByRole('button', { name: /^Thông báo/ });
  await bell.click();
  await expect(person.getByRole('dialog', { name: 'Thông báo' }).getByText(title)).toBeVisible();

  await row.getByRole('button', { name: /^Xoá thông báo/ }).click();
  const removal = admin.getByRole('dialog', { name: 'Xoá thông báo này?' });
  await expect(removal).toContainText('biến mất khỏi chuông của 1 người nhận');
  await removal.getByRole('button', { name: 'Xoá thông báo', exact: true }).click();
  await expect(admin.getByText('Đã xoá. Người nhận không còn thấy thông báo này.')).toBeFocused();
  await expect(row).toHaveCount(0);

  await person.reload({ waitUntil: 'load' });
  await bell.click();
  await expect(person.getByRole('dialog', { name: 'Thông báo' })).toBeVisible();
  await expect(person.getByText(title)).toHaveCount(0);
});

test('a changed recipient count asks again, and a lost web-wide send is never repeated blindly', async ({ browser }) => {
  const admin = await newPage(browser);
  const user = { id: 'u1', username: 'khach1', email: null, is_active: true };
  await playAdminApi(admin, { user, sent: [] });
  let total = 1;
  const direct = [];
  await admin.route('**/api/v1/admin/notifications/preview', (route) => route.fulfill({ json: { recipient_count: total } }));
  await admin.route((url) => url.pathname === '/api/v1/admin/notifications', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    direct.push(route.request().postDataJSON());
    if (direct.length > 1) return route.fallback();
    total = 2;
    return route.fulfill({ status: 409, json: { detail: 'ADMIN_RECIPIENT_COUNT_CHANGED' } });
  });
  let webPosts = 0;
  await admin.route('**/api/v1/admin/notifications/broadcast', (route) => {
    webPosts += 1;
    return route.abort('internetdisconnected');
  });

  await admin.goto('/admin/notifications', { waitUntil: 'load' });
  const review = admin.getByRole('button', { name: /^Xem lại/ });
  await review.click();
  await expect(admin.getByText('Chọn ít nhất một người nhận.')).toBeVisible();
  await expect(admin.getByLabel('Tìm người nhận')).toBeFocused();

  await admin.getByRole('radio', { name: 'Mọi tài khoản' }).check();
  await expect(admin.getByText('Sẽ gửi cho 1 người.')).toBeVisible();
  const title = admin.getByLabel(/^Tiêu đề/);
  await title.fill('Bảo trì tối nay');
  await admin.getByLabel(/^Nội dung/).fill('Web nghỉ 10 phút lúc 23 giờ.');
  await review.click();
  await admin.getByRole('dialog', { name: 'Gửi cho cả 1 tài khoản?' }).getByRole('button', { name: 'Xác nhận gửi' }).click();
  const again = admin.getByRole('dialog', { name: 'Gửi cho cả 2 tài khoản?' });
  await expect(again.getByRole('alert')).toContainText('Số người nhận vừa đổi thành 2');
  expect(direct).toHaveLength(1);
  await again.getByRole('button', { name: 'Xác nhận gửi' }).click();
  await expect(again).toBeHidden();
  expect(direct[1].expected_count).toBe(2);
  expect(direct[1].request_key).not.toBe(direct[0].request_key);

  await admin.getByRole('radio', { name: 'Mọi người dùng web' }).check();
  await expect(admin.getByText('Mọi người vào web sẽ thấy, không đếm trước được.')).toBeVisible();
  await title.fill('Chào cả nhà');
  await admin.getByLabel(/^Nội dung/).fill('Bản mới đã lên.');
  await review.click();
  const web = admin.getByRole('dialog', { name: 'Gửi cho mọi người dùng web?' });
  await web.getByRole('button', { name: 'Xác nhận gửi' }).dblclick();
  await expect(web).toBeHidden();
  await expect(admin.getByText('Mất kết nối khi đang gửi nên chưa biết đã gửi hay chưa.')).toBeVisible();
  await expect(title).toHaveValue('Chào cả nhà');
  expect(webPosts).toBe(1);
});

test('a banned person is signed out with the reason, cannot sign in, and can again after unbanning', async ({ browser }) => {
  const { admin, person, username } = await setUp(browser);
  const reason = 'Gửi quảng cáo nhiều lần';

  await admin.goto(`/admin/users?q=${username}`, { waitUntil: 'load' });
  await admin.getByRole('button', { name: `Khoá @${username}` }).click();
  const ban = admin.getByRole('dialog', { name: `Khoá tài khoản @${username}?` });
  await ban.getByLabel('Lý do (không bắt buộc)').fill(reason);
  await ban.getByRole('button', { name: 'Khoá', exact: true }).click();
  await expect(admin.getByText(`Đã khoá @${username}.`)).toBeVisible();
  const row = admin.getByRole('row').filter({ hasText: username });
  await expect(row).toContainText('Bị khoá');
  await expect(row).toContainText(reason);

  // Their tab was open the whole time. The next page load tells them, once, and the site still works.
  let logouts = 0;
  person.on('request', (request) => {
    if (request.url().endsWith('/api/v1/auth/logout')) logouts += 1;
  });
  await person.reload({ waitUntil: 'load' });
  const notice = person.getByRole('dialog', { name: 'Tài khoản đã bị khoá' });
  await expect(notice.getByRole('alert')).toContainText(`Lý do: ${reason}`);
  await expect(person.getByRole('link', { name: username })).toHaveCount(0);
  await submitSignIn(person, username);
  await expect(notice.getByText('Tài khoản này đã bị khoá nên không đăng nhập được.')).toBeVisible();
  await notice.getByRole('button', { name: 'Dùng tiếp như khách' }).click();
  await expect(notice).toBeHidden();
  await expect(person.getByRole('heading', { level: 1 })).toBeVisible();
  await person.reload({ waitUntil: 'load' });
  await expect(person.getByRole('button', { name: 'Đăng nhập' }).first()).toBeVisible();
  await expect(notice).toBeHidden();
  expect(logouts).toBe(1);

  await row.getByRole('button', { name: `Mở khoá @${username}` }).click();
  const unban = admin.getByRole('dialog', { name: `Mở khoá tài khoản @${username}?` });
  await expect(unban).toContainText(reason);
  await unban.getByRole('button', { name: 'Mở khoá', exact: true }).click();
  await expect(row).toContainText('Đang hoạt động');
  await signIn(person, username);
  await expect(person.getByRole('link', { name: username })).toBeVisible();
});

test('"Chuyện khác" opens a box, keeps the words when unticked, and the CRM shows them', async ({ browser }) => {
  const words = `Nút chia sẻ hỏng ${Date.now()}`;
  const page = await newPage(browser);
  await page.goto('/pricing', { waitUntil: 'load' });
  await page.getByRole('contentinfo').getByRole('button', { name: 'Góp ý' }).click();
  const dialog = page.getByRole('dialog', { name: 'Góp ý cho Sài Gòn Guide' });
  const other = dialog.getByRole('checkbox', { name: 'Chuyện khác' });
  const box = dialog.getByLabel(/^Cụ thể là chuyện gì/);
  await expect(box).toHaveCount(0);
  await other.check({ force: true });
  await box.fill('x'.repeat(320));
  await expect(box).toHaveValue('x'.repeat(300));
  await box.fill(words);
  await other.uncheck({ force: true });
  await expect(box).toHaveCount(0);
  await other.check({ force: true });
  await expect(box).toHaveValue(words);
  const accepted = page.waitForResponse((response) => response.url().endsWith('/api/v1/feedback') && response.ok());
  await dialog.getByRole('button', { name: 'Gửi góp ý' }).click();
  const response = await accepted;
  const sent = response.request().postDataJSON();
  expect(sent).toMatchObject({ issues: ['other'], other_detail: words });

  const admin = await newPage(browser);
  if (REAL) await signIn(admin, ADMIN.username, ADMIN.password);
  else {
    const row = { ...sent, id: (await response.json()).id, user_id: null, status: 'new', admin_note: null, created_at: '2026-12-29T03:00:00Z' };
    await admin.route('**/api/v1/admin/me', (route) => route.fulfill({ json: { is_admin: true, email: 'admin@example.com' } }));
    await admin.route(/\/api\/v1\/admin\/feedback(\?|$)/, (route) => route.fulfill({ json: { items: [row], total: 1 } }));
    await admin.route(/\/api\/v1\/admin\/feedback\/summary/, (route) => route.fulfill({ json: {
      total: 1, average_rating: null, distribution: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 }, reuse_rate: null, issues: { other: 1 }
    } }));
  }
  if (REAL) await expect(admin.getByRole('link', { name: ADMIN.username })).toBeVisible();
  await admin.goto('/admin/feedback', { waitUntil: 'load' });
  const row = admin.getByRole('row').filter({ hasText: words });
  await row.getByRole('button', { name: 'Xem và xử lý' }).click();
  await expect(admin.getByRole('dialog', { name: 'Chi tiết góp ý' })).toContainText(words);
});

for (const reducedMotion of ['no-preference', 'reduce']) {
  test(`the thank-you letter opens, reads and closes without closing the form (${reducedMotion})`, async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('hcmc_lang', 'vi'));
    await page.emulateMedia({ reducedMotion });
    await page.goto('/pricing', { waitUntil: 'load' });
    await page.getByRole('contentinfo').getByRole('button', { name: 'Góp ý' }).click();
    const form = page.getByRole('dialog', { name: 'Góp ý cho Sài Gòn Guide' });
    const open = form.getByRole('button', { name: 'Thư cảm ơn' });
    await open.click();
    const letter = page.getByRole('dialog', { name: 'Thư cảm ơn' });
    const running = () => letter.evaluate((node) => node.getAnimations({ subtree: true }).filter((a) => a.playState === 'running').length);
    if (reducedMotion === 'reduce') expect(await running()).toBe(0);
    await expect(letter.getByText('Bạn thân mến,')).toBeVisible();
    await expect.poll(running).toBe(0);
    await expect(letter.getByText('Nhóm làm SG Guide')).toBeInViewport();
    await letter.getByRole('button', { name: 'Cất thư' }).click();
    await expect(letter).toHaveCount(0);
    await expect(form).toBeVisible();
    await expect(open).toBeFocused();
    await open.click();
    await page.keyboard.press('Escape');
    await expect(letter).toHaveCount(0);
    await expect(form).toBeVisible();
  });
}
