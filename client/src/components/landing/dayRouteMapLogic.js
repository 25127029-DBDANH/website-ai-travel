import {
  FAILOVER_TIMEOUT_MS,
  getTileProviders,
  nextProviderIndex,
  shouldFailover
} from '../../lib/mapTiles.js';

export const STATIC_MAP_OPTIONS = Object.freeze({
  dragging: false,
  touchZoom: false,
  scrollWheelZoom: false,
  doubleClickZoom: false,
  boxZoom: false,
  keyboard: false,
  zoomControl: false,
  attributionControl: false
});

export function getDayRouteTileProviders(customTileUrl = '') {
  return getTileProviders(customTileUrl, 'osm');
}

export function mountDayRouteTileFailover(
  L,
  map,
  {
    customTileUrl = '',
    onProviderChange,
    onUnavailable,
    setTimer = globalThis.setTimeout,
    clearTimer = globalThis.clearTimeout
  } = {}
) {
  const providers = getDayRouteTileProviders(customTileUrl);
  let disposed = false;
  let currentLayer = null;
  let currentListeners = null;
  let failoverTimer = null;

  const stopTimer = () => {
    if (failoverTimer !== null) {
      clearTimer(failoverTimer);
      failoverTimer = null;
    }
  };

  const detachCurrentLayer = () => {
    stopTimer();
    if (currentLayer) {
      if (currentListeners) {
        currentLayer.off('tileload', currentListeners.onTileLoad);
        currentLayer.off('tileerror', currentListeners.onTileError);
        currentListeners = null;
      }
      if (map.hasLayer(currentLayer)) {
        map.removeLayer(currentLayer);
      }
      currentLayer = null;
    }
  };

  const mountProvider = (index) => {
    if (disposed) return;
    detachCurrentLayer();

    const provider = providers[index];
    if (!provider) {
      onUnavailable?.();
      return;
    }

    onProviderChange?.(provider);

    let errors = 0;
    let loaded = 0;
    let switched = false;
    const startedAt = Date.now();

    const options = {
      maxZoom: provider.maxZoom ?? 19,
      attribution: provider.attribution
    };
    if (provider.subdomains) {
      options.subdomains = provider.subdomains;
    }

    const layer = L.tileLayer(provider.url, options);
    currentLayer = layer;

    const advanceProvider = () => {
      if (disposed || switched || currentLayer !== layer) return;
      switched = true;
      const nextIdx = nextProviderIndex(index, providers.length);
      if (nextIdx === -1) {
        detachCurrentLayer();
        onUnavailable?.();
      } else {
        mountProvider(nextIdx);
      }
    };

    const onTileLoad = () => {
      if (disposed || currentLayer !== layer) return;
      loaded += 1;
      if (loaded === 1) {
        stopTimer();
      }
    };

    const onTileError = () => {
      if (disposed || switched || currentLayer !== layer) return;
      errors += 1;
      const elapsedMs = Date.now() - startedAt;
      if (shouldFailover({ errors, loaded, elapsedMs })) {
        advanceProvider();
      }
    };

    currentListeners = { onTileLoad, onTileError };
    layer.on('tileload', onTileLoad);
    layer.on('tileerror', onTileError);
    layer.addTo(map);

    failoverTimer = setTimer(() => {
      if (disposed || switched || currentLayer !== layer) return;
      const elapsedMs = Math.max(FAILOVER_TIMEOUT_MS, Date.now() - startedAt);
      if (shouldFailover({ errors, loaded, elapsedMs })) {
        advanceProvider();
      }
    }, FAILOVER_TIMEOUT_MS);
  };

  mountProvider(0);

  return () => {
    disposed = true;
    detachCurrentLayer();
  };
}

export const VEHICLE_MODELS = {
  bike: ['underbone', 'scooter', 'manual', 'ebike'],
  car: ['sedan', 'hatchback', 'suv', 'ev']
};
export const VEHICLE_CHANGE = 'hcmc-vehicle-change';
export const VEHICLE_KEY = 'hcmc_day_vehicle';

export function readVehiclePreference(storage) {
  try {
    const saved = (storage ?? window.localStorage).getItem(VEHICLE_KEY);
    if (VEHICLE_MODELS.bike.includes(saved) || VEHICLE_MODELS.car.includes(saved)) return saved;
  } catch {
    // Storage may be unavailable in private browsing.
  }
  return 'scooter';
}

export function saveVehiclePreference(model, storage) {
  try {
    (storage ?? window.localStorage).setItem(VEHICLE_KEY, model);
  } catch {
    // The current session still uses the selected model.
  }
  if (!storage && typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(VEHICLE_CHANGE, { detail: model }));
  }
}

export function shortestTurn(from, to) {
  return ((to - from + 180) % 360 + 360) % 360 - 180;
}

export function buildRouteLegs(pins) {
  const legs = [];
  let distance = 0;
  for (let i = 1; i < pins.length; i++) {
    const start = pins[i - 1];
    const dx = pins[i].x - start.x;
    const dy = pins[i].y - start.y;
    const length = Math.hypot(dx, dy);
    const heading = Math.atan2(dy, dx) * 180 / Math.PI;
    legs.push({ start, dx, dy, length, heading, distance });
    distance += length;
  }
  return legs;
}

const clampUnit = (n) => Math.max(0, Math.min(1, n));
const smoothStep = (n) => n * n * (3 - 2 * n);

export function computeRouteProgressState({
  scrollProgress = 0,
  totalLength = 0,
  lenAt = [],
  reducedMotion = false
} = {}) {
  const total = Math.max(0, Number(totalLength) || 0);
  const lastIdx = Math.max(0, lenAt.length - 1);

  if (reducedMotion) {
    return {
      drawnLength: total,
      strokeDasharray: total,
      strokeDashoffset: 0,
      activeIdx: lastIdx,
      nearPinIdx: -1
    };
  }

  const normalized = Math.min(1, Math.max(0, (Number(scrollProgress || 0) - 0.04) / 0.9));
  const cursor = normalized * total;
  const nextPin = lenAt.findIndex((distance) => distance > cursor);
  let drawnLength = total;
  if (nextPin > 0) {
    const start = lenAt[nextPin - 1];
    const length = lenAt[nextPin] - start;
    const fraction = (cursor - start) / length;
    // Reserve the first and last 6% of each leg for a short stop at its pin.
    drawnLength = start + length * smoothStep(clampUnit((fraction - 0.06) / 0.88));
  }
  const strokeDashoffset = Math.max(0, total - drawnLength);

  let activeIdx = 0;
  for (let i = 0; i < lenAt.length; i += 1) {
    if (drawnLength >= lenAt[i] - 4) activeIdx = i;
  }

  const nearPinIdx =
    drawnLength < 5 ? -1 : lenAt.findIndex((l) => Math.abs(drawnLength - l) < 16);

  return {
    drawnLength,
    strokeDasharray: total,
    strokeDashoffset,
    activeIdx,
    nearPinIdx
  };
}

export function routeVehiclePose(legs, drawnLength) {
  const legIndex = legs.findIndex((leg) => leg.distance + leg.length >= drawnLength);
  const index = legIndex < 0 ? legs.length - 1 : legIndex;
  const leg = legs[index];
  if (!leg) return { x: 0, y: 0, stopY: 0, angle: 0, lean: 0, parking: 0 };

  const fraction = leg.length ? clampUnit((drawnLength - leg.distance) / leg.length) : 0;
  const approach = smoothStep(clampUnit((fraction - 0.8) / 0.2));
  const departure = smoothStep(clampUnit(1 - fraction / 0.2));
  const incoming = shortestTurn(legs[index - 1]?.heading ?? leg.heading, leg.heading);
  const outgoing = shortestTurn(leg.heading, legs[index + 1]?.heading ?? leg.heading);
  return {
    x: leg.start.x + leg.dx * fraction,
    y: leg.start.y + leg.dy * fraction,
    stopY: fraction < 0.5 ? leg.start.y : leg.start.y + leg.dy,
    angle: leg.heading + (outgoing * approach - incoming * departure) / 2,
    lean: Math.max(-7, Math.min(7, (outgoing * approach + incoming * departure) / 18)),
    parking: Math.max(approach, departure)
  };
}

// Subscribe only while the map needs scroll updates. Resuming samples the current value.
export function followRouteScroll(progress, apply, { visible, reducedMotion }) {
  if (!visible || reducedMotion) return undefined;
  apply(progress.get());
  return progress.on('change', apply);
}

export function observeNearViewport(
  targetEl,
  onEnter,
  { rootMargin = '400px 0px', Observer = globalThis.IntersectionObserver } = {}
) {
  if (!targetEl) return () => {};
  if (typeof Observer !== 'function') {
    onEnter();
    return () => {};
  }

  let triggered = false;
  const observer = new Observer(
    (entries) => {
      if (triggered) return;
      if (entries.some((entry) => entry.isIntersecting)) {
        triggered = true;
        observer.disconnect();
        onEnter();
      }
    },
    { rootMargin }
  );

  observer.observe(targetEl);
  return () => observer.disconnect();
}
