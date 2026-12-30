import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

function memoryStorage() {
  const store = new Map();
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear()
  };
}

globalThis.localStorage = memoryStorage();

const { api, API_BASE, API_CREDENTIALS, ApiError, resolveApiBase, setUseBackend } = await import('../src/lib/api.js');
const { withCsrfHeader } = await import('../src/lib/auth.js');
const { restoreSession } = await import('../src/lib/session.js');
const { fetchDayRoute } = await import('../src/lib/routeApi.js');

function withEnv(run) {
  const originalFetch = globalThis.fetch;
  const originalWindow = globalThis.window;
  const storage = memoryStorage();
  const events = [];
  globalThis.localStorage = storage;
  globalThis.window = { localStorage: storage, dispatchEvent: (e) => events.push(e.type) };
  setUseBackend(true);
  return Promise.resolve()
    .then(() => run({ storage, events }))
    .finally(() => {
      globalThis.fetch = originalFetch;
      if (originalWindow === undefined) delete globalThis.window;
      else globalThis.window = originalWindow;
      setUseBackend(null);
    });
}

function captureFetch(respond = () => ({ ok: true, status: 200, json: async () => ({}) })) {
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    return respond(String(url), options);
  };
  return calls;
}

test('T-227: the API is same-origin by default; only an explicit absolute VITE_API_ORIGIN changes it', () => {
  assert.equal(API_BASE, '');
  assert.equal(API_CREDENTIALS, 'same-origin');
  assert.equal(resolveApiBase({}), '');
  assert.equal(resolveApiBase({ VITE_API_BASE: 'https://website-ai-travel.onrender.com' }), '');
  assert.equal(resolveApiBase({ VITE_API_ORIGIN: 'http://127.0.0.1:8000/api/v1' }), 'http://127.0.0.1:8000');
  assert.equal(resolveApiBase({ VITE_API_ORIGIN: '/api' }), '');
  assert.equal(resolveApiBase({ VITE_API_ORIGIN: 'javascript:alert(1)' }), '');
});

test('T-227: withCsrfHeader marks only state-changing methods', () => {
  for (const method of ['POST', 'put', 'PATCH', 'DELETE']) {
    assert.equal(withCsrfHeader(method, {})['X-Requested-With'], 'saigonguide', method);
  }
  for (const method of ['GET', 'HEAD', 'OPTIONS', undefined]) {
    assert.deepEqual(withCsrfHeader(method, {}), {}, String(method));
  }
});

test('T-227: writes send X-Requested-With, reads do not, and no request sends Authorization', async () => {
  await withEnv(async ({ storage }) => {
    // Even with a pre-cookie token left in storage, normal requests never forward it.
    storage.setItem('hcmc_auth_token', 'legacy-jwt');
    const calls = captureFetch(() => ({ ok: true, status: 200, json: async () => ({ companion: {} }) }));
    await api.getTripCompanion('abc');
    await api.updateTripCompanion('abc', { packing: ['1'] });
    await api.login({ username: 'qa_user', password: 'Password123!' });
    assert.equal(calls.length, 3);
    const [read, patch, login] = calls;
    assert.equal(read.url, '/api/v1/trips/abc/companion');
    assert.equal(read.options.headers['X-Requested-With'], undefined);
    assert.equal(patch.options.method, 'PATCH');
    assert.equal(patch.options.headers['X-Requested-With'], 'saigonguide');
    assert.equal(login.options.headers['X-Requested-With'], 'saigonguide');
    for (const call of calls) {
      assert.equal('Authorization' in call.options.headers, false, call.url);
      assert.equal(call.options.credentials, 'same-origin');
    }
    assert.equal(storage.getItem('hcmc_auth_token'), 'legacy-jwt', 'only restoreSession consumes the old token');
  });
});

test('T-227: AI and route POSTs carry the CSRF header too (cookie present => backend checks it)', async () => {
  await withEnv(async () => {
    const calls = captureFetch(() => ({ ok: true, status: 200, json: async () => ({ concept: {} }) }));
    await api.suggestTripConcept({ days: 1 });
    await fetchDayRoute([{ lat: 10.77, lng: 106.7 }, { lat: 10.78, lng: 106.71 }], 'walk');
    assert.equal(calls.length, 2);
    for (const call of calls) {
      assert.equal(call.options.method, 'POST');
      assert.equal(call.options.headers['X-Requested-With'], 'saigonguide', call.url);
      assert.equal('Authorization' in call.options.headers, false);
    }
    assert.equal(calls[1].url, '/api/v1/geo/route');
  });
});

test('T-227: logout POSTs /auth/logout with the CSRF header and resolves null on 204', async () => {
  await withEnv(async () => {
    const calls = captureFetch(() => ({ ok: true, status: 204, json: async () => { throw new SyntaxError('empty'); } }));
    assert.equal(await api.logout(), null);
    assert.equal(calls[0].url, '/api/v1/auth/logout');
    assert.equal(calls[0].options.method, 'POST');
    assert.equal(calls[0].options.headers['X-Requested-With'], 'saigonguide');
  });
});

test('T-227: upgradeSession is the one request that sends the old Bearer token', async () => {
  await withEnv(async () => {
    const calls = captureFetch(() => ({ ok: true, status: 200, json: async () => ({ user: { id: 7 } }) }));
    const data = await api.upgradeSession('  legacy-jwt  ');
    assert.deepEqual(data, { user: { id: 7 } });
    assert.equal(calls[0].url, '/api/v1/auth/session');
    assert.equal(calls[0].options.method, 'POST');
    assert.equal(calls[0].options.headers.Authorization, 'Bearer legacy-jwt');
    assert.equal(calls[0].options.headers['X-Requested-With'], 'saigonguide');
    await assert.rejects(() => api.upgradeSession(''), (err) => err instanceof ApiError && err.status === 401);
    assert.equal(calls.length, 1);
  });
});

function fakeClient({ upgrade, me }) {
  const log = [];
  return {
    log,
    upgradeSession: async (token) => {
      log.push(['upgrade', token]);
      return upgrade();
    },
    getMe: async () => {
      log.push(['me']);
      return me();
    }
  };
}

const httpError = (status) => new ApiError('x', 'X', status);

test('T-227 restoreSession: an old token becomes a cookie once, then the key is gone', async () => {
  await withEnv(async ({ storage }) => {
    storage.setItem('hcmc_auth_token', 'legacy-jwt');
    const client = fakeClient({ upgrade: async () => ({ user: { id: 1 } }), me: async () => ({ user: { id: 2 } }) });
    assert.deepEqual(await restoreSession(client), { id: 1 });
    assert.deepEqual(client.log, [['upgrade', 'legacy-jwt']], 'no extra /auth/me after a successful upgrade');
    assert.equal(storage.getItem('hcmc_auth_token'), null);
  });
});

test('T-227 restoreSession: a rejected old token (401/403) is removed and /auth/me decides', async () => {
  for (const status of [401, 403]) {
    await withEnv(async ({ storage }) => {
      storage.setItem('hcmc_auth_token', 'expired-jwt');
      const client = fakeClient({ upgrade: async () => { throw httpError(status); }, me: async () => { throw httpError(401); } });
      assert.equal(await restoreSession(client), null);
      assert.deepEqual(client.log, [['upgrade', 'expired-jwt'], ['me']]);
      assert.equal(storage.getItem('hcmc_auth_token'), null, String(status));
    });
  }
});

test('T-227 restoreSession: a network or server error keeps the old token for the next visit', async () => {
  for (const status of [0, 503]) {
    await withEnv(async ({ storage }) => {
      storage.setItem('hcmc_auth_token', 'legacy-jwt');
      const client = fakeClient({ upgrade: async () => { throw httpError(status); }, me: async () => { throw httpError(status); } });
      await assert.rejects(() => restoreSession(client));
      assert.equal(storage.getItem('hcmc_auth_token'), 'legacy-jwt', String(status));
    });
  }
});

test('T-227 restoreSession: a browser that never signed in makes no request (no console 401)', async () => {
  await withEnv(async () => {
    const client = fakeClient({ upgrade: async () => assert.fail('no token'), me: async () => assert.fail('no hint') });
    assert.equal(await restoreSession(client), null);
    assert.deepEqual(client.log, []);
  });
});

test('T-227 restoreSession: with the session hint, /auth/me answers (401 = guest)', async () => {
  await withEnv(async ({ storage }) => {
    storage.setItem('hcmc_session_hint', '1');
    const signedIn = fakeClient({ upgrade: async () => assert.fail('no token, no upgrade'), me: async () => ({ user: { id: 3 } }) });
    assert.deepEqual(await restoreSession(signedIn), { id: 3 });
    const guest = fakeClient({ upgrade: async () => assert.fail('no token, no upgrade'), me: async () => { throw httpError(401); } });
    assert.equal(await restoreSession(guest), null);
  });
});

test('T-227: a guest 401 at start-up stays silent; a 401 after sign-in reports the expired session', async () => {
  await withEnv(async ({ storage, events }) => {
    captureFetch(() => ({ ok: false, status: 401, json: async () => ({ detail: 'AUTH_REQUIRED' }) }));
    await assert.rejects(() => api.getMe(), (err) => err.status === 401);
    assert.deepEqual(events, []);
    storage.setItem('hcmc_session_hint', '1');
    await assert.rejects(() => api.getMe(), (err) => err.status === 401);
    assert.deepEqual(events, ['hcmc-auth-expired']);
    assert.equal(storage.getItem('hcmc_session_hint'), null);
  });
});

test('T-227: mock mode mirrors the cookie API (guest until login, logout ends it)', async () => {
  await withEnv(async () => {
    setUseBackend(false);
    await assert.rejects(() => api.getMe(), (err) => err.status === 401);
    await api.login({ username: 'mock_cookie' });
    assert.equal((await api.getMe()).user.username, 'mock_cookie');
    await api.logout();
    await assert.rejects(() => api.getMe(), (err) => err.status === 401);
  });
});

test('T-227: client source never writes the JWT to storage nor builds a Bearer header outside upgradeSession', () => {
  const srcDir = fileURLToPath(new URL('../src/', import.meta.url));
  const files = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.(jsx?|mjs)$/.test(name)) files.push(full);
    }
  };
  walk(srcDir);
  const bearer = [];
  for (const file of files) {
    const src = readFileSync(file, 'utf8');
    assert.equal(/setItem\(\s*(LEGACY_TOKEN_KEY|['"]hcmc_auth_token['"])/.test(src), false, `${file} stores the JWT`);
    if (/Bearer \$\{/.test(src)) bearer.push(file);
  }
  assert.deepEqual(
    bearer.map((f) => f.slice(srcDir.length)).sort(),
    ['lib/api.js', 'lib/googleCalendar.js']
  );
  const apiSrc = readFileSync(join(srcDir, 'lib/api.js'), 'utf8');
  assert.equal(apiSrc.match(/Bearer \$\{/g).length, 1, 'only upgradeSession sends Bearer to our backend');
  const gcalSrc = readFileSync(join(srcDir, 'lib/googleCalendar.js'), 'utf8');
  assert.equal(gcalSrc.match(/Bearer \$\{/g).length, 1, 'googleCalendar sends Bearer only to Google Calendar API');
  assert.ok(
    gcalSrc.includes("url.startsWith('https://www.googleapis.com/calendar/v3/')"),
    'googleCalendar must pin Bearer header strictly to https://www.googleapis.com/calendar/v3/'
  );
});
