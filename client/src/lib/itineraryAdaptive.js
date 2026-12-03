/**
 * Pure selection and filtering helpers shared by ItineraryPanel adaptive modals
 * and tested directly in node:test suites.
 */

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
  const lat1 = Number(fromStop?.latitude);
  const lng1 = Number(fromStop?.longitude);
  const lat2 = Number(toStop?.latitude);
  const lng2 = Number(toStop?.longitude);
  if (
    !Number.isFinite(lat1) ||
    !Number.isFinite(lng1) ||
    !Number.isFinite(lat2) ||
    !Number.isFinite(lng2)
  ) {
    return null;
  }
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  const km = 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a))) * 1.3;
  return Math.max(50, Math.round(km * 1000));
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

export function calcHaversineKm(lat1, lng1, lat2, lng2) {
  const toRad = (deg) => (Number(deg) * Math.PI) / 180;
  const dLat = toRad(Number(lat2) - Number(lat1));
  const dLng = toRad(Number(lng2) - Number(lng1));
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
}

export function resolveHcmcPoint(point) {
  if (!point || typeof point !== 'object') return null;
  const lat = Number(point.latitude ?? point.lat);
  const lng = Number(point.longitude ?? point.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < 10.35 || lat > 11.2 || lng < 106.35 || lng > 107.05) return null;
  return { lat, lng };
}

export function finalizeLegTransit(baseLeg, existingTransit = null) {
  if (!baseLeg) return existingTransit;
  const nextTransit = {
    ...(existingTransit || {}),
    ...baseLeg,
    is_rain_mode: Boolean(existingTransit?.is_rain_mode),
    is_rush_hour: Boolean(existingTransit?.is_rush_hour)
  };
  if (nextTransit.is_rush_hour) {
    nextTransit.duration_min = Number(nextTransit.duration_min || 0) + 20;
  }
  if (nextTransit.is_rain_mode) {
    const origFare = Number(nextTransit.estimated_fare_vnd || 0);
    nextTransit.original_fare_vnd = origFare;
    nextTransit.original_mode = baseLeg.mode;
    nextTransit.mode = 'grab_car';
    nextTransit.estimated_fare_vnd = Math.max(35000, Math.round(origFare * 1.5));
  }
  return nextTransit;
}

export function estimateLocalLegTransit(fromStop, toStop, existingTransit = null) {
  if (!existingTransit && !fromStop) return existingTransit;
  const p1 = resolveHcmcPoint(fromStop);
  const p2 = resolveHcmcPoint(toStop);
  if (!p1 || !p2) return existingTransit;

  const roadKm = Math.round(calcHaversineKm(p1.lat, p1.lng, p2.lat, p2.lng) * 1.3 * 100) / 100;
  const baseLeg =
    roadKm <= 0.8
      ? {
          mode: 'walk',
          distance_km: roadKm,
          duration_min: Math.max(2, Math.round((roadKm / 5) * 60)),
          estimated_fare_vnd: 0
        }
      : {
          mode: 'ride',
          distance_km: roadKm,
          duration_min: Math.max(5, Math.round((roadKm / 20) * 60)),
          estimated_fare_vnd: Math.ceil((18000 + Math.max(0, roadKm - 2) * 5500) / 5000) * 5000
        };

  return finalizeLegTransit(baseLeg, existingTransit);
}

export function estimateBudgetSwapImpact(
  sortedDayItems,
  targetIndex,
  {
    replacementCost = BUDGET_REPLACEMENT_COST,
    replacementLocation = BUDGET_REPLACEMENT_LOCATION,
    memberCount = 1
  } = {}
) {
  const list = Array.isArray(sortedDayItems) ? sortedDayItems : [];
  const target = list[targetIndex];
  if (!target) {
    return { currentTotal: 0, newTotal: 0, netSavings: 0 };
  }

  const members = Math.max(1, Number(memberCount || 1));
  const prevStop = targetIndex > 0 ? list[targetIndex - 1] : null;
  const nextStop = targetIndex + 1 < list.length ? list[targetIndex + 1] : null;
  const checkNext = Boolean(nextStop && !nextStop.visited && nextStop.transit_info);

  const currentActivity = Number(target.estimated_cost || 0) * members;
  const currentInFare = effectiveLegFare(target.transit_info, members);
  const currentOutFare = checkNext ? effectiveLegFare(nextStop.transit_info, members) : 0;
  const currentTotal = currentActivity + currentInFare + currentOutFare;

  const newActivity = Number(replacementCost || 0) * members;
  const replacedStop = { ...target, ...replacementLocation };
  const newInTransit = prevStop
    ? estimateLocalLegTransit(prevStop, replacedStop, target.transit_info)
    : target.transit_info;
  const newInFare = effectiveLegFare(newInTransit, members);
  const newOutTransit = checkNext
    ? estimateLocalLegTransit(replacedStop, nextStop, nextStop.transit_info)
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
    defaultTransportMode = 'grab_bike'
  } = {}
) {
  const sorted = sortDayStops(dayItems);
  const eligible = [];
  for (let i = 0; i < sorted.length; i += 1) {
    const it = sorted[i];
    if (it.visited || it.place_id === replacementId) continue;
    const impact = estimateBudgetSwapImpact(sorted, i, {
      replacementCost,
      replacementLocation,
      memberCount,
      defaultTransportMode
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
