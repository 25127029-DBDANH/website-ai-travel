import assert from 'node:assert/strict';
import test from 'node:test';
import { arrivalState, formatDistanceVi, haversineMeters } from '../src/lib/geo.js';
import { createArrivalNotifier, watchVisiblePosition } from '../src/hooks/useArrivalCheck.js';

const target = { lat: 0, lng: 0 };
const north = (meters, accuracy) => ({ lat: meters / 6_371_000 * 180 / Math.PI, lng: 0, accuracy });

test('distance and the 100 m arrival boundary include the GPS accuracy circle', () => {
  assert.ok(Math.abs(haversineMeters(north(350, 5), target) - 350) < 0.001);
  assert.equal(arrivalState({ position: { ...target, accuracy: 100 }, target }), 'arrived');
  assert.equal(arrivalState({ position: north(80, 10), target }), 'arrived');
  assert.equal(arrivalState({ position: north(95, 10), target }), 'near');
  assert.equal(arrivalState({ position: north(105, 10), target }), 'near');
  assert.equal(arrivalState({ position: north(111, 10), target }), 'far');
  assert.equal(arrivalState({ position: north(111, 10), target, radius: 150 }), 'arrived');
  assert.equal(arrivalState({ position: north(250, 200), target }), 'near');
});

test('missing coordinates and unreliable accuracy leave the arrival unknown', () => {
  for (const accuracy of [201, undefined, null, NaN, -1]) {
    assert.equal(arrivalState({ position: { ...target, accuracy }, target }), 'unknown');
  }
  for (const bad of [null, {}, { lat: 0 }, { lng: 0 }, { lat: null, lng: 0 }, { lat: ' ', lng: 0 }, { lat: false, lng: 0 }, { lat: 91, lng: 0 }]) {
    assert.equal(haversineMeters(target, bad), null);
    assert.equal(arrivalState({ position: north(0, 10), target: bad }), 'unknown');
  }
  assert.equal(arrivalState({ target }), 'unknown');
});

test('Vietnamese distance switches from metres to kilometres', () => {
  assert.equal(formatDistanceVi(0), '0 m');
  assert.equal(formatDistanceVi(350.1), '350 m');
  assert.equal(formatDistanceVi(1200), '1,2 km');
  assert.equal(formatDistanceVi(null), '');
});

test('distance updates require both five minutes and more than 30% change', () => {
  const notifications = [];
  const notify = createArrivalNotifier();
  function sample(at, distance, key = 'park', state = 'far') {
    notify({ key, name: 'Công viên', lang: 'vi', distance, state, onNotify: n => notifications.push(n) }, at);
  }
  sample(0, null, 'park', 'unknown');
  sample(0, 1000, 'park', 'near');
  sample(0, 1000);
  sample(299_999, 500);
  sample(300_000, 700);
  sample(300_001, 699);
  sample(300_002, 2000, 'museum');
  sample(600_001, 1200, 'museum');
  assert.deepEqual(notifications.map(n => n.type), Array(3).fill('trip_reminder'));
  assert.match(notifications[1].body, /699 m/);
  assert.match(notifications[2].body, /1,2 km/);

  sample(600_002, 10, 'park', 'arrived');
  sample(600_003, 10, 'museum', 'arrived');
  sample(600_004, 10, 'park', 'arrived');
  sample(900_005, 1500, 'park');
  assert.deepEqual(notifications.slice(3).map(n => n.type), ['arrival', 'arrival']);
  assert.equal(new Set(notifications.map(n => n.id)).size, 5);
  for (const notice of notifications) {
    assert.deepEqual(Object.keys(notice).sort(), ['body', 'createdAt', 'id', 'local', 'title', 'type']);
    assert.equal(notice.local, true);
    assert.ok(Number.isFinite(Date.parse(notice.createdAt)));
  }
});

test('visibility pauses and resumes GPS, ignoring late samples from cleared watches', () => {
  const page = new EventTarget();
  page.hidden = true;
  const watches = [];
  const cleared = [];
  const statuses = [];
  const fixes = [];
  const geo = {
    watchPosition(success, failure, options) {
      watches.push({ success, failure, options });
      return watches.length - 1;
    },
    clearWatch: id => cleared.push(id)
  };
  const cleanup = watchVisiblePosition(geo, page, coords => fixes.push(coords.accuracy), s => statuses.push(s));
  function visible(show) {
    page.hidden = !show;
    page.dispatchEvent(new Event('visibilitychange'));
  }
  assert.equal(watches.length, 0);
  visible(true);
  visible(true);
  assert.equal(watches.length, 1);
  assert.ok(Number.isFinite(watches[0].options.timeout));
  watches[0].failure({ code: 3 });
  watches[0].success({ coords: { accuracy: 5 } });
  assert.deepEqual(statuses, ['idle', 'watching', 'error']);
  visible(false);
  visible(true);
  watches[0].failure({ code: 1 });
  watches[0].success({ coords: { accuracy: 99 } });
  watches[1].success({ coords: { accuracy: 10 } });
  cleanup();
  visible(true);
  watches[1].success({ coords: { accuracy: 99 } });
  assert.deepEqual(fixes, [5, 10]);
  assert.deepEqual(cleared, [0, 1]);
  assert.equal(watches.length, 2);
});

test('permission denial stops GPS and unsupported devices report their status', () => {
  const page = new EventTarget();
  const statuses = [];
  const status = value => statuses.push(value);
  watchVisiblePosition(undefined, page, assert.fail, status);
  let requests = 0;
  const cleared = [];
  const geo = {
    watchPosition(success, fail) {
      requests++;
      fail({ code: 1 });
      return 0;
    },
    clearWatch: id => cleared.push(id)
  };
  const cleanup = watchVisiblePosition(geo, page, assert.fail, status);
  page.dispatchEvent(new Event('visibilitychange'));
  cleanup();
  assert.deepEqual(statuses, ['unsupported', 'watching', 'denied']);
  assert.deepEqual(cleared, [0]);
  assert.equal(requests, 1);
});
