/**
 * Pure selection and filtering helpers shared by ItineraryPanel adaptive modals
 * and tested directly in node:test suites.
 */

import {
  applyRainFare, AUTO_WALK_MAX_KM, BRAND_FARE_RULES, calculateRuleFare, computeLegTransit, estimateRoadDistanceKm,
  MIN_FARE_KM, resolvePointCoords, RUSH_HOUR_BUFFER_MIN
} from './transitPricing.js';
import { normalizeDescriptionI18n } from './placeDescription.js';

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

const RUSH_START_MIN = 17 * 60;
const RUSH_END_MIN = 19 * 60;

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
  return start >= RUSH_START_MIN && start < RUSH_END_MIN;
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

export function resolveEffectiveGoogleMapsMode({
  tripMode,
  legMode,
  rainMode = false,
  visited = false
} = {}) {
  if (legMode) {
    if (rainMode && !visited && (legMode === 'grab_bike' || legMode === 'walk')) return 'grab_car';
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
    replacementCost = 0,
    replacementLocation = null,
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
  const replacedStop = { ...target, ...(replacementLocation || {}) };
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

/**
 * T-220, T-264: every stop with a catalog swap that really lowers the day total (ticket +
 * rides), biggest saving first. Each choice keeps its net saving, so the modal never shows a
 * negative or made-up number.
 */
export function listBudgetOptions(targets, dayItems, options = {}) {
  const sorted = sortDayStops(dayItems);
  const plans = [];
  for (const target of Array.isArray(targets) ? targets : []) {
    const idx = sorted.findIndex((it) => Number(it.order_index) === Number(target?.order_index));
    if (idx === -1 || sorted[idx].visited) continue;
    const choices = (target.alternatives || [])
      .map((alt) => {
        const impact = estimateBudgetSwapImpact(sorted, idx, {
          ...options,
          replacementCost: Number(alt.estimated_cost) || 0,
          replacementLocation: { latitude: alt.latitude, longitude: alt.longitude }
        });
        return { alt, netSavings: Math.round(impact.netSavings) };
      })
      .filter((choice) => choice.netSavings > 0)
      .sort((x, y) => y.netSavings - x.netSavings);
    if (choices.length > 0) plans.push({ stop: sorted[idx], choices });
  }
  return plans.sort((a, b) => b.choices[0].netSavings - a.choices[0].netSavings);
}

const REQUEST_FIELDS = [
  'day_number', 'order_index', 'place_id', 'place_name', 'category', 'district', 'latitude', 'longitude',
  'start_time', 'end_time', 'time_slot', 'estimated_cost', 'is_indoor', 'visited', 'meal', 'is_lunch',
  'activity_kind'
];

/** The fields /transit/alternatives needs; never check-in photos or notes. */
export function toAlternativeRequestItem(item) {
  const out = {};
  for (const key of REQUEST_FIELDS) {
    if (item?.[key] !== undefined && item[key] !== null) out[key] = item[key];
  }
  if (out.estimated_cost !== undefined) out.estimated_cost = Math.max(0, Math.round(Number(out.estimated_cost) || 0));
  return out;
}

const REPLACEMENT_FIELDS = [
  'place_id', 'place_name', 'category', 'description', 'description_i18n', 'address', 'district', 'latitude',
  'longitude', 'estimated_cost', 'editorial_score', 'photo_url', 'is_indoor', 'opening_hours'
];

/** Only the place fields of a catalog suggestion; the stop keeps its own time and meal. */
export function toCatalogReplacement(alt) {
  const out = {};
  for (const key of REPLACEMENT_FIELDS) {
    if (key === 'description_i18n') {
      const normalized = normalizeDescriptionI18n(alt?.description_i18n ?? alt?.descriptionI18n);
      if (normalized) out.description_i18n = normalized;
    } else if (alt?.[key] !== undefined) {
      out[key] = alt[key];
    }
  }
  return out;
}

/** "450 m" / "2.3 km" from a real coordinate distance in km; null when unknown. */
export function formatAltDistance(km) {
  if (km === null || km === undefined || km === '') return null;
  const value = Number(km);
  if (!Number.isFinite(value) || value < 0) return null;
  if (value < 1) return `${Math.max(10, Math.round((value * 1000) / 10) * 10)} m`;
  return `${value.toFixed(1)} km`;
}

/**
 * T-215 #12: the chip shows the OSRM km, so its fare and min-fare badge are priced from that
 * same km (Grab tariff, rain surge and car count kept). Before, the km came from OSRM but the
 * price from the stored estimate: "2.2 km · base fare ≤ 2 km". A rush-hour leg keeps +20 min.
 */
export function routeLegTransit(transit, leg, fallbackMode) {
  if (!leg) return transit;
  const km = Number(leg.distance_km);
  const osrmMin = Math.max(1, Math.round(Number(leg.duration_min) || 0));
  const mode = transit?.mode || fallbackMode;
  const next = {
    ...transit,
    mode,
    distance_km: km,
    duration_min: osrmMin + (transit?.is_rush_hour ? RUSH_HOUR_BUFFER_MIN : 0),
    start_time: null
  };
  const storedFare = Number(transit?.estimated_fare_vnd);
  if (!Number.isFinite(km) || !(storedFare > 0) || (mode !== 'grab_bike' && mode !== 'grab_car')) return next;
  const grab = BRAND_FARE_RULES[0];
  if (mode === 'grab_car') {
    const perCar = calculateRuleFare(grab.car, km);
    const cars = Math.max(1, Number(transit?.cars_needed) || 1);
    next.estimated_fare_vnd = (transit?.is_rain_mode ? applyRainFare(perCar) : perCar) * cars;
  } else {
    next.estimated_fare_vnd = calculateRuleFare(grab.bike, km);
  }
  next.is_min_fare = km <= MIN_FARE_KM;
  return next;
}

/** A leg is slowed by rush hour when its stop starts in 17:00-19:00 (unknown time: yes). */
export function legArrivesInRush(stop) {
  const start = parseStopStartMinutes(stop);
  return start === null || (start >= RUSH_START_MIN && start < RUSH_END_MIN);
}

function clockText(minutes) {
  const safe = Math.min(23 * 60 + 59, Math.max(0, Math.round(minutes)));
  return `${String(Math.floor(safe / 60)).padStart(2, '0')}:${String(safe % 60).padStart(2, '0')}`;
}

function shiftClockText(text, delta) {
  if (typeof text !== 'string') return text;
  return text.replace(/(\d{1,2}):(\d{2})/g, (_, h, m) => clockText(Number(h) * 60 + Number(m) + delta));
}

function shiftStopTimes(stop, delta) {
  const next = { ...stop };
  for (const key of ['start_time', 'end_time', 'time_slot']) {
    if (typeof next[key] === 'string') next[key] = shiftClockText(next[key], delta);
  }
  if (next.transit_info && typeof next.transit_info === 'object') {
    next.transit_info = { ...next.transit_info };
    if (typeof next.transit_info.end_time === 'string' && next.transit_info.end_time) {
      next.transit_info.end_time = shiftClockText(next.transit_info.end_time, delta);
    }
  }
  return next;
}

const TIME_FIELDS = ['start_time', 'end_time', 'time_slot'];

function pickTexts(source, keys) {
  return Object.fromEntries(keys.filter((key) => typeof source?.[key] === 'string').map((key) => [key, source[key]]));
}

/**
 * Undo the rush-hour delay stored on a day's unvisited stops. `rush_planned` holds the exact
 * times from before (T-264); trips saved by older builds only have `rush_shift_min`.
 */
export function unshiftRushSchedule(items, dayNumber) {
  return (items || []).map((it) => {
    if (Number(it?.day_number) !== Number(dayNumber) || it.visited) return it;
    const shift = Number(it.rush_shift_min) || 0;
    const { rush_shift_min: _drop, rush_planned: planned, ...rest } = it;
    if (planned) {
      const { leg, ...times } = planned;
      return { ...rest, ...times, ...(rest.transit_info ? { transit_info: { ...rest.transit_info, ...leg } } : {}) };
    }
    return shift ? shiftStopTimes(rest, -shift) : rest === it ? it : rest;
  });
}

/**
 * T-215 #7: after a rush-hour leg (+20 min), move the stop and every later unvisited stop of
 * the day by the delay the schedule cannot absorb (free time between stops counts). Each
 * moved stop remembers its planned times in `rush_planned` so turning the mode off restores them.
 */
export function applyRushSchedule(items, dayNumber) {
  const day = sortDayStops(items, dayNumber);
  const shifts = new Map();
  let prevEnd = null;
  let delayed = false;
  for (const stop of day) {
    const start = parseStopStartMinutes(stop);
    const end = parseStopEndMinutes(stop);
    if (start === null) {
      prevEnd = null;
      continue;
    }
    const length = end !== null && end > start ? end - start : 0;
    if (stop.visited) {
      prevEnd = start + length;
      continue;
    }
    if (stop.transit_info?.is_rush_hour) delayed = true;
    let shift = 0;
    if (delayed && prevEnd !== null) {
      const travel = Math.max(0, Number(stop.transit_info?.duration_min) || 0);
      shift = Math.max(0, prevEnd + travel - start);
    }
    if (shift > 0) shifts.set(stop, shift);
    prevEnd = start + shift + length;
  }
  if (shifts.size === 0) return items;
  return items.map((it) => {
    const shift = shifts.get(it);
    if (!shift) return it;
    const moved = shiftStopTimes(it, shift);
    const prevIdx = day.indexOf(it) - 1;
    const prev = prevIdx >= 0 ? day[prevIdx] : null;
    if (moved.transit_info && prev && typeof moved.transit_info.start_time === 'string' && moved.transit_info.start_time) {
      const prevEndMin = parseStopEndMinutes(prev);
      if (prevEndMin !== null) {
        moved.transit_info.start_time = clockText(prevEndMin + (shifts.get(prev) || 0));
      }
    }
    const planned = { ...pickTexts(it, TIME_FIELDS), leg: pickTexts(it.transit_info, ['start_time', 'end_time']) };
    return { ...moved, rush_shift_min: shift, rush_planned: planned };
  });
}
