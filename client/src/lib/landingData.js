import { localeTag, translateKey } from '../i18n/localeTag.js';
import { API_BASE, isBackendEnabled, PLACES } from './api.js';
import snapshot from './catalogSnapshot.json' with { type: 'json' };
import routeGeometry from '../data/landingRouteGeometry.json' with { type: 'json' };
import { geographicRoute } from '../components/landing/dayRouteMapLogic.js';
import { ROAD_DISTANCE_FACTOR } from './transitPricing.js';

const EARTH_RADIUS_KM = 6371.0;

// Đồng bộ với server/app/utils/transit_calculator.py (FARE_RULES cho xe 2 bánh).
export const BIKE_FARE_RULES = Object.freeze([
  { key: 'GrabBike', label: 'GrabBike', baseFareVnd: 13800, baseKm: 2.0, perKmVnd: 4800, minFareVnd: 13800 },
  { key: 'XanhSM', label: 'Xanh SM', baseFareVnd: 14000, baseKm: 2.0, perKmVnd: 4800, minFareVnd: 14000 },
  { key: 'BeBike', label: 'BeBike', baseFareVnd: 13000, baseKm: 2.0, perKmVnd: 4500, minFareVnd: 13000 }
]);

export const CAR_FARE_RULES = Object.freeze([
  { key: 'GrabCar', label: 'GrabCar', baseFareVnd: 29000, baseKm: 2, perKmVnd: 11000, minFareVnd: 29000 },
  { key: 'XanhSMTaxi', label: 'Xanh SM Taxi điện', baseFareVnd: 25000, baseKm: 2, perKmVnd: 12500, minFareVnd: 25000 },
  { key: 'BeCar', label: 'BeCar', baseFareVnd: 27000, baseKm: 2, perKmVnd: 10500, minFareVnd: 27000 }
]);

// Lịch mẫu 7 điểm thật từ server/app/db/places_catalog.json (C1: Q3 sáng -> Q3 cà phê -> Q5 món Hoa -> Q1 Dinh Độc Lập -> Q10 tối -> Q11 Karaoke Rome -> Q10 hủ tiếu khuya gần karaoke nhất).
const SAMPLE_DAY_SCHEDULE = Object.freeze([
  {
    time: '07:30',
    dayPart: 'morning',
    nameVi: 'Bánh Mì Hòa Mã',
    address: "53 Cao Thắng, Bàn Cờ, Hồ Chí Minh, Vietnam",
    description: "Tiệm bánh mì chảo lâu đời nhất Sài Gòn từ 1958 — ốp la, pate, chả lụa nóng hổi.",
    photoUrl: "https://lh3.googleusercontent.com/grass-cs/AABkmLf50XV6YTSwpFbKAoZIO2ASKwB9zpUVscRmHpGQvh9qNVv-CNYPFbaAgGBIkZntwbHCoVJTksHYgM-YEDDg3tCLnO7KhFgh-wAJgxH1jJJOZ1eEQwLbcGUcJA7TZsaxDGBl6EPR7EVVGbo=w800-h600-k-no",
    nameEn: 'Banh Mi Hoa Ma',
    districtVi: 'Quận 3',
    districtEn: 'District 3'
  },
  {
    time: '09:00',
    dayPart: 'morning',
    nameVi: 'Là Việt Coffee Saigon',
    address: "57A Tú Xương, Xuân Hòa, Hồ Chí Minh, Vietnam",
    description: "Cafe",
    photoUrl: "https://lh3.googleusercontent.com/grass-cs/AABkmLfLAp8N0Ck0ahu46CSadSHjGR1RlvhXoKUtwGTA2Fg2XvZcoWacfu1-qCmrp-zZaJKwwPL8mSfbddNhIUoIPOXmu34Okjem9H7Wnu345pEGKTCqGzO5AdvFn8dipCSlLys2HVQQRxWNpgs=w800-h600-k-no",
    nameEn: 'La Viet Coffee Saigon',
    districtVi: 'Quận 3',
    districtEn: 'District 3'
  },
  {
    time: '11:30',
    dayPart: 'noon',
    nameVi: 'Tiến Phát - Điểm tâm Hồng Kông',
    address: "18 Đ. Ký Hoà, Chợ Lớn, Hồ Chí Minh, Vietnam",
    description: "Dim sum restaurant",
    photoUrl: "https://lh3.googleusercontent.com/grass-cs/AABkmLeNcFytFNgCErugL425HNO3aE0LJGSDHCf5N1RHJjuT-OVF5s6tUE2recmmU0z44-EdBsS8DhM10IQ7sY-SI_89oQRl-ZKh5F07-uTQ8zqm75xk8iUtu3kZCFEIdzGJb8Gu5LaD5YqfDgq_=w800-h600-k-no",
    nameEn: 'Tien Phat Hong Kong Dim Sum',
    districtVi: 'Quận 5',
    districtEn: 'District 5'
  },
  {
    time: '14:30',
    dayPart: 'afternoon',
    nameVi: 'Dinh Độc Lập',
    address: "135 Nam Kỳ Khởi Nghĩa, Bến Thành, Hồ Chí Minh, Vietnam",
    description: "Biểu tượng lịch sử thống nhất đất nước 30/4/1975, kiến trúc độc đáo thập niên 1960.",
    nameEn: 'Reunification Palace',
    districtVi: 'Quận 1',
    districtEn: 'District 1',
    photoUrl: '/images/landing/day-palace-mobile.webp',
    photoWidth: 840,
    photoHeight: 578
  },
  {
    time: '18:00',
    dayPart: 'evening',
    nameVi: 'Bánh canh cua Út Lệ',
    address: "210 Tô Hiến Thành, Cư xá Bắc Hải, Hòa Hưng, Hồ Chí Minh 70000, Vietnam",
    description: "Noodle shop",
    photoUrl: "https://lh3.googleusercontent.com/gps-cs-s/ANWiy9TjopOxZoyVBQPri2bjYrIwu1ESYRoOZsGV3ohiEc9eDWLvbpwaezWTmNLmrbamizQ3gWBcLELxynuYqTvy4ynYUt3s71FQ-iEIJi2lkNG_z2ND67weKob9qd_LJ0oCZq0llC97HVX1fDw=w800-h600-k-no",
    nameEn: 'Ut Le Crab Tapioca Noodle Soup',
    districtVi: 'Quận 10',
    districtEn: 'District 10'
  },
  {
    time: '20:00',
    dayPart: 'evening',
    nameVi: 'Karaoke Rome',
    address: "Chung cư Phú Thọ - Khu B, Lê Đại Hành, Phú Thọ, Hồ Chí Minh 70000, Vietnam",
    description: "Karaoke bar",
    photoUrl: "https://lh3.googleusercontent.com/gps-cs-s/ANWiy9TZ_P-hG7kop6Z9-yvgow9FZvRENnppMg62v5_FWEhi22a4D4UxDx8iWvCiGdNpSEMb6bNQ3AprO0h3noSMbDgTl1gpUh7-B15CgRLOieLYNDcwycFwz2yjmnpgi1GftcRzqk8=w800-h600-k-no",
    nameEn: 'Karaoke Rome',
    districtVi: 'Quận 11',
    districtEn: 'District 11'
  },
  {
    time: '22:00',
    dayPart: 'lateNight',
    nameVi: 'Hủ tiếu Sườn Sụn Liên',
    address: "103/13 Hồ Thị Kỷ, Quận 10, Hồ Chí Minh 700000, Vietnam",
    description: "Bistro",
    photoUrl: "https://lh3.googleusercontent.com/grass-cs/AABkmLdON1bnzaS4dRqV6B0oi9sZDB2sv-7cYSCauKUhj_fK46Nw1Peifl_z7dcBv2mQh4SAgh2biPfgnG8O51oWCx4sTDXoxgLio0EmzcgPg-XfMgqSkZdJ9yjzUCApMus6E9SOPH-5xg=w800-h600-k-no",
    nameEn: 'Lien Pork Rib Hu Tieu',
    districtVi: 'Quận 10',
    districtEn: 'District 10'
  }
]);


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

function calculateSingleFare(rule, distanceKm) {
  const safeKm = Math.max(0, Math.round(Number(distanceKm || 0) * 1000) / 1000);
  const raw =
    safeKm <= rule.baseKm
      ? rule.baseFareVnd
      : rule.baseFareVnd + (safeKm - rule.baseKm) * rule.perKmVnd;
  return Math.max(rule.minFareVnd, Math.round(raw));
}

export { calculateSingleFare as calculateSingleBikeFare };

function estimateFares(distanceKm, rules) {
  return rules.map((rule) => ({
    key: rule.key,
    label: rule.label,
    fareVnd: calculateSingleFare(rule, distanceKm)
  }));
}

export function estimateBikeFares(distanceKm) {
  return estimateFares(distanceKm, BIKE_FARE_RULES);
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
  const formatted = new Intl.NumberFormat(localeTag(lang)).format(rounded);
  return `${approx ? '~' : ''}${formatted}đ`;
}

export function formatLandingKm(km, lang = 'vi') {
  return new Intl.NumberFormat(localeTag(lang), {
    maximumFractionDigits: 1,
    minimumFractionDigits: km > 0 && km < 10 ? 1 : 0
  }).format(km);
}

function parseTimeMinutes(hhmm) {
  const match = /^(\d{2}):(\d{2})$/.exec(String(hhmm || '').trim());
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (h < 0 || h > 23 || m < 0 || m > 59) return null;
  return h * 60 + m;
}

export function isVisitWithinOpeningHours(visitTime, openTime, closeTime) {
  const visitMin = parseTimeMinutes(visitTime);
  const openMin = parseTimeMinutes(openTime);
  const closeMin = parseTimeMinutes(closeTime);
  if (visitMin === null || openMin === null || closeMin === null) return false;
  if (openTime === '00:00' && closeTime === '23:59') return true;
  if (closeMin > openMin) {
    return visitMin >= openMin && visitMin < closeMin;
  }
  if (closeMin < openMin) {
    return visitMin >= openMin || visitMin < closeMin;
  }
  return false;
}

function formatCatalogHours(openTime, closeTime, lang = 'vi') {
  if (!openTime || !closeTime) return '';
  if (openTime === '00:00' && closeTime === '23:59') {
    return translateKey(lang, 'landing.hours247');
  }
  return `${openTime}–${closeTime}`;
}

function findMatchingCatalogPlace(catalogPlaces, nameVi, districtVi) {
  if (!Array.isArray(catalogPlaces) || !nameVi) return null;
  const target = nameVi.toLocaleLowerCase('vi-VN');
  return (
    catalogPlaces.find((p) => {
      if (!p || typeof p !== 'object') return false;
      const candidateName = String(p.name_vi || p.place_name || p.name || '')
        .trim()
        .toLocaleLowerCase('vi-VN');
      const candidateDistrict = normalizeDistrictName(p.district);
      return (
        candidateName === target &&
        (!districtVi || candidateDistrict === districtVi) &&
        Boolean(p.open_time) &&
        Boolean(p.close_time) &&
        Number.isFinite(Number(p.latitude)) &&
        Number.isFinite(Number(p.longitude))
      );
    }) || null
  );
}

// Chiều dài polyline [lng, lat]. Chặng mất hình phố (catalog đổi toạ độ, chỉ còn 2 pin)
// thì ước tính như app: đường thẳng × hệ số đường phố.
export function routeLineKm(line = []) {
  let km = 0;
  for (let i = 1; i < line.length; i++) {
    km += haversineKm(line[i - 1][1], line[i - 1][0], line[i][1], line[i][0]);
  }
  return line.length > 2 ? km : km * ROAD_DISTANCE_FACTOR;
}

export function buildSampleDayRoute(catalogPlaces = []) {
  const snapshotPlaces = Array.isArray(snapshot.sampleDayPlaces) ? snapshot.sampleDayPlaces : [];


  const stops = SAMPLE_DAY_SCHEDULE.map((slot, index) => {
    const snapRow = snapshotPlaces[index] || {};
    const liveRow = findMatchingCatalogPlace(catalogPlaces, slot.nameVi, slot.districtVi);
    // Tuyến phố tính sẵn từ snapshot, nên chỉ lấy tọa độ live khi snapshot thiếu số hợp lệ.
    const source = {
      ...snapRow,
      ...liveRow,
      latitude: Number.isFinite(snapRow.latitude) ? snapRow.latitude : liveRow?.latitude,
      longitude: Number.isFinite(snapRow.longitude) ? snapRow.longitude : liveRow?.longitude
    };
    const seed = {
      ...source,
      name: slot.nameEn,
      name_vi: slot.nameVi,
      address: source.address || slot.address,
      description: source.description || slot.description,
      photoUrl: source.photo_url || source.photo_urls?.[0] || slot.photoUrl
    };

    const openTime = source.open_time || '';
    const closeTime = source.close_time || '';
    const latitude = Number(source.latitude);
    const longitude = Number(source.longitude);
    const foodCost = Number(source.entry_fee_vnd ?? source.estimated_cost ?? 0);
    const category = String(source.category || 'food').toLowerCase();

    return {
      detail: { id: liveRow?.id ?? liveRow?.place_id ?? snapRow.id, seed },
      index,
      time: slot.time,
      nameVi: slot.nameVi,
      nameEn: slot.nameEn,
      districtVi: slot.districtVi,
      districtEn: slot.districtEn,
      category,
      openTime,
      closeTime,
      hoursVi: formatCatalogHours(openTime, closeTime, 'vi'),
      hoursEn: formatCatalogHours(openTime, closeTime, 'en'),
      dayPart: slot.dayPart,
      photoUrl: slot.photoUrl || null,
      photoWidth: slot.photoWidth || null,
      photoHeight: slot.photoHeight || null,
      foodCost,
      latitude,
      longitude
    };
  });
  // Km và cước theo đúng tuyến vẽ trên bản đồ: pin → đường phố (snapshot OSRM) → pin.
  const lines = geographicRoute(stops, routeGeometry);
  const legStops = stops.map((stop, index) => ({
    ...stop,
    legKm: index ? Math.round(routeLineKm(lines[index - 1]) * 100) / 100 : 0
  }));
  return priceSampleDayRoute(legStops);
}

export function priceSampleDayRoute(stops, group = 'bike') {
  const rules = group === 'car' ? CAR_FARE_RULES : BIKE_FARE_RULES;
  let cumRide = 0;
  let cumFood = 0;
  let cumKm = 0;
  const pricedStops = stops.map((stop, index) => {
    const fares = index ? estimateFares(stop.legKm, rules) : [];
    const rideFare = fares[0]?.fareVnd ?? 0;
    cumRide += rideFare;
    cumFood += stop.foodCost;
    cumKm += stop.legKm;
    return {
      ...stop,
      fares,
      ...(group === 'bike' && { grabBikeFare: rideFare, cumBike: cumRide }),
      cumRide,
      cumFood,
      cumKm: Math.round(cumKm * 10) / 10,
      cumTotal: cumFood + cumRide
    };
  });

  return {
    stops: pricedStops,
    foodTotal: cumFood,
    ...(group === 'bike' && { bikeTotal: cumRide }),
    rideTotal: cumRide,
    dayTotal: cumFood + cumRide,
    totalKm: Math.round(cumKm * 10) / 10
  };
}

function normalizeDistrictName(raw) {
  const clean = String(raw || '').trim();
  if (!clean) return '';
  if (/^(?:tp\.?\s*)?thủ\s*đức$/i.test(clean)) return 'Thủ Đức';
  if (/^(?:quận\s*)?bình\s*thạnh$/i.test(clean)) return 'Bình Thạnh';
  return clean;
}

export function projectCatalogMap(catalogPlaces = [], stops = []) {
  const sourcePlaces = Array.isArray(catalogPlaces) && catalogPlaces.length > 0 ? catalogPlaces : PLACES;
  const routeCoords = stops.length > 0 ? stops : buildSampleDayRoute([]).stops;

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
    project,
    mobileBounds: { x0: mx0, x1: mx1, y0: my0, y1: my1 },
    dots,
    districtLabels,
    pins,
    pathD,
    insideCount: dots.length
  };
}

const NAMED_DISTRICT_KEYS = [
  [/^(?:quận\s*)?bình\s*thạnh$/i, 'landing.district.binhThanh', 'Binh Thanh'],
  [/^(?:tp\.?\s*)?thủ\s*đức$/i, 'landing.district.thuDuc', 'Thu Duc']
];

// Tên các quận đang được đếm (bước "Lịch từng buổi"): 1-2 quận ghi tên, nhiều hơn ghi số quận cho gọn.
export function countedDistrictsLabel(districts, t, lang = 'vi') {
  if (districts.length > 2) return t('form.dayPlan.countDistricts', { count: districts.length });
  return districts.map((district) => formatDistrictLabel(district, lang)).join(', ');
}

export function formatDistrictLabel(district, lang = 'vi') {
  const clean = String(district || '').trim();
  if (!clean) return '';
  if (lang === 'vi') return clean;
  const m = clean.match(/^Quận\s*(\d+)$/i);
  if (m) {
    if (lang === 'en') return `District ${m[1]}`;
    const key = 'landing.districtNumber';
    const localized = translateKey(lang, key, { n: m[1] });
    return localized && localized !== key ? localized : `District ${m[1]}`;
  }
  const named = NAMED_DISTRICT_KEYS.find(([pattern]) => pattern.test(clean));
  if (named) {
    const [, key, enFallback] = named;
    const localized = translateKey(lang, key);
    return localized && localized !== key ? localized : enFallback;
  }
  return clean
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D');
}

function districtEnLabel(district) {
  return formatDistrictLabel(district, 'en').toUpperCase();
}

const DISTRICT_ORDER = [
  'Quận 1',
  'Quận 3',
  'Quận 5',
  'Quận 10',
  'Quận 11',
  'Bình Thạnh',
  'Thủ Đức'
];

function sortDistricts(names) {
  return names.sort((a, b) => {
    const ia = DISTRICT_ORDER.indexOf(a);
    const ib = DISTRICT_ORDER.indexOf(b);
    if (ia === -1 && ib === -1) return a.localeCompare(b, 'vi');
    if (ia === -1) return 1;
    if (ib === -1) return -1;
    return ia - ib;
  });
}

// Shared tail of both summaries: footer labels from the district counts.
function summaryFromCounts({ totalPlaces, districtCounts, foodCafeCount, cheapFoodCount }) {
  const districts = sortDistricts(Object.keys(districtCounts));
  const hasQ10 = districts.includes('Quận 10');

  const footerDistrictsVi = districts.length
    ? districts.map((d, idx) => (idx > 0 && /^Quận\s*\d+$/i.test(d) ? d.replace(/^Quận\s*/i, '') : d)).join(', ')
    : 'Quận 1, 3, 5, 10, 11, Bình Thạnh, Thủ Đức';

  const footerDistrictsEn = districts.length
    ? districts.map((d) => formatDistrictLabel(d, 'en')).join(', ')
    : 'Districts 1, 3, 5, 10, 11, Binh Thanh and Thu Duc';

  return {
    totalPlaces,
    districts,
    hasQ10,
    districtCounts,
    footerDistrictsVi,
    footerDistrictsEn,
    cheapFoodCount,
    foodCafeCount
  };
}

export function summarizeCatalogStats(catalogPlaces = [], reportedTotal = null) {
  const list = Array.isArray(catalogPlaces) ? catalogPlaces : [];
  const offline = list.length === 0 && reportedTotal !== 0;
  const totalPlaces = offline ? snapshot.total : reportedTotal ?? list.length;
  const districtCounts = offline ? { ...snapshot.districts } : Object.create(null);
  let foodCafeCount = offline ? snapshot.categories.food + snapshot.categories.cafe : 0;
  let cheapFoodCount = offline ? snapshot.cheapFoodCount : 0;

  for (const p of list) {
    const d = normalizeDistrictName(p?.district);
    if (d) districtCounts[d] = (districtCounts[d] ?? 0) + 1;
    const cat = String(p?.category || '').toLowerCase();
    if (cat === 'food' || cat === 'cafe') {
      foodCafeCount += 1;
      const cost = Number(p?.entry_fee_vnd ?? p?.estimated_cost ?? 0);
      if (Number.isFinite(cost) && cost <= 100_000) cheapFoodCount += 1;
    }
  }

  return summaryFromCounts({ totalPlaces, districtCounts, foodCafeCount, cheapFoodCount });
}

// Same summary from GET /api/v1/places/stats (T-221). Anything malformed → null, so the
// page keeps the build-time snapshot instead of showing zeros.
export function summarizeCatalogCounts(stats) {
  if (!stats || typeof stats !== 'object') return null;
  const total = Number(stats.total);
  const foodCafeCount = Number(stats.food_cafe_count);
  const cheapFoodCount = Number(stats.cheap_food_count);
  if (![total, foodCafeCount, cheapFoodCount].every(Number.isFinite) || total <= 0) return null;
  if (!stats.districts || typeof stats.districts !== 'object') return null;
  const districtCounts = Object.create(null);
  for (const [raw, count] of Object.entries(stats.districts)) {
    const name = normalizeDistrictName(raw);
    const n = Number(count);
    if (name && Number.isFinite(n)) districtCounts[name] = (districtCounts[name] ?? 0) + n;
  }
  return summaryFromCounts({ totalPlaces: total, districtCounts, foodCafeCount, cheapFoodCount });
}

// One small cacheable GET instead of paging the whole catalog 13x100 rows (T-214 #2).
// No custom headers, so the browser sends it without a CORS preflight.
export async function fetchLandingStats() {
  if (!isBackendEnabled()) return null;
  try {
    const res = await fetch(`${API_BASE}/api/v1/places/stats`);
    if (!res.ok) return null;
    return summarizeCatalogCounts(await res.json());
  } catch {
    return null;
  }
}
