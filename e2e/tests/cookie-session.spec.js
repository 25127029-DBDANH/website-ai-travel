import { expect, test } from './fixtures.js';

// T-227: the web talks to /api on its own origin (Vite preview proxy here, Vercel proxy in
// production), so the backend's httpOnly cookie is first-party. No JWT may sit in storage.
const API_BASE = (process.env.E2E_API_URL || 'http://127.0.0.1:8000').replace(/\/$/, '');
const SESSION_COOKIE = 'sg_session';
const JWT_SHAPE = /eyJ[\w-]+\.[\w-]+\.[\w-]+/;

function credentials(prefix) {
  const suffix = `${Date.now().toString(36).slice(-6)}${Math.floor(Math.random() * 1e4)}`;
  return { username: `${prefix}_${suffix}`, password: 'SaigonCookie2026!' };
}

async function storageHoldsNoJwt(page) {
  const values = await page.evaluate(() => {
    const out = [];
    for (const store of [localStorage, sessionStorage]) {
      for (let i = 0; i < store.length; i += 1) out.push(`${store.key(i)}=${store.getItem(store.key(i))}`);
    }
    return out;
  });
  expect(values.filter((entry) => entry.startsWith('hcmc_auth_token='))).toEqual([]);
  expect(values.filter((entry) => JWT_SHAPE.test(entry))).toEqual([]);
}

async function sessionCookie(context) {
  return (await context.cookies()).find((cookie) => cookie.name === SESSION_COOKIE);
}

test('cookie session: register, survive a reload, create a trip, sign out, /auth/me answers 401', async ({ page, context }) => {
  const { username, password } = credentials('t227');
  const authDialog = page.getByRole('dialog');
  const bearerRequests = [];
  page.on('request', (req) => {
    if (req.headers().authorization) bearerRequests.push(req.url());
  });

  await test.step('Register through the UI', async () => {
    await page.goto('/', { waitUntil: 'load' });
    await page.getByRole('button', { name: 'Sign in' }).click();
    await authDialog.getByRole('button', { name: 'Create account', exact: true }).click();
    await authDialog.getByLabel('Username').fill(username);
    await authDialog.getByLabel('Password', { exact: true }).fill(password);
    const registered = page.waitForResponse((res) => res.url().endsWith('/api/v1/auth/register'));
    await authDialog.getByRole('button', { name: 'Create account', exact: true }).and(authDialog.locator('[type="submit"]')).click();
    // Same origin as the page: the request went through the preview proxy, not straight to :8000.
    expect(new URL((await registered).url()).origin).toBe(new URL(page.url()).origin);
    await authDialog.getByRole('checkbox', { name: 'I have saved this code in a safe place' }).check();
    await authDialog.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(page.getByRole('link', { name: username })).toBeVisible();

    const cookie = await sessionCookie(context);
    expect(cookie, 'backend sets the session cookie on the page origin').toBeTruthy();
    expect(cookie.httpOnly).toBe(true);
    expect(cookie.sameSite).toBe('Lax');
    expect(cookie.path).toBe('/');
    expect(await page.evaluate(() => document.cookie)).not.toContain(SESSION_COOKIE);
    await storageHoldsNoJwt(page);
  });

  await test.step('A reload restores the session from the cookie alone', async () => {
    const me = page.waitForResponse((res) => res.url().endsWith('/api/v1/auth/me'));
    await page.reload({ waitUntil: 'load' });
    expect((await me).status()).toBe(200);
    await expect(page.getByRole('link', { name: username })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeHidden();
  });

  let tripId = '';
  await test.step('Writes ride on the cookie; without X-Requested-With the backend refuses them', async () => {
    const trip = {
      title: 'T-227 cookie trip',
      days: 1,
      budget: 1_000_000,
      member_count: 1,
      companion: 'solo',
      transport_mode: 'grab_bike',
      start_location: 'Quận 1, TP. Hồ Chí Minh',
      start_lat: 10.7769,
      start_lng: 106.7009,
      itinerary_items: []
    };
    const forged = await page.request.post('/api/v1/trips/', { data: trip });
    expect(forged.status()).toBe(403);
    expect((await forged.json()).detail).toBe('CSRF_REJECTED');

    const created = await page.request.post('/api/v1/trips/', {
      data: trip,
      headers: { 'X-Requested-With': 'saigonguide' }
    });
    expect(created.status(), await created.text()).toBe(201);
    tripId = (await created.json()).id;

    await page.getByRole('link', { name: 'My Trips' }).click();
    await expect(page).toHaveURL(/\/trips$/);
    await expect(page.getByRole('link', { name: 'T-227 cookie trip' }).first()).toHaveAttribute('href', `/trip/${tripId}`);
  });

  await test.step('Sign out clears the cookie on the server', async () => {
    const loggedOut = page.waitForResponse((res) => res.url().endsWith('/api/v1/auth/logout'));
    await page.getByRole('button', { name: 'Sign out' }).click();
    expect((await loggedOut).status()).toBe(204);
    await expect(page.getByRole('banner').getByRole('button', { name: 'Sign in' })).toBeVisible();
    expect(await sessionCookie(context)).toBeUndefined();
    const me = await page.request.get('/api/v1/auth/me');
    expect(me.status()).toBe(401);
    await storageHoldsNoJwt(page);
  });

  expect(bearerRequests, 'no request carries Authorization: Bearer').toEqual([]);
});

test('cookie session: a token saved by the old build is upgraded once, then removed', async ({ page, context, request }) => {
  const { username, password } = credentials('t227up');
  const reg = await request.post(`${API_BASE}/api/v1/auth/register`, { data: { username, password } });
  expect(reg.status(), await reg.text()).toBe(201);
  const legacyToken = (await reg.json()).token;
  expect(legacyToken).toMatch(JWT_SHAPE);

  await page.goto('/', { waitUntil: 'load' });
  expect(await sessionCookie(context)).toBeUndefined();
  await page.evaluate((token) => localStorage.setItem('hcmc_auth_token', token), legacyToken);

  const authHeaders = [];
  page.on('request', (req) => {
    if (req.headers().authorization) authHeaders.push([new URL(req.url()).pathname, req.method()]);
  });
  const upgraded = page.waitForResponse((res) => res.url().endsWith('/api/v1/auth/session'));
  await page.reload({ waitUntil: 'load' });
  const upgrade = await upgraded;
  expect(upgrade.status()).toBe(200);
  expect(upgrade.request().headers().authorization).toBe(`Bearer ${legacyToken}`);

  await expect(page.getByRole('link', { name: username })).toBeVisible();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('hcmc_auth_token'))).toBeNull();
  const cookie = await sessionCookie(context);
  expect(cookie?.httpOnly).toBe(true);

  // A second reload signs in from the cookie only; the old token is never sent again.
  const me = page.waitForResponse((res) => res.url().endsWith('/api/v1/auth/me'));
  await page.reload({ waitUntil: 'load' });
  expect((await me).status()).toBe(200);
  await expect(page.getByRole('link', { name: username })).toBeVisible();
  expect(authHeaders).toEqual([['/api/v1/auth/session', 'POST']]);
  await storageHoldsNoJwt(page);
});
