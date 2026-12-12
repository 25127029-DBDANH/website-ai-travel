import { API_BASE, API_CREDENTIALS, isBackendEnabled } from './api.js';
import { withCsrfHeader } from './auth.js';
import { resolveCoords } from './externalApps.js';

const cache = new Map();

export function dayRouteKey(points, mode) {
  return JSON.stringify([mode, points.map(({ lat, lng }) => [
    Number(lat.toFixed(5)), Number(lng.toFixed(5))
  ])]);
}

export async function fetchDayRoute(points, mode, signal) {
  if (!isBackendEnabled() || signal?.aborted || points.length < 2 || points.length > 25) return null;
  const key = dayRouteKey(points, mode);
  if (cache.has(key)) return cache.get(key);
  try {
    const response = await fetch(`${API_BASE}/api/v1/geo/route`, {
      method: 'POST',
      // A signed-in visitor sends the session cookie, so the CSRF header is required here too.
      headers: withCsrfHeader('POST', { 'Content-Type': 'application/json' }),
      credentials: API_CREDENTIALS,
      body: JSON.stringify({ points, mode }),
      signal
    });
    if (!response.ok) return null;
    const route = await response.json();
    if (signal?.aborted || !['straight', 'osrm'].includes(route.source) ||
        route.legs?.length !== points.length - 1 ||
        !route.legs.every(leg => Number.isFinite(leg.distance_km) && Number.isFinite(leg.duration_min) &&
          Array.isArray(leg.geometry) && leg.geometry.length >= 2 &&
          leg.geometry.every(pair => Array.isArray(pair) && resolveCoords(...pair)))) return null;
    if (cache.size >= 100) cache.delete(cache.keys().next().value);
    cache.set(key, route);
    return route;
  } catch {
    return null;
  }
}
