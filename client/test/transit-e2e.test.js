import assert from 'node:assert/strict';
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
