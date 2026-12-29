import assert from 'node:assert/strict';
import test from 'node:test';
import {
  adjustBudgetWithDayAnchors,
  applyDayAnchorsToItems,
  computeReturnLegs,
  dayAnchorsStorageKey,
  legCostForGroup,
  readDayAnchors,
  resolveAllDayAnchors,
  saveDayAnchors,
  shiftTimeHHMM
} from '../src/lib/dayAnchors.js';
import { computeSummaryExpenses } from '../src/lib/tripSummary.js';

function createMemoryStorage() {
  const store = new Map();
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k)
  };
}

const SAMPLE_TRIP = {
  id: 'trip-anchors-1',
  days: 3,
  budget: 2_000_000,
  member_count: 2,
  companion: 'couple',
  transport_mode: 'grab_bike',
  start_location: 'Chợ Bến Thành, Quận 1',
  start_lat: 10.7726,
  start_lng: 106.6982
};

const SAMPLE_ITEMS = [
  {
    day_number: 1,
    order_index: 1,
    place_id: 'd1-s1',
    place_name: 'Dinh Độc Lập',
    latitude: 10.7769,
    longitude: 106.6956,
    start_time: '08:00',
    end_time: '09:30',
    estimated_cost: 40000,
    transit_info: null,
    visited: false
  },
  {
    day_number: 1,
    order_index: 2,
    place_id: 'd1-s2',
    place_name: 'Nhà thờ Đức Bà',
    latitude: 10.7797,
    longitude: 106.699,
    start_time: '10:00',
    end_time: '11:30',
    estimated_cost: 0,
    transit_info: { mode: 'grab_bike', distance_km: 1.0, duration_min: 5, estimated_fare_vnd: 13800 },
    visited: false
  },
  {
    day_number: 2,
    order_index: 1,
    place_id: 'd2-s1',
    place_name: 'Bảo tàng Mỹ thuật',
    latitude: 10.7698,
    longitude: 106.6995,
    start_time: '08:30',
    end_time: '10:00',
    estimated_cost: 30000,
    transit_info: null,
    visited: false
  },
  {
    day_number: 3,
    order_index: 1,
    place_id: 'd3-s1',
    place_name: 'Hồ Con Rùa',
    latitude: 10.7821,
    longitude: 106.6965,
    start_time: '09:00',
    end_time: '10:30',
    estimated_cost: 0,
    transit_info: null,
    visited: false
  }
];

test('resolveAllDayAnchors chains Day 1 end hotel into Day 2 start and supports per-day overrides', () => {
  const stored = {
    '1': {
      end: {
        mode: 'custom',
        label: 'Landmark 81',
        lat: 10.795,
        lng: 106.7218,
        visited: false
      }
    },
    '2': {
      end: {
        mode: 'return_start',
        visited: false
      }
    },
    '3': {
      start: {
        mode: 'custom',
        label: 'Sân bay Tân Sơn Nhất',
        lat: 10.8185,
        lng: 106.6588
      }
    }
  };

  const resolved = resolveAllDayAnchors(SAMPLE_TRIP, stored);
  assert.equal(resolved.days[1].start.source, 'trip_start');
  assert.equal(resolved.days[1].end.label, 'Landmark 81');

  // Day 2 automatically inherits Day 1's end destination and its return_start targets Landmark 81
  assert.equal(resolved.days[2].start.source, 'prev_day_end');
  assert.equal(resolved.days[2].start.lat, 10.795);
  assert.equal(resolved.days[2].end.source, 'return_start');
  assert.equal(resolved.days[2].end.lat, 10.795);
  assert.equal(resolved.days[2].end.lng, 106.7218);

  // Day 3 custom start overrides inheritance without mutating Day 1 or Day 2
  assert.equal(resolved.days[3].start.source, 'custom');
  assert.equal(resolved.days[3].start.label, 'Sân bay Tân Sơn Nhất');
  assert.equal(resolved.days[3].end, null);
  assert.equal(resolved.days[1].start.lat, 10.7726);
});

test('applyDayAnchorsToItems fills Start->Stop1 legs on all days while keeping visited Stop 1 locked', () => {
  const stored = {
    '1': {
      end: { mode: 'custom', label: 'Landmark 81', lat: 10.795, lng: 106.7218, visited: false }
    }
  };
  const resolved = resolveAllDayAnchors(SAMPLE_TRIP, stored);

  const itemsWithVisitedDay3 = SAMPLE_ITEMS.map((it) =>
    it.day_number === 3 ? { ...it, visited: true } : it
  );
  const effective = applyDayAnchorsToItems(SAMPLE_TRIP, itemsWithVisitedDay3, resolved);

  // Day 1 Stop 1 got start leg from Chợ Bến Thành
  assert.ok(effective[0].transit_info);
  assert.ok(effective[0].transit_info.distance_km > 0);
  assert.ok(effective[0].transit_info.estimated_fare_vnd >= 13800);
  assert.equal(effective[0].transit_info.end_time, '08:00');
  assert.notEqual(effective[0].transit_info.start_time, '');

  // Day 2 Stop 1 got start leg from Landmark 81 (inherited from Day 1 end, farther than Q1)
  assert.ok(effective[2].transit_info);
  assert.ok(effective[2].transit_info.distance_km > 3.0);
  assert.ok(effective[2].transit_info.estimated_fare_vnd > 13800);

  // Visited Day 3 Stop 1 stays untouched (null)
  assert.equal(effective[3].transit_info, null);
});

test('computeReturnLegs handles GrabBike, GrabCar, rain surge, rush hour, self_drive, and same coords', () => {
  const stored = {
    '1': { end: { mode: 'return_start', visited: false } },
    '2': { end: { mode: 'custom', label: 'Same Spot', lat: 10.7698, lng: 106.6995, visited: true } }
  };

  // Rain + rush hour + grab_car trip
  const rainyCarTrip = { ...SAMPLE_TRIP, transport_mode: 'grab_car', member_count: 5 };
  const resolved = resolveAllDayAnchors(rainyCarTrip, stored);
  // T-264: only a ride inside 17:00-19:00 is slowed, so this day ends at 17:30.
  const rainyItems = SAMPLE_ITEMS.map((it) =>
    it.day_number === 1
      ? {
          ...it,
          ...(it.order_index === 2 ? { start_time: '16:00', end_time: '17:30' } : {}),
          transit_info: {
            ...(it.transit_info || {}),
            mode: 'grab_car',
            is_rain_mode: true,
            is_rush_hour: true
          }
        }
      : it
  );

  const legs = computeReturnLegs(rainyCarTrip, rainyItems, resolved);
  assert.equal(legs.length, 2);

  // Day 1 return leg picks up rain surge, rush hour (+20m), and 2 cars for 5 travelers
  assert.equal(legs[0].day_number, 1);
  assert.equal(legs[0].transit_info.mode, 'grab_car');
  assert.equal(legs[0].transit_info.cars_needed, 2);
  assert.equal(legs[0].transit_info.is_rain_mode, true);
  assert.equal(legs[0].transit_info.is_rush_hour, true);
  assert.ok(legs[0].transit_info.duration_min >= 22);
  assert.equal(legs[0].transit_info.start_time, '17:30');
  assert.ok(legs[0].transit_info.estimated_fare_vnd >= 70000);

  // The same day ending at 11:30 keeps rush mode for its other rides, not for this one.
  const middayItems = rainyItems.map((it) => (it.order_index === 2 ? { ...it, end_time: '11:30' } : it));
  assert.equal(computeReturnLegs(rainyCarTrip, middayItems, resolved)[0].transit_info.is_rush_hour, false);

  // Day 2 custom end equals last stop coordinates -> 0 km / 0 đ
  assert.equal(legs[1].transit_info.distance_km, 0);
  assert.equal(legs[1].transit_info.estimated_fare_vnd, 0);
  assert.equal(legs[1].visited, true);

  // Self-drive forces 0 đ
  const selfDriveTrip = { ...SAMPLE_TRIP, transport_mode: 'self_drive' };
  const selfLegs = computeReturnLegs(selfDriveTrip, SAMPLE_ITEMS, resolveAllDayAnchors(selfDriveTrip, stored));
  assert.equal(selfLegs[0].transit_info.mode, 'self_drive');
  assert.equal(selfLegs[0].transit_info.estimated_fare_vnd, 0);
  assert.equal(legCostForGroup(selfLegs[0].transit_info, 4, 'self_drive'), 0);
});

test('adjustBudgetWithDayAnchors matches computeSummaryExpenses across all days and return legs', () => {
  const stored = {
    '1': { end: { mode: 'return_start', visited: false } },
    '2': { start: { mode: 'custom', label: 'Tân Sơn Nhất', lat: 10.8185, lng: 106.6588 } }
  };
  const resolved = resolveAllDayAnchors(SAMPLE_TRIP, stored);
  const effectiveItems = applyDayAnchorsToItems(SAMPLE_TRIP, SAMPLE_ITEMS, resolved);
  const returnLegs = computeReturnLegs(SAMPLE_TRIP, effectiveItems, resolved);

  const summary = computeSummaryExpenses(effectiveItems, {
    memberCount: SAMPLE_TRIP.member_count,
    initialBudget: SAMPLE_TRIP.budget,
    onlyVisited: false,
    returnLegs,
    transportMode: SAMPLE_TRIP.transport_mode
  });
  const adjusted = adjustBudgetWithDayAnchors(SAMPLE_TRIP, SAMPLE_ITEMS, null, effectiveItems, returnLegs);

  assert.equal(adjusted.activities_cost, summary.activitiesCost + summary.diningCost);
  assert.equal(adjusted.transit_cost, summary.transportCost);
  assert.equal(adjusted.total_estimated, summary.totalSpent);
  assert.ok(adjusted.transit_cost > 13800 * 2);

  // Also test adjusting a backend budget_summary baseline cleanly via delta
  const rawBudget = {
    total_budget: 2_000_000,
    activities_cost: 140_000,
    transit_cost: 27_600,
    total_estimated: 167_600
  };
  const adjustedFromServer = adjustBudgetWithDayAnchors(
    SAMPLE_TRIP,
    SAMPLE_ITEMS,
    rawBudget,
    effectiveItems,
    returnLegs
  );
  assert.equal(adjustedFromServer.transit_cost, summary.transportCost);
  assert.equal(adjustedFromServer.total_estimated, 140_000 + summary.transportCost);
});

test('readDayAnchors and saveDayAnchors sanitize, round-trip, and recover from corrupt JSON', () => {
  const storage = createMemoryStorage();
  const payload = {
    '1': {
      start: { mode: 'custom', label: 'Q1 Start', lat: 10.77, lng: 106.69 },
      end: { mode: 'return_start', visited: true }
    },
    badKey: { start: { mode: 'custom', lat: 10.77, lng: 106.69 } },
    '2': {
      start: { mode: 'custom', label: 'Out of bounds', lat: 55.0, lng: 106.69 },
      end: { mode: 'custom', label: 'Valid Hotel', lat: 10.79, lng: 106.71, visited: false }
    }
  };

  const saved = saveDayAnchors('demo', payload, storage);
  assert.deepEqual(Object.keys(saved), ['1', '2']);
  assert.equal(saved['2'].start, undefined);
  assert.equal(saved['2'].end.label, 'Valid Hotel');
  assert.deepEqual(readDayAnchors('demo', storage), saved);

  // Corrupt JSON fails safely to {}
  storage.setItem(dayAnchorsStorageKey('demo'), '{broken-json');
  assert.deepEqual(readDayAnchors('demo', storage), {});

  // Empty anchors cleans up key
  saveDayAnchors('demo', {}, storage);
  assert.equal(storage.getItem(dayAnchorsStorageKey('demo')), null);
});

test('shiftTimeHHMM shifts within day bounds cleanly', () => {
  assert.equal(shiftTimeHHMM('08:00', -15), '07:45');
  assert.equal(shiftTimeHHMM('00:05', -20), '00:00');
  assert.equal(shiftTimeHHMM('16:30', 22), '16:52');
  assert.equal(shiftTimeHHMM('invalid', 10), '');
});
