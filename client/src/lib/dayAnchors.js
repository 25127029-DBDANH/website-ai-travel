import { cleanAnchorLabel, resolveCoords } from './externalApps.js';
import { isValidSouthVnCoord } from './geoApi.js';
import { legArrivesInRush } from './itineraryAdaptive.js';
import { carsNeededForGroup, computeLegTransit } from './transitPricing.js';

export const DAY_ANCHORS_STORAGE_PREFIX = 'saigon-guide-day-anchors-v1:';

export const HCMC_QUICK_ANCHORS = Object.freeze([
  Object.freeze({
    id: 'ben-thanh',
    label: 'Chợ Bến Thành, Quận 1, TP.HCM',
    shortLabel: 'Chợ Bến Thành (Q.1)',
    lat: 10.7726,
    lng: 106.6982
  }),
  Object.freeze({
    id: 'bui-vien',
    label: 'Phố đi bộ Bùi Viện, Quận 1, TP.HCM',
    shortLabel: 'Bùi Viện (Q.1)',
    lat: 10.7674,
    lng: 106.6939
  }),
  Object.freeze({
    id: 'landmark-81',
    label: 'Vinhomes Landmark 81, Bình Thạnh, TP.HCM',
    shortLabel: 'Landmark 81 (Bình Thạnh)',
    lat: 10.7950,
    lng: 106.7218
  }),
  Object.freeze({
    id: 'tan-son-nhat',
    label: 'Sân bay Tân Sơn Nhất, Tân Bình, TP.HCM',
    shortLabel: 'Sân bay Tân Sơn Nhất',
    lat: 10.8185,
    lng: 106.6588
  })
]);

export function dayAnchorsStorageKey(tripId) {
  const id = String(tripId || '').trim();
  return id ? `${DAY_ANCHORS_STORAGE_PREFIX}${id}` : null;
}

function sanitizeCustomAnchorPoint(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const coords = resolveCoords(raw.lat ?? raw.latitude, raw.lng ?? raw.longitude);
  if (!coords || !isValidSouthVnCoord(coords.lat, coords.lng)) return null;
  return {
    mode: 'custom',
    label: cleanAnchorLabel(raw.label),
    lat: coords.lat,
    lng: coords.lng
  };
}

export function sanitizeDayAnchors(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const result = {};
  for (const [rawDay, entry] of Object.entries(raw)) {
    const dayNum = Math.trunc(Number(rawDay));
    if (!Number.isFinite(dayNum) || dayNum < 1 || !entry || typeof entry !== 'object') continue;
    const nextEntry = {};
    const start = sanitizeCustomAnchorPoint(entry.start);
    if (start) {
      nextEntry.start = start;
    }
    if (entry.end && typeof entry.end === 'object') {
      if (entry.end.mode === 'return_start') {
        nextEntry.end = {
          mode: 'return_start',
          visited: Boolean(entry.end.visited)
        };
      } else if (entry.end.mode === 'custom') {
        const endPoint = sanitizeCustomAnchorPoint(entry.end);
        if (endPoint) {
          nextEntry.end = {
            ...endPoint,
            visited: Boolean(entry.end.visited)
          };
        }
      }
    }
    if (nextEntry.start || nextEntry.end) {
      result[String(dayNum)] = nextEntry;
    }
  }
  return result;
}

export function readDayAnchors(tripId, storage = globalThis?.localStorage) {
  const key = dayAnchorsStorageKey(tripId);
  if (!key || !storage || typeof storage.getItem !== 'function') return {};
  try {
    const raw = storage.getItem(key);
    if (!raw) return {};
    return sanitizeDayAnchors(JSON.parse(raw));
  } catch {
    return {};
  }
}

// T-218: anchors now live on the backend (trip companion). This is only the one-time
// hand-off of anchors saved by older builds in this browser.
export function clearLegacyDayAnchors(tripId, storage = globalThis?.localStorage) {
  const key = dayAnchorsStorageKey(tripId);
  if (!key || !storage || typeof storage.removeItem !== 'function') return;
  try {
    storage.removeItem(key);
  } catch {
    // Ignore private browsing errors
  }
}

export function saveDayAnchors(tripId, anchors, storage = globalThis?.localStorage) {
  const key = dayAnchorsStorageKey(tripId);
  const sanitized = sanitizeDayAnchors(anchors);
  if (!key || !storage || typeof storage.setItem !== 'function') return sanitized;
  try {
    if (Object.keys(sanitized).length === 0) {
      storage.removeItem?.(key);
    } else {
      storage.setItem(key, JSON.stringify(sanitized));
    }
  } catch {
    // Ignore private browsing or quota errors
  }
  return sanitized;
}

export function isSameAnchorCoords(a, b, thresholdDeg = 0.0002) {
  const ca = resolveCoords(a?.lat ?? a?.latitude, a?.lng ?? a?.longitude);
  const cb = resolveCoords(b?.lat ?? b?.latitude, b?.lng ?? b?.longitude);
  if (!ca || !cb) return false;
  return Math.abs(ca.lat - cb.lat) < thresholdDeg && Math.abs(ca.lng - cb.lng) < thresholdDeg;
}

export function shiftTimeHHMM(hhmm, deltaMinutes) {
  const match = /^\s*(\d{1,2}):(\d{2})\s*$/.exec(String(hhmm || ''));
  if (!match) return '';
  const hours = Number(match[1]);
  const mins = Number(match[2]);
  if (!Number.isFinite(hours) || !Number.isFinite(mins) || hours < 0 || hours > 23 || mins < 0 || mins > 59) {
    return '';
  }
  const shifted = Math.max(0, Math.min(23 * 60 + 59, hours * 60 + mins + Math.round(Number(deltaMinutes) || 0)));
  const outH = Math.floor(shifted / 60);
  const outM = shifted % 60;
  return `${String(outH).padStart(2, '0')}:${String(outM).padStart(2, '0')}`;
}

export function legCostForGroup(transitInfo, memberCount = 1, tripTransportMode = null) {
  if (!transitInfo || typeof transitInfo !== 'object') return 0;
  if (tripTransportMode === 'self_drive' || transitInfo.mode === 'self_drive' || transitInfo.mode === 'walk') {
    return 0;
  }
  const safeMembers = Math.max(1, Number(memberCount) || 1);
  const fare = Math.max(0, Number(transitInfo.estimated_fare_vnd) || 0);
  if (fare === 0) return 0;
  if (transitInfo.mode === 'grab_bike') {
    return fare * safeMembers;
  }
  if (transitInfo.mode === 'grab_car') {
    const storedCars = Number(transitInfo.cars_needed || 0);
    const carsNeeded = storedCars > 0 ? storedCars : carsNeededForGroup(safeMembers);
    return storedCars === 0 && carsNeeded > 1 ? fare * carsNeeded : fare;
  }
  return fare;
}

export function resolveAllDayAnchors(trip, storedAnchors = {}, dayCountOverride = null) {
  const dayCount = Math.max(1, Math.trunc(Number(dayCountOverride ?? trip?.days) || 1));
  const rawTripCoords = resolveCoords(trip?.start_lat, trip?.start_lng);
  const tripStart =
    rawTripCoords && isValidSouthVnCoord(rawTripCoords.lat, rawTripCoords.lng)
      ? {
          source: 'trip_start',
          label: cleanAnchorLabel(trip?.start_location),
          lat: rawTripCoords.lat,
          lng: rawTripCoords.lng
        }
      : null;

  const days = {};
  for (let day = 1; day <= dayCount; day += 1) {
    const dayEntry = storedAnchors?.[String(day)] || {};
    const customStart = sanitizeCustomAnchorPoint(dayEntry.start);

    let resolvedStart = null;
    if (customStart) {
      resolvedStart = {
        source: 'custom',
        label: customStart.label,
        lat: customStart.lat,
        lng: customStart.lng
      };
    } else if (day > 1 && days[day - 1]?.end) {
      const prevEnd = days[day - 1].end;
      resolvedStart = {
        source: 'prev_day_end',
        label: prevEnd.label,
        lat: prevEnd.lat,
        lng: prevEnd.lng
      };
    } else if (tripStart) {
      resolvedStart = { ...tripStart };
    }

    let resolvedEnd = null;
    if (dayEntry.end?.mode === 'return_start') {
      if (resolvedStart) {
        resolvedEnd = {
          source: 'return_start',
          mode: 'return_start',
          label: resolvedStart.label,
          lat: resolvedStart.lat,
          lng: resolvedStart.lng,
          visited: Boolean(dayEntry.end.visited)
        };
      }
    } else if (dayEntry.end?.mode === 'custom') {
      const customEnd = sanitizeCustomAnchorPoint(dayEntry.end);
      if (customEnd) {
        resolvedEnd = {
          source: 'custom',
          mode: 'custom',
          label: customEnd.label,
          lat: customEnd.lat,
          lng: customEnd.lng,
          visited: Boolean(dayEntry.end.visited)
        };
      }
    }

    days[day] = {
      start: resolvedStart,
      end: resolvedEnd,
      hasCustomStart: Boolean(customStart),
      hasEnd: Boolean(resolvedEnd)
    };
  }

  return { tripStart, days };
}

export function computeStartLegTransit(
  startAnchor,
  firstStop,
  {
    defaultMode = 'grab_bike',
    memberCount = 1,
    isRaining = false,
    isRushHour = false,
    existingTransit = null
  } = {}
) {
  if (!startAnchor || !firstStop) return existingTransit || null;
  const startCoords = resolveCoords(startAnchor.lat ?? startAnchor.latitude, startAnchor.lng ?? startAnchor.longitude);
  const stopCoords = resolveCoords(firstStop.latitude ?? firstStop.lat, firstStop.longitude ?? firstStop.lng);
  if (!startCoords || !stopCoords) return existingTransit || null;

  const seedTransit = {
    ...(existingTransit || {}),
    is_rain_mode: Boolean(isRaining),
    is_rush_hour: Boolean(isRushHour)
  };
  let leg = computeLegTransit(
    { lat: startCoords.lat, lng: startCoords.lng },
    { ...firstStop, latitude: stopCoords.lat, longitude: stopCoords.lng, transit_info: seedTransit },
    { defaultMode, memberCount }
  );

  if (isSameAnchorCoords(startCoords, stopCoords)) {
    leg = {
      ...leg,
      distance_km: 0,
      duration_min: 0,
      estimated_fare_vnd: 0,
      is_min_fare: false
    };
  }

  const endTime = firstStop.start_time || existingTransit?.end_time || '';
  const startTime = endTime ? shiftTimeHHMM(endTime, -leg.duration_min) : '';
  return {
    ...leg,
    start_time: startTime,
    end_time: endTime
  };
}

export function computeReturnLegTransit(
  lastStop,
  endAnchor,
  {
    defaultMode = 'grab_bike',
    memberCount = 1,
    isRaining = false,
    isRushHour = false
  } = {}
) {
  if (!lastStop || !endAnchor) return null;
  const lastCoords = resolveCoords(lastStop.latitude ?? lastStop.lat, lastStop.longitude ?? lastStop.lng);
  const endCoords = resolveCoords(endAnchor.lat ?? endAnchor.latitude, endAnchor.lng ?? endAnchor.longitude);
  if (!lastCoords || !endCoords) return null;

  let leg = computeLegTransit(
    { latitude: lastCoords.lat, longitude: lastCoords.lng, end_time: lastStop.end_time || '' },
    {
      latitude: endCoords.lat,
      longitude: endCoords.lng,
      transit_info: {
        mode: defaultMode,
        is_rain_mode: Boolean(isRaining),
        is_rush_hour: Boolean(isRushHour)
      }
    },
    { defaultMode, memberCount }
  );

  if (isSameAnchorCoords(lastCoords, endCoords)) {
    leg = {
      ...leg,
      distance_km: 0,
      duration_min: 0,
      estimated_fare_vnd: 0,
      is_min_fare: false
    };
  }

  const startTime = lastStop.end_time || '';
  const endTime = startTime ? shiftTimeHHMM(startTime, leg.duration_min) : '';
  return {
    ...leg,
    start_time: startTime,
    end_time: endTime
  };
}

function getDayAdaptiveFlags(dayStops) {
  const unvisited = dayStops.filter((s) => !s?.visited);
  const pool = unvisited.length > 0 ? unvisited : dayStops;
  return {
    isRaining: pool.some((s) => Boolean(s?.transit_info?.is_rain_mode)),
    isRushHour: pool.some((s) => Boolean(s?.transit_info?.is_rush_hour))
  };
}

export function applyDayAnchorsToItems(trip, items = [], resolvedAnchors = null) {
  if (!Array.isArray(items) || items.length === 0 || !resolvedAnchors?.days) {
    return Array.isArray(items) ? items : [];
  }

  const memberCount = Math.max(1, Number(trip?.member_count) || (trip?.companion === 'solo' ? 1 : 4));
  const defaultMode = trip?.transport_mode || 'grab_bike';

  const indicesByDay = new Map();
  items.forEach((item, idx) => {
    const day = Number(item?.day_number);
    if (!Number.isFinite(day)) return;
    if (!indicesByDay.has(day)) indicesByDay.set(day, []);
    indicesByDay.get(day).push(idx);
  });

  const nextItems = [...items];
  for (const [day, indices] of indicesByDay.entries()) {
    indices.sort((a, b) => Number(items[a]?.order_index || 0) - Number(items[b]?.order_index || 0));
    const firstIdx = indices[0];
    const firstStop = items[firstIdx];
    const dayAnchor = resolvedAnchors.days?.[day];
    const resolvedStart = dayAnchor?.start;
    if (!firstStop || firstStop.visited || !resolvedStart) continue;

    const shouldCompute =
      !firstStop.transit_info ||
      resolvedStart.source !== 'trip_start' ||
      (defaultMode === 'self_drive' && firstStop.transit_info.mode !== 'self_drive');

    if (!shouldCompute) continue;

    const dayStops = indices.map((idx) => items[idx]);
    const { isRaining, isRushHour } = getDayAdaptiveFlags(dayStops);
    const transitInfo = computeStartLegTransit(resolvedStart, firstStop, {
      defaultMode,
      memberCount,
      isRaining,
      // T-264: only a leg inside 17:00-19:00 is slowed, like the legs between stops.
      isRushHour: isRushHour && legArrivesInRush(firstStop),
      existingTransit: firstStop.transit_info
    });
    if (transitInfo) {
      nextItems[firstIdx] = {
        ...firstStop,
        transit_info: transitInfo
      };
    }
  }

  return nextItems;
}

export function computeReturnLegs(trip, effectiveItems = [], resolvedAnchors = null) {
  if (!Array.isArray(effectiveItems) || effectiveItems.length === 0 || !resolvedAnchors?.days) {
    return [];
  }

  const memberCount = Math.max(1, Number(trip?.member_count) || (trip?.companion === 'solo' ? 1 : 4));
  const defaultMode = trip?.transport_mode || 'grab_bike';

  const stopsByDay = new Map();
  for (const item of effectiveItems) {
    const day = Number(item?.day_number);
    if (!Number.isFinite(day)) continue;
    if (!stopsByDay.has(day)) stopsByDay.set(day, []);
    stopsByDay.get(day).push(item);
  }

  const legs = [];
  const days = [...stopsByDay.keys()].sort((a, b) => a - b);
  for (const day of days) {
    const endAnchor = resolvedAnchors.days?.[day]?.end;
    if (!endAnchor) continue;
    const dayStops = [...stopsByDay.get(day)].sort((a, b) => Number(a?.order_index || 0) - Number(b?.order_index || 0));
    const lastStop = dayStops[dayStops.length - 1];
    if (!lastStop) continue;
    const { isRaining, isRushHour } = getDayAdaptiveFlags(dayStops);
    const transitInfo = computeReturnLegTransit(lastStop, endAnchor, {
      defaultMode,
      memberCount,
      isRaining,
      isRushHour: isRushHour && legArrivesInRush({ start_time: lastStop.end_time })
    });
    if (!transitInfo) continue;
    legs.push({
      day_number: day,
      anchor: endAnchor,
      fromStop: lastStop,
      transit_info: transitInfo,
      visited: Boolean(endAnchor.visited)
    });
  }

  return legs;
}

export function adjustBudgetWithDayAnchors(
  trip,
  rawItems = [],
  rawBudget = null,
  effectiveItems = [],
  returnLegs = []
) {
  const memberCount = Math.max(1, Number(trip?.member_count) || (trip?.companion === 'solo' ? 1 : 4));
  const tripMode = trip?.transport_mode || null;

  const rawTransitSum = (Array.isArray(rawItems) ? rawItems : []).reduce(
    (sum, item) => sum + legCostForGroup(item?.transit_info, memberCount, tripMode),
    0
  );
  const effectiveStopTransitSum = (Array.isArray(effectiveItems) ? effectiveItems : []).reduce(
    (sum, item) => sum + legCostForGroup(item?.transit_info, memberCount, tripMode),
    0
  );
  const returnTransitSum = (Array.isArray(returnLegs) ? returnLegs : []).reduce(
    (sum, leg) => sum + legCostForGroup(leg?.transit_info, memberCount, tripMode),
    0
  );

  const activitiesCost = rawBudget
    ? Number(rawBudget.activities_cost) || 0
    : (Array.isArray(effectiveItems) ? effectiveItems : []).reduce(
        (sum, item) => sum + (Number(item?.estimated_cost) || 0) * memberCount,
        0
      );

  // The backend total already includes the anchor cost stored with the trip (T-218):
  // take it out, then add the cost computed from the current anchors.
  const storedAnchorCost = rawBudget ? Number(rawBudget.anchor_transit_cost) || 0 : 0;
  const baseTransitCost = rawBudget
    ? (Number(rawBudget.transit_cost) || 0) - storedAnchorCost
    : rawTransitSum;
  const deltaTransit = Math.round(effectiveStopTransitSum + returnTransitSum - rawTransitSum);
  const transitCost = Math.max(0, baseTransitCost + deltaTransit);
  const totalEstimated = activitiesCost + transitCost;
  const totalBudget = Number(rawBudget?.total_budget ?? trip?.budget) || 0;
  const percentage = totalBudget > 0 ? Math.round((totalEstimated / totalBudget) * 100) : 0;
  const health =
    totalBudget > 0 && totalEstimated > totalBudget
      ? 'over_budget'
      : totalBudget > 0 && totalEstimated > totalBudget * 0.85
        ? 'near_budget'
        : 'under_budget';

  return {
    ...(rawBudget || {}),
    total_budget: totalBudget,
    total_estimated: totalEstimated,
    activities_cost: activitiesCost,
    transit_cost: transitCost,
    member_count: memberCount,
    per_person_estimated: Math.round(totalEstimated / memberCount),
    percentage,
    health,
    anchor_transit_cost: tripMode === 'self_drive' ? 0 : deltaTransit
  };
}
