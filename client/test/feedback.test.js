import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { adminTranslations, translateAdminKey } from '../src/admin/adminTranslations.js';
import { feedbackAdminLocales } from '../src/admin/feedbackAdminLocales.js';
import { feedbackTranslations } from '../src/i18n/feedbackTranslations.js';
import { adminApi } from '../src/lib/adminApi.js';
import { setUseBackend } from '../src/lib/api.js';
import {
  buildFeedbackPayload,
  COMMENT_MAX,
  draftKey,
  feedbackPagePath,
  ISSUE_CODES,
  normalizeDraft,
  OTHER_MAX,
  readDraft,
  saveDraft,
  submitFeedback
} from '../src/lib/feedback.js';
import { clearDeviceData } from '../src/lib/preferences.js';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '../src');
const readSrc = (path) => readFileSync(join(SRC, path), 'utf8');
const placeholders = (text) => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();

function memoryStorage() {
  const map = new Map();
  return {
    get length() { return map.size; },
    key: (index) => [...map.keys()][index] ?? null,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key)
  };
}

function reply(status, body = {}, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => headers[name] ?? null },
    json: async () => body
  };
}

function fakeFetch(...responses) {
  const calls = [];
  const impl = async (url, options) => {
    calls.push({ url, options, body: JSON.parse(options.body) });
    const next = responses[Math.min(calls.length, responses.length) - 1];
    if (next instanceof Error) throw next;
    return next;
  };
  return { impl, calls };
}

const tripPayload = buildFeedbackPayload({
  kind: 'trip',
  tripId: 'trip-1',
  draft: { rating: 4, issues: ['too_far'], reuse: 'yes', comment: '  Hơi xa  ' },
  pathname: '/trip/trip-1',
  lang: 'vi'
});

test('feedback copy exists in all 5 languages with the same keys and placeholders', () => {
  const reference = Object.keys(feedbackTranslations.vi).sort();
  assert.deepEqual(Object.keys(feedbackTranslations).sort(), ['en', 'ja', 'ko', 'vi', 'zh']);
  for (const [lang, dict] of Object.entries(feedbackTranslations)) {
    assert.deepEqual(Object.keys(dict).sort(), reference, lang);
    for (const key of reference) {
      assert.ok(dict[key].trim(), `${lang} ${key}`);
      assert.deepEqual(placeholders(dict[key]), placeholders(feedbackTranslations.vi[key]), `${lang} ${key}`);
    }
  }
  for (const code of ISSUE_CODES) assert.ok(reference.includes(`issue.${code}`), code);
});

test('the CRM Feedback page is translated beyond vi/en', () => {
  const keys = Object.keys(adminTranslations.en).filter(
    (key) => key.startsWith('admin.feedback.') || key === 'admin.nav.feedback' || key.endsWith('.feedback.update')
  );
  for (const lang of ['zh', 'ko', 'ja']) {
    assert.deepEqual(Object.keys(feedbackAdminLocales[lang]).sort(), [...keys].sort(), lang);
    for (const key of keys) {
      assert.deepEqual(placeholders(feedbackAdminLocales[lang][key]), placeholders(adminTranslations.en[key]), `${lang} ${key}`);
    }
  }
  assert.equal(translateAdminKey('ja', 'admin.nav.feedback'), 'ご意見');
  assert.equal(translateAdminKey('ja', 'admin.nav.users'), 'Users');
});

test('drafts survive a reload, drop junk and disappear with the other device data', () => {
  const storage = memoryStorage();
  const key = draftKey('trip', 'trip-1');
  assert.notEqual(key, draftKey('trip', 'trip-2'));
  const draft = { rating: 2, issues: ['slow', 'other'], other: 'Nút chia sẻ hỏng', reuse: 'no', comment: 'Chậm' };
  saveDraft(key, draft, storage);
  assert.deepEqual(readDraft(key, storage), draft);

  assert.deepEqual(normalizeDraft({ rating: 9, issues: ['nope', 'other'], other: 'b'.repeat(400), reuse: 'x', comment: 'a'.repeat(5000) }), {
    rating: null,
    issues: ['other'],
    other: 'b'.repeat(OTHER_MAX),
    reuse: null,
    comment: 'a'.repeat(COMMENT_MAX)
  });
  storage.setItem(key, '{broken');
  assert.equal(readDraft(key, storage).comment, '');

  saveDraft(key, draft, storage);
  assert.equal(clearDeviceData(storage, memoryStorage()), true);
  assert.equal(storage.getItem(key), null);

  saveDraft(key, draft, storage);
  saveDraft(key, normalizeDraft(null), storage);
  assert.equal(storage.getItem(key), null, 'an empty draft leaves nothing behind');
});

test('the reported page never carries a share token, trip id or payment id', () => {
  assert.equal(feedbackPagePath('/s/secret-token'), '/s/:token');
  assert.equal(feedbackPagePath('/trip/abc'), '/trip/:id');
  assert.equal(feedbackPagePath('/billing/checkout/pay_1'), '/billing/checkout/:id');
  assert.equal(feedbackPagePath('/plan'), '/plan');
  assert.equal(tripPayload.comment, 'Hơi xa');
  assert.equal(tripPayload.trip_id, 'trip-1');
});

test('submitFeedback sends the guest session and CSRF header, and maps failures to clear reasons', async (t) => {
  setUseBackend(true);
  t.after(() => setUseBackend(null));

  const ok = fakeFetch(reply(200, { id: 'f1' }));
  assert.deepEqual(await submitFeedback(tripPayload, { fetchImpl: ok.impl }), { id: 'f1' });
  assert.ok(ok.calls[0].url.endsWith('/api/v1/feedback'));
  assert.ok(ok.calls[0].options.headers['x-session-id']);
  assert.ok(ok.calls[0].options.headers['X-Requested-With']);

  const cases = [
    [reply(429, {}, { 'Retry-After': '17' }), 'rate_limited', 17],
    [reply(429), 'rate_limited', 60],
    [reply(503), 'waking', null],
    [reply(500), 'server', null],
    [reply(422), 'server', null],
    [new TypeError('Failed to fetch'), 'offline', null]
  ];
  for (const [response, reason, retryAfter] of cases) {
    const { impl, calls } = fakeFetch(response);
    await assert.rejects(submitFeedback(tripPayload, { fetchImpl: impl }), { reason, retryAfter });
    assert.equal(calls.length, 1, reason);
  }

  const hangs = (_url, { signal }) =>
    new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
  await assert.rejects(submitFeedback(tripPayload, { fetchImpl: hangs, timeoutMs: 5 }), { reason: 'waking' });
});

test('an expired session or a trip that is no longer theirs still delivers the words, as a guest', async (t) => {
  setUseBackend(true);
  t.after(() => setUseBackend(null));
  for (const status of [401, 404]) {
    const { impl, calls } = fakeFetch(reply(status), reply(200, { id: 'f2' }));
    await submitFeedback(tripPayload, { fetchImpl: impl });
    assert.equal(calls.length, 2);
    assert.equal(calls[1].options.credentials, 'omit');
    assert.equal(calls[1].body.trip_id, null);
    assert.equal(calls[1].body.comment, 'Hơi xa');
  }
});

test('adminApi reads, summarises, updates and exports feedback', async (t) => {
  setUseBackend(true);
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url: String(url), options });
    return { ...reply(200, { items: [], total: 0 }), text: async () => '{}' };
  };
  t.after(() => {
    globalThis.fetch = original;
    setUseBackend(null);
  });
  await adminApi.listFeedback({ issue: 'slow', rating: '', page: 2, page_size: 20 });
  await adminApi.getFeedbackSummary({ issue: 'slow', page: 2 });
  await adminApi.updateFeedback('f/1', { status: 'resolved', admin_note: 'ok' });
  assert.ok(calls[0].url.endsWith('/api/v1/admin/feedback?issue=slow&page=2&page_size=20'));
  assert.ok(calls[1].url.endsWith('/api/v1/admin/feedback/summary?issue=slow'));
  assert.ok(calls[2].url.endsWith('/api/v1/admin/feedback/f%2F1'));
  assert.equal(calls[2].options.method, 'PATCH');
  assert.deepEqual(JSON.parse(calls[2].options.body), { status: 'resolved', admin_note: 'ok' });
  assert.ok(adminApi.buildExportCsvUrl('feedback', { status: 'new' }).endsWith('/export/feedback.csv?status=new'));
});

let bundleDir;
after(() => bundleDir && rmSync(bundleDir, { recursive: true, force: true }));

test('form, footer and trip card render with native, labelled controls', async () => {
  bundleDir = mkdtempSync(join(tmpdir(), 'feedback-bundle-'));
  const outfile = join(bundleDir, 'bundle.mjs');
  const shared = new Set(['react', 'react/jsx-runtime', 'react-dom', 'react-router-dom', 'lucide-react', 'motion/react']);
  await build({
    stdin: {
      resolveDir: SRC,
      loader: 'jsx',
      contents: `
        export { default as FeedbackForm } from './components/feedback/FeedbackForm.jsx';
        export { default as TripFeedbackPrompt } from './components/feedback/TripFeedbackPrompt.jsx';
        export { default as SiteFooter } from './components/SiteFooter.jsx';
        export { I18nProvider } from './i18n/I18nContext.jsx';
        export { AuthProvider } from './context/AuthContext.jsx';
        export { PreferencesProvider } from './context/PreferencesContext.jsx';
      `
    },
    outfile,
    bundle: true,
    format: 'esm',
    platform: 'node',
    jsx: 'automatic',
    logLevel: 'silent',
    plugins: [{
      name: 'share-react',
      setup: (b) => b.onResolve({ filter: /^[^./]/ }, ({ path }) =>
        shared.has(path) ? { path: import.meta.resolve(path), external: true } : null)
    }]
  });
  const ui = await import(pathToFileURL(outfile).href);
  const h = React.createElement;
  const originalError = console.error;
  console.error = () => {};
  const render = (element) =>
    renderToStaticMarkup(
      h(ui.PreferencesProvider, null, h(ui.I18nProvider, null, h(ui.AuthProvider, null, h(MemoryRouter, null, element))))
    );
  try {
    const general = render(h(ui.FeedbackForm));
    assert.equal(general.match(/type="radio"/g).length, 5);
    assert.equal(general.match(/type="checkbox"/g).length, ISSUE_CODES.length);
    assert.match(general, /<textarea[^>]*maxLength="1000"/i);
    assert.match(general, /role="alert"/);
    assert.doesNotMatch(general, /type="email"/);

    const trip = render(h(ui.FeedbackForm, { kind: 'trip', tripId: 'trip-1' }));
    assert.equal(trip.match(/type="radio"/g).length, 5, 'the trip card opens with the stars only');
    assert.doesNotMatch(trip, /type="checkbox"|<textarea/);

    assert.doesNotMatch(render(h(ui.TripFeedbackPrompt, { tripId: 'trip-1' })), /<section/, 'hidden until the plan was viewed');
    assert.match(render(h(ui.SiteFooter)), /<button[^>]*aria-haspopup="dialog"/);
  } finally {
    console.error = originalError;
  }
});

test('the form, its copy and styles stay out of the first bundle', () => {
  for (const file of ['App.jsx', 'components/FooterLayout.jsx', 'components/QuickSettingsMenu.jsx', 'components/feedback/FeedbackHost.jsx', 'lib/feedbackEntry.js']) {
    assert.doesNotMatch(
      readSrc(file),
      /from ['"][^'"]*(?:FeedbackDialog|FeedbackForm|feedbackTranslations|lib\/feedback\.js|useFeedbackText)/,
      file
    );
  }
  assert.match(readSrc('components/feedback/FeedbackHost.jsx'), /import\('\.\/FeedbackDialog\.jsx'\)/);
});
