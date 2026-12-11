import { haversineKm } from '../../lib/transitPricing.js';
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
const BIKE_MODES = new Set(['grab_bike', 'motorbike', 'scooter', 'bike']);
const CAR_MODES = new Set(['grab_car', 'car', 'taxi']);

export function resolveTripVehicle(transportMode, savedVehicle) {
  const mode = String(transportMode || '').toLowerCase();
  if (BIKE_MODES.has(mode)) return VEHICLE_MODELS.bike.includes(savedVehicle) ? savedVehicle : 'scooter';
  if (CAR_MODES.has(mode)) return VEHICLE_MODELS.car.includes(savedVehicle) ? savedVehicle : 'sedan';
  return VEHICLE_MODELS.bike.includes(savedVehicle) || VEHICLE_MODELS.car.includes(savedVehicle)
    ? savedVehicle
    : 'scooter';
}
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

const clampUnit = n => Math.max(0, Math.min(1, n));
const smoothStep = n => n * n * (3 - 2 * n);

export function geographicRoute(stops, snapshot) {
  const pins = stops.map(({ longitude, latitude }) => [longitude, latitude]);
  // Compare the same catalogue locations, before OSRM snaps them onto a street.
  // 60 m only detects a catalogue coordinate change against the snapshot; it is not a
  // pin-to-road limit. Pins may sit well off the street (Dinh Độc Lập is ~121 m inside its
  // grounds), so each leg keeps its connector from the snapped road point to the real pin.
  const matches = pins.map(([lng, lat], i) => {
    const original = snapshot.stops[i];
    return original && haversineKm(lat, lng, original[1], original[0]) <= 0.060;
  });
  return pins.slice(1).map((end, i) => [
    pins[i], ...(matches[i] && matches[i + 1] ? snapshot.legs[i] ?? [] : []), end
  ]);
}

export function projectRoute(lines, project) {
  return lines.map(line => line.map(([lng, lat]) => project(lat, lng)));
}

function svgPath(points) {
  return points.map(({ x, y }, i) => `${i ? 'L' : 'M'}${x},${y}`).join(' ');
}

export function buildRouteTrack(lines) {
  let distance = 0;
  const lenAt = [0];
  const segments = [];
  const legs = lines.map((points, legIndex) => {
    const startDistance = distance;
    const parts = [];
    for (let i = 1; i < points.length; i++) {
      const start = points[i - 1], end = points[i];
      const dx = end.x - start.x, dy = end.y - start.y;
      const length = Math.hypot(dx, dy);
      if (!length) continue;
      parts.push({ start, end, dx, dy, length, distance, legIndex, heading: Math.atan2(dy, dx) * 180 / Math.PI });
      distance += length;
    }
    lenAt.push(distance);
    segments.push(...parts);
    const middle = (startDistance + distance) / 2;
    const segment = parts.find(s => s.distance + s.length >= middle);
    const fraction = segment && (middle - segment.distance) / segment.length;
    const arrow = segment && {
      x: segment.start.x + segment.dx * fraction, y: segment.start.y + segment.dy * fraction, angle: segment.heading
    };
    // Draw the last approach to the pin separately from the street polyline.
    const arrival = parts[parts.length - 1];
    return { path: svgPath(points), road: svgPath(parts.map(s => s.start)), arrival, startDistance, arrow };
  });

  const phases = [];
  let duration = 0;
  function append(phase, cost) {
    phases.push({ ...phase, begin: duration, cost });
    duration += cost;
  }
  // Relative to route size, so resizing/zooming does not change the scroll rhythm.
  const unitsPerDegree = distance / 6000;
  let entryBlend = 0;
  for (const [i, segment] of segments.entries()) {
    const next = segments[i + 1];
    const atStop = next && next.legIndex !== segment.legIndex;
    const delta = next ? shortestTurn(segment.heading, next.heading) : 0;
    const pivot = atStop || Math.abs(delta) > 25;
    const exitBlend = pivot ? 0 : delta / 2;
    append({ kind: 'drive', segment, entryBlend, exitBlend }, segment.length);
    if (pivot) {
      append({ kind: 'turn', segment, delta }, Math.max(atStop ? 45 : 0, Math.abs(delta)) * unitsPerDegree);
    }
    entryBlend = -exitBlend;
  }
  return { legs, lenAt, phases, duration, totalLength: distance, path: legs.map(l => l.path).join(' '),
    origin: lines[0]?.[0] ?? { x: 0, y: 0 } };
}

export function routeVehiclePose(track, cursor) {
  const phase = track.phases.find(p => cursor <= p.begin + p.cost) ?? track.phases[track.phases.length - 1];
  if (!phase) return { ...track.origin, angle: 0, drawnLength: 0 };
  const s = phase.segment;
  const t = clampUnit((cursor - phase.begin) / phase.cost);
  if (phase.kind === 'turn') {
    return { ...s.end, angle: s.heading + phase.delta * smoothStep(t), drawnLength: s.distance + s.length };
  }
  // Adjacent gentle bends meet at their common half-angle, without a dwell.
  const angle = s.heading + phase.entryBlend * smoothStep(clampUnit(1 - 4 * t))
    + phase.exitBlend * smoothStep(clampUnit(4 * t - 3));
  return { x: s.start.x + s.dx * t, y: s.start.y + s.dy * t, angle, drawnLength: s.distance + s.length * t };
}

export function computeRouteProgressState(track, scrollProgress, reducedMotion = false) {
  const progress = reducedMotion ? 1 : clampUnit((scrollProgress - 0.04) / 0.9);
  const pose = routeVehiclePose(track, progress * track.duration);
  let activeIdx = -1;
  for (let i = track.lenAt.length - 1; i >= 0; i -= 1) {
    if (track.lenAt[i] <= pose.drawnLength + 1e-7) {
      activeIdx = i;
      break;
    }
  }
  const nearPinIdx = reducedMotion || pose.drawnLength < 5 ? -1 :
    track.lenAt.findIndex(length => Math.abs(length - pose.drawnLength) < 16);
  return { ...pose, activeIdx, nearPinIdx };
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
