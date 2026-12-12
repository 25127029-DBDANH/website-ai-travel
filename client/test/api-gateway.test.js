import test from 'node:test';
import assert from 'node:assert/strict';
import { htmlLangTag, STORAGE_KEY } from '../src/i18n/localeTag.js';

// Provide a simple in-memory localStorage for Node test environment
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
  clear: () => store.clear(),
};

const { api, ApiError, USE_BACKEND, isBackendEnabled, setUseBackend } = await import('../src/lib/api.js');

test('AI requests follow the displayed language across locale changes', async (t) => {
  const root = { lang: htmlLangTag('en') };
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { documentElement: root } });
  t.after(() => {
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument);
    else delete globalThis.document;
    localStorage.removeItem(STORAGE_KEY);
  });
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push([new URL(url, 'http://app.test').pathname, JSON.parse(options.body).language]);
    return { ok: true, json: async () => ({}) };
  });

  // The selection is saved before the Japanese dictionary finishes loading.
  localStorage.setItem(STORAGE_KEY, 'ja');
  await api.suggestTripConcept();
  root.lang = htmlLangTag('ja');
  await api.suggestTripConcept();
  await api.generateAiItinerary();
  await api.suggestPlaceSwaps();
  root.lang = htmlLangTag('zh');
  await api.suggestPlaceSwaps();

  assert.deepEqual(calls, [
    ['/api/v1/ai/concept', 'en'],
    ['/api/v1/ai/concept', 'ja'],
    ['/api/v1/ai/generate', 'ja'],
    ['/api/v1/ai/swap', 'ja'],
    ['/api/v1/ai/swap', 'zh'],
  ]);
});

test('API Gateway defaults to VITE_USE_BACKEND = true and can toggle to Mock Data mode', async () => {
  assert.equal(USE_BACKEND, true);
  assert.equal(isBackendEnabled(), true);

  setUseBackend(false);
  assert.equal(isBackendEnabled(), false);

  // 1. Auth in Mock mode
  const reg = await api.register({ username: 'danh_lead', password: 'Password123!' });
  assert.equal(reg.user.username, 'danh_lead');
  assert.ok(reg.token.startsWith('mock-jwt-'));
  const me = await api.getMe();
  assert.equal(me.user.username, 'danh_lead');

  // 2. AI Concept, Generate & Smart Swap in Mock mode
  const concept = await api.suggestTripConcept({
    days: 2,
    budget: 3000000,
    districts: ['Quận 1', 'Quận 3'],
    preferences: ['food', 'culture'],
  });
  assert.ok(concept.summary);
  assert.ok(Array.isArray(concept.highlights) && concept.highlights.length > 0);

  const generated = await api.generateAiItinerary({
    days: 2,
    places_per_day: 4,
    start_location: 'Quận 1',
  });
  assert.equal(generated.itinerary_items.length, 8);

  const swaps = await api.suggestPlaceSwaps({
    current_item: generated.itinerary_items[0],
    reason: 'Đổi điểm khác',
  });
  assert.equal(swaps.alternatives.length, 3);

  // 3. Places search in Mock mode
  const placesRes = await api.searchPlaces({ district: 'Quận 1', limit: 5 });
  assert.ok(placesRes.results.length > 0);

  // 4. Trips CRUD & interactive actions in Mock mode
  const created = await api.createTrip({
    title: 'Chuyến đi Mock Test',
    days: 2,
    budget: 4000000,
    member_count: 4,
    companion: 'group',
    itinerary_items: generated.itinerary_items,
  });
  assert.ok(created.id);
  assert.equal(created.member_count, 4);

  const loaded = await api.getTrip(created.id);
  assert.equal(loaded.trip.title, 'Chuyến đi Mock Test');
  assert.equal(loaded.itinerary_items.length, 8);

  const afterAccept = await api.toggleAcceptPlace(created.id, 1, 1);
  const firstItem = afterAccept.items.find((it) => it.day_number === 1 && it.order_index === 1);
  assert.equal(firstItem.is_accepted, true);

  const afterCheckin = await api.saveCheckin(created.id, 1, 1, { note: 'Đã tới nơi!' });
  const checkedItem = afterCheckin.items.find((it) => it.day_number === 1 && it.order_index === 1);
  assert.equal(checkedItem.visited, true);
  assert.equal(checkedItem.checkin_note, 'Đã tới nơi!');

  const share = await api.createShareLink(created.id);
  assert.ok(share.share_token);
  const sharedData = await api.getSharedTrip(share.share_token);
  assert.equal(sharedData.trip.id, created.id);

  // Reset back to default
  setUseBackend(null);
  assert.equal(isBackendEnabled(), true);
});

test('api swapPlace, applyRainMode, and visited lock behave atomically in mock mode', async () => {
  setUseBackend(false);
  try {
    const customItems = [
      {
        day_number: 1,
        order_index: 1,
        place_id: 'p-1',
        place_name: 'Dinh Độc Lập',
        district: 'Quận 1',
        category: 'sightseeing',
        latitude: 10.777,
        longitude: 106.6953,
        estimated_cost: 65000,
        end_time: '10:00',
        is_indoor: false,
        visited: false
      },
      {
        day_number: 1,
        order_index: 2,
        place_id: 'p-2',
        place_name: 'Phố đi bộ Nguyễn Huệ',
        district: 'Quận 1',
        category: 'sightseeing',
        latitude: 10.774,
        longitude: 106.7035,
        estimated_cost: 0,
        start_time: '10:15',
        end_time: '12:00',
        is_indoor: false,
        visited: false,
        transit_info: { mode: 'grab_car', distance_km: 1.0, estimated_fare_vnd: 32000 }
      },
      {
        day_number: 1,
        order_index: 3,
        place_id: 'p-3',
        place_name: 'Phở Hòa Pasteur',
        district: 'Quận 3',
        category: 'food',
        latitude: 10.788,
        longitude: 106.691,
        estimated_cost: 95000,
        start_time: '12:15',
        end_time: '13:30',
        is_indoor: true,
        visited: false,
        transit_info: { mode: 'grab_car', distance_km: 1.5, estimated_fare_vnd: 32000 }
      }
    ];

    const created = await api.createTrip({
      title: 'Atomic Lock Test',
      days: 1,
      budget: 2000000,
      member_count: 4,
      transport_mode: 'grab_car',
      itinerary_items: customItems
    });

    // Lock stop 1 via check-in
    await api.toggleVisited(created.id, 1, 1);

    // Locked stop cannot be unchecked, accepted, or swapped
    await assert.rejects(() => api.toggleVisited(created.id, 1, 1), (err) => err.code === 'ITEM_VISITED_LOCKED');
    await assert.rejects(() => api.toggleAcceptPlace(created.id, 1, 1), (err) => err.code === 'ITEM_VISITED_LOCKED');
    await assert.rejects(
      () => api.swapPlace(created.id, 1, 1, { place_id: 'x', place_name: 'Other', latitude: 10.8, longitude: 106.7 }),
      (err) => err.code === 'ITEM_VISITED_LOCKED'
    );

    // Swapping stop 2 to Tan Son Nhat recalculates distance & fare cleanly
    const afterSwap = await api.swapPlace(created.id, 1, 2, {
      place_id: 'p-tsn',
      place_name: 'Công viên Hoàng Văn Thụ',
      district: 'Tân Bình',
      latitude: 10.8005,
      longitude: 106.663,
      estimated_cost: 0,
      is_indoor: false
    });
    const swappedStop2 = afterSwap.items.find((it) => it.order_index === 2);
    assert.ok(swappedStop2.transit_info.distance_km > 4.0);
    assert.ok(swappedStop2.transit_info.estimated_fare_vnd > 45000);

    // Atomic rain swap + enable sets replacement AND rain mode in one save
    const afterRain = await api.applyRainMode(created.id, 1, true, {
      target: swappedStop2,
      replacement: {
        place_id: 'p-bao-tang',
        place_name: 'Bảo tàng Mỹ thuật TP.HCM',
        district: 'Quận 1',
        latitude: 10.7698,
        longitude: 106.6995,
        estimated_cost: 30000,
        is_indoor: true
      }
    });
    const rainStop2 = afterRain.items.find((it) => it.order_index === 2);
    const rainStop3 = afterRain.items.find((it) => it.order_index === 3);
    assert.equal(rainStop2.place_name, 'Bảo tàng Mỹ thuật TP.HCM');
    assert.equal(rainStop2.transit_info.is_rain_mode, true);
    assert.equal(rainStop3.transit_info.is_rain_mode, true);

    // Duplicate trip in mock mode resets visited=false and strips private check-in metadata
    await api.saveCheckin(created.id, 1, 2, { photoUrl: '/private.jpg', note: 'Secret' });
    const cloned = await api.duplicateTrip(created.id);
    assert.equal(cloned.id, cloned.trip.id);
    assert.equal(cloned.new_trip_id, cloned.id);
    const clonedData = await api.getTrip(cloned.id);
    assert.equal(clonedData.itinerary_items.every((it) => it.visited === false), true);
    assert.equal(
      clonedData.itinerary_items.every(
        (it) => !it.checkin_photo && !it.checkin_note && !it.checkin_time
      ),
      true
    );
  } finally {
    setUseBackend(null);
  }
});

test('applyRainMode preserves walk mode on disable and optimizeBudget stays strictly scoped to active day', async () => {
  setUseBackend(false);
  try {
    const trip = await api.createTrip({
      title: 'Walk & Day Scope Test',
      days: 2,
      budget: 2000000,
      member_count: 2,
      transport_mode: 'walk',
      itinerary_items: [
        {
          day_number: 1,
          order_index: 1,
          place_id: 'd1-1',
          place_name: 'Cafe Q1',
          district: 'Quận 1',
          category: 'cafe',
          latitude: 10.775,
          longitude: 106.7,
          estimated_cost: 50000,
          is_indoor: true,
          visited: true
        },
        {
          day_number: 1,
          order_index: 2,
          place_id: 'd1-2',
          place_name: 'Phố đi bộ Nguyễn Huệ',
          district: 'Quận 1',
          category: 'sightseeing',
          latitude: 10.774,
          longitude: 106.702,
          estimated_cost: 0,
          is_indoor: false,
          visited: false,
          transit_info: { mode: 'walk', distance_km: 0.32, estimated_fare_vnd: 0 }
        },
        {
          day_number: 2,
          order_index: 1,
          place_id: 'd2-1',
          place_name: 'Phở Đắt',
          district: 'Quận 3',
          category: 'food',
          latitude: 10.788,
          longitude: 106.691,
          estimated_cost: 120000,
          is_indoor: true,
          visited: false
        }
      ]
    });

    const rained = await api.applyRainMode(trip.id, 1, true);
    const rainLeg = rained.items.find((it) => it.day_number === 1 && it.order_index === 2).transit_info;
    assert.equal(rainLeg.mode, 'grab_car');
    assert.equal(rainLeg.is_rain_mode, true);

    const dry = await api.applyRainMode(trip.id, 1, false);
    const dryLeg = dry.items.find((it) => it.day_number === 1 && it.order_index === 2).transit_info;
    assert.equal(dryLeg.mode, 'walk');
    assert.equal(dryLeg.estimated_fare_vnd, 0);

    // Lock remaining Day 1 stop -> optimizeBudget(id, 1) must 409 without mutating Day 2
    await api.toggleVisited(trip.id, 1, 2);
    await assert.rejects(
      () => api.optimizeBudget(trip.id, 1, 2, { place_id: 'cheap', place_name: 'Cheap', estimated_cost: 0 }),
      (err) => err.code === 'ITEM_VISITED_LOCKED'
    );
    const afterFailedOpt = await api.getTrip(trip.id);
    assert.equal(afterFailedOpt.itinerary_items.find((it) => it.day_number === 2).place_name, 'Phở Đắt');
  } finally {
    setUseBackend(null);
  }
});

test('getIndoorAlternatives reads name_vi, average_rating, entry_fee_vnd, passes is_indoor=true, and excludes same-name stops', async () => {
  const realFetch = globalThis.fetch;
  setUseBackend(true);
  const requestedUrls = [];
  globalThis.fetch = async (url) => {
    requestedUrls.push(String(url));
    return {
      ok: true,
      status: 200,
      json: async () => ({
        total: 2,
        results: [
          {
            id: 'db-uuid-dinh-doc-lap',
            name: 'Independence Palace',
            name_vi: 'Dinh Độc Lập',
            address: '135 Nam Kỳ Khởi Nghĩa, Quận 1',
            district: 'Quận 1',
            latitude: 10.777,
            longitude: 106.6953,
            category: 'culture',
            is_indoor: true,
            entry_fee_vnd: 40000,
            average_rating: 4.8,
            photo_url: '/media/dinh.jpg'
          },
          {
            id: 'db-uuid-bao-tang',
            name: 'Fine Arts Museum',
            name_vi: 'Bảo tàng Mỹ thuật TP.HCM',
            address: '97A Phó Đức Chính, Quận 1',
            district: 'Quận 1',
            latitude: 10.7698,
            longitude: 106.6995,
            category: 'culture',
            is_indoor: true,
            entry_fee_vnd: 30000,
            average_rating: 4.7,
            photo_url: '/media/museum.jpg'
          }
        ]
      })
    };
  };

  try {
    const alts = await api.getIndoorAlternatives(
      { place_id: 'other-outdoor', place_name: 'Phố đi bộ', district: 'Quận 1', latitude: 10.774, longitude: 106.703 },
      [{ place_id: 'legacy-dinh-id', place_name: 'Dinh Độc Lập' }]
    );
    assert.ok(requestedUrls[0].includes('is_indoor=true'));
    assert.equal(alts.length, 1, 'Dinh Độc Lập must be excluded by Vietnamese name even when DB id differs');
    assert.equal(alts[0].place_name, 'Bảo tàng Mỹ thuật TP.HCM');
    assert.equal(alts[0].estimated_cost, 30000);
    assert.equal(alts[0].editorial_score, 4.7);
  } finally {
    globalThis.fetch = realFetch;
    setUseBackend(null);
  }
});

test('request() parses FastAPI 422 array detail without [object Object] and assigns VALIDATION_ERROR', async () => {
  const realFetch = globalThis.fetch;
  setUseBackend(true);
  globalThis.fetch = async () => ({
    ok: false,
    status: 422,
    json: async () => ({
      detail: [
        {
          loc: ['body', 'itinerary_items', 0, 'estimated_cost'],
          msg: 'Input should be a valid integer',
          type: 'int_parsing'
        }
      ]
    })
  });

  try {
    await assert.rejects(
      () => api.updateTrip('trip-422', { title: 'Test' }),
      (err) => {
        assert.ok(err instanceof ApiError);
        assert.equal(err.status, 422);
        assert.equal(err.code, 'VALIDATION_ERROR');
        assert.equal(err.message.includes('[object Object]'), false);
        assert.ok(err.message.includes('estimated_cost'));
        assert.ok(err.message.includes('Input should be a valid integer'));
        return true;
      }
    );
  } finally {
    globalThis.fetch = realFetch;
    setUseBackend(null);
  }
});

test('applyRainMode switches far walk stops away from walk on disable and rejects 409 when all stops visited', async () => {
  setUseBackend(false);
  try {
    const trip = await api.createTrip({
      title: 'Far Swap Walk Test',
      days: 1,
      budget: 2000000,
      member_count: 1,
      transport_mode: 'walk',
      itinerary_items: [
        {
          day_number: 1,
          order_index: 1,
          place_id: 'd1-1',
          place_name: 'Cafe Q1',
          district: 'Quận 1',
          category: 'cafe',
          latitude: 10.775,
          longitude: 106.7,
          estimated_cost: 50000,
          is_indoor: true,
          visited: false
        },
        {
          day_number: 1,
          order_index: 2,
          place_id: 'd1-2',
          place_name: 'Phố đi bộ Nguyễn Huệ',
          district: 'Quận 1',
          category: 'sightseeing',
          latitude: 10.7745,
          longitude: 106.7015,
          estimated_cost: 0,
          is_indoor: false,
          visited: false,
          transit_info: { mode: 'walk', distance_km: 0.25, estimated_fare_vnd: 0 }
        }
      ]
    });

    // Enable rain and swap stop 2 far away (> 0.5km walk threshold)
    await api.applyRainMode(trip.id, 1, true, {
      target: trip.itinerary_items[1],
      replacement: {
        place_id: 'p-far',
        place_name: 'Công viên Hoàng Văn Thụ',
        district: 'Tân Bình',
        latitude: 10.8005,
        longitude: 106.663,
        estimated_cost: 0,
        is_indoor: true
      }
    });

    // Turning rain OFF must NOT restore walk across > 4km leg
    const afterDry = await api.applyRainMode(trip.id, 1, false);
    const farLeg = afterDry.items.find((it) => it.order_index === 2).transit_info;
    assert.notEqual(farLeg.mode, 'walk');
    assert.equal(farLeg.mode, 'grab_bike');

    // Mark all stops visited -> applyRainMode & applyTrafficMode must both throw ITEM_VISITED_LOCKED (409)
    await api.toggleVisited(trip.id, 1, 1);
    await api.toggleVisited(trip.id, 1, 2);
    await assert.rejects(
      () => api.applyRainMode(trip.id, 1, true),
      (err) => err.code === 'ITEM_VISITED_LOCKED' && err.status === 409
    );
    await assert.rejects(
      () => api.applyTrafficMode(trip.id, 1, true),
      (err) => err.code === 'ITEM_VISITED_LOCKED' && err.status === 409
    );
  } finally {
    setUseBackend(null);
  }
});

test('applyRainMode recalculates walk to grab_bike once leg reaches 0.5 km and adaptive helpers throw 409 on no-ops', async () => {
  setUseBackend(false);
  try {
    // 1. Swapping walk leg from ~0.43 km (<0.5) to ~0.57 km (>=0.5) during rain switches mode away from walk on disable
    const boundaryTrip = await api.createTrip({
      title: 'Walk Boundary Test',
      days: 1,
      budget: 2000000,
      member_count: 1,
      transport_mode: 'walk',
      itinerary_items: [
        {
          day_number: 1,
          order_index: 1,
          place_id: 'b-1',
          place_name: 'Cafe Start',
          district: 'Quận 1',
          category: 'cafe',
          latitude: 10.775,
          longitude: 106.7,
          estimated_cost: 50000,
          is_indoor: true,
          visited: false
        },
        {
          day_number: 1,
          order_index: 2,
          place_id: 'b-2',
          place_name: 'Stop 0.43km',
          district: 'Quận 1',
          category: 'sightseeing',
          latitude: 10.775,
          longitude: 106.703,
          estimated_cost: 0,
          is_indoor: false,
          visited: false,
          transit_info: { mode: 'walk', distance_km: 0.43, estimated_fare_vnd: 0 }
        }
      ]
    });

    const rained = await api.applyRainMode(boundaryTrip.id, 1, true, {
      target: boundaryTrip.itinerary_items[1],
      replacement: {
        place_id: 'b-2-new',
        place_name: 'Stop 0.57km',
        district: 'Quận 1',
        latitude: 10.775,
        longitude: 106.704,
        estimated_cost: 0,
        is_indoor: true
      }
    });
    const swappedDist = rained.items.find((it) => it.order_index === 2).transit_info.distance_km;
    assert.ok(swappedDist >= 0.5 && swappedDist < 0.7, `expected ~0.57km leg, got ${swappedDist}`);

    const afterDry = await api.applyRainMode(boundaryTrip.id, 1, false);
    const legAfter = afterDry.items.find((it) => it.order_index === 2).transit_info;
    assert.equal(legAfter.mode, 'grab_bike');
    assert.ok(legAfter.estimated_fare_vnd > 0);

    // 2. Day with only stop 1 unvisited (no transit legs) -> 409 NO_APPLICABLE_STOPS on applyRainMode / applyTrafficMode
    await api.toggleVisited(boundaryTrip.id, 1, 2);
    await assert.rejects(
      () => api.applyRainMode(boundaryTrip.id, 1, true),
      (err) => err.code === 'NO_APPLICABLE_STOPS' && err.status === 409
    );
    await assert.rejects(
      () => api.applyTrafficMode(boundaryTrip.id, 1, true),
      (err) => err.code === 'NO_APPLICABLE_STOPS' && err.status === 409
    );

    // 3. optimizeBudget refuses a replacement that is not cheaper than the stop -> 409 BUDGET_ALREADY_OPTIMAL
    const cheapTrip = await api.createTrip({
      title: 'Already Cheap Test',
      days: 1,
      budget: 500000,
      member_count: 1,
      itinerary_items: [
        {
          day_number: 1,
          order_index: 1,
          place_id: 'c-1',
          place_name: 'Công viên 0đ',
          district: 'Quận 1',
          category: 'park',
          latitude: 10.775,
          longitude: 106.7,
          estimated_cost: 0,
          is_indoor: false,
          visited: false
        }
      ]
    });
    await assert.rejects(
      () => api.optimizeBudget(cheapTrip.id, 1, 1, { place_id: 'p-catalog', place_name: 'Catalog', estimated_cost: 0 }),
      (err) => err.code === 'BUDGET_ALREADY_OPTIMAL' && err.status === 409
    );
    const unchangedCheap = await api.getTrip(cheapTrip.id);
    assert.equal(unchangedCheap.itinerary_items[0].place_name, 'Công viên 0đ');
    assert.equal(unchangedCheap.itinerary_items[0].estimated_cost, 0);
  } finally {
    setUseBackend(null);
  }
});
