export const GOOGLE_MAPS_LOGO = '/images/brands/google-maps.svg';

export const RIDE_APPS = [
  {
    id: 'grab',
    name: 'Grab',
    logo: '/images/brands/grab.svg',
    iosAppStoreId: '647268330',
    androidPackage: 'com.grabtaxi.passenger'
  },
  {
    id: 'xanhsm',
    name: 'Xanh SM',
    logo: '/images/brands/xanh-sm.svg',
    iosAppStoreId: '6446425595',
    androidPackage: 'com.gsm.customer'
  },
  {
    id: 'be',
    name: 'Be',
    logo: '/images/brands/be.png',
    iosAppStoreId: '1440565902',
    androidPackage: 'xyz.be.customer'
  }
];

const TRANSPORT_MODE_MAP = {
  walk: 'walking',
  public: 'transit',
  self_drive: 'driving',
  grab_car: 'driving',
  grab_bike: 'two-wheeler',
  walking: 'walking',
  transit: 'transit',
  driving: 'driving',
  'two-wheeler': 'two-wheeler',
  bicycling: 'bicycling'
};

function cleanText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function parseCoord(value, min, max) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') {
    return null;
  }
  const num = Number(value);
  return Number.isFinite(num) && num >= min && num <= max ? num : null;
}

export function resolveCoords(lat, lng) {
  const validLat = parseCoord(lat, -90, 90);
  const validLng = parseCoord(lng, -180, 180);
  if (validLat === null || validLng === null) return null;
  return { lat: validLat, lng: validLng };
}

const COORD_LABEL_RE = /^\s*\(?\s*([+-]?\d{1,2}(?:\.\d+)?)\s*(?:[,;]\s*|\s+)([+-]?\d{1,3}(?:\.\d+)?)\s*\)?\s*$/;

export function isCoordinateLabel(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || (!trimmed.includes(',') && !trimmed.includes('.') && !trimmed.includes(';'))) {
    return false;
  }
  const match = COORD_LABEL_RE.exec(trimmed);
  if (!match) return false;
  return resolveCoords(match[1], match[2]) !== null;
}

// Labels this app writes for a point without an address (trip.anchor.pinnedOnMap and
// trip.anchor.currentLocationFallback, 5 languages). A test keeps them in sync with i18n.
const UNNAMED_PIN_LABELS = new Set([
  'điểm đã ghim trên bản đồ',
  'pinned spot on the map',
  '地图上已标记的位置',
  '지도에 핀으로 지정한 위치',
  '地図上でピン留めした地点',
  'vị trí gps hiện tại',
  'current gps location',
  '当前 gps 位置',
  '현재 gps 위치',
  '現在のgps位置'
]);

const NON_GEOCODABLE_LABELS = new Set([
  ...UNNAMED_PIN_LABELS,
  'trung tâm tp. hồ chí minh',
  'ho chi minh city center',
  '胡志明市中心',
  '호찌민 중심가',
  'ホーチミン市中心部',
  'điểm xuất phát',
  'starting point',
  '出发点',
  '출발 지점',
  '出発地点',
  'điểm kết thúc ngày',
  'end destination',
  '当天终点',
  '종료 지점',
  '最終目的地',
  'điểm xuất phát & quay về',
  'start & return point',
  '起点与返程终点',
  '출발 및 복귀 지점',
  '出発・帰着地点',
  'tp. hồ chí minh',
  'tp.hcm',
  'ho chi minh city',
  'hồ chí minh'
]);

// The saved name of a start/end point, or '' when it is not a name: a coordinate pair
// (older trips) or our own "pinned spot" text, which may be in another language.
export function cleanAnchorLabel(value) {
  const trimmed = cleanText(value);
  if (!trimmed || isCoordinateLabel(trimmed)) return '';
  return UNNAMED_PIN_LABELS.has(trimmed.toLowerCase()) ? '' : trimmed;
}

export function isUsableMapsText(value) {
  const trimmed = cleanText(value);
  if (!trimmed || isCoordinateLabel(trimmed)) return false;
  return !NON_GEOCODABLE_LABELS.has(trimmed.toLowerCase());
}

function buildTextQuery(name, address) {
  const cleanName = isUsableMapsText(name) ? cleanText(name) : '';
  const cleanAddr = isUsableMapsText(address) ? cleanText(address) : '';
  if (cleanName && cleanAddr) {
    const lowerName = cleanName.toLowerCase();
    const lowerAddr = cleanAddr.toLowerCase();
    if (lowerAddr === lowerName || lowerAddr.startsWith(lowerName)) {
      return cleanAddr;
    }
    return `${cleanName}, ${cleanAddr}`;
  }
  return cleanAddr || cleanName;
}

export function detectPlatform(userAgent = '', maxTouchPoints = 0) {
  const ua = typeof userAgent === 'string' ? userAgent.trim() : '';
  if (!ua) return 'other';

  const touchPoints = Number(maxTouchPoints) || 0;

  if (/android/i.test(ua)) {
    return 'android';
  }
  if (/iphone|ipad|ipod/i.test(ua)) {
    return 'ios';
  }
  if (/macintosh|mac os x/i.test(ua)) {
    return touchPoints > 1 ? 'ios' : 'mac';
  }
  if (/windows|win32|win64/i.test(ua)) {
    return 'windows';
  }
  return 'other';
}

export function resolveTravelMode(transportMode) {
  const key = cleanText(transportMode).toLowerCase();
  return TRANSPORT_MODE_MAP[key] || 'driving';
}

export const MAX_MAPS_WAYPOINTS = 3; // Mobile browsers support three intermediate stops.
export const MAX_GOOGLE_MAPS_URL_LENGTH = 2048; // Official Google Maps URLs length limit.

const RAW_COORD_PARAM_RE = /^[+-]?\d+(?:\.\d+)?,[+-]?\d+(?:\.\d+)?$/;

// "12 Lê Lợi" exists in many cities. Coordinates used to settle that; text needs the city.
// The box is the urban core only, so a pin in Biên Hoà or Vũng Tàu is never relabelled.
const CITY_MENTION_RE = /hồ chí minh|ho chi minh|hcm|sài gòn|saigon|việt nam|vietnam/i;

function withCity(text, address, coords) {
  if (!coords || CITY_MENTION_RE.test(address)) return text;
  const inCore = coords.lat >= 10.6 && coords.lat <= 10.9 && coords.lng >= 106.55 && coords.lng <= 106.88;
  return inCore ? `${text}, TP. Hồ Chí Minh` : text;
}

function encodeMapsParam(value) {
  return RAW_COORD_PARAM_RE.test(value) ? value : encodeURIComponent(value);
}

function resolveDirectionsPoint(point, { forWaypoint = false, preferCoords = false } = {}) {
  if (!point || typeof point !== 'object') return '';
  const coords = resolveCoords(point.lat ?? point.latitude, point.lng ?? point.longitude);
  const rawName = point.name ?? point.place_name ?? '';
  const rawAddr = point.address || point.label || '';
  const hasUsableAddr = isUsableMapsText(rawAddr);
  const textQuery = buildTextQuery(rawName, rawAddr);

  if (!preferCoords && (hasUsableAddr || (!coords && textQuery))) {
    const fullText = withCity(textQuery, rawAddr, coords);
    return forWaypoint ? fullText.replace(/\s*\|\s*/g, ', ') : fullText;
  }
  if (coords) {
    return `${coords.lat},${coords.lng}`;
  }
  return '';
}

function assembleDirectionsUrl(destValue, travelMode, originValue, viaValues) {
  const extra =
    (originValue ? `&origin=${encodeMapsParam(originValue)}` : '') +
    (viaValues.length ? `&waypoints=${encodeURIComponent(viaValues.join('|'))}` : '');
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeMapsParam(destValue)}&travelmode=${travelMode}${extra}`;
}

function trimToMaxUrlLength(destValue, travelMode, originValue) {
  let destChars = Array.from(destValue);
  let originChars = originValue ? Array.from(originValue) : [];
  let url = assembleDirectionsUrl(destChars.join(''), travelMode, originChars.join(''), []);
  while (url.length > MAX_GOOGLE_MAPS_URL_LENGTH && originChars.length > 0) {
    originChars = originChars.slice(0, Math.max(0, Math.floor(originChars.length * 0.75)));
    url = assembleDirectionsUrl(destChars.join(''), travelMode, originChars.join(''), []);
  }
  while (url.length > MAX_GOOGLE_MAPS_URL_LENGTH && destChars.length > 1) {
    destChars = destChars.slice(0, Math.max(1, Math.floor(destChars.length * 0.8)));
    url = assembleDirectionsUrl(destChars.join(''), travelMode, originChars.join(''), []);
  }
  return url;
}

export function googleMapsDirectionsUrl({
  lat,
  lng,
  latitude,
  longitude,
  name,
  place_name,
  address,
  label,
  transportMode,
  origin,
  waypoints = []
} = {}) {
  const destPoint = { lat: lat ?? latitude, lng: lng ?? longitude, name: name ?? place_name, address, label };
  let destValue = resolveDirectionsPoint(destPoint);
  if (!destValue) return null;

  const travelMode = resolveTravelMode(transportMode);
  let originValue = resolveDirectionsPoint(origin);
  const cappedWaypoints = Array.isArray(waypoints)
    ? waypoints
        .filter((pt) => Boolean(resolveDirectionsPoint(pt, { forWaypoint: true })))
        .slice(0, MAX_MAPS_WAYPOINTS)
    : [];
  let viaValues = cappedWaypoints.map((pt) => resolveDirectionsPoint(pt, { forWaypoint: true }));

  let url = assembleDirectionsUrl(destValue, travelMode, originValue, viaValues);
  if (url.length <= MAX_GOOGLE_MAPS_URL_LENGTH) return url;

  // Step 1: compress waypoints that have coordinates before dropping any intermediate stop.
  viaValues = cappedWaypoints.map((pt) =>
    resolveDirectionsPoint(pt, { forWaypoint: true, preferCoords: true })
  );
  url = assembleDirectionsUrl(destValue, travelMode, originValue, viaValues);
  if (url.length <= MAX_GOOGLE_MAPS_URL_LENGTH) return url;

  // Step 2: drop trailing waypoints until within Google Maps' 2,048-char limit.
  const trimmedVia = [...viaValues];
  while (url.length > MAX_GOOGLE_MAPS_URL_LENGTH && trimmedVia.length > 0) {
    trimmedVia.pop();
    url = assembleDirectionsUrl(destValue, travelMode, originValue, trimmedVia);
  }
  if (url.length <= MAX_GOOGLE_MAPS_URL_LENGTH) return url;

  // Step 3: fall back origin, then destination to coordinates when available.
  const originCoord = resolveDirectionsPoint(origin, { preferCoords: true });
  if (originCoord) originValue = originCoord;
  url = assembleDirectionsUrl(destValue, travelMode, originValue, []);
  if (url.length <= MAX_GOOGLE_MAPS_URL_LENGTH) return url;

  const destCoord = resolveDirectionsPoint(destPoint, { preferCoords: true });
  if (destCoord) destValue = destCoord;
  url = assembleDirectionsUrl(destValue, travelMode, originValue, []);
  if (url.length <= MAX_GOOGLE_MAPS_URL_LENGTH) return url;

  return trimToMaxUrlLength(destValue, travelMode, originValue);
}

export function resolveGoogleMapsSourceUrl(url) {
  const trimmed = cleanText(url);
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    const host = parsed.hostname.toLowerCase();
    const pathname = parsed.pathname.toLowerCase();
    const isGoogleMapsHost =
      host === 'maps.google.com' ||
      host === 'maps.app.goo.gl' ||
      ((host === 'google.com' || host.endsWith('.google.com')) &&
        (pathname === '/maps' || pathname.startsWith('/maps/'))) ||
      (host === 'goo.gl' && (pathname === '/maps' || pathname.startsWith('/maps/')));
    return isGoogleMapsHost ? parsed.toString() : null;
  } catch {
    return null;
  }
}

export function googleMapsSearchUrl({
  lat,
  lng,
  name,
  address,
  sourceUrl,
  source_url,
  queryPlaceId
} = {}) {
  const verifiedMapsUrl = resolveGoogleMapsSourceUrl(sourceUrl || source_url);
  if (verifiedMapsUrl) {
    return verifiedMapsUrl;
  }

  const cleanName = cleanText(name);
  const placeId = cleanText(queryPlaceId);
  if (cleanName) {
    const textQuery = buildTextQuery(cleanName, address);
    const placeIdParam = placeId ? `&query_place_id=${encodeURIComponent(placeId)}` : '';
    return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(textQuery)}${placeIdParam}`;
  }

  const coords = resolveCoords(lat, lng);
  if (coords) {
    return `https://www.google.com/maps/search/?api=1&query=${coords.lat},${coords.lng}`;
  }

  const cleanAddress = cleanText(address);
  if (cleanAddress) {
    return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(cleanAddress)}`;
  }

  return null;
}

export function findRideApp(appId) {
  const normalized = cleanText(appId).toLowerCase().replace(/[-_]/g, '');
  return RIDE_APPS.find((app) => app.id === normalized) || null;
}

export function iosAppStoreUrl(appOrId) {
  const app = typeof appOrId === 'string' ? findRideApp(appOrId) : appOrId;
  if (!app?.iosAppStoreId) return null;
  const numericId = String(app.iosAppStoreId).replace(/^id/i, '');
  return `https://apps.apple.com/app/id${numericId}`;
}

export function googlePlayStoreUrl(appOrId) {
  const app = typeof appOrId === 'string' ? findRideApp(appOrId) : appOrId;
  if (!app?.androidPackage) return null;
  return `https://play.google.com/store/apps/details?id=${app.androidPackage}`;
}

export function rideAppLaunchPlan(appId, platform) {
  const app = findRideApp(appId);
  if (!app) {
    return { kind: 'desktop', href: null };
  }

  if (platform === 'android') {
    const playUrl = googlePlayStoreUrl(app);
    return {
      kind: 'intent',
      href: `intent://#Intent;package=${app.androidPackage};S.browser_fallback_url=${encodeURIComponent(playUrl)};end`
    };
  }

  if (platform === 'ios') {
    return {
      kind: 'app-store',
      href: iosAppStoreUrl(app)
    };
  }

  return {
    kind: 'desktop',
    href: null
  };
}

export function rideDestinationText(stop) {
  if (!stop || typeof stop !== 'object') return '';
  const name = stop.place_name || stop.nameVi || stop.name_vi || stop.name;
  const address = stop.address ?? stop.label;
  return buildTextQuery(name, address);
}
