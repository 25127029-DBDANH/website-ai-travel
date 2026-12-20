import { localeTag } from '../i18n/localeTag.js';

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function parseIsoDateUtc(value) {
  if (typeof value !== 'string') return null;
  const match = ISO_DATE_RE.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return date;
}

export function formatTravelDate(value, lang = 'vi') {
  const date = parseIsoDateUtc(value);
  if (!date) return '';
  return new Intl.DateTimeFormat(localeTag(lang), {
    weekday: 'long',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    timeZone: 'UTC'
  }).format(date);
}

export function isBadDateTimeInput(input) {
  return Boolean(input?.validity?.badInput);
}

export function nextBadInputState(prev, eventType, badInput) {
  const isBad = Boolean(badInput);
  if (eventType === 'blur') return isBad;
  if (eventType === 'clear') return false;
  if (eventType === 'input' || eventType === 'change' || eventType === 'keyup') {
    return Boolean(prev) && isBad;
  }
  return Boolean(prev);
}

export function joinDescribedBy(...ids) {
  const unique = [];
  for (const raw of ids) {
    if (typeof raw !== 'string') continue;
    for (const token of raw.trim().split(/\s+/)) {
      if (token && !unique.includes(token)) unique.push(token);
    }
  }
  return unique.length > 0 ? unique.join(' ') : undefined;
}
