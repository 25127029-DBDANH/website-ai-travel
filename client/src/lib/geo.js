import { localeTag } from '../i18n/localeTag.js';
import { haversineKm } from './placeDetail.js';

function validCoordinate(value, limit) {
  if (typeof value !== 'number' && !(typeof value === 'string' && value.trim())) return false;
  return Math.abs(Number(value)) <= limit;
}

export function hasCoordinates(point) {
  return validCoordinate(point?.lat ?? point?.latitude, 90) &&
    validCoordinate(point?.lng ?? point?.longitude, 180);
}

export function haversineMeters(a, b) {
  if (!hasCoordinates(a) || !hasCoordinates(b)) return null;
  return haversineKm(a, b) * 1000;
}

export function measureArrival({ position, target, radius = 100 }) {
  const accuracy = position?.accuracy;
  const distance = haversineMeters(position, target);
  if (distance === null || !Number.isFinite(accuracy) || accuracy < 0 || accuracy > 200 ||
      !Number.isFinite(radius) || radius < 0) {
    return { distance: null, state: 'unknown' };
  }
  // Report arrival only when the whole GPS accuracy circle is inside the radius.
  if (distance + accuracy <= radius) return { distance, state: 'arrived' };
  if (distance - accuracy <= radius) return { distance, state: 'near' };
  return { distance, state: 'far' };
}

export function arrivalState(options) {
  return measureArrival(options).state;
}

export function formatDistanceMeters(m, lang = 'vi') {
  if (!Number.isFinite(m) || m < 0) return '';
  if (m < 1000) return `${Math.round(m)} m`;
  return `${(m / 1000).toLocaleString(localeTag(lang), { maximumFractionDigits: 1 })} km`;
}

export function formatDistanceVi(m) {
  return formatDistanceMeters(m, 'vi');
}
