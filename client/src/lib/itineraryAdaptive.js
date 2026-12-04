/**
 * Pure selection and filtering helpers shared by ItineraryPanel adaptive modals
 * and tested directly in node:test suites.
 */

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

export function buildRainAlternatives({
  targetStop,
  allItems = [],
  searchResults = null,
  fallbackAlternatives = [],
  lang = 'vi'
}) {
  if (!targetStop) return [];

  const usedIds = new Set(allItems.map((it) => String(it.place_id || '')).filter(Boolean));
  const usedNames = new Set(allItems.map((it) => normalizeCandidateName(it.place_name)).filter(Boolean));
  const targetDistrict = normalizeDistrict(targetStop.district);

  const sameDistrictFallback = (fallbackAlternatives || []).filter((alt) => {
    if (!alt) return false;
    const altId = String(alt.place_id || '');
    const altName = normalizeCandidateName(alt.place_name);
    if (altId && usedIds.has(altId)) return false;
    if (altName && usedNames.has(altName)) return false;
    if (targetDistrict && normalizeDistrict(alt.district) !== targetDistrict) return false;
    return true;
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
      return true;
    })
    .slice(0, 3)
    .map((p) => {
      const meters = approxRoadMeters(targetStop, p);
      return {
        place_id: String(p.id || p.place_id),
        place_name: p.name_vi || p.name || p.place_name,
        category: p.category || 'sightseeing',
        description: p.description || '',
        address: p.address || '',
        district: p.district || targetStop.district || '',
        latitude: p.latitude,
        longitude: p.longitude,
        estimated_cost: Number(p.entry_fee_vnd ?? p.estimated_cost ?? 0),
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
      };
    });

  return dynamic.length > 0 ? dynamic : sameDistrictFallback;
}

export function selectRushTargetStop(dayItems) {
  const unvisited = sortDayStops(dayItems).filter((it) => !it.visited);
  return unvisited.find((it) => Number(it.order_index ?? 0) >= 3) || unvisited[unvisited.length - 1] || null;
}

export function filterRushAlternatives(allItems = [], candidates = []) {
  const usedIds = new Set(allItems.map((it) => String(it.place_id || '')).filter(Boolean));
  const usedNames = new Set(allItems.map((it) => normalizeCandidateName(it.place_name)).filter(Boolean));
  return (candidates || []).filter(
    (alt) =>
      alt &&
      !usedIds.has(String(alt.place_id || '')) &&
      !usedNames.has(normalizeCandidateName(alt.place_name))
  );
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
