import { translateKey } from '../i18n/localeTag.js';
import { googleMapsSearchUrl } from './externalApps.js';
import { normalizeDescriptionI18n } from './placeDescription.js';

// .png names stay: trips saved before T-221 still store them (vercel.json rewrites them).
const GENERIC_PHOTO_FILES = new Set([
  'pho.jpg',
  'pho.png',
  'banh-mi.jpg',
  'banh-mi.png',
  'cafe.jpg',
  'coffee.jpg',
  'saigon-river.jpg'
]);

const EARTH_RADIUS_KM = 6371;

const CATEGORY_ALIASES = {
  attraction: 'sightseeing',
  culture: 'sightseeing',
  heritage: 'sightseeing',
  landmark: 'sightseeing',
  museum: 'sightseeing',
  sightseeing: 'sightseeing',
  park: 'nature',
  garden: 'nature',
  nature: 'nature',
  food: 'food',
  restaurant: 'food',
  street_food: 'food',
  cafe: 'cafe',
  coffee: 'cafe',
  shopping: 'shopping',
  market: 'shopping',
  mall: 'shopping',
  entertainment: 'entertainment',
  nightlife: 'entertainment'
};

function cleanString(value) {
  return typeof value === 'string' ? value.trim() : '';
}

export function sanitizeHttpUrl(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/[\u0000-\u001F\u007F]/.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

function parseCoord(value, min, max) {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) && num >= min && num <= max ? num : null;
}

function parseNonNegNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 ? num : null;
}

function parsePositiveNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? num : null;
}

function parseRating(value) {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) && num > 0 && num <= 5 ? num : null;
}

function parseTimeString(value) {
  if (typeof value !== 'string') return null;
  const match = value.trim().match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour === 24 && minute === 0) return '24:00';
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

function timeToMinutes(timeStr) {
  const normalized = parseTimeString(timeStr);
  if (!normalized) return null;
  const [h, m] = normalized.split(':').map(Number);
  return h * 60 + m;
}

function extractHours(raw) {
  const openDirect = parseTimeString(raw.openTime ?? raw.open_time);
  const closeDirect = parseTimeString(raw.closeTime ?? raw.close_time);
  if (openDirect && closeDirect) {
    return { openTime: openDirect, closeTime: closeDirect };
  }

  const openingRaw = Array.isArray(raw.opening_hours)
    ? raw.opening_hours.find((entry) => typeof entry === 'string' && entry.trim())
    : raw.opening_hours;

  if (typeof openingRaw === 'string' && openingRaw.trim()) {
    const rangeMatch = openingRaw.match(
      /(\d{1,2}:\d{2}(?::\d{2})?)\s*[-–—]\s*(\d{1,2}:\d{2}(?::\d{2})?)/
    );
    if (rangeMatch) {
      const openParsed = parseTimeString(rangeMatch[1]);
      const closeParsed = parseTimeString(rangeMatch[2]);
      if (openParsed && closeParsed) {
        return { openTime: openParsed, closeTime: closeParsed };
      }
    }
    if (/\b24\s*\/\s*7\b|\b24\s*\/\s*24\b/i.test(openingRaw)) {
      return { openTime: '00:00', closeTime: '24:00' };
    }
  }

  return {
    openTime: openDirect || null,
    closeTime: closeDirect || null
  };
}

function parseTags(rawTags) {
  let list = [];
  if (Array.isArray(rawTags)) {
    list = rawTags;
  } else if (typeof rawTags === 'string') {
    const trimmed = rawTags.trim();
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) list = parsed;
      } catch {
        list = [];
      }
    } else if (trimmed) {
      list = trimmed.split(',');
    }
  }

  const seen = new Set();
  const out = [];
  for (const item of list) {
    const tag = cleanString(String(item ?? ''));
    if (!tag) continue;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
  }
  return out;
}

function normalizePhoto(rawPhoto) {
  if (!rawPhoto || typeof rawPhoto !== 'object' || Array.isArray(rawPhoto)) return null;
  const url = cleanString(rawPhoto.url);
  if (!url) return null;
  const source = cleanString(rawPhoto.source) || 'Google Maps';
  const sourceUrl = sanitizeHttpUrl(rawPhoto.source_url) || sanitizeHttpUrl(rawPhoto.sourceUrl);
  const author = cleanString(rawPhoto.author);
  const license = cleanString(rawPhoto.license);
  const licenseUrl = sanitizeHttpUrl(rawPhoto.license_url) || sanitizeHttpUrl(rawPhoto.licenseUrl);
  const out = { url, source, sourceUrl };
  if (author) out.author = author;
  if (license) out.license = license;
  if (licenseUrl) out.licenseUrl = licenseUrl;
  return out;
}

export function isGenericPhoto(url) {
  if (typeof url !== 'string') return false;
  const trimmed = url.trim().toLowerCase();
  if (!trimmed) return false;
  if (/(?:^|\/\/)(?:[a-z0-9-]+\.)?unsplash\.com(?:\/|\?|#|$)/.test(trimmed)) return true;

  const withoutQuery = trimmed.split(/[?#]/)[0];
  const segments = withoutQuery.split('/').filter(Boolean);
  const basename = segments[segments.length - 1] || '';
  return GENERIC_PHOTO_FILES.has(basename);
}

export function normalizePhotos(rawPhotos, fallbackPhoto = null) {
  let list = [];
  if (Array.isArray(rawPhotos)) {
    list = rawPhotos;
  } else if (typeof rawPhotos === 'string') {
    const trimmed = rawPhotos.trim();
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) list = parsed;
      } catch {
        list = [];
      }
    }
  }

  const seen = new Set();
  const out = [];
  for (const item of list) {
    const normalized = normalizePhoto(item);
    if (!normalized || isGenericPhoto(normalized.url)) continue;
    if (seen.has(normalized.url)) continue;
    seen.add(normalized.url);
    out.push(normalized);
  }

  if (out.length === 0 && fallbackPhoto) {
    const fallback = normalizePhoto(fallbackPhoto);
    if (fallback && !isGenericPhoto(fallback.url)) {
      out.push(fallback);
    }
  }

  return out;
}

export function photoCreditText(photo, lang = 'vi') {
  if (!photo || typeof photo !== 'object') return '';
  const source = cleanString(photo.source) || 'Google Maps';
  const author = cleanString(photo.author);
  const prefix = translateKey(lang, 'place.photoCreditPrefix');
  if (author && author.toLowerCase() !== source.toLowerCase()) {
    return `${prefix}: ${author} · ${source}`;
  }
  return `${prefix}: ${source}`;
}

export function resolvePlacePhoto(place) {
  if (!place || typeof place !== 'object') return null;

  const verifiedUrl = cleanString(place.photo?.url);
  if (verifiedUrl) {
    return { url: verifiedUrl, credit: true };
  }

  const fallbackUrl = cleanString(place.photoUrl ?? place.photo_url);
  if (fallbackUrl && !isGenericPhoto(fallbackUrl)) {
    return { url: fallbackUrl, credit: false };
  }

  return null;
}

export function resolvePlacePhotos(place) {
  if (!place || typeof place !== 'object') return [];

  const gallery = normalizePhotos(place.photos);
  if (gallery.length > 0) {
    return gallery.map((item) => ({
      url: item.url,
      source: item.source,
      sourceUrl: item.sourceUrl,
      ...(item.author ? { author: item.author } : {}),
      ...(item.license ? { license: item.license } : {}),
      ...(item.licenseUrl ? { licenseUrl: item.licenseUrl } : {}),
      credit: true
    }));
  }

  const single = resolvePlacePhoto(place);
  if (!single || isGenericPhoto(single.url)) return [];

  const normalizedPhoto = single.credit ? normalizePhoto(place.photo) : null;
  return [
    {
      url: single.url,
      source: single.credit ? normalizedPhoto?.source || 'Google Maps' : null,
      sourceUrl: single.credit ? normalizedPhoto?.sourceUrl ?? null : null,
      ...(normalizedPhoto?.author ? { author: normalizedPhoto.author } : {}),
      ...(normalizedPhoto?.license ? { license: normalizedPhoto.license } : {}),
      ...(normalizedPhoto?.licenseUrl ? { licenseUrl: normalizedPhoto.licenseUrl } : {}),
      credit: single.credit
    }
  ];
}

export function clampSlideIndex(index, total) {
  if (!Number.isFinite(total) || total <= 0) return 0;
  if (!Number.isFinite(index)) return 0;
  const maxIndex = Math.trunc(total) - 1;
  return Math.max(0, Math.min(Math.trunc(index), maxIndex));
}

export function nextSlideIndex(current, total, { wrap = true } = {}) {
  if (!Number.isFinite(total) || total <= 1) return 0;
  const count = Math.trunc(total);
  const safe = clampSlideIndex(current, count);
  if (safe + 1 < count) return safe + 1;
  return wrap ? 0 : count - 1;
}

export function prevSlideIndex(current, total, { wrap = true } = {}) {
  if (!Number.isFinite(total) || total <= 1) return 0;
  const count = Math.trunc(total);
  const safe = clampSlideIndex(current, count);
  if (safe - 1 >= 0) return safe - 1;
  return wrap ? count - 1 : 0;
}

export function resolveGalleryKeyAction(event, current, total) {
  if (!event || event.isComposing || event.keyCode === 229) return null;
  if (event.ctrlKey || event.metaKey || event.altKey) return null;
  if (!Number.isFinite(total) || total <= 1) return null;

  switch (event.key) {
    case 'ArrowRight':
      return { type: 'go', index: nextSlideIndex(current, total, { wrap: true }) };
    case 'ArrowLeft':
      return { type: 'go', index: prevSlideIndex(current, total, { wrap: true }) };
    case 'Home':
      return { type: 'go', index: 0 };
    case 'End':
      return { type: 'go', index: Math.trunc(total) - 1 };
    default:
      return null;
  }
}

export function buildSlideMeta({ index, total, placeName = '', t }) {
  const safeTotal = Number.isFinite(total) && total > 0 ? Math.trunc(total) : 0;
  const current = safeTotal > 0 ? clampSlideIndex(index, safeTotal) + 1 : 0;
  const translate = typeof t === 'function' ? t : (key) => key;
  const slideLabel = translate('place.gallery.slideOf', { current, total: safeTotal });
  const trimmedName = cleanString(placeName);
  const alt = trimmedName
    ? translate('place.gallery.photoAlt', { name: trimmedName, current, total: safeTotal })
    : slideLabel;
  return {
    current,
    total: safeTotal,
    slideLabel,
    alt,
    counter: `${current} / ${safeTotal}`
  };
}

export function normalizeName(value) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[đĐ]/g, 'd')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ');
}

export function namesMatch(a, b) {
  const na = normalizeName(a);
  const nb = normalizeName(b);
  return Boolean(na && nb && na === nb);
}

export function normalizePlace(raw) {
  if (!raw || typeof raw !== 'object') {
    return {
      id: null,
      name: '',
      nameVi: '',
      category: '',
      district: '',
      address: '',
      lat: null,
      lng: null,
      photoUrl: null,
      photo: null,
      photos: [],
      sourceUrl: null,
      verifiedAt: null,
      isGenericPhoto: false,
      openTime: null,
      closeTime: null,
      priceVnd: null,
      durationMin: null,
      isIndoor: null,
      rating: null,
      description: '',
      description_i18n: null,
      tags: []
    };
  }

  const rawId = raw.id ?? raw.place_id;
  const id = rawId !== null && rawId !== undefined && String(rawId).trim() !== ''
    ? String(rawId).trim()
    : null;

  const name = cleanString(raw.name) || cleanString(raw.place_name) || cleanString(raw.nameVi) || cleanString(raw.name_vi);
  const nameVi = cleanString(raw.nameVi) || cleanString(raw.name_vi) || cleanString(raw.place_name);
  const photoUrl = cleanString(raw.photoUrl ?? raw.photo_url) || null;
  const photo = normalizePhoto(raw.photo);
  const photos = normalizePhotos(raw.photos, photo);
  const sourceUrl = sanitizeHttpUrl(raw.source_url) || sanitizeHttpUrl(raw.sourceUrl);
  const verifiedAt = cleanString(raw.verified_at) || cleanString(raw.verifiedAt) || null;
  const { openTime, closeTime } = extractHours(raw);

  const isIndoor =
    typeof raw.isIndoor === 'boolean'
      ? raw.isIndoor
      : typeof raw.is_indoor === 'boolean'
        ? raw.is_indoor
        : null;

  return {
    id,
    name,
    nameVi,
    category: cleanString(raw.category).toLowerCase(),
    district: cleanString(raw.district),
    address: cleanString(raw.address),
    lat: parseCoord(raw.lat ?? raw.latitude, -90, 90),
    lng: parseCoord(raw.lng ?? raw.longitude, -180, 180),
    photoUrl,
    photo,
    photos,
    sourceUrl,
    verifiedAt,
    isGenericPhoto: isGenericPhoto(photoUrl),
    openTime,
    closeTime,
    priceVnd: parseNonNegNumber(raw.priceVnd ?? raw.entry_fee_vnd ?? raw.estimated_cost),
    durationMin: parsePositiveNumber(raw.durationMin ?? raw.suggested_duration),
    isIndoor,
    rating: parseRating(raw.rating ?? raw.average_rating ?? raw.editorial_score),
    description: cleanString(raw.description),
    description_i18n: normalizeDescriptionI18n(raw.description_i18n ?? raw.descriptionI18n),
    tags: parseTags(raw.tags),
    typeCode: cleanString(raw.typeCode ?? raw.type_code) || null,
    cuisineCode: cleanString(raw.cuisineCode ?? raw.cuisine_code) || null,
    dishes: Array.isArray(raw.dishes) ? raw.dishes.filter((d) => typeof d === 'string' && d.trim()) : []
  };
}

export function mergePlace(seed, detail) {
  const base = normalizePlace(seed);
  if (!detail || typeof detail !== 'object') return base;
  const next = normalizePlace(detail);

  const merged = { ...base };

  const stringFields = [
    'id',
    'name',
    'nameVi',
    'category',
    'district',
    'address',
    'photoUrl',
    'description'
  ];
  for (const field of stringFields) {
    if (next[field]) {
      merged[field] = next[field];
    }
  }

  if (next.photo !== null) {
    merged.photo = next.photo;
  }
  if (next.photos.length > 0) {
    merged.photos = next.photos;
  } else if (next.photo !== null && !isGenericPhoto(next.photo.url)) {
    merged.photos = [next.photo];
  }
  if (next.sourceUrl !== null) {
    merged.sourceUrl = next.sourceUrl;
  }
  if (next.verifiedAt !== null) {
    merged.verifiedAt = next.verifiedAt;
  }

  const nullableFields = ['lat', 'lng', 'priceVnd', 'durationMin', 'isIndoor', 'rating'];
  for (const field of nullableFields) {
    if (next[field] !== null && next[field] !== undefined && !Number.isNaN(next[field])) {
      merged[field] = next[field];
    }
  }

  if (next.openTime && next.closeTime) {
    merged.openTime = next.openTime;
    merged.closeTime = next.closeTime;
  } else {
    if (!merged.openTime && next.openTime) merged.openTime = next.openTime;
    if (!merged.closeTime && next.closeTime) merged.closeTime = next.closeTime;
  }

  if (next.tags.length > 0) {
    merged.tags = next.tags;
  }
  if (next.description_i18n) {
    merged.description_i18n = base.description_i18n
      ? { ...base.description_i18n, ...next.description_i18n }
      : { ...next.description_i18n };
  }
  if (next.typeCode) {
    merged.typeCode = next.typeCode;
  }
  if (next.cuisineCode) {
    merged.cuisineCode = next.cuisineCode;
  }
  if (next.dishes?.length > 0) {
    merged.dishes = next.dishes;
  }

  merged.isGenericPhoto = isGenericPhoto(merged.photoUrl);
  return merged;
}

function getVietnamMinutes(now) {
  const date = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(date.getTime())) return null;

  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Ho_Chi_Minh',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23'
    }).formatToParts(date);
    const hourPart = parts.find((p) => p.type === 'hour');
    const minPart = parts.find((p) => p.type === 'minute');
    if (hourPart && minPart) {
      const h = Number(hourPart.value) % 24;
      const m = Number(minPart.value);
      if (Number.isFinite(h) && Number.isFinite(m)) return h * 60 + m;
    }
  } catch {
    // Fallback to fixed UTC+7 (Vietnam has no DST)
  }

  const vn = new Date(date.getTime() + 7 * 60 * 60 * 1000);
  return vn.getUTCHours() * 60 + vn.getUTCMinutes();
}

export function openStatus(place, now = new Date()) {
  if (!place || typeof place !== 'object') return { state: 'unknown' };
  const normalized =
    'openTime' in place && 'closeTime' in place
      ? { openTime: parseTimeString(place.openTime), closeTime: parseTimeString(place.closeTime) }
      : extractHours(place);

  const openMin = timeToMinutes(normalized.openTime);
  const closeMin = timeToMinutes(normalized.closeTime);
  if (openMin === null || closeMin === null) return { state: 'unknown' };

  const nowMin = getVietnamMinutes(now);
  if (nowMin === null) return { state: 'unknown' };

  if ((openMin === 0 && closeMin === 1440) || openMin === closeMin) {
    return { state: 'open' };
  }

  if (openMin < closeMin) {
    if (nowMin >= openMin && nowMin < closeMin) {
      return { state: 'open', closesAt: normalized.closeTime };
    }
    return { state: 'closed', opensAt: normalized.openTime };
  }

  // Overnight schedule (e.g. 18:00 - 02:00)
  if (nowMin >= openMin || nowMin < closeMin) {
    return { state: 'open', closesAt: normalized.closeTime };
  }
  return { state: 'closed', opensAt: normalized.openTime };
}

export function haversineKm(a, b) {
  if (!a || !b) return null;
  const lat1 = parseCoord(a.lat ?? a.latitude, -90, 90);
  const lng1 = parseCoord(a.lng ?? a.longitude, -180, 180);
  const lat2 = parseCoord(b.lat ?? b.latitude, -90, 90);
  const lng2 = parseCoord(b.lng ?? b.longitude, -180, 180);
  if (lat1 === null || lng1 === null || lat2 === null || lng2 === null) return null;

  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h = Math.min(
    1,
    Math.max(0, sinLat * sinLat + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * sinLng * sinLng)
  );
  return EARTH_RADIUS_KM * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

export function pickNearby(origin, list, { radiusKm = 1.5, limit = 4, excludeId } = {}) {
  if (!origin || !Array.isArray(list) || limit <= 0) return [];
  const center = normalizePlace(origin);
  if (center.lat === null || center.lng === null) return [];

  const targetExcludeId = excludeId !== undefined ? excludeId : center.id;
  const originNames = [center.name, center.nameVi].filter(Boolean);
  const seen = new Set();
  const candidates = [];

  for (const item of list) {
    const place = normalizePlace(item);
    if (place.lat === null || place.lng === null) continue;

    if (
      targetExcludeId !== null &&
      targetExcludeId !== undefined &&
      place.id !== null &&
      String(place.id) === String(targetExcludeId)
    ) {
      continue;
    }

    if (
      originNames.some(
        (originName) => namesMatch(originName, place.name) || namesMatch(originName, place.nameVi)
      )
    ) {
      continue;
    }

    const distance = haversineKm(center, place);
    if (distance === null || distance > radiusKm) continue;

    const dedupeKey = place.id ? `id:${place.id}` : `name:${normalizeName(place.nameVi || place.name)}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    candidates.push({
      ...place,
      distanceKm: Math.round(distance * 1000) / 1000
    });
  }

  candidates.sort((a, b) => a.distanceKm - b.distanceKm);
  return candidates.slice(0, limit);
}

export function googleMapsPlaceUrl(latOrPlace, lng, options = {}) {
  if (latOrPlace && typeof latOrPlace === 'object') {
    return googleMapsSearchUrl({
      sourceUrl: latOrPlace.sourceUrl || latOrPlace.source_url,
      name: latOrPlace.nameVi || latOrPlace.name_vi || latOrPlace.place_name || latOrPlace.name,
      address: latOrPlace.address,
      lat: latOrPlace.lat ?? latOrPlace.latitude,
      lng: latOrPlace.lng ?? latOrPlace.longitude,
      queryPlaceId: latOrPlace.queryPlaceId
    });
  }
  const validLat = parseCoord(latOrPlace, -90, 90);
  const validLng = parseCoord(lng, -180, 180);
  const { name, address, sourceUrl, source_url, queryPlaceId } = options || {};
  return googleMapsSearchUrl({
    sourceUrl: sourceUrl || source_url,
    name,
    address,
    lat: validLat,
    lng: validLng,
    queryPlaceId
  });
}

export function resolveCategoryKey(category) {
  const key = cleanString(category).toLowerCase();
  return CATEGORY_ALIASES[key] || 'sightseeing';
}

export function getDisplayPlaceName(place, lang = 'vi') {
  if (!place) return '';
  if (lang === 'vi') return place.nameVi || place.name || '';
  return place.name || place.nameVi || '';
}
