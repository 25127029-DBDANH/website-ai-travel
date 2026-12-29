import { detectPlatform, googleMapsSearchUrl } from './externalApps.js';
import { formatDayLabel, formatDistance, formatVnd } from './format.js';
import { carsNeededForGroup, MIN_FARE_KM } from './transitPricing.js';
import { localeTag, translateKey } from '../i18n/localeTag.js';

export const PDF_IMAGE_LOAD_TIMEOUT_MS = 2400;
export const PDF_OFFLINE_IMAGE_TIMEOUT_MS = 350;

const IN_APP_PATTERNS = [
  { id: 'zalo', name: 'Zalo', re: /\bZalo\b/i },
  { id: 'messenger', name: 'Messenger', re: /\b(?:Messenger|FB_IAB\/MESSENGER|Orca-Android)\b/i },
  { id: 'facebook', name: 'Facebook', re: /\b(?:FBAN|FBAV|FB_IAB)\b/i },
  { id: 'instagram', name: 'Instagram', re: /\bInstagram\b/i },
  { id: 'tiktok', name: 'TikTok', re: /\b(?:TikTok|BytedanceWebview|musical_ly)\b/i },
  { id: 'line', name: 'LINE', re: /\bLine\//i },
  { id: 'wechat', name: 'WeChat', re: /\bMicroMessenger\b/i },
  { id: 'kakaotalk', name: 'KakaoTalk', re: /\bKAKAOTALK\b/i },
  { id: 'threads', name: 'Threads', re: /\bBarcelona\b/i }
];

/**
 * Detect embedded in-app browsers (Zalo, Facebook, Messenger, Instagram, TikTok, etc.)
 * or environments lacking `window.print()`, where native Print / Save-as-PDF is blocked or silent.
 */
export function detectPrintCapability({
  userAgent = typeof navigator !== 'undefined' ? navigator.userAgent : '',
  maxTouchPoints = typeof navigator !== 'undefined' ? navigator.maxTouchPoints : 0,
  hasWindowPrint = typeof window !== 'undefined' && typeof window.print === 'function'
} = {}) {
  const ua = typeof userAgent === 'string' ? userAgent.trim() : '';
  const platform = detectPlatform(ua, maxTouchPoints);
  const recommendedBrowser = platform === 'ios' || platform === 'mac' ? 'Safari' : 'Chrome';

  for (const entry of IN_APP_PATTERNS) {
    if (entry.re.test(ua)) {
      return {
        canPrint: false,
        reason: 'in_app_browser',
        appId: entry.id,
        appName: entry.name,
        platform,
        recommendedBrowser
      };
    }
  }

  // Generic Android WebView (`; wv)`) also swallows `window.print()` silently in most host apps.
  if (/;\s*wv\)/i.test(ua) && /android/i.test(ua)) {
    return {
      canPrint: false,
      reason: 'android_webview',
      appId: 'webview',
      appName: '',
      platform,
      recommendedBrowser: 'Chrome'
    };
  }

  if (!hasWindowPrint) {
    return {
      canPrint: false,
      reason: 'no_print_api',
      appId: 'unsupported',
      appName: '',
      platform,
      recommendedBrowser
    };
  }

  return {
    canPrint: true,
    reason: null,
    appId: null,
    appName: '',
    platform,
    recommendedBrowser
  };
}

/**
 * Build a clean suggested filename (used for temporary `document.title` during print)
 * from the trip title, preserving Unicode letters (Vietnamese, Han, Hangul, Kana) and digits.
 */
export function buildSuggestedPdfTitle(tripTitle, fallbackTitle = 'Saigon-Guide-Itinerary') {
  const raw = typeof tripTitle === 'string' ? tripTitle.trim() : '';
  const cleaned = raw
    .replace(/[\\/:*?"<>|\u0000-\u001F]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 96);
  return cleaned || fallbackTitle;
}

/**
 * Strip private home/hotel start address and start/end coordinates before building the PDF model,
 * so sharing the PDF with travel companions never leaks personal home addresses or GPS pins.
 */
export function sanitizeTripForPdf(trip, items = []) {
  const cleanTrip = trip && typeof trip === 'object' ? { ...trip } : {};
  delete cleanTrip.start_location;
  delete cleanTrip.start_lat;
  delete cleanTrip.start_lng;
  delete cleanTrip.user_id;

  const cleanItems = Array.isArray(items)
    ? items
        .filter((it) => it && typeof it === 'object')
        .map((it) => {
          const next = { ...it };
          // Keep transit duration/distance/fare, never carry private origin labels or coordinates.
          if (next.transit_info && typeof next.transit_info === 'object') {
            const tr = { ...next.transit_info };
            delete tr.origin_label;
            delete tr.origin_lat;
            delete tr.origin_lng;
            next.transit_info = tr;
          }
          return next;
        })
    : [];

  return { trip: cleanTrip, items: cleanItems };
}

export function formatPdfTripDateRange(travelDate, dayCount, lang = 'vi') {
  if (typeof travelDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(travelDate.trim())) {
    return null;
  }
  const [y, m, d] = travelDate.trim().split('-').map(Number);
  const startUtc = new Date(Date.UTC(y, m - 1, d));
  if (Number.isNaN(startUtc.getTime())) return null;

  const days = Math.max(1, Number(dayCount) || 1);
  const endUtc = new Date(Date.UTC(y, m - 1, d + days - 1));
  const fullFmt = new Intl.DateTimeFormat(localeTag(lang), {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC'
  });
  if (days <= 1) return fullFmt.format(startUtc);
  if (startUtc.getUTCFullYear() === endUtc.getUTCFullYear()) {
    const shortStartFmt = new Intl.DateTimeFormat(localeTag(lang), {
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC'
    });
    return `${shortStartFmt.format(startUtc)} – ${fullFmt.format(endUtc)}`;
  }
  return `${fullFmt.format(startUtc)} – ${fullFmt.format(endUtc)}`;
}

export function formatPdfSingleDayDate(travelDate, dayNumber, lang = 'vi') {
  if (typeof travelDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(travelDate.trim())) {
    return null;
  }
  const [y, m, d] = travelDate.trim().split('-').map(Number);
  const offset = Math.max(0, (Number(dayNumber) || 1) - 1);
  const dateUtc = new Date(Date.UTC(y, m - 1, d + offset));
  if (Number.isNaN(dateUtc.getTime())) return null;

  return new Intl.DateTimeFormat(localeTag(lang), {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC'
  }).format(dateUtc);
}

export function formatPdfTransitLine(transit, { memberCount = 1, tripMode = 'grab_bike', lang = 'vi' } = {}) {
  if (!transit || typeof transit !== 'object') return null;
  const mode = transit.mode || tripMode || 'grab_bike';
  const isWalk = mode === 'walk';
  const isSelf = mode === 'self_drive' || tripMode === 'self_drive';
  const isCar = mode === 'grab_car';

  let modeLabel = 'GrabBike';
  if (isWalk) modeLabel = translateKey(lang, 'itinerary.transit.modeWalk');
  else if (isSelf) modeLabel = translateKey(lang, 'trip.route.self');
  else if (isCar) modeLabel = 'GrabCar';

  const parts = [modeLabel];
  const dur = Math.max(0, Math.round(Number(transit.duration_min) || 0));
  if (dur > 0) {
    parts.push(translateKey(lang, 'itinerary.transit.durationMin', { min: dur }));
  }
  const distKm = Number(transit.distance_km) || 0;
  if (distKm > 0) {
    parts.push(formatDistance(distKm));
  }

  const baseFare = Math.max(0, Number(transit.estimated_fare_vnd) || 0);
  if (isWalk || isSelf || baseFare === 0) {
    parts.push(translateKey(lang, 'itinerary.free'));
  } else if (mode === 'grab_bike' && memberCount > 1) {
    parts.push(
      `${formatVnd(baseFare * memberCount, lang)} (${translateKey(lang, 'itinerary.transit.bikesCount', { count: memberCount })})`
    );
  } else if (isCar) {
    const storedCars = Number(transit.cars_needed) || 0;
    const cars = storedCars > 0 ? storedCars : carsNeededForGroup(memberCount);
    const carTotal = storedCars === 0 && cars > 1 ? baseFare * cars : baseFare;
    const carNote = cars > 1 ? ` (${translateKey(lang, 'ride.carsCount', { cars })})` : '';
    parts.push(`${formatVnd(carTotal, lang)}${carNote}`);
  } else {
    const minTag =
      Boolean(transit.is_min_fare) || (distKm > 0 && distKm <= MIN_FARE_KM)
        ? ` (${translateKey(lang, 'ride.minFareShort')})`
        : '';
    parts.push(`${formatVnd(baseFare, lang)}${minTag}`);
  }

  return parts.join(' · ');
}

export function stopMapsLinkForPdf(stop) {
  if (!stop || typeof stop !== 'object') return null;
  return googleMapsSearchUrl({
    lat: stop.latitude ?? stop.lat,
    lng: stop.longitude ?? stop.lng,
    name: stop.place_name || stop.name_vi || stop.name,
    address: stop.address,
    source_url: stop.source_url,
    queryPlaceId: stop.google_place_id
  });
}

/**
 * Same total as the trip page. The legs from home and back are not itemised (their address is
 * private), so their cost gets one row of its own instead of silently disappearing.
 */
export function pdfGrandTotal(totals, appTotal) {
  const listed = Number(totals?.totalEstimated) || 0;
  const homeLegsCost = Math.max(0, Math.round((Number(appTotal) || 0) - listed));
  return { homeLegsCost, totalEstimated: listed + homeLegsCost };
}

export function groupPdfDays(trip, items = [], lang = 'vi') {
  const { trip: safeTrip, items: safeItems } = sanitizeTripForPdf(trip, items);
  const maxItemDay = safeItems.reduce(
    (max, it) => Math.max(max, Number(it?.day_number) || 1),
    1
  );
  const dayCount = Math.max(1, Number(safeTrip?.days) || 1, maxItemDay);
  const memberCount = Math.max(1, Number(safeTrip?.member_count) || 1);
  const tripMode = safeTrip?.transport_mode || 'grab_bike';

  const byDay = new Map();
  for (let d = 1; d <= dayCount; d += 1) {
    byDay.set(d, []);
  }
  for (const item of safeItems) {
    const d = Math.max(1, Number(item.day_number) || 1);
    if (!byDay.has(d)) byDay.set(d, []);
    byDay.get(d).push(item);
  }

  let activitiesTotal = 0;
  let transitTotal = 0;

  const days = [];
  for (let d = 1; d <= dayCount; d += 1) {
    const dayStops = (byDay.get(d) || []).slice().sort(
      (a, b) => (Number(a.order_index) || 0) - (Number(b.order_index) || 0)
    );
    let dayEstimated = 0;

    const formattedStops = dayStops.map((stop, idx) => {
      const unitCost = Math.max(0, Number(stop.estimated_cost) || 0);
      const groupStopCost = unitCost * memberCount;
      activitiesTotal += groupStopCost;

      // Only inter-stop legs (idx > 0) appear on the PDF; home-to-Stop-1 anchor transit is
      // omitted together with the private starting address so day headers and totals add up exactly.
      let legCost = 0;
      const tr = idx > 0 ? stop.transit_info : null;
      if (tr && typeof tr === 'object') {
        const mode = tr.mode || tripMode;
        const baseFare = Math.max(0, Number(tr.estimated_fare_vnd) || 0);
        if (mode !== 'walk' && mode !== 'self_drive' && tripMode !== 'self_drive' && baseFare > 0) {
          if (mode === 'grab_car') {
            const storedCars = Number(tr.cars_needed) || 0;
            const cars = storedCars > 0 ? storedCars : carsNeededForGroup(memberCount);
            legCost = storedCars === 0 && cars > 1 ? baseFare * cars : baseFare;
          } else if (mode === 'grab_bike') {
            legCost = baseFare * memberCount;
          } else {
            legCost = baseFare;
          }
        }
      }
      transitTotal += legCost;
      dayEstimated += groupStopCost + legCost;

      return {
        key: `${d}-${stop.order_index ?? idx + 1}-${idx}`,
        order: idx + 1,
        stop,
        timeRange:
          stop.time_slot ||
          [stop.start_time, stop.end_time].filter(Boolean).join(' – ') ||
          '',
        unitCost,
        groupStopCost,
        transitLine:
          idx === 0
            ? null
            : formatPdfTransitLine(stop.transit_info, { memberCount, tripMode, lang }),
        mapsUrl: stopMapsLinkForPdf(stop),
        notes: [stop.checkin_note, stop.description]
          .map((s) => (typeof s === 'string' ? s.trim() : ''))
          .filter(Boolean)
      };
    });

    days.push({
      dayNumber: d,
      dayLabel: formatDayLabel(lang, d),
      dateLabel: formatPdfSingleDayDate(safeTrip?.travel_date, d, lang),
      stops: formattedStops,
      dayEstimated
    });
  }

  return {
    trip: safeTrip,
    dayCount,
    memberCount,
    compact: dayCount >= 6 || safeItems.length > 22,
    dateRangeLabel: formatPdfTripDateRange(safeTrip?.travel_date, dayCount, lang),
    days,
    totals: {
      activitiesCost: activitiesTotal,
      transitCost: transitTotal,
      totalEstimated: activitiesTotal + transitTotal,
      plannedBudget: Math.max(0, Number(safeTrip?.budget) || 0)
    }
  };
}

/**
 * Wait for all `<img>` elements inside `rootEl` (and `document.fonts.ready`) to settle,
 * bounded strictly by `timeoutMs` so offline or dead external links never stall printing.
 */
export async function waitForPrintAssets(
  rootEl,
  {
    isOnline = typeof navigator !== 'undefined' ? navigator.onLine !== false : true,
    timeoutMs
  } = {}
) {
  const limit =
    typeof timeoutMs === 'number'
      ? Math.max(0, timeoutMs)
      : isOnline
        ? PDF_IMAGE_LOAD_TIMEOUT_MS
        : PDF_OFFLINE_IMAGE_TIMEOUT_MS;

  if (!rootEl || limit === 0) return { timedOut: false, totalImages: 0 };

  const imgs = Array.from(rootEl.querySelectorAll('img'));
  const pendingImgPromises = imgs
    .filter((img) => !img.complete)
    .map(
      (img) =>
        new Promise((resolve) => {
          const done = () => {
            img.removeEventListener('load', done);
            img.removeEventListener('error', done);
            resolve();
          };
          img.addEventListener('load', done, { once: true });
          img.addEventListener('error', done, { once: true });
        })
    );

  const fontPromise =
    typeof document !== 'undefined' && document.fonts?.ready
      ? Promise.race([
          document.fonts.ready.catch(() => {}),
          new Promise((resolve) => setTimeout(resolve, Math.min(800, limit)))
        ])
      : Promise.resolve();

  let timerId = null;
  let timedOut = false;
  const timeoutPromise = new Promise((resolve) => {
    timerId = setTimeout(() => {
      timedOut = true;
      resolve();
    }, limit);
  });

  await Promise.race([Promise.all([Promise.all(pendingImgPromises), fontPromise]), timeoutPromise]);
  if (timerId !== null) clearTimeout(timerId);

  return { timedOut, totalImages: imgs.length };
}
