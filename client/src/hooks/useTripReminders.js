import { useEffect, useRef } from 'react';
import { translations } from '../i18n/translations.js';
import { hcmcDate } from '../lib/tripOptions.js';

const MINUTE = 60_000;
const LEAD = 15 * MINUTE;
const DAY = 24 * 60 * MINUTE;

// dayItems is in itinerary order. A clock time wrapping backwards starts the next date.
function scheduledStops(dayItems, referenceMs) {
  const midnight = Date.parse(`${hcmcDate(referenceMs)}T00:00:00+07:00`);
  const stops = [];
  let dayStart = midnight;
  let previousTime = 0;
  for (const item of dayItems) {
    if (!item) continue;
    const match = /^(\d{1,2}):([0-5]\d)(?::([0-5]\d))?$/.exec(String(item.start_time ?? '').trim());
    if (!match || Number(match[1]) > 23) {
      stops.push({ item, startAt: null });
      continue;
    }
    const time = (Number(match[1]) * 60 + Number(match[2])) * MINUTE + Number(match[3] ?? 0) * 1000;
    if (time < previousTime) dayStart += DAY;
    previousTime = time;
    stops.push({ item, startAt: dayStart + time });
  }
  const timed = stops.filter(stop => stop.startAt !== null);
  if (!timed.length) return stops;

  // An overnight route opened after midnight may still have stops from yesterday's route.
  // A first stop just after midnight can also have its reminder on the preceding date.
  const first = timed[0].startAt;
  const last = timed[timed.length - 1].startAt;
  let shift = 0;
  if (referenceMs <= last - DAY) shift = -DAY;
  else if (first - LEAD <= midnight && first + DAY - referenceMs < referenceMs - last) shift = DAY;
  for (const stop of timed) stop.startAt += shift;
  return stops;
}

function nextTimedReminder(stops, nowMs) {
  const next = stops.find(({ item, startAt }) => !item.visited && startAt !== null && startAt > nowMs);
  return next ? { ...next, remindAt: next.startAt - LEAD } : null;
}

export function computeNextReminder(dayItems, nowMs, referenceMs = nowMs) {
  if (!dayItems?.length || !Number.isFinite(nowMs) || !Number.isFinite(referenceMs)) return null;
  return nextTimedReminder(scheduledStops(dayItems, referenceMs), nowMs);
}

function readClock(now) {
  if (typeof now?.now === 'function') return now.now();
  return Number(typeof now === 'function' ? now() : now);
}

export function startTripReminders({ dayItems, now = Date, enabled, rainMode, onNotify, lang }, sent) {
  if (!enabled || !dayItems?.length || !onNotify) return;
  const copy = translations[lang] ?? translations.en;
  const referenceMs = readClock(now);
  if (!Number.isFinite(referenceMs)) return;
  // Anchor the itinerary once so a timer firing after midnight stays on the same route.
  const stops = scheduledStops(dayItems, referenceMs);
  let timer;

  function notifyOnce(type, item, nowMs) {
    const name = item.place_name || item.name || copy['notify.stop'];
    const stopId = item.id ?? item.place_id ?? item.place_name ?? item.name ?? item.order_index ?? item.start_time;
    const key = JSON.stringify([item.trip_id, item.day_number, stopId]);
    const id = `local-${type}-${key}`;
    if (sent.has(id)) return;
    sent.add(id);
    const prefix = type === 'rain_suggest' ? 'notify.rain' : 'notify.trip';
    onNotify({
      id, type, title: copy[`${prefix}.title`],
      body: copy[`${prefix}.body`].replace('{time}', () => item.start_time).replace('{name}', () => name),
      createdAt: new Date(nowMs).toISOString(), local: true
    });
  }

  function tick() {
    const nowMs = readClock(now);
    if (rainMode) {
      const nextStop = stops.find(({ item, startAt }) => !item.visited && (startAt === null || startAt > nowMs));
      if (nextStop && nextStop.item.is_indoor !== true) notifyOnce('rain_suggest', nextStop.item, nowMs);
    }
    const next = nextTimedReminder(stops, nowMs);
    if (!next) return;
    if (nowMs < next.remindAt) {
      timer = setTimeout(tick, next.remindAt - nowMs);
      return;
    }
    // At the start time this stop is no longer upcoming. Re-evaluate against the actual clock.
    timer = setTimeout(tick, next.startAt - nowMs);
    notifyOnce('trip_reminder', next.item, nowMs);
  }
  tick();
  return () => clearTimeout(timer);
}

export function useTripReminders({ dayItems, now = Date, enabled, rainMode, onNotify, lang }) {
  const sent = useRef(new Set());
  useEffect(() => startTripReminders(
    { dayItems, now, enabled, rainMode, onNotify, lang }, sent.current
  ), [dayItems, now, enabled, rainMode, onNotify, lang]);
}
