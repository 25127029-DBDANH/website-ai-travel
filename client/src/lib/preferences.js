import { readVehiclePreference, VEHICLE_KEY } from '../components/landing/dayRouteMapLogic.js';

export const PREFS_KEY = 'hcmc_quick_settings';
export const defaults = {
  fontSize: 'md', reducedMotion: 'system', landingBgOpacity: 100, landingBgBlur: 0,
  tripReminders: true, arrivalCheckDefault: false
};

function number(value, min, max, step, fallback) {
  return Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value / step) * step)) : fallback;
}

export function normalize(raw = {}) {
  return {
    fontSize: ['sm', 'lg'].includes(raw?.fontSize) ? raw.fontSize : 'md',
    reducedMotion: ['on', 'off'].includes(raw?.reducedMotion) ? raw.reducedMotion : 'system',
    landingBgOpacity: number(raw?.landingBgOpacity, 40, 100, 5, 100),
    landingBgBlur: number(raw?.landingBgBlur, 0, 12, 1, 0),
    tripReminders: raw?.tripReminders !== false,
    arrivalCheckDefault: raw?.arrivalCheckDefault === true
  };
}

export function readPreferences(storage) {
  let saved;
  try { saved = JSON.parse((storage ?? window.localStorage).getItem(PREFS_KEY)); } catch { /* fall back */ }
  return { ...normalize(saved), defaultVehicle: readVehiclePreference(storage) };
}

export function writePreferences(value, storage) {
  try { (storage ?? window.localStorage).setItem(PREFS_KEY, JSON.stringify(normalize(value))); } catch { /* session only */ }
}

export function clearDeviceData(local, session) {
  try {
    const store = local ?? window.localStorage;
    (session ?? window.sessionStorage).removeItem('saigon_guide_trip_draft_v1');
    for (let index = store.length - 1; index >= 0; index--) {
      const key = store.key(index);
      if (key === PREFS_KEY || key === VEHICLE_KEY || key?.startsWith('hcmc_skip:')) store.removeItem(key);
    }
    return true;
  } catch { return false; }
}
