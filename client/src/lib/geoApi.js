import { localeTag } from '../i18n/localeTag.js';
import { API_BASE } from './api.js';
import { isCoordinateLabel } from './externalApps.js';

export const SUPPORTED_CURRENCIES = Object.freeze([
  'VND',
  'USD',
  'EUR',
  'KRW',
  'JPY',
  'CNY',
  'SGD',
  'THB',
  'AUD',
  'GBP'
]);

export const CURRENCY_META = Object.freeze({
  VND: Object.freeze({ code: 'VND', symbol: '₫', decimals: 0, step: 50_000, name: 'VND' }),
  USD: Object.freeze({ code: 'USD', symbol: '$', decimals: 2, step: 5, name: 'USD' }),
  EUR: Object.freeze({ code: 'EUR', symbol: '€', decimals: 2, step: 5, name: 'EUR' }),
  KRW: Object.freeze({ code: 'KRW', symbol: '₩', decimals: 0, step: 10_000, name: 'KRW' }),
  JPY: Object.freeze({ code: 'JPY', symbol: '¥', decimals: 0, step: 1_000, name: 'JPY' }),
  CNY: Object.freeze({ code: 'CNY', symbol: '¥', decimals: 2, step: 20, name: 'CNY' }),
  SGD: Object.freeze({ code: 'SGD', symbol: 'S$', decimals: 2, step: 5, name: 'SGD' }),
  THB: Object.freeze({ code: 'THB', symbol: '฿', decimals: 2, step: 100, name: 'THB' }),
  AUD: Object.freeze({ code: 'AUD', symbol: 'A$', decimals: 2, step: 5, name: 'AUD' }),
  GBP: Object.freeze({ code: 'GBP', symbol: '£', decimals: 2, step: 5, name: 'GBP' })
});

export const CURRENCY_STORAGE_KEY = 'hcmc_budget_currency';

// Synced with server/app/services/fx_service.py (1 VND -> foreign currency).
export const FALLBACK_FX_UPDATED_AT = '2026-12-03T00:00:00Z';
export const FALLBACK_FX_RATES = Object.freeze({
  USD: 0.00003937,
  EUR: 0.00003731,
  KRW: 0.05525,
  JPY: 0.005917,
  CNY: 0.0002857,
  SGD: 0.00005291,
  THB: 0.001351,
  AUD: 0.00006061,
  GBP: 0.00003106
});

export const HCMC_LAT_MIN = 8;
export const HCMC_LAT_MAX = 12;
export const HCMC_LNG_MIN = 104;
export const HCMC_LNG_MAX = 108;

let cachedFxRates = null;
let inflightFxPromise = null;

export function isValidSouthVnCoord(lat, lng) {
  const nLat = Number(lat);
  const nLng = Number(lng);
  return (
    Number.isFinite(nLat) &&
    Number.isFinite(nLng) &&
    nLat >= HCMC_LAT_MIN &&
    nLat <= HCMC_LAT_MAX &&
    nLng >= HCMC_LNG_MIN &&
    nLng <= HCMC_LNG_MAX
  );
}

export function normalizeGeoLabel(label) {
  return String(label || '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLocaleLowerCase('vi-VN');
}

export function dedupeGeoResults(results) {
  if (!Array.isArray(results)) return [];
  const seen = new Set();
  const output = [];
  for (const item of results) {
    if (!item || typeof item !== 'object') continue;
    const label = String(item.label || '').trim();
    const lat = Number(item.lat);
    const lng = Number(item.lng);
    if (!label || !Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    const key = normalizeGeoLabel(label);
    if (seen.has(key)) continue;
    seen.add(key);
    output.push({
      label,
      street: item.street ?? null,
      housenumber: item.housenumber ?? null,
      ward: item.ward ?? null,
      district: item.district ?? null,
      city: item.city ?? null,
      lat,
      lng
    });
  }
  return output;
}

function makeGeoError(code, status = 0, message = code) {
  const err = new Error(message);
  err.code = code;
  err.status = status;
  return err;
}

export async function searchAddresses(
  query,
  { limit = 5, lang = 'vi', signal, fetchImpl = globalThis.fetch } = {}
) {
  const trimmed = String(query || '').trim();
  if (trimmed.length < 3) return [];
  if (signal?.aborted) {
    const abortErr = new Error('Request aborted');
    abortErr.name = 'AbortError';
    throw abortErr;
  }

  const params = new URLSearchParams({
    q: trimmed,
    limit: String(Math.min(8, Math.max(1, Number(limit) || 5))),
    lang: String(lang || 'vi').slice(0, 10)
  });

  const res = await fetchImpl(`${API_BASE}/api/v1/geo/search?${params.toString()}`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    signal
  });

  if (res.status === 429) {
    throw makeGeoError('GEO_RATE_LIMITED', 429, 'Address search rate limited');
  }
  if (!res.ok) {
    throw makeGeoError('GEO_SEARCH_FAILED', res.status, `Geo search failed (${res.status})`);
  }

  const data = await res.json();
  return dedupeGeoResults(data?.results);
}

export async function reverseAddress(
  lat,
  lng,
  { signal, fetchImpl = globalThis.fetch } = {}
) {
  const nLat = Number(lat);
  const nLng = Number(lng);
  if (!isValidSouthVnCoord(nLat, nLng)) {
    throw makeGeoError('GEO_OUT_OF_RANGE', 422, 'Coordinates outside supported area');
  }
  if (signal?.aborted) {
    const abortErr = new Error('Request aborted');
    abortErr.name = 'AbortError';
    throw abortErr;
  }

  const params = new URLSearchParams({
    lat: String(nLat),
    lng: String(nLng)
  });

  const res = await fetchImpl(`${API_BASE}/api/v1/geo/reverse?${params.toString()}`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    signal
  });

  if (res.status === 429) {
    throw makeGeoError('GEO_RATE_LIMITED', 429, 'Address lookup rate limited');
  }
  if (!res.ok) {
    throw makeGeoError('GEO_REVERSE_FAILED', res.status, `Geo reverse failed (${res.status})`);
  }

  const data = await res.json();
  // When the server finds no address it answers 200 with the coordinates as the label.
  // Travellers must never see those numbers, so that counts as "no address".
  if (!data || typeof data !== 'object' || !String(data.label || '').trim() || isCoordinateLabel(data.label)) {
    return null;
  }
  return {
    label: String(data.label).trim(),
    street: data.street ?? null,
    housenumber: data.housenumber ?? null,
    ward: data.ward ?? null,
    district: data.district ?? null,
    city: data.city ?? null,
    lat: Number.isFinite(Number(data.lat)) ? Number(data.lat) : nLat,
    lng: Number.isFinite(Number(data.lng)) ? Number(data.lng) : nLng
  };
}

export function makeFallbackFxResponse() {
  return {
    base: 'VND',
    rates: { ...FALLBACK_FX_RATES },
    updated_at: FALLBACK_FX_UPDATED_AT,
    source: 'fallback'
  };
}

export function resetFxRatesCache() {
  cachedFxRates = null;
  inflightFxPromise = null;
}

export async function getFxRates({ force = false, signal, fetchImpl = globalThis.fetch } = {}) {
  if (!force && cachedFxRates) {
    return cachedFxRates;
  }
  if (!force && inflightFxPromise) {
    return inflightFxPromise;
  }

  const requestPromise = (async () => {
    try {
      const res = await fetchImpl(`${API_BASE}/api/v1/fx/rates`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal
      });
      if (!res.ok) {
        const fb = makeFallbackFxResponse();
        cachedFxRates = fb;
        return fb;
      }
      const data = await res.json();
      if (!data || typeof data !== 'object' || !data.rates || typeof data.rates !== 'object') {
        const fb = makeFallbackFxResponse();
        cachedFxRates = fb;
        return fb;
      }
      const normalized = {
        base: data.base || 'VND',
        rates: { ...FALLBACK_FX_RATES, ...data.rates },
        updated_at: typeof data.updated_at === 'string' ? data.updated_at : FALLBACK_FX_UPDATED_AT,
        source: data.source === 'live' ? 'live' : 'fallback'
      };
      cachedFxRates = normalized;
      return normalized;
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
      const fb = makeFallbackFxResponse();
      cachedFxRates = fb;
      return fb;
    } finally {
      inflightFxPromise = null;
    }
  })();

  inflightFxPromise = requestPromise;
  return requestPromise;
}

export function isSupportedCurrency(code) {
  return typeof code === 'string' && SUPPORTED_CURRENCIES.includes(code);
}

export function getInitialCurrency(lang = 'vi', storage = globalThis.localStorage) {
  try {
    const saved = storage?.getItem?.(CURRENCY_STORAGE_KEY);
    if (isSupportedCurrency(saved)) return saved;
  } catch {
    // Ignore storage errors in private browsing.
  }
  return lang === 'vi' ? 'VND' : 'USD';
}

export function saveCurrency(code, storage = globalThis.localStorage) {
  if (!isSupportedCurrency(code)) return;
  try {
    storage?.setItem?.(CURRENCY_STORAGE_KEY, code);
  } catch {
    // Ignore storage errors.
  }
}

export function convertToVnd(amount, currency = 'VND', rates = FALLBACK_FX_RATES) {
  const num = Number(amount);
  if (!Number.isFinite(num) || num <= 0) return 0;
  if (currency === 'VND') {
    return Math.round(num);
  }
  const rate = Number(rates?.[currency] ?? FALLBACK_FX_RATES[currency]);
  if (!Number.isFinite(rate) || rate <= 0) return 0;
  const rawVnd = num / rate;
  const rounded = Math.round(rawVnd / 1000) * 1000;
  return Math.max(1000, rounded);
}

export function convertFromVnd(vndAmount, currency = 'VND', rates = FALLBACK_FX_RATES) {
  const vnd = Number(vndAmount);
  if (!Number.isFinite(vnd) || vnd <= 0) return 0;
  if (currency === 'VND') return Math.round(vnd);
  const rate = Number(rates?.[currency] ?? FALLBACK_FX_RATES[currency]);
  if (!Number.isFinite(rate) || rate <= 0) return 0;
  const meta = CURRENCY_META[currency] || CURRENCY_META.USD;
  const raw = vnd * rate;
  if (meta.decimals === 0) return Math.round(raw);
  return Math.round(raw * 100) / 100;
}

export function parseCurrencyInput(raw, currency = 'VND') {
  const text = String(raw ?? '').trim().replace(/\s+/g, '');
  if (!text) return null;

  const meta = CURRENCY_META[currency] || CURRENCY_META.VND;
  // Reject non-numeric junk early (allow leading minus so caller can detect <= 0).
  if (!/^-?[\d.,]+$/.test(text)) return NaN;

  if (meta.decimals === 0) {
    // Zero-decimal currencies (VND, JPY, KRW): treat thousand grouping dots/commas cleanly.
    if (/^-?\d{1,3}(?:[.,]\d{3})+$/.test(text)) {
      return Number(text.replace(/[.,]/g, ''));
    }
    const normalized = text.replace(/,/g, '');
    const value = Number(normalized);
    return Number.isFinite(value) ? Math.round(value) : NaN;
  }

  // 2-decimal currencies: determine decimal separator when dots/commas appear.
  const lastDot = text.lastIndexOf('.');
  const lastComma = text.lastIndexOf(',');
  let normalized = text;
  if (lastDot !== -1 && lastComma !== -1) {
    if (lastComma > lastDot) {
      normalized = text.replace(/\./g, '').replace(',', '.');
    } else {
      normalized = text.replace(/,/g, '');
    }
  } else if (lastComma !== -1) {
    const afterComma = text.slice(lastComma + 1);
    if (afterComma.length <= 2 && text.indexOf(',') === lastComma) {
      normalized = text.replace(',', '.');
    } else {
      normalized = text.replace(/,/g, '');
    }
  } else if (lastDot !== -1) {
    const dotCount = (text.match(/\./g) || []).length;
    if (dotCount > 1) {
      normalized = text.replace(/\./g, '');
    }
  }

  const value = Number(normalized);
  if (!Number.isFinite(value)) return NaN;
  return Math.round(value * 100) / 100;
}

export function formatCurrencyAmount(value, currency = 'VND', lang = 'vi') {
  const num = Number(value);
  if (!Number.isFinite(num)) return '';
  const meta = CURRENCY_META[currency] || CURRENCY_META.VND;
  return new Intl.NumberFormat(localeTag(lang), {
    minimumFractionDigits: 0,
    maximumFractionDigits: meta.decimals
  }).format(num);
}

export function formatFxDate(isoString, lang = 'vi') {
  if (!isoString) return '';
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat(localeTag(lang), {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric'
  }).format(date);
}

export const geoApi = {
  searchAddresses,
  reverseAddress,
  getFxRates,
  resetFxRatesCache,
  dedupeGeoResults
};
