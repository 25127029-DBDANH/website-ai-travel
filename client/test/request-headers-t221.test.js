import test from 'node:test';
import assert from 'node:assert/strict';

const store = new Map();
globalThis.localStorage ??= {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
  clear: () => store.clear()
};

const { api, setUseBackend, warmBackend } = await import('../src/lib/api.js');

function captureFetch(t) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    calls.push({ url: String(url), init });
    return { ok: true, status: 200, json: async () => ({ results: [], total: 0 }) };
  });
  return calls;
}

function headerNames(init) {
  return Object.keys(init?.headers || {}).map((name) => name.toLowerCase());
}

test('T-221: GET requests carry no Content-Type, so a public read has no CORS preflight', async (t) => {
  setUseBackend(true);
  t.after(() => setUseBackend(null));
  const calls = captureFetch(t);

  await api.getPlaceDetail('abc');
  await api.searchPlaces({ q: 'phở', limit: 5 });

  assert.ok(calls.length >= 2);
  for (const call of calls) {
    assert.equal(call.init.method ?? 'GET', 'GET');
    assert.ok(!headerNames(call.init).includes('content-type'), `${call.url} sent Content-Type`);
    assert.equal(call.init.body, undefined);
  }
});

test('T-221: requests with a JSON body still declare Content-Type', async (t) => {
  setUseBackend(true);
  t.after(() => setUseBackend(null));
  const calls = captureFetch(t);

  await api.login({ username: 'qa', password: 'Password123!' }).catch(() => {});
  const post = calls.find((call) => call.init.method === 'POST');
  assert.ok(post, 'login must POST');
  assert.equal(post.init.headers['Content-Type'], 'application/json');
});

test('T-221: warmBackend pings the proxied API once, without headers', async () => {
  setUseBackend(true);
  const calls = [];
  const fakeFetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return { ok: true };
  };
  assert.equal(warmBackend(fakeFetch), true);
  assert.equal(warmBackend(fakeFetch), false, 'only the first focus pings');
  await new Promise((resolve) => setTimeout(resolve, 0));
  setUseBackend(null);
  assert.equal(calls.length, 1);
  // T-227: only /api/* reaches Render through the Vercel proxy, so the ping stays under /api.
  assert.equal(calls[0].url, '/api/v1/auth/config');
  assert.deepEqual(headerNames(calls[0].init), []);
});
