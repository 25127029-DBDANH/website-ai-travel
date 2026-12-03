import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const storage = new Map();
globalThis.localStorage = {
  getItem: (key) => (storage.has(key) ? storage.get(key) : null),
  setItem: (key, val) => storage.set(key, String(val)),
  removeItem: (key) => storage.delete(key),
  clear: () => storage.clear()
};
globalThis.window = {
  dispatchEvent: () => true,
  localStorage: globalThis.localStorage
};

const { api, ApiError, setUseBackend } = await import('../src/lib/api.js');
const {
  buildRainAlternatives,
  estimateBudgetSwapImpact,
  normalizeDistrict,
  selectBudgetTargetStop,
  selectRainTargetStop
} = await import('../src/lib/itineraryAdaptive.js');
const { translations } = await import('../src/i18n/translations.js');
const { translateApiError } = await import('../src/lib/errors.js');

async function seedMockTrip(tripId, items) {
  storage.clear();
  setUseBackend(false);
  const state = {
    user: { id: 'u1', username: 'hao', display_name: 'Hạo' },
    activeId: tripId,
    order: [tripId],
    trips: {
      [tripId]: {
        trip: {
          id: tripId,
          title: 'Mock Saigon Trip',
          days: Math.max(...items.map((it) => it.day_number)),
          budget: 10000000,
          member_count: 2,
          transport_mode: 'grab_bike'
        },
        items
      }
    },
    messages: {},
    shares: {}
  };
  globalThis.localStorage.setItem('saigon-guide-local-data-v2', JSON.stringify(state));
}

test('applyRainMode and applyTrafficMode send only target-day items (supports 84-item trips) and keep replace_outdoor: false', async () => {
  const realFetch = globalThis.fetch;
  const fetchCalls = [];
  const fourteenDayItems = [];
  for (let d = 1; d <= 14; d += 1) {
    for (let o = 1; o <= 6; o += 1) {
      fourteenDayItems.push({
        day_number: d,
        order_index: o,
        place_id: `p-${d}-${o}`,
        place_name: `Stop ${d}-${o}`,
        district: 'Quận 1',
        latitude: 10.7769,
        longitude: 106.6953,
        is_indoor: false,
        transit_info: {
          mode: 'grab_bike',
          distance_km: 1.5,
          duration_min: 10,
          estimated_fare_vnd: 20000,
          label: '🚕 10 min ride (~₫20,000)',
          is_rain_mode: false,
          is_rush_hour: false
        }
      });
    }
  }

  let persistedItems = [...fourteenDayItems];
  const baseTrip = {
    id: 'trip-14d',
    title: '14 Day Trip',
    days: 14,
    budget: 15000000,
    member_count: 2,
    transport_mode: 'grab_bike'
  };
  const adaptPayloads = [];
  setUseBackend(true);
  globalThis.fetch = async (url, init = {}) => {
    fetchCalls.push({ url: String(url), method: init.method || 'GET', body: init.body });
    const parsedBody = init.body ? JSON.parse(init.body) : null;

    if (String(url).includes('/api/v1/trips/trip-14d') && (init.method || 'GET') === 'GET') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          trip: baseTrip,
          itinerary_items: persistedItems
        })
      };
    }

    if (String(url).includes('/api/v1/transit/adapt')) {
      adaptPayloads.push(parsedBody);
      const updated = parsedBody.items.map((it) => ({
        ...it,
        transit_info: {
          ...it.transit_info,
          mode: parsedBody.is_raining ? 'grab_car' : it.transit_info.mode,
          is_rain_mode: parsedBody.is_raining,
          is_rush_hour: parsedBody.is_traffic,
          duration_min: parsedBody.is_traffic ? 30 : 10
        }
      }));
      return {
        ok: true,
        status: 200,
        json: async () => ({ items: updated, is_raining: parsedBody.is_raining, is_rush_hour: parsedBody.is_traffic })
      };
    }

    if (String(url).includes('/api/v1/trips/trip-14d') && init.method === 'PUT') {
      persistedItems = parsedBody.itinerary_items;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ...baseTrip,
          itinerary_items: persistedItems
        })
      };
    }

    throw new Error(`Unexpected fetch: ${url}`);
  };

  try {
    const rainRes = await api.applyRainMode('trip-14d', 2, true, { replaceOutdoor: false });
    assert.equal(rainRes.items.length, 84);
    assert.equal(rainRes.items.find((i) => i.day_number === 2).transit_info.is_rain_mode, true);
    assert.equal(rainRes.items.find((i) => i.day_number === 1).transit_info.is_rain_mode, false);

    const trafficRes = await api.applyTrafficMode('trip-14d', 2, true);
    assert.equal(trafficRes.items.length, 84);
    assert.equal(trafficRes.items.find((i) => i.day_number === 2).transit_info.is_rush_hour, true);
    assert.equal(trafficRes.items.find((i) => i.day_number === 1).transit_info.is_rush_hour, false);

    assert.equal(adaptPayloads.length, 2, 'Expected 2 backend /transit/adapt calls');
    assert.equal(adaptPayloads[0].items.length, 6, 'Must only send target day items, not all 84 items');
    assert.equal(adaptPayloads[0].day_number, 2);
    assert.equal(adaptPayloads[0].is_raining, true);
    assert.equal(adaptPayloads[0].replace_outdoor, false);
    assert.equal(adaptPayloads[1].items.length, 6, 'Must only send target day items, not all 84 items');
    assert.equal(adaptPayloads[1].day_number, 2);
    assert.equal(adaptPayloads[1].is_traffic, true);
    assert.equal(adaptPayloads[1].replace_outdoor, false);
  } finally {
    globalThis.fetch = realFetch;
    setUseBackend(true);
  }
});

test('offline fallback updates transit labels, restores exact rain fare, and recalculates legacy stops', async () => {
  await seedMockTrip('mock-trip-1', [
    {
      day_number: 1,
      order_index: 1,
      place_id: 'p-1',
      place_name: 'Chợ Bến Thành',
      latitude: 10.7725,
      longitude: 106.698,
      transit_info: {
        mode: 'grab_bike',
        distance_km: 1.5,
        duration_min: 10,
        estimated_fare_vnd: 20000,
        label: '🚕 10 min ride (~₫20,000)',
        is_rain_mode: false,
        is_rush_hour: false
      }
    },
    {
      day_number: 1,
      order_index: 2,
      place_id: 'p-legacy',
      place_name: 'Dinh Độc Lập',
      latitude: 10.777,
      longitude: 106.6953,
      transit_info: {
        mode: 'grab_car',
        distance_km: 1.5,
        duration_min: 8,
        estimated_fare_vnd: 35000,
        label: '🚕 8 min ride (~₫35,000)',
        is_rain_mode: true,
        is_rush_hour: false
      }
    }
  ]);

  try {
    // Legacy stop with is_rain_mode: true (no original_fare_vnd) recovers down when turning rain OFF
    const offRes = await api.applyRainMode('mock-trip-1', 1, false);
    const legacy = offRes.items[1].transit_info;
    assert.equal(legacy.is_rain_mode, false);
    assert.equal(legacy.mode, 'grab_bike');
    assert.equal(legacy.estimated_fare_vnd, 13800);
    assert.ok(legacy.label.includes('13,800'));

    // Rush hour toggle updates label alongside duration_min
    const rushOn = await api.applyTrafficMode('mock-trip-1', 1, true);
    assert.equal(rushOn.items[0].transit_info.duration_min, 30);
    assert.ok(rushOn.items[0].transit_info.label.includes('30 min ride'));

    const rushOff = await api.applyTrafficMode('mock-trip-1', 1, false);
    assert.equal(rushOff.items[0].transit_info.duration_min, 10);
    assert.ok(rushOff.items[0].transit_info.label.includes('10 min ride'));

    // Manual swap recalculates transit distance/duration/fare between stops
    const swapRes = await api.swapPlace('mock-trip-1', 1, 2, {
      place_id: 'p-binh-tay',
      place_name: 'Chợ Bình Tây',
      latitude: 10.7495,
      longitude: 106.651,
      is_indoor: true
    });
    const swappedTransit = swapRes.items[1].transit_info;
    assert.ok(swappedTransit.distance_km > 6.0);
    assert.ok(swappedTransit.estimated_fare_vnd >= 40000);
  } finally {
    setUseBackend(true);
    storage.clear();
  }
});

test('swapPlace rejects visited items with 409 ITEM_VISITED_LOCKED and clears visited on valid swaps', async () => {
  await seedMockTrip('mock-trip-lock', [
    {
      day_number: 1,
      order_index: 1,
      place_id: 'p-visited',
      place_name: 'Công viên Tao Đàn',
      latitude: 10.7745,
      longitude: 106.6922,
      is_indoor: false,
      visited: true,
      transit_info: {
        mode: 'grab_bike',
        distance_km: 1.2,
        duration_min: 10,
        estimated_fare_vnd: 20000,
        label: '🚕 10 min ride (~₫20,000)',
        is_rain_mode: false,
        is_rush_hour: false
      }
    },
    {
      day_number: 1,
      order_index: 2,
      place_id: 'p-open',
      place_name: 'Chợ Bến Thành',
      latitude: 10.7725,
      longitude: 106.698,
      is_indoor: true,
      visited: false,
      transit_info: {
        mode: 'grab_bike',
        distance_km: 1.5,
        duration_min: 8,
        estimated_fare_vnd: 14000,
        label: '🚕 8 min ride (~₫14,000)',
        is_rain_mode: false,
        is_rush_hour: false
      }
    }
  ]);

  try {
    await assert.rejects(
      () =>
        api.swapPlace('mock-trip-lock', 1, 1, {
          place_id: 'p-new',
          place_name: 'Bảo tàng Chứng tích Chiến tranh',
          latitude: 10.7795,
          longitude: 106.6921,
          is_indoor: true
        }),
      (err) => err instanceof ApiError && err.status === 409 && err.code === 'ITEM_VISITED_LOCKED'
    );

    const swapped = await api.swapPlace('mock-trip-lock', 1, 2, {
      place_id: 'p-new',
      place_name: 'Bảo tàng Chứng tích Chiến tranh',
      latitude: 10.7795,
      longitude: 106.6921,
      is_indoor: true,
      visited: true
    });
    assert.equal(swapped.items[1].place_name, 'Bảo tàng Chứng tích Chiến tranh');
    assert.equal(swapped.items[1].visited, false);
  } finally {
    setUseBackend(true);
    storage.clear();
  }
});

test('offline applyRainMode and applyTrafficMode preserve visited stops and their transit_info', async () => {
  const visitedTransit = {
    mode: 'grab_bike',
    distance_km: 1.2,
    duration_min: 10,
    estimated_fare_vnd: 20000,
    label: '🚕 10 min ride (~₫20,000)',
    is_rain_mode: false,
    is_rush_hour: false
  };
  await seedMockTrip('mock-trip-visited-offline', [
    {
      day_number: 1,
      order_index: 1,
      place_id: 'p-1',
      place_name: 'Công viên Tao Đàn',
      latitude: 10.7745,
      longitude: 106.6922,
      is_indoor: false,
      visited: true,
      transit_info: { ...visitedTransit }
    },
    {
      day_number: 1,
      order_index: 2,
      place_id: 'p-2',
      place_name: 'Chợ Bến Thành',
      latitude: 10.7725,
      longitude: 106.698,
      is_indoor: true,
      visited: false,
      transit_info: {
        mode: 'grab_bike',
        distance_km: 1.5,
        duration_min: 8,
        estimated_fare_vnd: 14000,
        label: '🚕 8 min ride (~₫14,000)',
        is_rain_mode: false,
        is_rush_hour: false
      }
    }
  ]);

  try {
    const rainRes = await api.applyRainMode('mock-trip-visited-offline', 1, true, {
      replaceOutdoor: false
    });
    assert.deepEqual(rainRes.items[0].transit_info, visitedTransit);
    assert.equal(rainRes.items[1].transit_info.is_rain_mode, true);
    assert.equal(rainRes.items[1].transit_info.mode, 'grab_car');

    const rushRes = await api.applyTrafficMode('mock-trip-visited-offline', 1, true);
    assert.deepEqual(rushRes.items[0].transit_info, visitedTransit);
    assert.equal(rushRes.items[1].transit_info.is_rush_hour, true);
    assert.equal(rushRes.items[1].transit_info.duration_min, 28);
  } finally {
    setUseBackend(true);
    storage.clear();
  }
});

test('applyTrafficMode ignores visited stop rain history, honors explicit flags, and preserves original visited stop on PUT', async () => {
  const realFetch = globalThis.fetch;
  const originalVisitedStop = {
    day_number: 1,
    order_index: 1,
    place_id: 'p-visited-rain',
    place_name: 'Công viên 23/9',
    latitude: 10.769,
    longitude: 106.693,
    is_indoor: false,
    visited: true,
    transit_info: {
      mode: 'grab_car',
      distance_km: 1.4,
      duration_min: 9,
      estimated_fare_vnd: 35000,
      is_rain_mode: true,
      is_rush_hour: false
    }
  };
  const openStop = {
    day_number: 1,
    order_index: 2,
    place_id: 'p-open-museum',
    place_name: 'Bảo tàng Thành phố',
    latitude: 10.776,
    longitude: 106.6997,
    is_indoor: true,
    visited: false,
    transit_info: {
      mode: 'grab_bike',
      distance_km: 1.5,
      duration_min: 10,
      estimated_fare_vnd: 14000,
      is_rain_mode: false,
      is_rush_hour: false
    }
  };

  let persistedItems = [originalVisitedStop, openStop];
  const adaptPayloads = [];
  const putPayloads = [];

  setUseBackend(true);
  globalThis.fetch = async (url, init = {}) => {
    const parsedBody = init.body ? JSON.parse(init.body) : null;
    if (String(url).includes('/api/v1/trips/trip-visited-merge') && (init.method || 'GET') === 'GET') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          trip: { id: 'trip-visited-merge', days: 1, transport_mode: 'grab_bike' },
          itinerary_items: persistedItems
        })
      };
    }
    if (String(url).includes('/api/v1/transit/adapt')) {
      adaptPayloads.push(parsedBody);
      // Simulate server or stale adapter adding extra default keys or altering index 0
      return {
        ok: true,
        status: 200,
        json: async () => ({
          items: [
            {
              ...originalVisitedStop,
              address: null,
              photo_url: null,
              place_name: 'SHOULD_BE_IGNORED',
              transit_info: { ...originalVisitedStop.transit_info, mode: 'walk' }
            },
            {
              ...openStop,
              transit_info: {
                ...openStop.transit_info,
                is_rain_mode: parsedBody.is_raining,
                is_rush_hour: parsedBody.is_traffic,
                duration_min: parsedBody.is_traffic ? 30 : 10
              }
            }
          ]
        })
      };
    }
    if (String(url).includes('/api/v1/trips/trip-visited-merge') && init.method === 'PUT') {
      putPayloads.push(parsedBody);
      persistedItems = parsedBody.itinerary_items;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          id: 'trip-visited-merge',
          days: 1,
          itinerary_items: persistedItems
        })
      };
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  try {
    await api.applyTrafficMode('trip-visited-merge', 1, true);
    assert.equal(adaptPayloads.length, 1);
    assert.equal(adaptPayloads[0].is_raining, false, 'Must not inherit is_rain_mode from visited stop');
    assert.equal(adaptPayloads[0].is_traffic, true);

    assert.equal(putPayloads.length, 1);
    assert.deepEqual(
      putPayloads[0].itinerary_items[0],
      originalVisitedStop,
      'Visited stop must be preserved byte-for-byte with zero injected fields on PUT'
    );
    assert.equal(putPayloads[0].itinerary_items[1].transit_info.is_rush_hour, true);

    await api.applyRainMode('trip-visited-merge', 1, true, {
      replaceOutdoor: false,
      isTraffic: false
    });
    assert.equal(adaptPayloads[1].is_raining, true);
    assert.equal(adaptPayloads[1].is_traffic, false, 'Explicit isTraffic: false must override open-stop rush flag');
  } finally {
    globalThis.fetch = realFetch;
    setUseBackend(true);
  }
});

test('optimizeBudget only swaps unvisited stop on target day, recomputes transit, and throws 409 when locked', async () => {
  await seedMockTrip('mock-trip-budget', [
    {
      day_number: 1,
      order_index: 1,
      place_id: 'p-d1-expensive',
      place_name: 'Nhà hàng Đắt Đỏ Ngày 1',
      category: 'food',
      estimated_cost: 300000,
      latitude: 10.772,
      longitude: 106.698,
      visited: false
    },
    {
      day_number: 2,
      order_index: 1,
      place_id: 'p-d2-visited-food',
      place_name: 'Quán Đã Check-in Ngày 2',
      category: 'food',
      estimated_cost: 250000,
      latitude: 10.775,
      longitude: 106.7,
      visited: true,
      transit_info: {
        mode: 'grab_bike',
        distance_km: 1.0,
        duration_min: 7,
        estimated_fare_vnd: 13800
      }
    },
    {
      day_number: 2,
      order_index: 2,
      place_id: 'p-d2-open-food',
      place_name: 'Phở Hòa Pasteur',
      category: 'food',
      estimated_cost: 95000,
      latitude: 10.785,
      longitude: 106.69,
      visited: false,
      transit_info: {
        mode: 'grab_bike',
        distance_km: 1.5,
        duration_min: 8,
        estimated_fare_vnd: 13800
      }
    }
  ]);

  try {
    const res = await api.optimizeBudget('mock-trip-budget', 2);
    assert.equal(res.items[0].place_id, 'p-d1-expensive', 'Day 1 must remain untouched');
    assert.equal(res.items[1].place_id, 'p-d2-visited-food', 'Visited stop on Day 2 must remain untouched');
    assert.equal(res.items[2].place_id, 'p-com-tam-ba-ghien');
    assert.equal(res.items[2].visited, false);
    assert.ok(res.items[2].transit_info.distance_km > 2.0, 'Transit to swapped spot must be recalculated');

    // Lock all stops on Day 2 and verify 409 ITEM_VISITED_LOCKED
    await seedMockTrip('mock-trip-budget-locked', [
      {
        day_number: 2,
        order_index: 1,
        place_id: 'p-d2-locked',
        place_name: 'Điểm Đã Đến',
        category: 'food',
        estimated_cost: 120000,
        visited: true
      }
    ]);
    await assert.rejects(
      () => api.optimizeBudget('mock-trip-budget-locked', 2),
      (err) => err instanceof ApiError && err.status === 409 && err.code === 'ITEM_VISITED_LOCKED'
    );
  } finally {
    setUseBackend(true);
    storage.clear();
  }
});

test('translateApiError resolves ITEM_VISITED_LOCKED and TRANSIT_RATE_LIMITED in vi and en', () => {
  for (const lang of ['vi', 'en']) {
    const t = (key) => translations[lang][key] ?? key;
    for (const code of ['ITEM_VISITED_LOCKED', 'TRANSIT_RATE_LIMITED']) {
      const msg = translateApiError(t, new ApiError('err', code, 400));
      assert.ok(msg && msg !== translations[lang]['error.default'], `${lang} missing translation for ${code}`);
    }
  }
});

test('source scan: RidePickerModal exposes loading/error/unavailable live status and ItineraryPanel avoids double budget write', () => {
  const rideSrc = readFileSync(
    new URL('../src/components/common/RidePickerModal.jsx', import.meta.url),
    'utf8'
  );
  assert.ok(rideSrc.includes('aria-live="polite"'), 'RidePickerModal estimate region must use aria-live="polite"');
  assert.ok(rideSrc.includes("t('ride.estimateLoading')"));
  assert.ok(rideSrc.includes("t('ride.estimateError')"));
  assert.ok(rideSrc.includes("t('ride.estimateUnavailable')"));

  const panelSrc = readFileSync(
    new URL('../src/components/itinerary/ItineraryPanel.jsx', import.meta.url),
    'utf8'
  );
  const budgetMatch = panelSrc.match(/const handleConfirmBudgetOptimization[\s\S]{0,360}/);
  assert.ok(budgetMatch, 'handleConfirmBudgetOptimization must exist');
  assert.ok(
    budgetMatch[0].includes('else if (onSwap)'),
    'handleConfirmBudgetOptimization must use a single write path (onOptimizeBudget else if onSwap)'
  );
  assert.equal(
    panelSrc.includes('targetOutdoor'),
    false,
    'ItineraryPanel must not reference removed targetOutdoor variable'
  );
});

test('rain modal targets same-district indoor stops only (District 3 never recommends District 1) and swaps cleanly to PUT', async () => {
  const realFetch = globalThis.fetch;
  const tripId = 'trip-rain-q3';
  const dayItems = [
    {
      day_number: 1,
      order_index: 1,
      place_id: 'p-dinh-doc-lap-indoor',
      place_name: 'Dinh Độc Lập',
      district: 'Quận 1',
      latitude: 10.777,
      longitude: 106.6953,
      is_indoor: true,
      visited: true,
      transit_info: null
    },
    {
      day_number: 1,
      order_index: 2,
      place_id: 'p-ho-con-rua',
      place_name: 'Hồ Con Rùa',
      district: 'Quận 3',
      latitude: 10.7821,
      longitude: 106.6965,
      is_indoor: false,
      visited: false,
      transit_info: {
        mode: 'grab_bike',
        distance_km: 1.0,
        duration_min: 7,
        estimated_fare_vnd: 13800,
        is_rain_mode: false,
        is_rush_hour: false
      }
    }
  ];

  const target = selectRainTargetStop(dayItems);
  assert.equal(target.place_id, 'p-ho-con-rua');
  assert.equal(target.district, 'Quận 3');

  const q1FallbackOnly = [
    { place_id: 'p-q1-museum', place_name: 'Bảo tàng Mỹ thuật TP.HCM', district: 'Quận 1', is_indoor: true }
  ];
  // Offline / searchPlaces error must NEVER fall back to Quận 1 when target stop is Quận 3
  assert.deepEqual(
    buildRainAlternatives({
      targetStop: target,
      allItems: dayItems,
      searchResults: null,
      fallbackAlternatives: q1FallbackOnly,
      lang: 'vi'
    }),
    []
  );

  // Mixed searchPlaces results must be filtered strictly to target District 3
  const mixedResults = [
    {
      id: 'p-bao-tang-q1',
      name_vi: 'Bảo tàng Lịch sử',
      district: 'Quận 1',
      latitude: 10.788,
      longitude: 106.704,
      is_indoor: true,
      entry_fee_vnd: 30000
    },
    {
      id: 'p-bao-tang-chung-tich',
      name_vi: 'Bảo tàng Chứng tích Chiến tranh',
      district: 'Quận 3',
      latitude: 10.7794,
      longitude: 106.6927,
      is_indoor: true,
      entry_fee_vnd: 40000
    }
  ];
  const alternatives = buildRainAlternatives({
    targetStop: target,
    allItems: dayItems,
    searchResults: mixedResults,
    fallbackAlternatives: q1FallbackOnly,
    lang: 'vi'
  });
  assert.equal(alternatives.length, 1);
  assert.equal(alternatives[0].place_id, 'p-bao-tang-chung-tich');
  assert.equal(alternatives[0].district, 'Quận 3');

  let persistedItems = [...dayItems];
  const putPayloads = [];
  setUseBackend(true);
  globalThis.fetch = async (url, init = {}) => {
    const parsedBody = init.body ? JSON.parse(init.body) : null;
    if (String(url).includes(`/api/v1/trips/${tripId}`) && (init.method || 'GET') === 'GET') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          trip: { id: tripId, days: 1, transport_mode: 'grab_bike' },
          itinerary_items: persistedItems
        })
      };
    }
    if (String(url).includes('/api/v1/transit/estimate')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          mode: 'grab_bike',
          distance_km: 0.9,
          duration_min: 6,
          estimated_fare_vnd: 13800,
          label: '🚕 6 min ride (~₫13,800)'
        })
      };
    }
    if (String(url).includes('/api/v1/transit/adapt')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          items: parsedBody.items.map((it) =>
            it.visited
              ? it
              : {
                  ...it,
                  transit_info: {
                    ...it.transit_info,
                    mode: 'grab_car',
                    is_rain_mode: true
                  }
                }
          )
        })
      };
    }
    if (String(url).includes(`/api/v1/trips/${tripId}`) && init.method === 'PUT') {
      putPayloads.push(parsedBody);
      persistedItems = parsedBody.itinerary_items;
      return { ok: true, status: 200, json: async () => ({ id: tripId, itinerary_items: persistedItems }) };
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  try {
    await api.swapPlace(tripId, target.day_number, target.order_index, alternatives[0]);
    await api.applyRainMode(tripId, 1, true, { replaceOutdoor: false, isTraffic: false });
    assert.equal(putPayloads.length, 2);
    const finalItems = putPayloads[1].itinerary_items;
    assert.equal(finalItems[0].visited, true);
    assert.equal(finalItems[1].place_id, 'p-bao-tang-chung-tich');
    assert.equal(finalItems[1].district, 'Quận 3');
    assert.equal(finalItems[1].transit_info.is_rain_mode, true);
  } finally {
    globalThis.fetch = realFetch;
    setUseBackend(true);
  }
});

test('budget modal + optimizeBudget handles [2, 1] order, recomputes true-order neighbors, and blocks <= 55k swaps', async () => {
  const realFetch = globalThis.fetch;
  const tripId = 'trip-budget-order-21';
  // Stored in out-of-order array [order_index: 2, order_index: 1]
  let persistedItems = [
    {
      day_number: 1,
      order_index: 2,
      place_id: 'p-quan-2',
      place_name: 'Quán Số 2',
      category: 'food',
      estimated_cost: 90000,
      latitude: 10.7725,
      longitude: 106.698,
      visited: false,
      transit_info: {
        mode: 'grab_bike',
        distance_km: 1.0,
        duration_min: 6,
        estimated_fare_vnd: 13800
      }
    },
    {
      day_number: 1,
      order_index: 1,
      place_id: 'p-quan-1',
      place_name: 'Quán Số 1',
      category: 'food',
      estimated_cost: 95000,
      latitude: 10.7769,
      longitude: 106.6953,
      visited: false,
      transit_info: null
    }
  ];

  const modalTarget = selectBudgetTargetStop(persistedItems);
  assert.equal(modalTarget.order_index, 1, 'Modal must pick order_index=1 first even when stored as [2, 1]');

  const putPayloads = [];
  setUseBackend(true);
  globalThis.fetch = async (url, init = {}) => {
    const parsedBody = init.body ? JSON.parse(init.body) : null;
    if (String(url).includes(`/api/v1/trips/${tripId}`) && (init.method || 'GET') === 'GET') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          trip: { id: tripId, days: 1, transport_mode: 'grab_bike' },
          itinerary_items: persistedItems
        })
      };
    }
    if (String(url).includes('/api/v1/transit/estimate')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          mode: 'ride',
          distance_km: 4.2,
          duration_min: 14,
          estimated_fare_vnd: 30000,
          label: '🚕 14 min ride (~₫30,000)'
        })
      };
    }
    if (String(url).includes(`/api/v1/trips/${tripId}`) && init.method === 'PUT') {
      putPayloads.push(parsedBody);
      persistedItems = parsedBody.itinerary_items;
      return { ok: true, status: 200, json: async () => ({ id: tripId, itinerary_items: persistedItems }) };
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  try {
    await api.optimizeBudget(tripId, 1, modalTarget.order_index);
    assert.equal(putPayloads.length, 1);
    const saved = putPayloads[0].itinerary_items;
    const stop1 = saved.find((it) => it.order_index === 1);
    const stop2 = saved.find((it) => it.order_index === 2);
    assert.equal(stop1.place_id, 'p-com-tam-ba-ghien', 'PUT must replace order_index=1 shown by modal');
    assert.equal(stop1.visited, false);
    assert.equal(stop2.place_id, 'p-quan-2', 'order_index=2 must remain intact');
    assert.equal(stop2.transit_info.distance_km, 4.2, 'True-order next leg (1 -> 2) must be recalculated');
    assert.equal(stop2.transit_info.mode, 'ride');
    assert.equal(stop2.transit_info.estimated_fare_vnd, 30000);
  } finally {
    globalThis.fetch = realFetch;
    setUseBackend(true);
  }

  // Free / <= 55,000 VND stops must never be replaced with a 55,000 VND meal
  const cheapStops = [
    { day_number: 1, order_index: 1, place_id: 'p-free', place_name: 'Công viên miễn phí', estimated_cost: 0, visited: false },
    { day_number: 1, order_index: 2, place_id: 'p-45k', place_name: 'Bánh mì 45k', category: 'food', estimated_cost: 45000, visited: false }
  ];
  assert.equal(selectBudgetTargetStop(cheapStops), null);
  await seedMockTrip('trip-cheap-only', cheapStops);
  try {
    await assert.rejects(
      () => api.optimizeBudget('trip-cheap-only', 1),
      (err) => err instanceof ApiError && err.status === 409 && err.code === 'BUDGET_NO_SAVINGS'
    );
  } finally {
    setUseBackend(true);
    storage.clear();
  }
});

test('adapt 503 fallback preserves BOTH is_rain_mode and is_rush_hour and persists cleanly to PUT', async () => {
  const realFetch = globalThis.fetch;
  const tripId = 'trip-adapt-503';
  const visitedStop = {
    day_number: 1,
    order_index: 1,
    place_id: 'p-visited',
    place_name: 'Nhà thờ Đức Bà',
    visited: true,
    transit_info: {
      mode: 'grab_bike',
      distance_km: 1.0,
      duration_min: 7,
      estimated_fare_vnd: 13800,
      is_rain_mode: false,
      is_rush_hour: false
    }
  };
  const openStop = {
    day_number: 1,
    order_index: 2,
    place_id: 'p-open',
    place_name: 'Dinh Độc Lập',
    visited: false,
    transit_info: {
      mode: 'grab_bike',
      distance_km: 1.5,
      duration_min: 10,
      estimated_fare_vnd: 20000,
      label: '🚕 10 min ride (~₫20,000)',
      is_rain_mode: false,
      is_rush_hour: false
    }
  };

  let persistedItems = [visitedStop, openStop];
  const putPayloads = [];
  setUseBackend(true);
  globalThis.fetch = async (url, init = {}) => {
    const parsedBody = init.body ? JSON.parse(init.body) : null;
    if (String(url).includes(`/api/v1/trips/${tripId}`) && (init.method || 'GET') === 'GET') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          trip: { id: tripId, days: 1, transport_mode: 'grab_bike' },
          itinerary_items: persistedItems
        })
      };
    }
    if (String(url).includes('/api/v1/transit/adapt')) {
      return {
        ok: false,
        status: 503,
        json: async () => ({ detail: 'SERVICE_UNAVAILABLE' })
      };
    }
    if (String(url).includes(`/api/v1/trips/${tripId}`) && init.method === 'PUT') {
      putPayloads.push(parsedBody);
      persistedItems = parsedBody.itinerary_items;
      return { ok: true, status: 200, json: async () => ({ id: tripId, itinerary_items: persistedItems }) };
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  try {
    // Enable rain while keeping selected traffic flag on 503 fallback
    await api.applyRainMode(tripId, 1, true, { replaceOutdoor: false, isTraffic: true });
    assert.equal(putPayloads.length, 1);
    assert.deepEqual(putPayloads[0].itinerary_items[0], visitedStop);
    const stopAfterRainAndTraffic = putPayloads[0].itinerary_items[1].transit_info;
    assert.equal(stopAfterRainAndTraffic.is_rain_mode, true);
    assert.equal(stopAfterRainAndTraffic.mode, 'grab_car');
    assert.equal(stopAfterRainAndTraffic.is_rush_hour, true);
    assert.equal(stopAfterRainAndTraffic.duration_min, 30);

    // Disable traffic while keeping rain flag on 503 fallback
    await api.applyTrafficMode(tripId, 1, false, { isRaining: true });
    assert.equal(putPayloads.length, 2);
    assert.deepEqual(putPayloads[1].itinerary_items[0], visitedStop);
    const stopAfterTrafficOff = putPayloads[1].itinerary_items[1].transit_info;
    assert.equal(stopAfterTrafficOff.is_rain_mode, true);
    assert.equal(stopAfterTrafficOff.mode, 'grab_car');
    assert.equal(stopAfterTrafficOff.is_rush_hour, false);
    assert.equal(stopAfterTrafficOff.duration_min, 10);
  } finally {
    globalThis.fetch = realFetch;
    setUseBackend(true);
  }
});

test('translateApiError resolves ITEM_VISITED_LOCKED, TRANSIT_RATE_LIMITED, and BUDGET_NO_SAVINGS', () => {
  for (const lang of ['vi', 'en']) {
    const t = (key) => translations[lang][key] ?? key;
    for (const code of ['ITEM_VISITED_LOCKED', 'TRANSIT_RATE_LIMITED', 'BUDGET_NO_SAVINGS']) {
      const msg = translateApiError(t, new ApiError('err', code, 400));
      assert.ok(msg && msg !== translations[lang]['error.default'], `${lang} missing translation for ${code}`);
    }
  }
});

test('normalizeDistrict matches Q.3, Q3, District 3, and Quận 3', () => {
  for (const variant of ['Quận 3', 'Q3', 'Q.3', 'Q. 3', 'District 3']) {
    assert.equal(normalizeDistrict(variant), 'quan 3');
  }
  assert.equal(normalizeDistrict('Q. Bình Thạnh'), 'quan binh thanh');
  assert.equal(normalizeDistrict('Quận Bình Thạnh'), 'quan binh thanh');
});

test('optimizeBudget rejects swap that increases total cost (ticket + transit) from Q1 walk to Phu Nhuan ride', async () => {
  const realFetch = globalThis.fetch;
  const q1DayStops = [
    {
      day_number: 1,
      order_index: 1,
      place_id: 'p-q1-start',
      place_name: 'Nhà thờ Đức Bà',
      district: 'Quận 1',
      latitude: 10.7797,
      longitude: 106.699,
      estimated_cost: 0,
      visited: false
    },
    {
      day_number: 1,
      order_index: 2,
      place_id: 'p-q1-60k',
      place_name: 'Quán Q1 Giá 60k',
      category: 'food',
      district: 'Quận 1',
      latitude: 10.777,
      longitude: 106.698,
      estimated_cost: 60000,
      visited: false,
      transit_info: {
        mode: 'walk',
        distance_km: 0.4,
        duration_min: 5,
        estimated_fare_vnd: 0
      }
    },
    {
      day_number: 1,
      order_index: 3,
      place_id: 'p-q1-next',
      place_name: 'Dinh Độc Lập',
      district: 'Quận 1',
      latitude: 10.7769,
      longitude: 106.6956,
      estimated_cost: 0,
      visited: false,
      transit_info: {
        mode: 'walk',
        distance_km: 0.3,
        duration_min: 4,
        estimated_fare_vnd: 0
      }
    }
  ];

  // Net savings must be negative (60k + 0 + 0 = 60k vs 55k + Phú Nhuận rides > 100k)
  const impact = estimateBudgetSwapImpact(q1DayStops, 1, { memberCount: 1, defaultTransportMode: 'grab_bike' });
  assert.ok(impact.netSavings < 0, `Expected net increase in cost, got netSavings=${impact.netSavings}`);
  assert.equal(
    selectBudgetTargetStop(q1DayStops, { memberCount: 1, defaultTransportMode: 'grab_bike' }),
    null
  );

  // Even when called directly via API gateway with explicit targetOrderIndex=2, backend/local recompute blocks PUT
  let putCalled = false;
  setUseBackend(true);
  globalThis.fetch = async (url, init = {}) => {
    if (String(url).includes('/api/v1/trips/trip-q1-walk-trap') && (init.method || 'GET') === 'GET') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          trip: { id: 'trip-q1-walk-trap', days: 1, member_count: 1, transport_mode: 'grab_bike' },
          itinerary_items: q1DayStops
        })
      };
    }
    if (String(url).includes('/api/v1/transit/estimate')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          mode: 'ride',
          distance_km: 4.5,
          duration_min: 15,
          estimated_fare_vnd: 35000,
          label: '🚕 15 min ride (~₫35,000)'
        })
      };
    }
    if (init.method === 'PUT') {
      putCalled = true;
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  try {
    await assert.rejects(
      () => api.optimizeBudget('trip-q1-walk-trap', 1, 2),
      (err) => err instanceof ApiError && err.status === 409 && err.code === 'BUDGET_NO_SAVINGS'
    );
    assert.equal(putCalled, false, 'PUT must not be called when net swap cost increases');
  } finally {
    globalThis.fetch = realFetch;
    setUseBackend(true);
  }
});

test('source scan: ItineraryPanel resets stale rainAlternatives while loading and guards empty day', () => {
  const panelSrc = readFileSync(
    new URL('../src/components/itinerary/ItineraryPanel.jsx', import.meta.url),
    'utf8'
  );
  assert.ok(
    /setRainAlternatives\(\[\]\);\s*setRainAlternativesLoading\(true\);\s*api\s*\.searchPlaces/.test(panelSrc),
    'ItineraryPanel must clear rainAlternatives and set loading state before calling api.searchPlaces'
  );
  assert.ok(
    panelSrc.includes('dayItems.length > 0 && dayItems.every((it) => it.visited)'),
    'ItineraryPanel must guard [].every with dayItems.length > 0'
  );
  assert.ok(
    /api\s*\.searchPlaces\(\{\s*district:\s*rainTargetStop\.district\s*\|\|\s*'',\s*is_indoor:\s*true/.test(
      panelSrc
    ),
    'ItineraryPanel must pass is_indoor: true when searching rain alternatives'
  );
});

test('modal and save stay in parity for both 1-person and 4-person trips using ride / 5k-rounded fares', async () => {
  const realFetch = globalThis.fetch;
  const stops = [
    {
      day_number: 1,
      order_index: 1,
      place_id: 'p-q1-dinh',
      place_name: 'Dinh Độc Lập',
      district: 'Quận 1',
      latitude: 10.7769,
      longitude: 106.6956,
      estimated_cost: 0,
      visited: false
    },
    {
      day_number: 1,
      order_index: 2,
      place_id: 'p-q1-pho-95k',
      place_name: 'Quán Phở Q1 95k',
      category: 'food',
      district: 'Quận 1',
      latitude: 10.7775,
      longitude: 106.6975,
      estimated_cost: 95000,
      visited: false,
      transit_info: {
        mode: 'walk',
        distance_km: 0.3,
        duration_min: 4,
        estimated_fare_vnd: 0
      }
    }
  ];

  // For 1 person: 95k + 0 = 95k vs Cơm Tấm Ba Ghiền 55k + ride (~35k) = 90k -> positive net savings (5k)
  const onePersonImpact = estimateBudgetSwapImpact(stops, 1, { memberCount: 1 });
  const fourPersonImpact = estimateBudgetSwapImpact(stops, 1, { memberCount: 4 });
  assert.ok(onePersonImpact.netSavings > 0, `Expected >0 savings for 1 person, got ${onePersonImpact.netSavings}`);
  assert.ok(fourPersonImpact.netSavings > 100000, `Expected >100k savings for 4 people, got ${fourPersonImpact.netSavings}`);

  const target4 = selectBudgetTargetStop(stops, { memberCount: 4 });
  assert.equal(target4.place_id, 'p-q1-pho-95k');

  // Verify 4-person save path calls PUT with expected ride / 35k leg
  let persistedItems = [...stops];
  const putPayloads = [];
  setUseBackend(true);
  globalThis.fetch = async (url, init = {}) => {
    const parsedBody = init.body ? JSON.parse(init.body) : null;
    if (String(url).includes('/api/v1/trips/trip-4p-parity') && (init.method || 'GET') === 'GET') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          trip: { id: 'trip-4p-parity', days: 1, member_count: 4, transport_mode: 'grab_bike' },
          itinerary_items: persistedItems
        })
      };
    }
    if (String(url).includes('/api/v1/transit/estimate')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          mode: 'ride',
          distance_km: 4.3,
          duration_min: 14,
          estimated_fare_vnd: 35000,
          label: '🚕 14 min ride (~₫35,000)'
        })
      };
    }
    if (String(url).includes('/api/v1/trips/trip-4p-parity') && init.method === 'PUT') {
      putPayloads.push(parsedBody);
      persistedItems = parsedBody.itinerary_items;
      return { ok: true, status: 200, json: async () => ({ id: 'trip-4p-parity', itinerary_items: persistedItems }) };
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  try {
    await api.optimizeBudget('trip-4p-parity', 1, target4.order_index);
    assert.equal(putPayloads.length, 1);
    assert.equal(putPayloads[0].itinerary_items[1].place_id, 'p-com-tam-ba-ghien');
    assert.equal(putPayloads[0].itinerary_items[1].transit_info.mode, 'ride');
    assert.equal(putPayloads[0].itinerary_items[1].transit_info.estimated_fare_vnd, 35000);
  } finally {
    globalThis.fetch = realFetch;
    setUseBackend(true);
  }
});

test('api.searchPlaces sends is_indoor=true when backend enabled and filters is_indoor offline', async () => {
  const realFetch = globalThis.fetch;
  const requestedUrls = [];
  setUseBackend(true);
  globalThis.fetch = async (url) => {
    requestedUrls.push(String(url));
    return {
      ok: true,
      status: 200,
      json: async () => ({ total: 0, results: [] })
    };
  };

  try {
    await api.searchPlaces({ district: 'Quận 3', is_indoor: true, limit: 20 });
    assert.equal(requestedUrls.length, 1);
    assert.ok(requestedUrls[0].includes('is_indoor=true'), `Missing is_indoor=true in URL: ${requestedUrls[0]}`);
  } finally {
    globalThis.fetch = realFetch;
    setUseBackend(true);
  }

  // Offline filtering must return only indoor stops when is_indoor: true
  setUseBackend(false);
  try {
    const indoorOnly = await api.searchPlaces({ is_indoor: true, limit: 20 });
    assert.ok(indoorOnly.results.length > 0);
    assert.equal(indoorOnly.results.every((p) => Boolean(p.is_indoor) === true), true);
  } finally {
    setUseBackend(true);
  }
});
