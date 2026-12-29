// T-263: a banned session ends once without looping, and the admin picks and counts recipients safely.
import assert from 'node:assert/strict';
import test from 'node:test';

function memoryStorage() {
  const store = new Map();
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k)
  };
}
globalThis.localStorage = memoryStorage();

const { ACCOUNT_BANNED_EVENT, ACCOUNT_BANNED_KEY, api, request, setUseBackend } = await import('../src/lib/api.js');
const { translateApiError } = await import('../src/lib/errors.js');
const { buildFeedbackPayload, draftKey, normalizeDraft, readDraft, saveDraft, submitFeedback } = await import('../src/lib/feedback.js');
const { adminApi } = await import('../src/lib/adminApi.js');
const { feedbackTranslations } = await import('../src/i18n/feedbackTranslations.js');
const { translations } = await import('../src/i18n/translations.js');
const recipients = await import('../src/admin/lib/recipients.js');

const json = (status, body = {}) =>
  new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const BANNED = { detail: 'AUTH_ACCOUNT_BANNED', ban_reason: 'Gửi quảng cáo' };

/** A tiny server: `cookie` decides whether session requests are refused as banned. */
async function withServer(options, run) {
  const saved = { fetch: globalThis.fetch, window: globalThis.window, storage: globalThis.localStorage };
  const state = { cookie: true, logoutWorks: true, calls: [], announced: [], stored: [], ...options };
  const storage = memoryStorage();
  const setItem = storage.setItem;
  storage.setItem = (key, value) => {
    if (key === ACCOUNT_BANNED_KEY) state.stored.push(value);
    setItem(key, value);
  };
  storage.setItem('hcmc_session_hint', '1');
  globalThis.localStorage = storage;
  globalThis.window = {
    localStorage: storage,
    dispatchEvent: (event) => event.type === ACCOUNT_BANNED_EVENT && state.announced.push(event.detail.reason)
  };
  globalThis.fetch = async (url, init = {}) => {
    const path = String(url).replace(/^https?:\/\/[^/]+/, '');
    state.calls.push(`${init.method || 'GET'} ${path}`);
    if (path === '/api/v1/auth/logout') {
      if (!state.logoutWorks) throw new TypeError('Failed to fetch');
      state.cookie = false;
      return json(200, { ok: true });
    }
    if (path === '/api/v1/auth/login') return json(403, BANNED);
    const refused = state.cookie && init.credentials !== 'omit';
    await new Promise((resolve) => setTimeout(resolve, path.includes('slow') ? 20 : 1));
    return refused ? json(403, BANNED) : json(200, { path });
  };
  setUseBackend(true);
  try {
    await run(state);
  } finally {
    // The module remembers an unfinished announcement: let a clean logout reset it.
    if (!state.logoutWorks) {
      state.logoutWorks = true;
      await request('GET', '/api/v1/reset').catch(() => {});
    }
    setUseBackend(null);
    globalThis.fetch = saved.fetch;
    globalThis.localStorage = saved.storage;
    if (saved.window === undefined) delete globalThis.window;
    else globalThis.window = saved.window;
  }
}
const count = (state, line) => state.calls.filter((call) => call === line).length;

test('several requests refused together: one announcement, one logout, reads carry on as a guest', async () => {
  await withServer({}, async (state) => {
    const results = await Promise.all(['/api/v1/trips', '/api/v1/notifications', '/api/v1/slow'].map((path) => request('GET', path)));
    assert.deepEqual(results.map((res) => res.path), ['/api/v1/trips', '/api/v1/notifications', '/api/v1/slow']);
    assert.deepEqual(state.announced, ['Gửi quảng cáo']);
    assert.equal(count(state, 'POST /api/v1/auth/logout'), 1);
    assert.deepEqual(state.stored, [JSON.stringify({ reason: 'Gửi quảng cáo' })], 'other tabs are told once');
    assert.equal(globalThis.localStorage.getItem(ACCOUNT_BANNED_KEY), null);
    assert.notEqual(globalThis.localStorage.getItem('hcmc_session_hint'), '1');
  });
});

test('a write is refused, not silently repeated as a guest', async () => {
  await withServer({}, async (state) => {
    await assert.rejects(request('POST', '/api/v1/trips', {}), { code: 'AUTH_ACCOUNT_BANNED', banReason: 'Gửi quảng cáo' });
    assert.equal(count(state, 'POST /api/v1/trips'), 1);
  });
});

test('when the cookie cannot be cleared there is no loop and no second announcement', async () => {
  await withServer({ logoutWorks: false }, async (state) => {
    for (let i = 0; i < 3; i += 1) {
      await assert.rejects(request('GET', '/api/v1/trips'), { code: 'AUTH_ACCOUNT_BANNED' });
    }
    assert.equal(count(state, 'GET /api/v1/trips'), 3, 'one try per call');
    assert.equal(state.announced.length, 1);
    assert.equal(globalThis.localStorage.getItem('hcmc_session_hint'), '1', 'the next visit tries again');
  });
});

test('a banned sign-in is a form error: no logout, no announcement', async () => {
  await withServer({ cookie: false }, async (state) => {
    await assert.rejects(api.login({ username: 'a', password: 'b' }), (err) => {
      const t = (key, values) => translations.vi[key].replace('{reason}', values?.reason ?? '');
      assert.match(translateApiError(t, err), /đã bị khoá.*Lý do: Gửi quảng cáo$/);
      return true;
    });
    assert.equal(count(state, 'POST /api/v1/auth/logout'), 0);
    assert.deepEqual(state.announced, []);
  });
});

test('feedback from a banned account still arrives, as a guest', async () => {
  await withServer({}, async (state) => {
    const payload = buildFeedbackPayload({ kind: 'trip', draft: normalizeDraft({ rating: 3 }), lang: 'vi', pathname: '/', tripId: 't1' });
    await submitFeedback(payload);
    assert.equal(count(state, 'POST /api/v1/feedback'), 2);
    assert.equal(state.announced.length, 1);
  });
});

test('"Something else": sent only while ticked, but the words stay in the draft', () => {
  const build = (draft) => buildFeedbackPayload({ kind: 'general', draft: normalizeDraft(draft), lang: 'vi', pathname: '/' });
  assert.equal(build({ issues: ['other'], other: '  Nút hỏng  ' }).other_detail, 'Nút hỏng');
  assert.equal(build({ issues: ['other'], other: '   ' }).other_detail, null);
  assert.equal(build({ issues: ['slow'], other: 'Nút hỏng' }).other_detail, null);

  const storage = memoryStorage();
  const key = draftKey('general');
  saveDraft(key, normalizeDraft({ issues: [], other: 'Nút hỏng' }), storage);
  assert.equal(readDraft(key, storage).other, 'Nút hỏng');
});

test('the letter keeps the approved Vietnamese words', () => {
  const vi = feedbackTranslations.vi;
  assert.deepEqual(
    ['greeting', 'thanks', 'who', 'ask', 'wish', 'bye', 'sign'].map((name) => vi[`letter.${name}`]),
    [
      'Bạn thân mến,',
      'Cảm ơn bạn đã dành thời gian cho SG Guide.',
      'Tụi mình là một nhóm sinh viên. Khi làm trang này, tụi mình chỉ mong bạn bớt phải ngồi dò từng quán, từng con đường, để dành thời gian đó mà đi.',
      'Nếu lịch có chỗ chưa vừa ý, một quán đã đóng cửa hay một chặng xa hơn bạn nghĩ, hãy kể cho tụi mình. Góp ý của bạn là cách SG Guide tốt lên.',
      'Chúc bạn có những ngày Sài Gòn thật vui: một ly cà phê đúng gu, một con hẻm tình cờ, và một bữa ăn muốn quay lại.',
      'Hẹn gặp bạn ở chuyến sau.',
      'Nhóm làm SG Guide'
    ]
  );
});

test('picking people and groups: no duplicates, and a group stays a group only while untouched', () => {
  const { addGroup, addPeople, NO_RECIPIENTS, removePerson, toTarget } = recipients;
  const users = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  const group = addGroup(NO_RECIPIENTS, { q: '@gmail.com', users, total: 3 });
  assert.deepEqual(toTarget('selected', group), { mode: 'search', q: '@gmail.com' });
  assert.deepEqual(toTarget('selected', removePerson(group, 'b')), { mode: 'selected', user_ids: ['a', 'c'] });
  assert.equal(addPeople(group, [{ id: 'a' }]), group, 'adding someone already chosen changes nothing');

  const mixed = addGroup(addPeople(NO_RECIPIENTS, [{ id: 'z' }, { id: 'a' }]), { q: 'x', users, total: 3 });
  assert.deepEqual(toTarget('selected', mixed), { mode: 'selected', user_ids: ['z', 'a', 'b', 'c'] });
  assert.equal(addGroup(NO_RECIPIENTS, { q: 'x', users, total: 4 }).group, null, 'an incomplete list is not the group');
  assert.deepEqual(toTarget('accounts', group), { mode: 'all' });
});

test('loadMatches reads every page once', async () => {
  const all = Array.from({ length: 230 }, (_, i) => ({ id: `u${i}` }));
  const pages = [];
  const listUsers = async ({ page, page_size: size, sort }) => {
    pages.push(page);
    assert.equal(sort, 'created_at');
    return { total: all.length, items: all.slice((page - 1) * size, page * size) };
  };
  const { users, total } = await recipients.loadMatches(listUsers, 'u');
  assert.equal(users.length, 230);
  assert.equal(total, 230);
  assert.deepEqual(pages, [1, 2, 3]);
});

test('a failed send is retried only when that cannot deliver twice', () => {
  const { classifySendError } = recipients;
  assert.equal(classifySendError({ code: 'NETWORK_ERROR', status: 0 }), 'unknown');
  assert.equal(classifySendError({ status: 502 }), 'unknown');
  assert.equal(classifySendError({ status: 409, code: 'ADMIN_RECIPIENT_COUNT_CHANGED' }), 'changed');
  assert.equal(classifySendError({ status: 409, code: 'ADMIN_REQUEST_KEY_CONFLICT' }), 'already');
  assert.equal(classifySendError({ status: 422, code: 'ADMIN_NO_RECIPIENTS' }), 'nobody');
  assert.equal(classifySendError({ status: 422 }), 'refused');
});

test('admin API: send, delete, ban and unban use the T-261 contract', async () => {
  const saved = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push([init.method, String(url).replace(/^.*\/api\/v1/, ''), init.body ? JSON.parse(init.body) : null]);
    return json(init.method === 'DELETE' ? 204 : 200, {});
  };
  setUseBackend(true);
  try {
    await adminApi.sendNotification({ recipients: { mode: 'all' }, title: 'T', body: 'B', requestKey: 'k', expectedCount: 4 });
    await adminApi.deleteNotification('n/1');
    await adminApi.setUserBan('u1', { banned: true, reason: ' spam ' });
    await adminApi.setUserBan('u1', { banned: false, reason: 'ignored' });
  } finally {
    globalThis.fetch = saved;
    setUseBackend(null);
  }
  assert.deepEqual(calls, [
    ['POST', '/admin/notifications', { recipients: { mode: 'all' }, title: 'T', body: 'B', link: null, request_key: 'k', expected_count: 4 }],
    ['DELETE', '/admin/notifications/n%2F1', null],
    ['PATCH', '/admin/users/u1/ban', { banned: true, reason: 'spam' }],
    ['PATCH', '/admin/users/u1/ban', { banned: false }]
  ]);
});
