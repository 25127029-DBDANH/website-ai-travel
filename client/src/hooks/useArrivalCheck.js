import { useEffect, useRef, useState } from 'react';
import { translations } from '../i18n/translations.js';
import { formatDistanceMeters, hasCoordinates, measureArrival } from '../lib/geo.js';

const EMPTY = { status: 'idle', distance: null, state: 'unknown' };
const FIVE_MINUTES = 5 * 60_000;
let sequence = 0;

// Keep only the last distance reported for each target, never the user's position.
export function createArrivalNotifier() {
  const arrived = new Set();
  const distances = new Map();
  let lastDistanceAt = -Infinity;

  return ({ key, placeId, name, lang, distance, state, onNotify }, nowMs = Date.now()) => {
    if (!onNotify || arrived.has(key)) return;
    const copy = translations[lang] ?? translations.en;
    const stop = name || copy['notify.stop'];
    let type, title, body;
    if (state === 'arrived') {
      arrived.add(key);
      type = 'arrival';
      title = copy['notify.arrival.title'].replace('{name}', () => stop);
      body = copy['notify.arrival.body'];
    } else {
      if (state !== 'far' || nowMs - lastDistanceAt < FIVE_MINUTES) return;
      const previous = distances.get(key);
      if (previous !== undefined && Math.abs(distance - previous) <= previous * 0.3) return;
      distances.set(key, distance);
      lastDistanceAt = nowMs;
      type = 'trip_reminder';
      title = copy['notify.distance.title'];
      body = copy['notify.distance.body']
        .replace('{distance}', formatDistanceMeters(distance, lang === 'vi' ? 'vi' : 'en'))
        .replace('{name}', () => stop);
    }
    const id = type === 'arrival' && placeId != null
      ? `local-arrival-${placeId}`
      : `local-geo-${nowMs}-${++sequence}`;
    onNotify({
      id, type, title, body,
      createdAt: new Date(nowMs).toISOString(), local: true
    });
  };
}

// A cleared watch can still have a queued callback. Only the current watch may publish.
export function watchVisiblePosition(geo, page, onPosition, onStatus) {
  if (!geo?.watchPosition || !page) {
    onStatus('unsupported');
    return;
  }
  let active = null;
  let denied = false;

  function stop() {
    const previous = active;
    active = null;
    if (previous?.id != null) geo.clearWatch(previous.id);
  }

  function syncVisibility() {
    if (denied) return;
    if (page.hidden) {
      stop();
      onStatus('idle');
      return;
    }
    if (active) return;
    const watch = {};
    active = watch;
    onStatus('watching');
    function fail(error) {
      if (active !== watch) return;
      denied = error.code === 1 || error.name === 'SecurityError';
      if (denied) stop();
      onStatus(denied ? 'denied' : 'error');
    }
    try {
      watch.id = geo.watchPosition(
        ({ coords }) => {
          if (active === watch && !page.hidden) onPosition(coords);
        },
        fail,
        { enableHighAccuracy: true, maximumAge: 0, timeout: 15_000 }
      );
      if (active !== watch) geo.clearWatch(watch.id);
    } catch (error) {
      fail(error);
      stop();
    }
  }

  page.addEventListener('visibilitychange', syncVisibility);
  syncVisibility();
  return () => {
    page.removeEventListener('visibilitychange', syncVisibility);
    stop();
  };
}

export function useArrivalCheck({ enabled, target, onNotify, lang }) {
  const lat = target?.lat ?? target?.latitude;
  const lng = target?.lng ?? target?.longitude;
  const hasTarget = hasCoordinates(target);
  const placeId = target?.place_id ?? target?.id;
  const key = placeId ?? `${lat},${lng}`;
  const name = target?.place_name ?? target?.name;
  const current = useRef(null);
  const [notify] = useState(createArrivalNotifier);
  const [reading, setReading] = useState(EMPTY);

  useEffect(() => {
    current.current = { key, placeId, name, lang, target: { lat, lng }, onNotify };
  }, [key, placeId, name, lang, lat, lng, onNotify]);

  useEffect(() => {
    if (enabled !== true || !hasTarget) {
      setReading(EMPTY);
      return;
    }
    return watchVisiblePosition(globalThis.navigator?.geolocation, globalThis.document, (coords) => {
      const options = current.current;
      const measurement = measureArrival({ position: coords, target: options.target });
      setReading({ key: options.key, status: 'watching', ...measurement });
      notify({ ...options, ...measurement });
    }, (status) => setReading({ ...EMPTY, status }));
  }, [enabled, hasTarget, notify]);

  if (enabled !== true || !hasTarget) return EMPTY;
  const { status, distance, state } = reading;
  if (reading.key !== key) return { ...EMPTY, status };
  return { status, distance, state };
}
