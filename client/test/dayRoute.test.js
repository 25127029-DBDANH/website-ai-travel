import assert from 'node:assert/strict';
import test from 'node:test';
import { setUseBackend } from '../src/lib/api.js';
import { fetchDayRoute } from '../src/lib/routeApi.js';
import { googleMapsDirectionsUrl } from '../src/lib/externalApps.js';

const points = [{ lat: 10.72, lng: 106.71 }, { lat: 10.73, lng: 106.72 }];
const result = { source: 'osrm', legs: [{ distance_km: 2, duration_min: 4,
  geometry: [[10.72, 106.71], [10.73, 106.72]] }] };

test('day route caches rounded coordinates per mode', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(result));
  assert.deepEqual(await fetchDayRoute(points, 'walk'), result);
  await fetchDayRoute([{ ...points[0], lat: 10.720001 }, points[1]], 'walk');
  assert.equal(fetch.mock.callCount(), 1);
  await fetchDayRoute(points, 'self_drive');
  assert.equal(fetch.mock.callCount(), 2);
});

test('aborted and failed requests allow retry', async t => {
  const controller = new AbortController();
  const fetch = t.mock.method(globalThis, 'fetch', (_, { signal }) => new Promise((resolve, reject) =>
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })));
  const pending = fetchDayRoute(points, 'public', controller.signal);
  controller.abort();
  assert.equal(await pending, null);
  fetch.mock.mockImplementation(async () => { throw new TypeError('offline'); });
  assert.equal(await fetchDayRoute(points, 'public'), null);
  fetch.mock.mockImplementation(async () => Response.json(result));
  assert.deepEqual(await fetchDayRoute(points, 'public'), result);
});

test('Google Maps keeps origin and destination and caps intermediate stops for mobile', () => {
  const params = new URL(googleMapsDirectionsUrl({ ...points[1], origin: points[0],
    transportMode: 'self_drive', waypoints: [1, 2, 3, 4].map(lat => ({ lat, lng: 10 })) })).searchParams;
  assert.equal(params.get('origin'), '10.72,106.71');
  assert.equal(params.get('destination'), '10.73,106.72');
  assert.equal(params.get('travelmode'), 'driving');
  assert.equal(params.get('waypoints'), '1,10|2,10|3,10');
});

test('offline mode skips fetch and failed HTTP responses keep fallback available', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }));
  try {
    setUseBackend(false);
    assert.equal(await fetchDayRoute(points, 'grab_car'), null);
    assert.equal(fetch.mock.callCount(), 0);
  } finally {
    setUseBackend(null);
  }
  assert.equal(await fetchDayRoute(points, 'grab_car'), null);
  assert.equal(fetch.mock.callCount(), 1);
});
