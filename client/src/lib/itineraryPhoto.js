import { api, assetUrl } from './api.js';
import { isGenericPhoto, namesMatch, normalizePhotos } from './placeDetail.js';

// Google Maps photo CDN (lh3.googleusercontent.com) resizes on the fly through the
// "=wW-hH-k-no" suffix. Catalog URLs are stored at 800x600 (~150 KB median); a
// 112px timeline thumbnail only needs 240x180 (~22 KB).
const LH3_HOST = /^https:\/\/lh3\.googleusercontent\.com\//i;
const LH3_SIZE_SUFFIX = /=(?:[wshc]\d+[^=/]*)$/i;

export const THUMB_WIDTHS = [240, 480, 800];

function cleanUrl(value) {
  return typeof value === 'string' ? value.trim() : '';
}

export function isResizablePhoto(url) {
  return LH3_HOST.test(cleanUrl(url));
}

export function sizedPhotoUrl(url, width, height) {
  const clean = cleanUrl(url);
  if (!clean || !isResizablePhoto(clean)) return clean || null;
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height ?? (width * 3) / 4));
  return `${clean.replace(LH3_SIZE_SUFFIX, '')}=w${w}-h${h}-k-no`;
}

// srcset for a 4:3 thumbnail; null when the host cannot resize (local /images, unsplash…).
export function thumbnailSrcSet(url, widths = THUMB_WIDTHS) {
  if (!isResizablePhoto(url)) return null;
  return widths.map((w) => `${sizedPhotoUrl(url, w, (w * 3) / 4)} ${w}w`).join(', ');
}

function photoKey(url) {
  const clean = cleanUrl(url);
  return isResizablePhoto(clean) ? clean.replace(LH3_SIZE_SUFFIX, '') : clean;
}

function catalogUrls(place) {
  if (!place || typeof place !== 'object') return [];
  const fromList = normalizePhotos(place.photos).map((photo) => photo.url);
  const single = [cleanUrl(place.photo?.url), cleanUrl(place.photo_url ?? place.photoUrl)];
  return [...fromList, ...single].filter(Boolean);
}

/**
 * Ordered, de-duplicated photo URLs for one itinerary stop.
 * Real photos first (the trip snapshot, then the stop's own gallery, then the live
 * catalog row), generic placeholders such as /images/pho.png last. The check-in
 * photo is NOT included: callers that show it keep their own branch for it.
 */
export function stopPhotoCandidates(item, catalogPlace = null) {
  if (!item || typeof item !== 'object') return [];
  const raw = [
    cleanUrl(item.photo_url),
    ...normalizePhotos(item.photos).map((photo) => photo.url),
    ...catalogUrls(catalogPlace)
  ].filter(Boolean);

  const seen = new Set();
  const real = [];
  const generic = [];
  for (const url of raw) {
    const key = photoKey(url);
    if (seen.has(key)) continue;
    seen.add(key);
    (isGenericPhoto(url) ? generic : real).push(url);
  }
  return [...real, ...generic];
}

export function hasRealPhoto(urls, failed = new Set()) {
  return urls.some((url) => !failed.has(url) && !isGenericPhoto(url));
}

// One in-flight request per place, shared by every card (and re-renders) on the page.
const catalogCache = new Map();

export function clearCatalogPhotoCache() {
  catalogCache.clear();
}

async function fetchCatalogPlace(placeId, name, client) {
  if (placeId) {
    try {
      const detail = await client.getPlaceDetail(placeId);
      if (detail) return detail;
    } catch (error) {
      if (error?.status !== 404) throw error;
    }
  }
  if (!name) return null;
  const res = await client.searchPlaces({ q: name, limit: 5 });
  return (
    (res?.results || []).find(
      (row) => namesMatch(name, row?.name_vi) || namesMatch(name, row?.name) || namesMatch(name, row?.place_name)
    ) || null
  );
}

export function loadCatalogPlace(item, client = api) {
  const placeId = cleanUrl(item?.place_id != null ? String(item.place_id) : '');
  const name = cleanUrl(item?.place_name);
  const key = placeId ? `id:${placeId}` : name ? `name:${name}` : '';
  if (!key) return Promise.resolve(null);
  if (!catalogCache.has(key)) {
    const request = fetchCatalogPlace(placeId, name, client).catch(() => {
      catalogCache.delete(key);
      return null;
    });
    catalogCache.set(key, request);
  }
  return catalogCache.get(key);
}

export function displayPhotoSrc(url) {
  return assetUrl(url) || url;
}
