import { expect, test } from './fixtures.js';

function makeRegularUser() {
  const suffix = `${Date.now().toString(36).slice(-6)}${Math.floor(Math.random() * 1000)
    .toString()
    .padStart(3, '0')}`;
  return {
    username: `e2e_user_${suffix}`,
    password: 'SaigonGuide2026!Pass'
  };
}

test('unauthenticated guest visiting /admin sees 404 and no Admin link', async ({ page }) => {
  await page.goto('/admin', { waitUntil: 'load' });

  await expect(page.getByText('404', { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: /^(Admin|Quản trị)$/i })).toHaveCount(0);
  await expect(page.locator('a[href="/admin"]')).toHaveCount(0);
});

test('regular signed-in user sees 404 on /admin and no Admin link in header or quick settings', async ({
  page
}) => {
  const { username, password } = makeRegularUser();
  const authDialog = page.getByRole('dialog');

  await page.goto('/', { waitUntil: 'load' });
  await page.getByRole('button', { name: /^(Sign in|Đăng nhập)$/i }).click();
  await expect(authDialog).toBeVisible();

  await authDialog.getByRole('button', { name: /^(Create account|Tạo tài khoản)$/i }).click();
  await authDialog.getByLabel(/^(Username|Tên đăng nhập)$/i).fill(username);
  await authDialog.getByLabel(/^(Password|Mật khẩu)$/i, { exact: true }).fill(password);

  await authDialog
    .getByRole('button', { name: /^(Create account|Tạo tài khoản)$/i })
    .and(authDialog.locator('[type="submit"]'))
    .click();

  const continueBtn = authDialog.getByRole('button', { name: /^(Continue|Tiếp tục)$/i });
  await authDialog.getByRole('checkbox').check();
  await expect(continueBtn).toBeEnabled();
  await continueBtn.click();
  await expect(authDialog).toBeHidden();

  await expect(page.getByRole('link', { name: username })).toBeVisible();
  await expect(page.getByRole('link', { name: /^(Admin|Quản trị)$/i })).toHaveCount(0);
  await expect(page.locator('a[href="/admin"]')).toHaveCount(0);

  await page.goto('/admin', { waitUntil: 'load' });
  await expect(page.getByText('404', { exact: true })).toBeVisible();
  await expect(page.locator('a[href="/admin"]')).toHaveCount(0);

  await page.goto('/admin/users', { waitUntil: 'load' });
  await expect(page.getByText('404', { exact: true })).toBeVisible();
});
