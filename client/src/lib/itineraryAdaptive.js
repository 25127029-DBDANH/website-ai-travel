/**
 * Pure selection and filtering helpers shared by ItineraryPanel adaptive modals
 * and tested directly in node:test suites.
 */

import { itineraryMeal } from './mealPlanning.js';
import {
  AUTO_WALK_MAX_KM, computeLegTransit, estimateRoadDistanceKm, resolvePointCoords
} from './transitPricing.js';

export const BUDGET_REPLACEMENT_COST = 55000;
export const BUDGET_REPLACEMENT_PLACE_ID = 'p-com-tam-ba-ghien';
export const BUDGET_REPLACEMENT_LOCATION = {
  latitude: 10.7925,
  longitude: 106.671
};

export function normalizeCandidateName(name) {
  return String(name || '')
    .replace(/\([^)]*\)/g, '')
    .replace(/[đĐ]/g, 'd')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export function normalizeDistrict(district) {
  return String(district || '')
    .replace(/[đĐ]/g, 'd')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
    .replace(/^(?:district|quan|q\.?)\s*(?=\d)/, 'quan ')
    .replace(/^(?:district|q\.)\s+/, 'quan ');
}

export function approxRoadMeters(fromStop, toStop) {
  const from = resolvePointCoords(fromStop);
  const to = resolvePointCoords(toStop);
  if (!from || !to) return null;
  return Math.max(50, Math.round(1000 * estimateRoadDistanceKm(from.lat, from.lng, to.lat, to.lng)));
}

export function sortDayStops(items, dayNumber = null) {
  const filtered =
    dayNumber == null
      ? (items || []).map((item, index) => ({ item, index }))
      : (items || [])
          .map((item, index) => ({ item, index }))
          .filter(({ item }) => Number(item?.day_number) === Number(dayNumber));
  filtered.sort((a, b) => {
    const orderDiff = Number(a.item?.order_index ?? 0) - Number(b.item?.order_index ?? 0);
    return orderDiff !== 0 ? orderDiff : a.index - b.index;
  });
  return filtered.map(({ item }) => item);
}

export function selectRainTargetStop(dayItems) {
  const sorted = sortDayStops(dayItems);
  return sorted.find((it) => !it.is_indoor && !it.visited) || null;
}

const MEAL_CATEGORIES = new Set(['food', 'restaurant', 'street_food']);
const CAFE_CATEGORIES = new Set(['cafe', 'coffee']);
const RUSH_START_MIN = 17 * 60;
const RUSH_END_MIN = 19 * 60;

export function stopSlotGroup(stop) {
  if (!stop || typeof stop !== 'object') return 'general';
  const cat = String(stop.category || '').trim().toLowerCase();
  if (itineraryMeal(stop) || MEAL_CATEGORIES.has(cat)) return 'meal';
  if (CAFE_CATEGORIES.has(cat)) return 'cafe';
  return 'general';
}

export function resolveRainBudgetCap(
  targetStop,
  { maxCostPerPerson, tripBudget, dayCount = 1, memberCount = 1 } = {}
) {
  if (Number.isFinite(Number(maxCostPerPerson)) && Number(maxCostPerPerson) > 0) {
    return Number(maxCostPerPerson);
  }
  const stopCost = Math.max(0, Number(targetStop?.estimated_cost ?? targetStop?.entry_fee_vnd ?? 0) || 0);
  if (Number(tripBudget) > 0) {
    const safeDays = Math.max(1, Number(dayCount) || 1);
    const safeMembers = Math.max(1, Number(memberCount) || 1);
    const perPersonPerDay = Number(tripBudget) / (safeDays * safeMembers);
    return Math.max(Math.round(stopCost * 2.5), Math.round(perPersonPerDay * 0.45), 150_000);
  }
  if (stopCost > 0) {
    return Math.max(Math.round(stopCost * 3), 250_000);
  }
  return Infinity;
}

export function buildRainAlternatives({
  targetStop,
  allItems = [],
  searchResults = null,
  fallbackAlternatives = [],
  lang = 'vi',
  maxCostPerPerson = null,
  tripBudget = null,
  dayCount = 1,
  memberCount = 1
}) {
  if (!targetStop) return [];

  const usedIds = new Set(allItems.map((it) => String(it.place_id || '')).filter(Boolean));
  const usedNames = new Set(allItems.map((it) => normalizeCandidateName(it.place_name)).filter(Boolean));
  const targetDistrict = normalizeDistrict(targetStop.district);
  const slotGroup = stopSlotGroup(targetStop);
  const stopCost = Math.max(0, Number(targetStop?.estimated_cost ?? targetStop?.entry_fee_vnd ?? 0) || 0);
  const budgetCap = resolveRainBudgetCap(targetStop, {
    maxCostPerPerson,
    tripBudget,
    dayCount,
    memberCount
  });

  const matchesSlotAndBudget = (candidate) => {
    const cost = Number(candidate?.entry_fee_vnd ?? candidate?.estimated_cost ?? 0);
    if (Number.isFinite(cost) && cost > budgetCap) return false;
    if (slotGroup === 'meal') return stopSlotGroup(candidate) === 'meal';
    if (slotGroup === 'cafe') return stopSlotGroup(candidate) === 'cafe';
    return true;
  };

  const sameDistrictFallback = (fallbackAlternatives || []).filter((alt) => {
    if (!alt) return false;
    const altId = String(alt.place_id || '');
    const altName = normalizeCandidateName(alt.place_name);
    if (altId && usedIds.has(altId)) return false;
    if (altName && usedNames.has(altName)) return false;
    if (targetDistrict && normalizeDistrict(alt.district) !== targetDistrict) return false;
    return matchesSlotAndBudget(alt);
  });

  if (!Array.isArray(searchResults)) {
    return sameDistrictFallback;
  }

  const dynamic = searchResults
    .filter((p) => {
      if (!p || !p.is_indoor) return false;
      const pid = String(p.id || p.place_id || '');
      const pname = normalizeCandidateName(p.name_vi || p.name || p.place_name);
      if (pid && usedIds.has(pid)) return false;
      if (pname && usedNames.has(pname)) return false;
      if (targetDistrict && p.district && normalizeDistrict(p.district) !== targetDistrict) {
        return false;
      }
      return matchesSlotAndBudget(p);
    })
    .map((p) => {
      const meters = approxRoadMeters(targetStop, p);
      const cost = Number(p.entry_fee_vnd ?? p.estimated_cost ?? 0);
      return {
        item: {
          place_id: String(p.id || p.place_id),
          place_name: p.name_vi || p.name || p.place_name,
          category: p.category || 'sightseeing',
          description: p.description || '',
          address: p.address || '',
          district: p.district || targetStop.district || '',
          latitude: p.latitude,
          longitude: p.longitude,
          estimated_cost: Number.isFinite(cost) ? cost : 0,
          editorial_score: p.average_rating ?? p.editorial_score ?? 4.5,
          photo_url: p.photo_url || null,
          is_indoor: true,
          distance_note:
            meters != null
              ? lang === 'vi'
                ? `Cách ${meters}m · Trong nhà`
                : `${meters}m away · Indoor`
              : lang === 'vi'
              ? 'Cùng quận · Trong nhà'
              : 'Same district · Indoor'
        },
        costDiff: Math.abs((Number.isFinite(cost) ? cost : 0) - stopCost),
        meters: meters ?? Infinity
      };
    })
    .sort((a, b) => a.costDiff - b.costDiff || a.meters - b.meters)
    .slice(0, 3)
    .map((entry) => entry.item);

  return dynamic.length > 0 ? dynamic : sameDistrictFallback;
}

function parseClockMinutes(clockText) {
  const match = String(clockText || '').match(/(\d{1,2}):(\d{2})/);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (!Number.isInteger(hours) || !Number.isInteger(minutes) || hours < 0 || hours > 23 || minutes < 0 || minutes > 59) {
    return null;
  }
  return hours * 60 + minutes;
}

export function parseStopStartMinutes(stop) {
  if (!stop || typeof stop !== 'object') return null;
  const explicit = parseClockMinutes(stop.start_time);
  if (explicit !== null) return explicit;
  return parseClockMinutes(stop.time_slot);
}

function parseStopEndMinutes(stop) {
  if (!stop || typeof stop !== 'object') return null;
  const explicit = parseClockMinutes(stop.end_time);
  if (explicit !== null) return explicit;
  const matches = [...String(stop.time_slot || '').matchAll(/(\d{1,2}):(\d{2})/g)];
  if (matches.length >= 2) {
    return parseClockMinutes(`${matches[1][1]}:${matches[1][2]}`);
  }
  return null;
}

export function isRushHourStop(stop) {
  const start = parseStopStartMinutes(stop);
  if (start === null) return false;
  if (start >= RUSH_START_MIN && start < RUSH_END_MIN) return true;
  const end = parseStopEndMinutes(stop);
  return end !== null && start < RUSH_END_MIN && end > RUSH_START_MIN;
}

export function selectRushTargetLeg(dayItems) {
  const sorted = sortDayStops(dayItems);
  const candidates = [];
  for (let i = 1; i < sorted.length; i += 1) {
    const targetStop = sorted[i];
    if (!targetStop || targetStop.visited || !isRushHourStop(targetStop)) continue;
    const fromStop = sorted[i - 1];
    const fromDistrict = normalizeDistrict(fromStop?.district);
    const toDistrict = normalizeDistrict(targetStop?.district);
    const isCrossDistrict = Boolean(fromDistrict && toDistrict && fromDistrict !== toDistrict);
    candidates.push({ fromStop, targetStop, isCrossDistrict });
  }
  if (candidates.length === 0) return null;
  return candidates.find((cand) => cand.isCrossDistrict) || candidates[0];
}

export function selectRushTargetStop(dayItems) {
  return selectRushTargetLeg(dayItems)?.targetStop || null;
}

export function filterRushAlternatives(allItems = [], candidates = [], targetStop = null) {
  const usedIds = new Set(allItems.map((it) => String(it.place_id || '')).filter(Boolean));
  const usedNames = new Set(allItems.map((it) => normalizeCandidateName(it.place_name)).filter(Boolean));
  const slotGroup = targetStop ? stopSlotGroup(targetStop) : 'general';
  const targetDistrict = targetStop ? normalizeDistrict(targetStop.district) : '';

  return (candidates || []).filter((alt) => {
    if (!alt) return false;
    if (usedIds.has(String(alt.place_id || ''))) return false;
    if (usedNames.has(normalizeCandidateName(alt.place_name))) return false;
    if (targetStop) {
      if (slotGroup === 'meal' && stopSlotGroup(alt) !== 'meal') return false;
      if (slotGroup === 'cafe' && stopSlotGroup(alt) !== 'cafe') return false;
      if (targetDistrict && alt.district && normalizeDistrict(alt.district) !== targetDistrict) {
        return false;
      }
    }
    return true;
  });
}

export function resolveEffectiveGoogleMapsMode({
  tripMode,
  legMode,
  rainMode = false,
  visited = false
} = {}) {
  if (legMode) {
    if (rainMode && !visited && legMode === 'grab_bike') return 'grab_car';
    return legMode;
  }
  const base = tripMode || 'grab_bike';
  if (rainMode && !visited && base !== 'self_drive' && base !== 'public') {
    return 'grab_car';
  }
  return base;
}

export function effectiveLegFare(transitInfo, memberCount = 1) {
  if (!transitInfo || typeof transitInfo !== 'object') return 0;
  const fare = Number(transitInfo.estimated_fare_vnd || 0);
  if (!Number.isFinite(fare) || fare <= 0) return 0;
  const members = Math.max(1, Number(memberCount || 1));
  return transitInfo.mode === 'grab_bike' ? fare * members : fare;
}

export function resolveHcmcPoint(point) {
  if (!point || typeof point !== 'object') return null;
  const lat = Number(point.latitude ?? point.lat);
  const lng = Number(point.longitude ?? point.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < 10.35 || lat > 11.2 || lng < 106.35 || lng > 107.05) return null;
  return { lat, lng };
}

export function finalizeLegTransit(baseLeg, existingTransit, { defaultTransportMode = 'grab_bike', memberCount = 1 } = {}) {
  if (!baseLeg) return existingTransit;
  const selfDrive = defaultTransportMode === 'self_drive' || existingTransit?.mode === 'self_drive';
  const preferred = existingTransit?.original_mode || existingTransit?.previous_mode || existingTransit?.mode;
  const rideMode = preferred === 'grab_car' || preferred === 'grab_bike' ? preferred : defaultTransportMode;
  const mode = selfDrive ? 'self_drive' : baseLeg.mode === 'walk' ? 'walk' : rideMode;
  const dryTransit = { ...existingTransit, distance_km: baseLeg.distance_km, mode, is_rain_mode: false };
  const options = { defaultMode: defaultTransportMode, memberCount };
  const dry = computeLegTransit(null, { transit_info: dryTransit }, options);
  if (!existingTransit?.is_rain_mode) return dry;
  return computeLegTransit(null, { transit_info: {
    ...dry, is_rain_mode: true, original_fare_vnd: dry.estimated_fare_vnd, original_mode: dry.mode
  } }, options);
}

export function estimateLocalLegTransit(fromStop, toStop, existingTransit = null, options = {}) {
  const from = resolveHcmcPoint(fromStop);
  const to = resolveHcmcPoint(toStop);
  if (!from || !to) return existingTransit;
  const distance = estimateRoadDistanceKm(from.lat, from.lng, to.lat, to.lng);
  return finalizeLegTransit({
    distance_km: distance, mode: distance <= AUTO_WALK_MAX_KM ? 'walk' : 'ride'
  }, existingTransit, options);
}

export function estimateBudgetSwapImpact(
  sortedDayItems,
  targetIndex,
  {
    replacementCost = BUDGET_REPLACEMENT_COST,
    replacementLocation = BUDGET_REPLACEMENT_LOCATION,
    memberCount = 1,
    defaultTransportMode = 'grab_bike',
    startPoint = null
  } = {}
) {
  const list = Array.isArray(sortedDayItems) ? sortedDayItems : [];
  const target = list[targetIndex];
  if (!target) {
    return { currentTotal: 0, newTotal: 0, netSavings: 0 };
  }

  const members = Math.max(1, Number(memberCount || 1));
  const prevStop = targetIndex > 0 ? list[targetIndex - 1] : target.transit_info && startPoint;
  const nextStop = targetIndex + 1 < list.length ? list[targetIndex + 1] : null;
  const checkNext = Boolean(nextStop && !nextStop.visited && nextStop.transit_info);

  const currentActivity = Number(target.estimated_cost || 0) * members;
  const currentInFare = effectiveLegFare(target.transit_info, members);
  const currentOutFare = checkNext ? effectiveLegFare(nextStop.transit_info, members) : 0;
  const currentTotal = currentActivity + currentInFare + currentOutFare;

  const options = { memberCount, defaultTransportMode };
  const newActivity = Number(replacementCost || 0) * members;
  const replacedStop = { ...target, ...replacementLocation };
  const newInTransit = prevStop
    ? estimateLocalLegTransit(prevStop, replacedStop, target.transit_info, options)
    : target.transit_info;
  const newInFare = effectiveLegFare(newInTransit, members);
  const newOutTransit = checkNext
    ? estimateLocalLegTransit(replacedStop, nextStop, nextStop.transit_info, options)
    : null;
  const newOutFare = checkNext ? effectiveLegFare(newOutTransit, members) : 0;
  const newTotal = newActivity + newInFare + newOutFare;

  return {
    currentTotal,
    newTotal,
    netSavings: currentTotal - newTotal
  };
}

export function selectBudgetTargetStop(
  dayItems,
  {
    replacementCost = BUDGET_REPLACEMENT_COST,
    replacementId = BUDGET_REPLACEMENT_PLACE_ID,
    replacementLocation = BUDGET_REPLACEMENT_LOCATION,
    memberCount = 1,
    defaultTransportMode = 'grab_bike',
    startPoint = null
  } = {}
) {
  const sorted = sortDayStops(dayItems);
  const eligible = [];
  for (let i = 0; i < sorted.length; i += 1) {
    const it = sorted[i];
    if (it.visited || it.place_id === replacementId || Number(it.estimated_cost || 0) <= replacementCost) continue;
    const impact = estimateBudgetSwapImpact(sorted, i, {
      replacementCost,
      replacementLocation,
      memberCount,
      defaultTransportMode,
      startPoint
    });
    if (impact.netSavings > 0) {
      eligible.push(it);
    }
  }
  if (eligible.length === 0) return null;

  return (
    eligible.find((it) => it.category === 'food' && Number(it.estimated_cost || 0) >= 80000) ||
    eligible.find((it) => it.category === 'food') ||
    eligible.find((it) => Number(it.estimated_cost || 0) >= 80000) ||
    eligible[0]
  );
}
