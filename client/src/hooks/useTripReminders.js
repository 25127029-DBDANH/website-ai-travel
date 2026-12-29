import { useEffect, useRef } from 'react';
import { getDictionary } from '../i18n/localeTag.js';
import { formatClockTime } from '../lib/preferences.js';
import { addDateDays, hcmcDate } from '../lib/tripOptions.js';

const MINUTE = 60_000;
const LEAD = 15 * MINUTE;
const DAY = 24 * 60 * MINUTE;
// Long waits are chained so setTimeout never overflows (2^31 ms ≈ 24.8 days).
const MAX_WAIT = 6 * 60 * MINUTE;

function resolveLeadMs(leadMinutes = 15) {
  const value = Number(leadMinutes);
  return Number.isFinite(value) && value > 0 ? value * MINUTE : LEAD;
}

// Calendar date (YYYY-MM-DD, HCMC) of itinerary day `dayNumber`: travel_date + (day − 1).
// Returns null when the trip has no valid travel date, so no timed reminder is armed.
export function tripDayDate(travelDate, dayNumber = 1) {
  const day = Number(dayNumber);
  if (typeof travelDate !== 'string' || !Number.isInteger(day) || day < 1) return null;
  const date = travelDate.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const midnight = Date.parse(`${date}T00:00:00+07:00`);
  if (!Number.isFinite(midnight) || hcmcDate(midnight) !== date) return null; // rejects 2026-02-30
  return addDateDays(date, day - 1);
}

// dayItems is in itinerary order. A clock time wrapping backwards starts the next date.
// With `dayDate` the route is anchored to that date; without it, to the date of referenceMs.
function scheduledStops(dayItems, referenceMs, dayDate = null, leadMs = LEAD) {
  const midnight = Date.parse(`${dayDate ?? hcmcDate(referenceMs)}T00:00:00+07:00`);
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
  if (!timed.length || dayDate) return stops;

  // An overnight route opened after midnight may still have stops from yesterday's route.
  // A first stop just after midnight can also have its reminder on the preceding date.
  const first = timed[0].startAt;
  const last = timed[timed.length - 1].startAt;
  let shift = 0;
  if (referenceMs <= last - DAY) shift = -DAY;
  else if (first - leadMs <= midnight && first + DAY - referenceMs < referenceMs - last) shift = DAY;
  for (const stop of timed) stop.startAt += shift;
  return stops;
}

function nextTimedReminder(stops, nowMs, leadMs = LEAD) {
  const next = stops.find(({ item, startAt }) => !item.visited && startAt !== null && startAt > nowMs);
  return next ? { ...next, remindAt: next.startAt - leadMs } : null;
}

export function computeNextReminder(dayItems, nowMs, referenceMs = nowMs, dayDate = null, leadMinutes = 15) {
  if (!dayItems?.length || !Number.isFinite(nowMs) || !Number.isFinite(referenceMs)) return null;
  const leadMs = resolveLeadMs(leadMinutes);
  return nextTimedReminder(scheduledStops(dayItems, referenceMs, dayDate, leadMs), nowMs, leadMs);
}

// The day is "live" from its midnight (or the first reminder, if earlier) until the next
// midnight (or the last stop of an overnight route). Outside it nothing is pushed.
function liveWindow(stops, dayDate, leadMs = LEAD) {
  const midnight = Date.parse(`${dayDate}T00:00:00+07:00`);
  const times = stops.map(stop => stop.startAt).filter(time => time !== null);
  const start = Math.min(midnight, ...times.map(time => time - leadMs));
  const end = Math.max(midnight + DAY, ...times);
  return { start, end };
}

function readClock(now) {
  if (typeof now?.now === 'function') return now.now();
  return Number(typeof now === 'function' ? now() : now);
}

export function startTripReminders(
  {
    dayItems,
    travelDate,
    dayNumber = 1,
    tripId,
    now = Date,
    enabled,
    rainMode,
    onNotify,
    lang,
    leadMinutes = 15,
    timeFormat = '24h'
  },
  sent
) {
  if (!enabled || !dayItems?.length || !onNotify) return;
  // No travel date means we cannot know when the trip happens: never guess "today".
  const dayDate = tripDayDate(travelDate, dayNumber);
  if (!dayDate) return;
  const copy = getDictionary(lang);
  const referenceMs = readClock(now);
  if (!Number.isFinite(referenceMs)) return;
  const leadMs = resolveLeadMs(leadMinutes);
  const stops = scheduledStops(dayItems, referenceMs, dayDate, leadMs);
  const live = liveWindow(stops, dayDate, leadMs);
  let timer;

  function notifyOnce(type, item, nowMs) {
    const name = item.place_name || item.name || copy['notify.stop'];
    const stopId = item.id ?? item.place_id ?? item.place_name ?? item.name ?? item.order_index ?? item.start_time;
    const key = JSON.stringify([item.trip_id ?? tripId, item.day_number, stopId]);
    const id = `local-${type}-${key}`;
    if (sent.has(id)) return;
    sent.add(id);
    const prefix = type === 'rain_suggest' ? 'notify.rain' : 'notify.trip';
    const formattedTime = formatClockTime(item.start_time, timeFormat);
    onNotify({
      id, type, title: copy[`${prefix}.title`],
      body: copy[`${prefix}.body`].replace('{time}', () => formattedTime).replace('{name}', () => name),
      createdAt: new Date(nowMs).toISOString(), local: true
    });
  }

  function tick() {
    const nowMs = readClock(now);
    if (nowMs >= live.end) return;
    if (nowMs < live.start) {
      // A day later this week: wait (in bounded steps) until it starts.
      timer = setTimeout(tick, Math.min(live.start - nowMs, MAX_WAIT));
      return;
    }
    if (rainMode) {
      const nextStop = stops.find(({ item, startAt }) => !item.visited && (startAt === null || startAt > nowMs));
      if (nextStop && nextStop.item.is_indoor !== true) notifyOnce('rain_suggest', nextStop.item, nowMs);
    }
    const next = nextTimedReminder(stops, nowMs, leadMs);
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

// One entry per itinerary day, in order. Rain mode is stored on the legs of its day.
export function groupReminderDays(items = []) {
  const days = new Map();
  for (const item of items) {
    const day = Number(item?.day_number);
    if (!Number.isInteger(day) || day < 1) continue;
    if (!days.has(day)) days.set(day, []);
    days.get(day).push(item);
  }
  return [...days].map(([dayNumber, list]) => ({
    dayNumber,
    dayItems: list.sort((a, b) => Number(a.order_index) - Number(b.order_index)),
    rainMode: list.some((item) => item.transit_info?.is_rain_mode)
  }));
}

/**
 * T-264: every day of the trip is armed, so the reminder follows the real calendar and not the
 * day or tab on screen. All days share `sent`: one stop is announced once.
 */
export function startAllDayReminders({ items, ...options }, sent) {
  const stops = groupReminderDays(items).map((day) => startTripReminders({ ...options, ...day }, sent));
  return () => stops.forEach((stop) => stop?.());
}

export function useTripReminders({
  items,
  tripId,
  travelDate,
  enabled,
  onNotify,
  lang,
  leadMinutes = 15,
  timeFormat = '24h'
}) {
  const sent = useRef(new Set());
  useEffect(
    () =>
      startAllDayReminders(
        { items, tripId, travelDate, enabled, onNotify, lang, leadMinutes, timeFormat },
        sent.current
      ),
    [items, tripId, travelDate, enabled, onNotify, lang, leadMinutes, timeFormat]
  );
}
