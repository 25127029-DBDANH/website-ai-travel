import { localeTag } from '../i18n/localeTag.js';
import { hcmcDate, parseTimeToMinutes } from './tripOptions.js';

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const FULL_DATE_SEP_RE = /^(\d{1,2})\s*[/.\-]\s*(\d{1,2})\s*[/.\-]\s*(\d{2}|\d{4})$/;
const COMPACT_DATE_RE = /^(\d{2})(\d{2})(\d{4})$/;
const ISO_LIKE_RE = /^(\d{4})\s*[/.\-]\s*(\d{1,2})\s*[/.\-]\s*(\d{1,2})$/;
const DAY_MONTH_RE = /^(\d{1,2})\s*[/.\-]\s*(\d{1,2})\s*[/.\-]?$/;
const MERIDIEM_RE = /^(.+?)\s*(a\.?m\.?|p\.?m\.?)$/i;
const TIME_COLON_DOT_RE = /^(\d{1,2})[:.](\d{2})$/;
const TIME_HG_WITH_MIN_RE = /^(\d{1,2})\s*[hg]\s*(\d{2})$/i;
const TIME_HG_ONLY_RE = /^(\d{1,2})\s*[hg:]$/i;
const TIME_DIGITS_RE = /^(\d{1,4})$/;

function pad2(num) {
  return String(num).padStart(2, '0');
}

function toHalfWidth(raw) {
  return String(raw ?? '')
    .replace(/[\uFF10-\uFF19]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
    .replace(/\uFF0F/g, '/')
    .replace(/[\uFF0D\u2013\u2014]/g, '-')
    .replace(/[\uFF0E\u3002]/g, '.')
    .replace(/\uFF1A/g, ':')
    .replace(/\u3000/g, ' ');
}

function normalizeTypedText(raw) {
  return toHalfWidth(raw).trim();
}

function buildIsoDate(year, month, day) {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  if (year < 1000 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return `${String(year).padStart(4, '0')}-${pad2(month)}-${pad2(day)}`;
}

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

export function formatTypedDate(iso) {
  const date = parseIsoDateUtc(iso);
  if (!date) return '';
  return `${pad2(date.getUTCDate())}/${pad2(date.getUTCMonth() + 1)}/${String(date.getUTCFullYear()).padStart(4, '0')}`;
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

export function parseTypedDate(text, { today, min, max } = {}) {
  const normalized = normalizeTypedText(text);
  if (!normalized) {
    return { ok: true, empty: true, value: '', formatted: '', error: null };
  }

  let iso = null;
  const fullSep = FULL_DATE_SEP_RE.exec(normalized);
  const isoLike = ISO_LIKE_RE.exec(normalized);
  if (isoLike) {
    iso = buildIsoDate(Number(isoLike[1]), Number(isoLike[2]), Number(isoLike[3]));
  } else if (fullSep) {
    const day = Number(fullSep[1]);
    const month = Number(fullSep[2]);
    const rawYear = fullSep[3];
    const year = rawYear.length === 2 ? 2000 + Number(rawYear) : Number(rawYear);
    iso = buildIsoDate(year, month, day);
  } else {
    const compact = COMPACT_DATE_RE.exec(normalized);
    if (compact) {
      iso = buildIsoDate(Number(compact[3]), Number(compact[2]), Number(compact[1]));
    } else {
      const dayMonth = DAY_MONTH_RE.exec(normalized);
      if (dayMonth) {
        const day = Number(dayMonth[1]);
        const month = Number(dayMonth[2]);
        const todayIso = parseIsoDateUtc(today) ? today.trim() : hcmcDate();
        const todayYear = Number(todayIso.slice(0, 4));
        for (let offset = 0; offset <= 4; offset += 1) {
          const candidate = buildIsoDate(todayYear + offset, month, day);
          if (candidate && candidate >= todayIso) {
            iso = candidate;
            break;
          }
        }
      }
    }
  }

  if (!iso) {
    return { ok: false, empty: false, value: '', formatted: '', error: 'invalid' };
  }

  const minIso = parseIsoDateUtc(min) ? min.trim() : null;
  const maxIso = parseIsoDateUtc(max) ? max.trim() : null;
  if ((minIso && iso < minIso) || (maxIso && iso > maxIso)) {
    return { ok: false, empty: false, value: '', formatted: '', error: 'out_of_range' };
  }

  return {
    ok: true,
    empty: false,
    value: iso,
    formatted: formatTypedDate(iso),
    error: null
  };
}

export function parseTypedTime(text) {
  const normalized = normalizeTypedText(text).toLowerCase();
  if (!normalized) {
    return { ok: true, empty: true, value: '', formatted: '', error: null };
  }

  let core = normalized;
  let meridiem = null;
  const meridiemMatch = MERIDIEM_RE.exec(normalized);
  if (meridiemMatch) {
    core = meridiemMatch[1].trim();
    meridiem = meridiemMatch[2].replace(/\./g, '').toLowerCase();
  }

  let hours = null;
  let minutes = null;

  const colonDot = TIME_COLON_DOT_RE.exec(core);
  if (colonDot) {
    hours = Number(colonDot[1]);
    minutes = Number(colonDot[2]);
  } else {
    const hgMin = TIME_HG_WITH_MIN_RE.exec(core);
    if (hgMin) {
      hours = Number(hgMin[1]);
      minutes = Number(hgMin[2]);
    } else {
      const hgOnly = TIME_HG_ONLY_RE.exec(core);
      if (hgOnly) {
        hours = Number(hgOnly[1]);
        minutes = 0;
      } else {
        const digits = TIME_DIGITS_RE.exec(core);
        if (digits) {
          const raw = digits[1];
          if (raw.length <= 2) {
            hours = Number(raw);
            minutes = 0;
          } else if (raw.length === 3) {
            hours = Number(raw.slice(0, 1));
            minutes = Number(raw.slice(1));
          } else if (raw.length === 4) {
            hours = Number(raw.slice(0, 2));
            minutes = Number(raw.slice(2));
          }
        }
      }
    }
  }

  if (hours === null || minutes === null || minutes < 0 || minutes > 59) {
    return { ok: false, empty: false, value: '', formatted: '', error: 'invalid' };
  }

  if (meridiem) {
    if (hours < 1 || hours > 12) {
      return { ok: false, empty: false, value: '', formatted: '', error: 'invalid' };
    }
    if (meridiem === 'am') {
      hours = hours === 12 ? 0 : hours;
    } else {
      hours = hours === 12 ? 12 : hours + 12;
    }
  }

  if (hours < 0 || hours > 23) {
    return { ok: false, empty: false, value: '', formatted: '', error: 'invalid' };
  }

  const formatted = `${pad2(hours)}:${pad2(minutes)}`;
  if (parseTimeToMinutes(formatted) === null) {
    return { ok: false, empty: false, value: '', formatted: '', error: 'invalid' };
  }

  return {
    ok: true,
    empty: false,
    value: formatted,
    formatted,
    error: null
  };
}

// Smart typing: digits flow from one part to the next (day, month, year / hour, minute), like a
// native segmented field, while the box stays plain text so any click position accepts keys.
const TYPING = {
  // `padFrom`: a first digit this high can only be a one-digit value, so "5" becomes "05".
  date: { separator: '/', charsRe: /^[\d/.\-\s]*$/, completeRe: /^\d{2}\/\d{2}\/\d{4}$/, parts: [{ size: 2, padFrom: 4 }, { size: 2, padFrom: 2 }, { size: 4 }] },
  time: { separator: ':', charsRe: /^[\d:.\shg]*$/i, completeRe: /^\d{2}:\d{2}$/, parts: [{ size: 2, padFrom: 3 }, { size: 2, padFrom: 6 }] }
};

export function isCompleteTyped(mode, text) {
  return TYPING[mode].completeRe.test(text);
}

function flowDigits(mode, text) {
  const { separator, parts } = TYPING[mode];
  const filled = [''];
  for (const char of text) {
    const index = filled.length - 1;
    const { size, padFrom } = parts[index];
    const isLast = index === parts.length - 1;
    if (/\d/.test(char)) {
      if (filled[index].length === size) continue;
      filled[index] += char;
      if (filled[index].length === 1 && padFrom && Number(char) >= padFrom) filled[index] = `0${char}`;
      if (filled[index].length === size && !isLast) filled.push('');
    } else if (!isLast && filled[index]) {
      // A separator typed by hand closes a one-digit part; right after an automatic one it is a no-op.
      filled[index] = filled[index].padStart(size, '0');
      filled.push('');
    }
  }
  return filled.join(separator);
}

/** Text and caret to show after one edit of a date/time box. Free forms ("9pm") pass through. */
export function smartTypedEdit(mode, prev, raw, { caret = raw.length, inputType = '' } = {}) {
  const { separator, charsRe } = TYPING[mode];
  const next = toHalfWidth(raw);
  const keep = { text: next, caret };
  if (inputType.startsWith('history')) return keep;
  if (inputType.startsWith('delete')) {
    // One Backspace removes an automatic separator together with the digit before it.
    const removedSeparator =
      inputType === 'deleteContentBackward' && prev === next + separator && caret === next.length;
    return removedSeparator ? { text: next.slice(0, -1), caret: caret - 1 } : keep;
  }

  if (caret === next.length) {
    if (mode === 'date' && ISO_LIKE_RE.test(next.trim())) return keep;
    if (charsRe.test(next)) {
      const text = flowDigits(mode, next);
      return { text, caret: text.length };
    }
    // "9" became "09:"; a letter now means am/pm, so give the hour back without its colon.
    const text = mode === 'time' ? next.replace(/^(\d{2}):(?=[ap])/i, '$1 ') : next;
    return { text, caret: text.length };
  }

  // A digit typed inside a complete value replaces the digit there and moves on.
  const digit = next.slice(caret - 1, caret);
  const insertedOne = next.length === prev.length + 1 && prev === next.slice(0, caret - 1) + next.slice(caret);
  if (insertedOne && /\d/.test(digit) && isCompleteTyped(mode, prev)) {
    const at = prev[caret - 1] === separator ? caret : caret - 1;
    const text = prev.slice(0, at) + digit + prev.slice(at + 1);
    return { text, caret: text[at + 1] === separator ? at + 2 : at + 1 };
  }
  return keep;
}

/** The part still to type, shown faintly after the text: "15/" -> "mm/yyyy", "15/01/" -> "2027". */
export function typedRemainder(mode, text, placeholder = '', parsedValue = '') {
  const { separator, parts } = TYPING[mode];
  const template = placeholder.split(separator);
  const typed = text.split(separator);
  const last = typed.length - 1;
  if (!text || template.length !== parts.length || last >= parts.length) return '';
  const wellFormed = typed.every((part, i) =>
    i < last ? /^\d{2}$/.test(part) : /^\d*$/.test(part) && part.length <= parts[i].size
  );
  if (!wellFormed) return '';
  if (typed[last] === '' && last === parts.length - 1 && parsedValue) {
    return mode === 'date' ? parsedValue.slice(0, 4) : parsedValue.slice(3);
  }
  const current = template[last].length === parts[last].size ? template[last].slice(typed[last].length) : typed[last] ? '' : template[last];
  return [current, ...template.slice(last + 1)].join(separator);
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
