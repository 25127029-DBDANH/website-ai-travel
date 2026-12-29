import { VEHICLE_KEY } from '../components/landing/dayRouteMapLogic.js';
import {
  MAP_TILE_PROVIDER_IDS,
  TILE_PROVIDER_STORAGE_KEY,
  USER_TILE_PROVIDER_STORAGE_KEY
} from './mapTiles.js';

export const PREFS_KEY = 'hcmc_quick_settings';
export const TIME_FORMAT_OPTIONS = Object.freeze(['24h', '12h']);
export const REMINDER_LEAD_OPTIONS = Object.freeze([5, 15, 30]);
export const MAP_TILE_PROVIDER_OPTIONS = Object.freeze(['auto', ...MAP_TILE_PROVIDER_IDS]);

export const defaults = {
  timeFormat: '24h',
  landingBgOpacity: 100,
  landingBgBlur: 0,
  landingMarquee: true,
  landingHeroAutoRotate: true,
  tripReminders: true,
  reminderLeadMinutes: 15,
  arrivalCheckDefault: false,
  mapTileProvider: 'auto'
};

export const PREFERENCE_GROUP_DEFAULTS = Object.freeze({
  general: Object.freeze({
    timeFormat: defaults.timeFormat
  }),
  homepage: Object.freeze({
    landingBgOpacity: defaults.landingBgOpacity,
    landingBgBlur: defaults.landingBgBlur,
    landingMarquee: defaults.landingMarquee,
    landingHeroAutoRotate: defaults.landingHeroAutoRotate
  }),
  notifications: Object.freeze({
    tripReminders: defaults.tripReminders,
    reminderLeadMinutes: defaults.reminderLeadMinutes,
    arrivalCheckDefault: defaults.arrivalCheckDefault
  }),
  map: Object.freeze({
    mapTileProvider: defaults.mapTileProvider
  })
});

function number(value, min, max, step, fallback) {
  return Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value / step) * step)) : fallback;
}

function numericOption(value, allowed, fallback) {
  if (typeof value === 'boolean' || value === null || value === undefined || value === '') return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) && allowed.includes(parsed) ? parsed : fallback;
}

export function normalize(raw = {}) {
  return {
    timeFormat: TIME_FORMAT_OPTIONS.includes(raw?.timeFormat) ? raw.timeFormat : '24h',
    landingBgOpacity: number(raw?.landingBgOpacity, 40, 100, 5, 100),
    landingBgBlur: number(raw?.landingBgBlur, 0, 12, 1, 0),
    landingMarquee: raw?.landingMarquee !== false,
    landingHeroAutoRotate: raw?.landingHeroAutoRotate !== false,
    tripReminders: raw?.tripReminders !== false,
    reminderLeadMinutes: numericOption(raw?.reminderLeadMinutes, REMINDER_LEAD_OPTIONS, 15),
    arrivalCheckDefault: raw?.arrivalCheckDefault === true,
    mapTileProvider: MAP_TILE_PROVIDER_OPTIONS.includes(raw?.mapTileProvider) ? raw.mapTileProvider : 'auto'
  };
}

function to12Hour(hourStr, minuteStr) {
  const hour = Number(hourStr);
  const period = hour >= 12 ? 'PM' : 'AM';
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  return `${h12}:${minuteStr} ${period}`;
}

export function formatClockTime(timeStr, timeFormat = '24h') {
  if (timeStr === null || timeStr === undefined) return '';
  const text = String(timeStr);
  if (!text || timeFormat !== '12h') return text;

  const single = text.match(/^(\s*)([01]?\d|2[0-3]):([0-5]\d)(\s*)$/);
  if (single) {
    return `${single[1]}${to12Hour(single[2], single[3])}${single[4]}`;
  }

  const range = text.match(/^(\s*)([01]?\d|2[0-3]):([0-5]\d)(\s*[-–—]\s*)([01]?\d|2[0-3]):([0-5]\d)(\s*)$/);
  if (range) {
    return `${range[1]}${to12Hour(range[2], range[3])}${range[4]}${to12Hour(range[5], range[6])}${range[7]}`;
  }

  return text;
}

export function readPreferences(storage) {
  let saved;
  try {
    saved = JSON.parse((storage ?? window.localStorage).getItem(PREFS_KEY));
  } catch {
    /* fall back */
  }
  return normalize(saved);
}

export function writePreferences(value, storage) {
  try {
    (storage ?? window.localStorage).setItem(PREFS_KEY, JSON.stringify(normalize(value)));
  } catch {
    /* session only */
  }
}

export function clearDeviceData(local, session) {
  try {
    const store = local ?? window.localStorage;
    const sess = session ?? window.sessionStorage;
    sess.removeItem('saigon_guide_trip_draft_v1');
    sess.removeItem(TILE_PROVIDER_STORAGE_KEY);
    for (let index = store.length - 1; index >= 0; index--) {
      const key = store.key(index);
      if (
        key === PREFS_KEY ||
        key === VEHICLE_KEY ||
        key === USER_TILE_PROVIDER_STORAGE_KEY ||
        key?.startsWith('hcmc_skip:') ||
        key?.startsWith('hcmc_feedback:') ||
        key?.startsWith('hcmc_local_notifications_v1:') ||
        key === 'hcmc_seen_trip_warnings_v1'
      ) {
        store.removeItem(key);
      }
    }
    return true;
  } catch {
    return false;
  }
}
