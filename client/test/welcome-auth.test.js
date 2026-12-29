import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { dismissAuth, shouldWelcome } from '../src/lib/welcomeAuth.js';

const guest = { pathname: '/', loading: false, user: null, isAuthOpen: false };

test('welcome requires a ready guest on an eligible route', () => {
  assert.equal(shouldWelcome(guest), true);
  for (const change of [
    { loading: true }, { user: { id: 1 } }, { isAuthOpen: true },
    ...['/s/demo', '/forgot-password/', '/reset-password'].map(pathname => ({ pathname }))
  ]) assert.equal(shouldWelcome({ ...guest, ...change }), false);
});

test('welcome dismissal expires exactly seven days later; manual dismissal writes nothing', () => {
  const records = new Map();
  const storage = { getItem: key => records.get(key), setItem: (key, value) => records.set(key, value) };
  let closed = 0;
  const close = () => { closed++; };
  dismissAuth('default', close, { storage, now: 0 });
  assert.equal(records.size, 0);
  dismissAuth('welcome', close, { storage, now: 0 });
  const expiry = 7 * 86400000;
  assert.equal(JSON.parse(records.get('hcmc_skip:welcome_auth')).until, expiry);
  assert.equal(shouldWelcome(guest, { storage, now: expiry - 1 }), false);
  assert.equal(shouldWelcome(guest, { storage, now: expiry }), true);
  assert.equal(closed, 2);
});

test('the welcome prompt never covers a saved trip while offline (T-269)', (t) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  t.after(() => original ? Object.defineProperty(globalThis, 'navigator', original) : delete globalThis.navigator);
  const state = { pathname: '/trip/1', user: null, loading: false, isAuthOpen: false };
  for (const [onLine, expected] of [[false, false], [true, true]]) {
    Object.defineProperty(globalThis, 'navigator', { value: { onLine }, configurable: true });
    assert.equal(shouldWelcome(state), expected);
  }
});

test('the web font stylesheet is readable by the service worker, so offline pages keep the font (T-269)', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /<link\s+href="https:\/\/fonts\.googleapis\.com[^>]*crossorigin="anonymous"/);
});
