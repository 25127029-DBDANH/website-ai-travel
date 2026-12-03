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
