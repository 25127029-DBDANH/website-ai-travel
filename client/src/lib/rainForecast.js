/**
 * T-264: reads the rain forecast of T-266 (GET /api/v1/weather, MET Norway) for one stop.
 * The source gives rain amounts per 1-hour or 6-hour block, never a probability, so callers
 * may only say "rain is possible between A and B".
 */
import { tripDayDate } from '../hooks/useTripReminders.js';
import { addDateDays, hcmcDate } from './tripOptions.js';

const HOUR = 3_600_000;
const HCMC_OFFSET = 7 * HOUR;

/**
 * Rain worth changing plans for, in mm per block. The API's own `raining` flag is true from
 * 0.1 mm in 6 hours, which marked most dry-season days. 1 mm within one hour already wets
 * people outdoors; over 6 hours we ask for 2.5 mm, the usual light/moderate limit for a
 * single hour, because Saigon rain falls in one short shower rather than all afternoon.
 */
export const RAIN_ALERT_MM = { 1: 1, 6: 2.5 };

// MET Norway covers about ten days. Later dates are never requested.
const FORECAST_DAYS = 10;

/** Dates of the trip the source can know about, or null (no date, past trip, too far). */
export function forecastRange(travelDate, dayCount = 1, nowMs = Date.now()) {
  const first = tripDayDate(travelDate, 1);
  if (!first) return null;
  const last = tripDayDate(travelDate, Math.max(1, Math.trunc(Number(dayCount)) || 1));
  const today = hcmcDate(nowMs);
  const horizon = addDateDays(today, FORECAST_DAYS - 1);
  const startDate = first > today ? first : today;
  const endDate = last < horizon ? last : horizon;
  return startDate <= endDate ? { startDate, endDate } : null;
}

// One block can sit in two parts of the day with the same start and end: keep it once.
function dayBlocks(forecast, date) {
  const day = forecast?.days?.find((entry) => entry?.date === date);
  if (!day?.available) return [];
  const unique = new Map();
  for (const block of Object.values(day.periods || {}).flat()) {
    const start = Date.parse(block?.start);
    const end = Date.parse(block?.end);
    const mm = Number(block?.rain_mm);
    if (!(end > start) || !Number.isFinite(mm)) continue;
    unique.set(`${start}|${end}`, { start, end, wet: mm >= (RAIN_ALERT_MM[block.hours] ?? RAIN_ALERT_MM[6]) });
  }
  return [...unique.values()].sort((a, b) => a.start - b.start);
}

function atClock(date, clock) {
  const match = /^(\d{1,2}):([0-5]\d)/.exec(String(clock ?? '').trim());
  if (!match || Number(match[1]) > 23) return null;
  return Date.parse(`${date}T${match[1].padStart(2, '0')}:${match[2]}:00+07:00`);
}

const clockOf = (ms) => new Date(ms + HCMC_OFFSET).toISOString().slice(11, 16);

/**
 * Forecast for the time someone is at `stop` on `date`:
 * null when nothing covers it, { rain: false }, or { rain: true, from: '13:00', to: '19:00' }.
 */
export function stopRainOutlook(forecast, date, stop) {
  if (!date) return null;
  const [slotStart, slotEnd] = String(stop?.time_slot || '').split(/\s*[-–—]\s*/);
  const arrive = atClock(date, stop?.start_time) ?? atClock(date, slotStart);
  if (arrive === null) return null;
  let leave = atClock(date, stop?.end_time) ?? atClock(date, slotEnd) ?? arrive + HOUR;
  if (leave <= arrive) leave = arrive + HOUR;
  const during = dayBlocks(forecast, date).filter((block) => block.start < leave && block.end > arrive);
  if (during.length === 0) return null;
  const wet = during.filter((block) => block.wet);
  if (wet.length === 0) return { rain: false };
  return {
    rain: true,
    from: clockOf(wet[0].start),
    to: clockOf(Math.max(...wet.map((block) => block.end)))
  };
}

/** First trip date with an alert-level block while people are out (06:00–22:00). */
export function firstRainyTripDate(forecast, travelDate, dayCount = 1) {
  for (let day = 1; day <= dayCount; day += 1) {
    const date = tripDayDate(travelDate, day);
    if (!date) return null;
    const from = atClock(date, '06:00');
    const to = atClock(date, '22:00');
    if (dayBlocks(forecast, date).some((block) => block.wet && block.start < to && block.end > from)) return date;
  }
  return null;
}
