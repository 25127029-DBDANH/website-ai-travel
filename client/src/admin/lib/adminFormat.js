import { localeTag } from '../../i18n/localeTag.js';
import { formatVnd, parseTimestamp } from '../../lib/format.js';

export const BROADCAST_TITLE_MAX = 200;
export const BROADCAST_BODY_MAX = 2000;
export const DEFAULT_PAGE_SIZE = 20;
export const PAGE_SIZE_OPTIONS = [20, 50, 100];

export function formatAdminCurrency(amountVnd, lang = 'vi') {
  if (amountVnd === null || amountVnd === undefined || amountVnd === '') return '—';
  const num = Number(amountVnd);
  if (!Number.isFinite(num)) return '—';
  return formatVnd(Math.round(num), lang);
}

export function formatAdminNumber(value, lang = 'vi') {
  if (value === null || value === undefined || value === '') return '—';
  const num = Number(value);
  if (!Number.isFinite(num)) return '—';
  return new Intl.NumberFormat(localeTag(lang)).format(num);
}

export function formatAdminPercent(ratio, lang = 'vi') {
  if (ratio === null || ratio === undefined || !Number.isFinite(Number(ratio))) return '—';
  return new Intl.NumberFormat(localeTag(lang), { style: 'percent', maximumFractionDigits: 0 }).format(Number(ratio));
}

export function formatCompactNumber(value, lang = 'vi') {
  const num = Number(value);
  if (!Number.isFinite(num)) return '0';
  if (Math.abs(num) < 1000) return new Intl.NumberFormat(localeTag(lang)).format(Math.round(num));
  try {
    return new Intl.NumberFormat(localeTag(lang), {
      notation: 'compact',
      maximumFractionDigits: 1
    }).format(num);
  } catch {
    if (Math.abs(num) >= 1_000_000) return `${(num / 1_000_000).toFixed(1)}M`;
    return `${(num / 1_000).toFixed(0)}k`;
  }
}

export function formatAdminDate(value, lang = 'vi') {
  if (!value) return '—';
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.trim())) {
    const parts = value.trim().split('-').map(Number);
    const utcDate = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
    return new Intl.DateTimeFormat(localeTag(lang), {
      timeZone: 'UTC',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric'
    }).format(utcDate);
  }
  const ts = parseTimestamp(value);
  if (!Number.isFinite(ts)) return '—';
  return new Intl.DateTimeFormat(localeTag(lang), {
    timeZone: 'Asia/Ho_Chi_Minh',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric'
  }).format(new Date(ts));
}

export function formatAdminShortDate(isoDate, lang = 'vi') {
  if (typeof isoDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate.trim())) {
    return String(isoDate || '');
  }
  const parts = isoDate.trim().split('-').map(Number);
  const utcDate = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  return new Intl.DateTimeFormat(localeTag(lang), {
    timeZone: 'UTC',
    day: '2-digit',
    month: '2-digit'
  }).format(utcDate);
}

export function formatAdminDateTime(value, lang = 'vi') {
  const ts = parseTimestamp(value);
  if (!Number.isFinite(ts)) return '—';
  return new Intl.DateTimeFormat(localeTag(lang), {
    timeZone: 'Asia/Ho_Chi_Minh',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  }).format(new Date(ts));
}

export function resolveAdminGuardState(result, error) {
  if (error) {
    const status = Number(error.status);
    if (status === 404 || status === 401 || status === 403) {
      return { status: 'not_found', email: null };
    }
    return { status: 'error', email: null, error };
  }
  if (result && result.is_admin === true) {
    return { status: 'authorized', email: typeof result.email === 'string' ? result.email : '' };
  }
  return { status: 'not_found', email: null };
}

export function computePaginationMeta({ page = 1, pageSize = DEFAULT_PAGE_SIZE, total = 0 } = {}) {
  const safePageSize = Math.max(1, Math.min(100, Number(pageSize) || DEFAULT_PAGE_SIZE));
  const safeTotal = Math.max(0, Number(total) || 0);
  const totalPages = Math.max(1, Math.ceil(safeTotal / safePageSize));
  const safePage = Math.max(1, Math.min(totalPages, Number(page) || 1));
  const start = safeTotal === 0 ? 0 : (safePage - 1) * safePageSize + 1;
  const end = safeTotal === 0 ? 0 : Math.min(safeTotal, safePage * safePageSize);
  return {
    page: safePage,
    pageSize: safePageSize,
    total: safeTotal,
    totalPages,
    start,
    end,
    canPrev: safePage > 1,
    canNext: safePage < totalPages
  };
}

export function nextSortValue(currentSort, field) {
  if (!field) return '';
  if (currentSort === `-${field}`) return field;
  return `-${field}`;
}

export function getAriaSortForColumn(currentSort, field) {
  if (!field || !currentSort) return undefined;
  if (currentSort === field) return 'ascending';
  if (currentSort === `-${field}`) return 'descending';
  return undefined;
}

export function isValidBroadcastLink(rawLink) {
  const value = typeof rawLink === 'string' ? rawLink.trim() : '';
  if (!value) return true;
  if (value.length > 500 || value.includes('\\') || /[\x00-\x1f]/.test(value)) {
    return false;
  }
  if (value.startsWith('/')) {
    return !value.startsWith('//') && !/\s/.test(value);
  }
  if (value.startsWith('https://')) {
    try {
      const parsed = new URL(value);
      return parsed.protocol === 'https:' && Boolean(parsed.hostname);
    } catch {
      return false;
    }
  }
  return false;
}

export function validateBroadcastInput({ title = '', body = '', link = '' } = {}) {
  const cleanTitle = String(title).trim();
  const cleanBody = String(body).trim();
  const cleanLink = String(link || '').trim();
  const errors = {};

  if (!cleanTitle) {
    errors.title = 'title_required';
  } else if (cleanTitle.length > BROADCAST_TITLE_MAX) {
    errors.title = 'title_too_long';
  }

  if (!cleanBody) {
    errors.body = 'body_required';
  } else if (cleanBody.length > BROADCAST_BODY_MAX) {
    errors.body = 'body_too_long';
  }

  if (cleanLink && !isValidBroadcastLink(cleanLink)) {
    errors.link = 'link_invalid';
  }

  const valid = Object.keys(errors).length === 0;
  return {
    valid,
    errors,
    payload: valid
      ? { title: cleanTitle, body: cleanBody, link: cleanLink || null }
      : null
  };
}

export function parsePositiveInt(raw, fallback, { min = 1, max = 10_000 } = {}) {
  const parsed = Number.parseInt(String(raw ?? ''), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

export function buildNextSearchParams(currentParams, patch = {}, { resetPage = false } = {}) {
  const next = new URLSearchParams(currentParams);
  for (const [key, rawValue] of Object.entries(patch)) {
    if (rawValue === undefined || rawValue === null || String(rawValue).trim() === '') {
      next.delete(key);
    } else {
      next.set(key, String(rawValue).trim());
    }
  }
  if (resetPage) {
    next.delete('page');
  }
  if (next.get('page') === '1') {
    next.delete('page');
  }
  if (next.get('page_size') === String(DEFAULT_PAGE_SIZE)) {
    next.delete('page_size');
  }
  return next;
}
