import assert from 'node:assert/strict';
import test from 'node:test';
import { MUTE_KEY, settingsPlatform, startLocationReminders } from '../src/lib/locationPermission.js';

function storage() {
  const items = new Map();
  return { getItem: key => items.get(key) ?? null, setItem: (key, value) => items.set(key, value) };
}

function environment(t, initial = 'prompt') {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const requests = [];
  const status = { state: initial };
  const host = Object.assign(new EventTarget(), {
    navigator: {
      permissions: { query: async () => status },
      geolocation: { getCurrentPosition: (success, fail, options) => requests.push({ success, fail, options }) }
    },
    sessionStorage: storage(), localStorage: storage(), isSecureContext: true,
    setTimeout, clearTimeout
  });
  const messages = [];
  const ui = { show: value => messages.push(value), canShow: () => true, isInteracting: () => false };
  const start = () => startLocationReminders(host, ui);
  const tick = ms => t.mock.timers.tick(ms);
  return { host, status, requests, messages, ui, start, tick };
}

// Flush the deferred mount and the Promise from permissions.query.
const settle = () => new Promise(resolve => setImmediate(resolve));

test('asks once in StrictMode, even if the native prompt stays pending, and caps actual displays across reloads', async t => {
  const { start, messages, requests, tick } = environment(t);
  start().stop();
  const first = start();
  await settle();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].options.enableHighAccuracy, false);
  assert.equal(requests[0].options.timeout, 10_000);
  tick(29_999);
  assert.deepEqual(messages, []);
  tick(1);
  assert.deepEqual(messages, ['prompt']);
  first.dismiss();
  tick(30_000);
  assert.deepEqual(messages, ['prompt', null, 'prompt']);
  first.stop();
  const second = start();
  await settle();
  requests.at(-1).fail({ code: 1 }); // dismissed, permissions.query still says prompt
  tick(30_000);
  second.dismiss();
  tick(120_000);
  assert.deepEqual(messages, ['prompt', null, 'prompt', null, 'prompt', null]);
});

test('known denial never requests again, explains settings, and grant immediately clears the toast and timer', async t => {
  const { start, messages, requests, status, tick } = environment(t, 'denied');
  const flow = start();
  await settle();
  tick(30_000);
  flow.request();
  assert.deepEqual(messages, ['denied', 'settings']);
  assert.equal(requests.length, 0);
  status.state = 'granted';
  status.onchange();
  tick(120_000);
  assert.deepEqual(messages, ['denied', 'settings', null]);
  assert.equal(status.onchange, null);
});

test('without Permissions API, callbacks distinguish denial and successful retry', async t => {
  const { host, start, messages, requests, tick } = environment(t);
  delete host.navigator.permissions;
  const flow = start();
  await settle();
  requests[0].fail({ code: 1 });
  tick(30_000);
  assert.deepEqual(messages, ['denied']);
  flow.request();
  requests[1].fail({ code: 1 });
  assert.equal(messages.at(-1), 'denied');
  flow.request();
  requests[2].success();
  requests[0].fail({ code: 1 });
  tick(90_000);
  assert.deepEqual(messages, ['denied', 'denied', null]);
});

test('ignores stale callbacks after a permission change, including a late position error', async t => {
  const { start, messages, requests, status, tick } = environment(t);
  start();
  await settle();
  status.state = 'granted';
  status.onchange();
  requests[0].fail({ code: 1 });
  tick(30_000);
  assert.deepEqual(messages, []);
});

test('a rejected Permissions query and unavailable storage still allow a local opt-out', async t => {
  const { host, start, messages, requests, tick } = environment(t);
  host.navigator.permissions.query = async () => { throw new TypeError(); };
  for (const name of ['localStorage', 'sessionStorage']) {
    Object.defineProperty(host, name, { get() { throw new Error('Storage blocked'); } });
  }
  const flow = start();
  await settle();
  requests[0].fail({ code: 3 });
  tick(30_000);
  flow.mute();
  tick(90_000);
  assert.deepEqual(messages, ['prompt', null]);
});

test('mute persists into a fresh session and a storage event immediately closes another tab', async t => {
  const { host, start, messages, requests, tick } = environment(t);
  const first = start();
  start();
  await settle();
  tick(30_000);
  first.mute();
  assert.equal(host.localStorage.getItem(MUTE_KEY), '1');
  host.dispatchEvent(Object.assign(new Event('storage'), { key: MUTE_KEY, newValue: '1' }));
  host.sessionStorage = storage();
  start();
  await settle();
  tick(90_000);
  assert.deepEqual(messages, ['prompt', 'prompt', null, null]);
  assert.equal(requests.length, 2);
});

for (const scenario of ['insecure', 'unsupported', 'granted']) {
  test(scenario + ' causes no prompt or reminders', async t => {
    const { host, start, messages, requests, tick } = environment(t, scenario === 'granted' ? 'granted' : 'prompt');
    if (scenario === 'insecure') host.isSecureContext = false;
    if (scenario === 'unsupported') delete host.navigator.geolocation;
    start();
    await settle();
    tick(90_000);
    assert.deepEqual(requests, []);
    assert.deepEqual(messages, []);
  });
}

test('hidden tabs and modals spend no reminders, keyboard interaction keeps actions available', async t => {
  const { ui, start, messages, tick } = environment(t, 'denied');
  let available = false;
  let interacting = true;
  ui.canShow = () => available;
  ui.isInteracting = () => interacting;
  start();
  await settle();
  tick(30_000);
  assert.deepEqual(messages, []);
  available = true;
  tick(30_000);
  tick(20_000);
  assert.deepEqual(messages, ['denied']);
  interacting = false;
  tick(3000);
  tick(7000);
  assert.deepEqual(messages, ['denied', null, 'denied']);
});

test('settings guidance selects the device, including iPad in desktop mode', () => {
  for (const [userAgent, maxTouchPoints, expected] of [
    ['iPhone', 0, 'ios'], ['Macintosh', 5, 'ios'], ['Android', 1, 'android'], ['Macintosh', 0, 'desktop']
  ]) assert.equal(settingsPlatform({ userAgent, maxTouchPoints }), expected);
});
