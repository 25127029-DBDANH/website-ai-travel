import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { isBackendEnabled } from './api.js';
import { cleanAnchorLabel, resolveCoords } from './externalApps.js';
import { geoApi, isValidSouthVnCoord } from './geoApi.js';

export { cleanAnchorLabel };

// Addresses looked up for points that were saved without a name. Kept in memory only.
const reverseCache = new Map();
const reverseInflight = new Map();
const listeners = new Set();
let cacheVersion = 0;

function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getCacheVersion() {
  return cacheVersion;
}

function storeAddress(key, label) {
  reverseCache.set(key, label);
  cacheVersion += 1;
  for (const listener of listeners) listener();
}

function reverseCoordCacheKey(lat, lng) {
  const coords = resolveCoords(lat, lng);
  if (!coords) return '';
  return `${coords.lat.toFixed(5)},${coords.lng.toFixed(5)}`;
}

export function peekCachedReverseAddress(lat, lng) {
  return reverseCache.get(reverseCoordCacheKey(lat, lng));
}

export function resetReverseAddressCache() {
  reverseCache.clear();
  reverseInflight.clear();
}

// Resolves to '' when there is no address; never rejects.
export async function reverseAddressCached(
  lat,
  lng,
  { reverseImpl = geoApi.reverseAddress, backendEnabled = isBackendEnabled() } = {}
) {
  const coords = resolveCoords(lat, lng);
  if (!coords || !isValidSouthVnCoord(coords.lat, coords.lng)) return '';
  const key = reverseCoordCacheKey(coords.lat, coords.lng);
  if (reverseCache.has(key)) return reverseCache.get(key);
  if (!backendEnabled) return '';
  if (reverseInflight.has(key)) return reverseInflight.get(key);

  const request = (async () => {
    let label = '';
    try {
      const result = await reverseImpl(coords.lat, coords.lng);
      label = cleanAnchorLabel(result?.label);
    } catch {
      // No address: the screen shows "pinned spot on the map" instead.
    }
    reverseInflight.delete(key);
    storeAddress(key, label);
    return label;
  })();

  reverseInflight.set(key, request);
  return request;
}

function withAddress(point) {
  if (!point) return null;
  const label = cleanAnchorLabel(point.label) || peekCachedReverseAddress(point.lat, point.lng) || '';
  return label === point.label ? point : { ...point, label };
}

// The same point with a readable label: its saved name, else the looked-up address, else ''.
// Keeps its identity until the point or its address changes.
export function useAddressedPoint(point) {
  const version = useSyncExternalStore(subscribe, getCacheVersion, getCacheVersion);

  useEffect(() => {
    if (point && !cleanAnchorLabel(point.label)) reverseAddressCached(point.lat, point.lng);
  }, [point]);

  // `version` is a dependency because withAddress reads the cache.
  return useMemo(() => withAddress(point), [point, version]);
}

// The same for every start and end point of a trip.
export function useAddressedDayAnchors(resolvedAnchors) {
  const version = useSyncExternalStore(subscribe, getCacheVersion, getCacheVersion);

  useEffect(() => {
    if (!resolvedAnchors) return;
    const points = [
      resolvedAnchors.tripStart,
      ...Object.values(resolvedAnchors.days || {}).flatMap((day) => [day?.start, day?.end])
    ];
    for (const point of points) {
      if (point && !cleanAnchorLabel(point.label)) reverseAddressCached(point.lat, point.lng);
    }
  }, [resolvedAnchors]);

  return useMemo(() => {
    if (!resolvedAnchors) return null;
    const days = {};
    for (const [dayKey, day] of Object.entries(resolvedAnchors.days || {})) {
      days[dayKey] = { ...day, start: withAddress(day?.start), end: withAddress(day?.end) };
    }
    return { ...resolvedAnchors, tripStart: withAddress(resolvedAnchors.tripStart), days };
  }, [resolvedAnchors, version]);
}
