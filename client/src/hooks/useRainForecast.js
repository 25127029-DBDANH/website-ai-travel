import { useEffect, useState } from 'react';
import { api } from '../lib/api.js';
import { forecastRange } from '../lib/rainForecast.js';

const FRESH_MS = 60 * 60_000;
// Switching tabs remounts the itinerary; the same range is not asked again within the hour.
const cache = new Map();

export function loadForecast({ startDate, endDate }, { fetchWeather = api.getWeather, nowMs = Date.now() } = {}) {
  const key = `${startDate}|${endDate}`;
  const hit = cache.get(key);
  if (hit && nowMs - hit.at < FRESH_MS) return hit.promise;
  const promise = Promise.resolve(fetchWeather({ startDate, endDate }));
  cache.set(key, { at: nowMs, promise });
  // A failed request must not block the next try.
  promise.catch(() => cache.get(key)?.promise === promise && cache.delete(key));
  return promise;
}

/**
 * Rain forecast for the trip dates, loaded beside the page: { status, range, forecast }.
 * status 'off' = nothing to ask (no date, past or too far); 'error' stays silent in the UI.
 */
export function useRainForecast({ travelDate, dayCount, enabled = true }) {
  const [now, setNow] = useState(() => Date.now());
  // A phone can stay on this page for days: look again when it is opened after an hour.
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === 'visible') setNow((last) => (Date.now() - last > FRESH_MS ? Date.now() : last));
    };
    document.addEventListener('visibilitychange', refresh);
    return () => document.removeEventListener('visibilitychange', refresh);
  }, []);

  const range = enabled ? forecastRange(travelDate, dayCount, now) : null;
  const startDate = range?.startDate;
  const endDate = range?.endDate;
  const key = range ? `${startDate}|${endDate}` : null;
  const [result, setResult] = useState({ key: null, status: 'off', forecast: null });

  useEffect(() => {
    if (!startDate) return undefined;
    let current = true;
    loadForecast({ startDate, endDate }).then(
      (forecast) => current && setResult({ key: `${startDate}|${endDate}`, status: forecast ? 'ready' : 'error', forecast }),
      () => current && setResult({ key: `${startDate}|${endDate}`, status: 'error', forecast: null })
    );
    return () => {
      current = false;
    };
  }, [startDate, endDate, now]);

  if (!key) return { status: 'off', startDate: null, endDate: null, forecast: null };
  if (result.key !== key) return { status: 'loading', startDate, endDate, forecast: null };
  return { status: result.status, startDate, endDate, forecast: result.forecast };
}
