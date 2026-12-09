import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  carsNeededForGroup,
  computeLegTransit,
  estimateBrandFares,
  estimateRoadDistanceKm,
  haversineKm,
  recalculateDayTransits,
  resolveRideLegMetrics
} from '../src/lib/transitPricing.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

test('estimateRoadDistanceKm applies 1.3x urban road factor over haversine', () => {
  const straight = haversineKm(10.7769, 106.6953, 10.7798, 106.699);
  const road = estimateRoadDistanceKm(10.7769, 106.6953, 10.7798, 106.699);
  assert.ok(road > straight);
  assert.equal(road, Math.round(straight * 1.3 * 100) / 100);
});

test('carsNeededForGroup scales 1 car per 4 passengers', () => {
  assert.equal(carsNeededForGroup(1), 1);
  assert.equal(carsNeededForGroup(4), 1);
  assert.equal(carsNeededForGroup(5), 2);
  assert.equal(carsNeededForGroup(8), 2);
});

test('estimateBrandFares returns distinct prices across Grab, Xanh SM, and Be', () => {
  const shortFares = estimateBrandFares(1.5, { memberCount: 4 });
  assert.equal(shortFares.length, 3);
  const carPricesShort = new Set(shortFares.map((f) => f.totalCarFareVnd));
  assert.equal(carPricesShort.size, 3, 'All 3 car brands should show distinct estimates');

  // Under 2km opening fare: Xanh SM Car (27k) < BeCar (29k) < GrabCar (32k)
  const xanhShort = shortFares.find((f) => f.id === 'xanhsm');
  assert.equal(xanhShort.isCheapestCar, true);

  // Longer 6km leg: BeCar (29k + 4*11k = 73k) becomes cheapest vs GrabCar (80k) & Xanh SM (79k)
  const longFares = estimateBrandFares(6.0, { memberCount: 5 });
  const beLong = longFares.find((f) => f.id === 'be');
  assert.equal(beLong.carsNeeded, 2);
  assert.equal(beLong.totalCarFareVnd, beLong.carFarePerCarVnd * 2);
  assert.equal(beLong.isCheapestCar, true);
});

test('recalculateDayTransits updates unvisited adjacent legs on swap while keeping visited locked', () => {
  const stop1 = {
    day_number: 1,
    order_index: 1,
    place_id: 'p1',
    place_name: 'Stop 1',
    latitude: 10.7769,
    longitude: 106.6953,
    end_time: '10:00',
    visited: true
  };
  const stop2Old = {
    day_number: 1,
    order_index: 2,
    place_id: 'p2',
    place_name: 'Stop 2 Near',
    latitude: 10.778,
    longitude: 106.697,
    start_time: '10:15',
    end_time: '12:00',
    visited: false,
    transit_info: { mode: 'grab_car', distance_km: 0.3, estimated_fare_vnd: 29000 }
  };
  const stop3Visited = {
    day_number: 1,
    order_index: 3,
    place_id: 'p3',
    place_name: 'Stop 3 Visited',
    latitude: 10.795,
    longitude: 106.715,
    start_time: '12:30',
    end_time: '14:00',
    visited: true,
    transit_info: { mode: 'grab_car', distance_km: 2.5, estimated_fare_vnd: 38000 }
  };
  const stop4Unvisited = {
    day_number: 1,
    order_index: 4,
    place_id: 'p4',
    place_name: 'Stop 4 Open',
    latitude: 10.762,
    longitude: 106.682,
    start_time: '14:30',
    end_time: '16:00',
    visited: false,
    transit_info: { mode: 'grab_car', distance_km: 1.0, estimated_fare_vnd: 32000 }
  };

  // Swap stop2 to somewhere far (Tân Bình) while keeping stop3 visited
  const stop2New = {
    ...stop2Old,
    place_id: 'p2-far',
    place_name: 'Stop 2 Far',
    latitude: 10.8185,
    longitude: 106.6588
  };

  const recalculated = recalculateDayTransits(
    [stop1, stop2New, stop3Visited, stop4Unvisited],
    1,
    { defaultMode: 'grab_car', memberCount: 4 }
  );

  // Leg 1->2 updated significantly (> 5km road distance)
  assert.ok(recalculated[1].transit_info.distance_km > 5.0);
  assert.ok(recalculated[1].transit_info.estimated_fare_vnd > 50000);

  // Stop 3 was already visited -> transit_info MUST remain untouched
  assert.deepEqual(recalculated[2].transit_info, stop3Visited.transit_info);

  // Leg 3->4 updated from stop3Visited to stop4Unvisited
  const expectedLeg4 = computeLegTransit(stop3Visited, stop4Unvisited, {
    defaultMode: 'grab_car',
    memberCount: 4
  });
  assert.equal(recalculated[3].transit_info.distance_km, expectedLeg4.distance_km);
  assert.equal(recalculated[3].transit_info.estimated_fare_vnd, expectedLeg4.estimated_fare_vnd);
});

test('rain and rush-hour recalculation preserve self-drive from the starting address', () => {
  const items = [1, 2].map((order) => ({
    day_number: 1,
    order_index: order,
    latitude: 10.77 + order * 0.01,
    longitude: 106.70,
    transit_info: { mode: 'self_drive', is_rain_mode: true, is_rush_hour: true }
  }));
  const updated = recalculateDayTransits(items, 1, {
    startPoint: { lat: 10.76, lng: 106.69 },
    memberCount: 6,
    defaultMode: 'self_drive'
  });
  for (const stop of updated) {
    assert.equal(stop.transit_info.mode, 'self_drive');
    assert.equal(stop.transit_info.estimated_fare_vnd, 0);
    assert.ok(stop.transit_info.distance_km > 0);
    assert.ok(stop.transit_info.duration_min > 20);
  }
});

test('estimateBrandFares computes per-group totalBikeFareVnd accurately for 1 vs 2 travelers (#113)', () => {
  const solo231 = estimateBrandFares(2.31, { memberCount: 1 });
  const couple231 = estimateBrandFares(2.31, { memberCount: 2 });

  const grabSolo = solo231.find((f) => f.id === 'grab');
  assert.equal(grabSolo.bikeFareVnd, 15288);
  assert.equal(grabSolo.totalBikeFareVnd, 15288);

  const grabCouple = couple231.find((f) => f.id === 'grab');
  const xanhCouple = couple231.find((f) => f.id === 'xanhsm');
  const beCouple = couple231.find((f) => f.id === 'be');
  assert.equal(grabCouple.bikeFareVnd, 15288);
  assert.equal(grabCouple.totalBikeFareVnd, 30576);
  assert.equal(xanhCouple.bikeFareVnd, 15988);
  assert.equal(xanhCouple.totalBikeFareVnd, 31976);
  assert.equal(beCouple.bikeFareVnd, 13895);
  assert.equal(beCouple.totalBikeFareVnd, 27790);

  const couple31 = estimateBrandFares(3.1, { memberCount: 2 });
  assert.equal(couple31.find((f) => f.id === 'grab').totalBikeFareVnd, 38160);
  assert.equal(couple31.find((f) => f.id === 'xanhsm').totalBikeFareVnd, 39560);
  assert.equal(couple31.find((f) => f.id === 'be').totalBikeFareVnd, 34900);
});

test('resolveRideLegMetrics prefers displayed routeLeg distance and drops mismatched provider quotes (#113)', () => {
  const originStop = { latitude: 10.7757, longitude: 106.7 };
  const stop = {
    latitude: 10.7916,
    longitude: 106.6974,
    transit_info: { distance_km: 2.31, duration_min: 7 }
  };
  const live = {
    distance_km: 2.31,
    duration_min: 7,
    providers: [{ id: 'grab', bike_fare_vnd: 15288, car_fare_vnd: 35720 }]
  };

  // When road route leg differs (3.1 km vs Haversine*1.3 2.31 km), prefer routeLeg and ignore mismatched quotes.
  const routed = resolveRideLegMetrics({
    stop,
    originStop,
    routeLeg: { distance_km: 3.1, duration_min: 8.2 },
    live
  });
  assert.equal(routed.hasReliableDistance, true);
  assert.equal(routed.distanceKm, 3.1);
  assert.equal(routed.estimatedMin, 8);
  assert.equal(routed.providers, undefined);

  // Without a differing routeLeg, keep live /transit/estimate distance & provider quotes.
  const fromLive = resolveRideLegMetrics({ stop, originStop, live });
  assert.equal(fromLive.hasReliableDistance, true);
  assert.equal(fromLive.distanceKm, 2.31);
  assert.equal(fromLive.estimatedMin, 7);
  assert.deepEqual(fromLive.providers, live.providers);

  // When routeLeg happens to match live distance within 0.05 km, preserve live providers.
  const matched = resolveRideLegMetrics({
    stop,
    originStop,
    routeLeg: { distance_km: 2.33, duration_min: 7 },
    live
  });
  assert.equal(matched.distanceKm, 2.33);
  assert.deepEqual(matched.providers, live.providers);

  // Stop 1 with no origin coords or stored distance stays unavailable.
  const unavailable = resolveRideLegMetrics({ stop: { latitude: 10.77, longitude: 106.7 } });
  assert.equal(unavailable.hasReliableDistance, false);
  assert.equal(unavailable.distanceKm, null);
  assert.equal(unavailable.estimatedMin, null);
});

test('source regression: RidePickerModal uses totalBikeFareVnd and receives routeLeg from ItineraryPanel/PlaceDrawer (#113)', () => {
  const rideSrc = fs.readFileSync(
    path.resolve(__dirname, '../src/components/common/RidePickerModal.jsx'),
    'utf8'
  );
  const drawerSrc = fs.readFileSync(
    path.resolve(__dirname, '../src/components/place/PlaceDrawer.jsx'),
    'utf8'
  );
  const panelSrc = fs.readFileSync(
    path.resolve(__dirname, '../src/components/itinerary/ItineraryPanel.jsx'),
    'utf8'
  );

  assert.match(rideSrc, /resolveRideLegMetrics\(/);
  assert.match(rideSrc, /totalBikeFareVnd/);
  assert.doesNotMatch(rideSrc, /\.bikeFareVnd\b/);
  assert.match(rideSrc, /itinerary\.transit\.bikesCount/);
  assert.match(drawerSrc, /routeLeg=\{actions\?\.routeLeg \|\| null\}/);
  assert.match(panelSrc, /routeLeg/);
});
