import { localeTag, translateKey } from '../i18n/localeTag.js';

export function formatVnd(value, lang = 'en') {
  const amount = Number(value) || 0;
  const formatted = new Intl.NumberFormat(localeTag(lang)).format(amount);
  return lang === 'vi' ? `${formatted} ₫` : `₫${formatted}`;
}

export function formatDistance(km) {
  const value = Number(km) || 0;
  return value < 1 ? `${Math.round(value * 1000)}m` : `${value.toFixed(1)}km`;
}

export function formatDayLabel(lang, n) {
  return translateKey(lang, 'itinerary.dayLabel', { n });
}

const RELATIVE_UNITS = [
  ['year', 31_536_000],
  ['month', 2_592_000],
  ['week', 604_800],
  ['day', 86_400],
  ['hour', 3_600],
  ['minute', 60]
];

// Backend stores naive UTC datetimes (utc_now(), no tzinfo), so ISO strings may
// arrive without "Z". Treat a missing offset as UTC instead of local time.
export function parseTimestamp(value) {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  if (typeof value !== 'string' || !value.trim()) return NaN;
  const text = value.trim();
  const hasZone = /([zZ]|[+-]\d{2}:?\d{2})$/.test(text);
  const isoLike = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(text);
  if (isoLike && !hasZone) return Date.parse(`${text.replace(' ', 'T')}Z`);
  return Date.parse(text);
}

export function formatRelativeTime(lang, value, now = Date.now()) {
  const timestamp = parseTimestamp(value);
  if (!Number.isFinite(timestamp)) return '';

  const diffSeconds = Math.round((timestamp - now) / 1000);
  const formatter = new Intl.RelativeTimeFormat(localeTag(lang), {
    numeric: 'auto'
  });

  if (Math.abs(diffSeconds) < 60) return formatter.format(0, 'second');

  for (const [unit, seconds] of RELATIVE_UNITS) {
    if (Math.abs(diffSeconds) >= seconds) {
      return formatter.format(Math.round(diffSeconds / seconds), unit);
    }
  }
  return formatter.format(0, 'second');
}
