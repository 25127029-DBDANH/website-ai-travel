import { API_BASE, isBackendEnabled, PLACES } from './api.js';
import { CURATED_TRIPS } from './curatedTrips.js';
import { CATALOG_DISTRICTS } from './tripOptions.js';

const EARTH_RADIUS_KM = 6371.0;

// Đồng bộ với server/app/utils/transit_calculator.py (FARE_RULES cho xe 2 bánh).
export const BIKE_FARE_RULES = Object.freeze([
  { key: 'GrabBike', label: 'GrabBike', baseFareVnd: 13800, baseKm: 2.0, perKmVnd: 4800, minFareVnd: 13800 },
  { key: 'XanhSM', label: 'Xanh SM', baseFareVnd: 14000, baseKm: 2.0, perKmVnd: 4800, minFareVnd: 14000 },
  { key: 'BeBike', label: 'BeBike', baseFareVnd: 13000, baseKm: 2.0, perKmVnd: 4500, minFareVnd: 13000 }
]);

// Tọa độ + giờ mở cửa đối chiếu từ server/app/db/hcmc_data.py cho 5 điểm của curated-street-food.
const STREET_FOOD_STOP_SEED = Object.freeze([
  {
    match: 'phan đình phùng',
    shortVi: 'Cà phê vợt Phan Đình Phùng',
    shortEn: 'Phan Dinh Phung sock-filter coffee',
    districtVi: 'Phú Nhuận',
    districtEn: 'Phu Nhuan',
    hoursVi: 'mở 24/24',
    hoursEn: 'open 24/7',
    dayPart: 'morning',
    latitude: 10.796,
    longitude: 106.685
  },
  {
    match: 'phở hòa',
    shortVi: 'Phở Hòa Pasteur',
    shortEn: 'Pho Hoa Pasteur',
    districtVi: 'Quận 3',
    districtEn: 'District 3',
    hoursVi: '06:00–23:00',
    hoursEn: '06:00–23:00',
    dayPart: 'morning',
    photoUrl: '/images/form/interest-street_food.webp',
    photoWidth: 600,
    photoHeight: 800,
    latitude: 10.7871,
    longitude: 106.6892
  },
  {
    match: 'ba ghiền',
    shortVi: 'Cơm tấm Ba Ghiền',
    shortEn: 'Com Tam Ba Ghien',
    districtVi: 'Phú Nhuận',
    districtEn: 'Phu Nhuan',
    hoursVi: '06:30–21:30',
    hoursEn: '06:30–21:30',
    dayPart: 'noon',
    latitude: 10.7925,
    longitude: 106.6738
  },
  {
    match: 'huỳnh hoa',
    shortVi: 'Bánh mì Huỳnh Hoa',
    shortEn: 'Banh Mi Huynh Hoa',
    districtVi: 'Quận 1',
    districtEn: 'District 1',
    hoursVi: '06:00–22:00',
    hoursEn: '06:00–22:00',
    dayPart: 'afternoon',
    latitude: 10.768,
    longitude: 106.6919
  },
  {
    match: 'vĩnh khánh',
    shortVi: 'Phố ốc Vĩnh Khánh',
    shortEn: 'Vinh Khanh snail street',
    districtVi: 'Quận 4',
    districtEn: 'District 4',
    hoursVi: '16:00–01:00',
    hoursEn: '16:00–01:00',
    dayPart: 'evening',
    latitude: 10.7571,
    longitude: 106.701
  }
]);

const FALLBACK_CATALOG_TOTAL = CATALOG_DISTRICTS.reduce((sum, item) => sum + item.count, 0);

export function haversineKm(lat1, lon1, lat2, lon2) {
  if (lat1 === lat2 && lon1 === lon2) return 0;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const p1 = toRad(lat1);
  const p2 = toRad(lat2);
  const dp = toRad(lat2 - lat1);
  const dl = toRad(lon2 - lon1);
  const rawA = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  const a = Math.min(1, Math.max(0, rawA));
  return EARTH_RADIUS_KM * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function calculateSingleBikeFare(rule, distanceKm) {
  const safeKm = Math.max(0, Math.round(Number(distanceKm || 0) * 1000) / 1000);
  const raw =
    safeKm <= rule.baseKm
      ? rule.baseFareVnd
      : rule.baseFareVnd + (safeKm - rule.baseKm) * rule.perKmVnd;
  return Math.max(rule.minFareVnd, Math.round(raw));
}

export function estimateBikeFares(distanceKm) {
  return BIKE_FARE_RULES.map((rule) => ({
    key: rule.key,
    label: rule.label,
    fareVnd: calculateSingleBikeFare(rule, distanceKm)
  }));
}

export function roundHundredVnd(amount) {
  return Math.round(Number(amount || 0) / 100) * 100;
}

export function roundThousandVnd(amount) {
  return Math.round(Number(amount || 0) / 1000) * 1000;
}

export function formatLandingVnd(amount, lang = 'vi', { approx = false, roundTo = 100 } = {}) {
  const numeric = Number(amount || 0);
  if (!Number.isFinite(numeric) || numeric <= 0) return '0đ';
  const rounded = roundTo > 1 ? Math.round(numeric / roundTo) * roundTo : Math.round(numeric);
  const formatted = new Intl.NumberFormat(lang === 'vi' ? 'vi-VN' : 'en-US').format(rounded);
  return `${approx ? '~' : ''}${formatted}đ`;
}

export function formatLandingKm(km, lang = 'vi') {
  return new Intl.NumberFormat(lang === 'vi' ? 'vi-VN' : 'en-US', {
    maximumFractionDigits: 1,
    minimumFractionDigits: km > 0 && km < 10 ? 1 : 0
  }).format(km);
}

function findMatchingCatalogCoords(catalogPlaces, keyword) {
  if (!Array.isArray(catalogPlaces) || !keyword) return null;
  const needle = keyword.toLocaleLowerCase('vi-VN');
  const match = catalogPlaces.find((p) => {
    if (p?.id == null) return false;
    const label = `${p?.name_vi || ''} ${p?.place_name || ''} ${p?.name || ''}`.toLocaleLowerCase('vi-VN');
    return label.includes(needle) && Number.isFinite(Number(p?.latitude)) && Number.isFinite(Number(p?.longitude));
  });
  if (!match) return null;
  return { latitude: Number(match.latitude), longitude: Number(match.longitude) };
}

export function buildSampleDayRoute(catalogPlaces = []) {
  const curated = CURATED_TRIPS.find((trip) => trip.id === 'curated-street-food') || CURATED_TRIPS[0];
  const rawItems = curated?.items || [];

  let cumFood = 0;
  let cumBike = 0;
  let cumKm = 0;

  const stops = STREET_FOOD_STOP_SEED.map((seed, index) => {
    const curatedItem = rawItems[index] || {};
    const liveCoords = findMatchingCatalogCoords(catalogPlaces, seed.match);
    const latitude = liveCoords?.latitude ?? seed.latitude;
    const longitude = liveCoords?.longitude ?? seed.longitude;
    const foodCost = Number(curatedItem.estimated_cost ?? 0);
    const time = curatedItem.time_slot || '08:00';

    return {
      index,
      time,
      nameVi: seed.shortVi,
      nameEn: seed.shortEn,
      districtVi: seed.districtVi,
      districtEn: seed.districtEn,
      hoursVi: seed.hoursVi,
      hoursEn: seed.hoursEn,
      dayPart: seed.dayPart,
      photoUrl: seed.photoUrl || null,
      photoWidth: seed.photoWidth || null,
      photoHeight: seed.photoHeight || null,
      foodCost,
      latitude,
      longitude
    };
  }).map((stop, index, arr) => {
    let legKm = 0;
    let fares = [];
    let grabBikeFare = 0;
    if (index > 0) {
      const prev = arr[index - 1];
      legKm = Math.round(haversineKm(prev.latitude, prev.longitude, stop.latitude, stop.longitude) * 100) / 100;
      fares = estimateBikeFares(legKm);
      grabBikeFare = fares[0]?.fareVnd || 0;
    }
    cumFood += stop.foodCost;
    cumBike += grabBikeFare;
    cumKm += legKm;

    return {
      ...stop,
      legKm,
      fares,
      grabBikeFare,
      cumFood,
      cumBike,
      cumKm: Math.round(cumKm * 10) / 10,
      cumTotal: cumFood + cumBike
    };
  });

  return {
    stops,
    foodTotal: cumFood,
    bikeTotal: cumBike,
    dayTotal: cumFood + cumBike,
    totalKm: Math.round(cumKm * 10) / 10
  };
}

function normalizeDistrictName(raw) {
  const clean = String(raw || '').trim();
  if (!clean) return '';
  if (/thủ\s*đức/i.test(clean)) return 'Thủ Đức';
  return clean;
}

export function projectCatalogMap(catalogPlaces = [], stops = []) {
  const sourcePlaces = Array.isArray(catalogPlaces) && catalogPlaces.length > 0 ? catalogPlaces : PLACES;
  const routeCoords = stops.length > 0 ? stops : STREET_FOOD_STOP_SEED;

  const minStopLat = Math.min(...routeCoords.map((s) => s.latitude));
  const maxStopLat = Math.max(...routeCoords.map((s) => s.latitude));
  const minStopLng = Math.min(...routeCoords.map((s) => s.longitude));
  const maxStopLng = Math.max(...routeCoords.map((s) => s.longitude));

  const latMin = minStopLat - 0.009;
  const latMax = maxStopLat + 0.008;
  let lngMin = minStopLng - 0.014;
  let lngMax = maxStopLng + 0.012;

  const lat0 = (((latMin + latMax) / 2) * Math.PI) / 180;
  const cosLat = Math.cos(lat0);
  const targetRatio = 4 / 3;
  const neededLngSpan = ((latMax - latMin) * targetRatio) / cosLat;
  if (lngMax - lngMin < neededLngSpan) {
    const pad = (neededLngSpan - (lngMax - lngMin)) / 2;
    lngMin -= pad * 1.2;
    lngMax += pad * 0.8;
  }

  const width = 1000;
  const scale = width / ((lngMax - lngMin) * cosLat);
  const height = Math.round((latMax - latMin) * scale);

  const project = (lat, lng) => ({
    x: Math.round((lng - lngMin) * cosLat * scale * 10) / 10,
    y: Math.round((latMax - lat) * scale * 10) / 10
  });

  const dots = [];
  const byDistrict = new Map();

  for (const item of sourcePlaces) {
    const lat = Number(item?.latitude);
    const lng = Number(item?.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    if (lat < latMin || lat > latMax || lng < lngMin || lng > lngMax) continue;
    const { x, y } = project(lat, lng);
    const cat = String(item?.category || '').toLowerCase();
    const isFood = cat === 'food' || cat === 'cafe';
    const district = normalizeDistrictName(item?.district);
    dots.push({ x, y, isFood });
    if (district) {
      if (!byDistrict.has(district)) byDistrict.set(district, []);
      byDistrict.get(district).push({ x, y });
    }
  }

  const pins = routeCoords.map((stop, idx) => {
    const { x, y } = project(stop.latitude, stop.longitude);
    return { index: idx, x, y };
  });

  const pathD = pins
    .map((pin, idx) => `${idx === 0 ? 'M' : 'L'}${pin.x},${pin.y}`)
    .join(' ');

  const minDotsForLabel = sourcePlaces.length >= 200 ? 10 : 4;
  const districtLabels = [];
  for (const [district, coords] of byDistrict.entries()) {
    if (coords.length < minDotsForLabel) continue;
    const rawX = coords.reduce((sum, p) => sum + p.x, 0) / coords.length;
    const rawY = coords.reduce((sum, p) => sum + p.y, 0) / coords.length;
    const x = Math.round(Math.min(width - 90, Math.max(90, rawX)));
    const y = Math.round(Math.min(height - 28, Math.max(32, rawY)));
    const nearPin = pins.some((pin) => Math.hypot(pin.x - x, pin.y - y) < 38);
    const nearOther = districtLabels.some((lbl) => Math.hypot(lbl.x - x, lbl.y - y) < 88);
    if (!nearPin && !nearOther) {
      districtLabels.push({ district, labelVi: district.toUpperCase(), labelEn: districtEnLabel(district), x, y });
    }
  }

  // Mobile viewBox (5:4) ôm sát 5 ghim để bản đồ dính rõ tuyến trên màn hình 360–390px.
  const xs = pins.map((p) => p.x);
  const ys = pins.map((p) => p.y);
  let mx0 = Math.min(...xs) - 64;
  let mx1 = Math.max(...xs) + 64;
  let my0 = Math.min(...ys) - 54;
  let my1 = Math.max(...ys) + 54;
  const mw = mx1 - mx0;
  const mh = my1 - my0;
  const mobileRatio = 5 / 4;
  if (mw / mh < mobileRatio) {
    const extra = (mh * mobileRatio - mw) / 2;
    mx0 -= extra;
    mx1 += extra;
  } else {
    const extra = (mw / mobileRatio - mh) / 2;
    my0 -= extra;
    my1 += extra;
  }

  return {
    viewBox: `0 0 ${width} ${height}`,
    mobileViewBox: `${Math.round(mx0)} ${Math.round(my0)} ${Math.round(mx1 - mx0)} ${Math.round(my1 - my0)}`,
    mobileBounds: { x0: mx0, x1: mx1, y0: my0, y1: my1 },
    dots,
    districtLabels,
    pins,
    pathD,
    insideCount: dots.length
  };
}

function districtEnLabel(district) {
  const m = district.match(/^Quận\s*(\d+)$/i);
  if (m) return `DISTRICT ${m[1]}`;
  return district
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toUpperCase();
}

const DISTRICT_ORDER = [
  'Quận 1',
  'Quận 3',
  'Quận 4',
  'Quận 5',
  'Quận 7',
  'Quận 10',
  'Quận 11',
  'Bình Thạnh',
  'Phú Nhuận',
  'Thủ Đức'
];

export function summarizeCatalogStats(catalogPlaces = [], reportedTotal = null) {
  const list = Array.isArray(catalogPlaces) && catalogPlaces.length > 0 ? catalogPlaces : PLACES;
  const totalPlaces =
    Number.isFinite(Number(reportedTotal)) && Number(reportedTotal) > 0
      ? Number(reportedTotal)
      : list.length || FALLBACK_CATALOG_TOTAL;

  const districtSet = new Set();
  let foodCafeCount = 0;
  let cheapFoodCount = 0;

  for (const p of list) {
    const d = normalizeDistrictName(p?.district);
    if (d) districtSet.add(d);
    const cat = String(p?.category || '').toLowerCase();
    if (cat === 'food' || cat === 'cafe') {
      foodCafeCount += 1;
      const cost = Number(p?.entry_fee_vnd ?? p?.estimated_cost ?? 0);
      if (Number.isFinite(cost) && cost <= 100_000) cheapFoodCount += 1;
    }
  }

  const districts = [...districtSet].sort((a, b) => {
    const ia = DISTRICT_ORDER.indexOf(a);
    const ib = DISTRICT_ORDER.indexOf(b);
    if (ia === -1 && ib === -1) return a.localeCompare(b, 'vi');
    if (ia === -1) return 1;
    if (ib === -1) return -1;
    return ia - ib;
  });

  const hasQ10 = districts.includes('Quận 10');

  const signDistrictsVi = hasQ10
    ? districts
        .slice(0, 5)
        .map((d) => d.replace(/^Quận\s*/i, 'Q.'))
        .join(' · ')
    : `Q.1 · Q.3 · Q.4 · Q.5 · ${districts.length || 8} quận`;

  const signDistrictsEn = hasQ10
    ? districts
        .slice(0, 5)
        .map((d) => d.replace(/^Quận\s*/i, 'D.'))
        .join(' · ')
    : `D.1 · D.3 · D.4 · D.5 · ${districts.length || 8} areas`;

  const footerDistrictsVi = districts.length
    ? districts.map((d, idx) => (idx > 0 && /^Quận\s*\d+$/i.test(d) ? d.replace(/^Quận\s*/i, '') : d)).join(', ')
    : 'Quận 1, 3, 4, 5, 7, Bình Thạnh, Phú Nhuận, Thủ Đức';

  const footerDistrictsEn = districts.length
    ? districts
        .map((d) => {
          const m = d.match(/^Quận\s*(\d+)$/i);
          if (m) return `District ${m[1]}`;
          return d
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/đ/g, 'd')
            .replace(/Đ/g, 'D');
        })
        .join(', ')
    : 'Districts 1, 3, 4, 5, 7, Binh Thanh, Phu Nhuan and Thu Duc';

  const safeFoodTotal = foodCafeCount > 0 ? foodCafeCount : 35;
  const safeCheap = foodCafeCount > 0 ? cheapFoodCount : 33;

  return {
    totalPlaces,
    districts,
    hasQ10,
    signDistrictsVi,
    signDistrictsEn,
    footerDistrictsVi,
    footerDistrictsEn,
    cheapFoodCount: safeCheap,
    foodCafeCount: safeFoodTotal
  };
}

export async function fetchLandingCatalog() {
  if (!isBackendEnabled()) {
    return { total: PLACES.length, places: PLACES, source: 'local' };
  }

  try {
    const firstRes = await fetch(`${API_BASE}/api/v1/places/search?limit=100&offset=0`);
    if (!firstRes.ok) throw new Error(`HTTP ${firstRes.status}`);
    const firstData = await firstRes.json();
    const total = Number(firstData?.total) || 0;
    const firstRows = Array.isArray(firstData?.results) ? firstData.results : [];
    if (total <= 0 && firstRows.length === 0) {
      return { total: PLACES.length || FALLBACK_CATALOG_TOTAL, places: PLACES, source: 'local-fallback' };
    }

    const maxFetch = Math.min(total, 500);
    const extraOffsets = [];
    for (let offset = 100; offset < maxFetch; offset += 100) {
      extraOffsets.push(offset);
    }

    const extraSettled = await Promise.allSettled(
      extraOffsets.map(async (offset) => {
        const r = await fetch(`${API_BASE}/api/v1/places/search?limit=100&offset=${offset}`);
        if (!r.ok) return [];
        const d = await r.json();
        return Array.isArray(d?.results) ? d.results : [];
      })
    );

    const seen = new Set();
    const combined = [];
    for (const row of [
      ...firstRows,
      ...extraSettled.flatMap((s) => (s.status === 'fulfilled' ? s.value : []))
    ]) {
      if (!row || typeof row !== 'object') continue;
      const key = row.id ?? row.place_id ?? `${row.name_vi || row.name}-${row.latitude}-${row.longitude}`;
      if (seen.has(key)) continue;
      seen.add(key);
      combined.push(row);
    }

    return {
      total: total || combined.length,
      places: combined.length > 0 ? combined : PLACES,
      source: 'api'
    };
  } catch {
    return {
      total: PLACES.length || FALLBACK_CATALOG_TOTAL,
      places: PLACES,
      source: 'local-fallback'
    };
  }
}
