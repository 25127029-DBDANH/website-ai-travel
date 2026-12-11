import { itineraryMeal } from "../../lib/mealPlanning.js";

import {
  AlertTriangle,
  Bike,
  Briefcase,
  Calendar,
  Car,
  Check,
  CloudRain,
  Copy,
  Edit2,
  ExternalLink,
  Flag,
  Loader2,
  LocateFixed,
  MapPin,
  RotateCcw,
  Share2,
  SlidersHorizontal,
  X,
  Zap
} from 'lucide-react';
import { motion, useReducedMotion } from 'motion/react';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useOpenPlace, usePlaceDrawer } from '../../context/PlaceDrawerContext.jsx';
import { DEMO } from '../../demo.jsx';
import { useI18n } from '../../i18n/I18nContext.jsx';
import { api, downloadIcsFile, resolveTripStartDate } from '../../lib/api.js';
import { isSameAnchorCoords, legCostForGroup } from '../../lib/dayAnchors.js';
import { googleMapsDirectionsUrl, MAX_MAPS_WAYPOINTS, resolveCoords } from '../../lib/externalApps.js';
import { geoApi, isValidSouthVnCoord } from '../../lib/geoApi.js';
import { dayRouteKey, fetchDayRoute } from '../../lib/routeApi.js';
import { cn } from '../../lib/cn.js';
import { formatDayLabel, formatVnd } from '../../lib/format.js';
import {
  buildRainAlternatives,
  estimateBudgetSwapImpact,
  filterRushAlternatives,
  resolveEffectiveGoogleMapsMode,
  selectBudgetTargetStop,
  selectRainTargetStop,
  selectRushTargetLeg,
  sortDayStops,
  stopSlotGroup
} from '../../lib/itineraryAdaptive.js';
import RidePickerModal from '../common/RidePickerModal.jsx';
import Modal from '../Modal.jsx';
import BudgetOverview from './BudgetOverview.jsx';
import DayAnchorModal from './DayAnchorModal.jsx';
import EmptyItinerary from './EmptyItinerary.jsx';
import OverflowMenu from './OverflowMenu.jsx';
import PlanLoading from './PlanLoading.jsx';
import TimelineItem from './TimelineItem.jsx';
import { legColor } from '../../lib/routeColors.js';
import TransitConnector from './TransitConnector.jsx';

const TripMap = lazy(() => import('./TripMap.jsx'));

const NEARBY_RAIN_ALTERNATIVES = [
  {
    place_id: 'p-bao-tang-my-thuat',
    place_name: 'Bảo tàng Mỹ thuật TP.HCM',
    category: 'sightseeing',
    description: 'Tòa dinh thự kiến trúc Pháp cổ với hành lang lát gạch hoa, hoàn toàn trong nhà.',
    address: '97A Phó Đức Chính, Phường Nguyễn Thái Bình, Quận 1',
    district: 'Quận 1',
    latitude: 10.7698,
    longitude: 106.6995,
    estimated_cost: 30000,
    editorial_score: 4.8,
    is_indoor: true,
    distance_note: 'Cách 450m · Trong nhà',
    distance_note_en: '450m away · Indoor'
  },
  {
    place_id: 'p-dinh-doc-lap-indoor',
    place_name: 'Dinh Độc Lập (Khu trưng bày & Hầm chỉ huy)',
    category: 'sightseeing',
    description: 'Di tích lịch sử có mái che rộng rãi, tham quan phòng khánh tiết và hầm chỉ huy.',
    address: '135 Nam Kỳ Khởi Nghĩa, Phường Bến Thành, Quận 1',
    district: 'Quận 1',
    latitude: 10.777,
    longitude: 106.6953,
    estimated_cost: 65000,
    editorial_score: 4.8,
    is_indoor: true,
    distance_note: 'Cách 600m · Có mái che',
    distance_note_en: '600m away · Covered'
  },
  {
    place_id: 'p-saigon-centre-takashimaya',
    place_name: 'TTTM Saigon Centre / Takashimaya',
    category: 'shopping',
    description: 'Trung tâm mua sắm, ẩm thực và cà phê máy lạnh ngay trung tâm Quận 1.',
    address: '65 Lê Lợi, Phường Bến Nghé, Quận 1',
    district: 'Quận 1',
    latitude: 10.7733,
    longitude: 106.701,
    estimated_cost: 80000,
    editorial_score: 4.7,
    is_indoor: true,
    distance_note: 'Cách 500m · Máy lạnh',
    distance_note_en: '500m away · Air-conditioned'
  }
];

const NEARBY_RUSH_ALTERNATIVES = [
  {
    place_id: 'p-com-nieu-sg',
    place_name: 'Nhà hàng Cơm Niêu Sài Gòn',
    category: 'food',
    description: 'Ẩm thực truyền thống Việt Nam với niêu cơm đập, không gian ấm cúng.',
    address: '27 Tú Xương / Nguyễn Du, Quận 1',
    district: 'Quận 1',
    latitude: 10.7765,
    longitude: 106.698,
    estimated_cost: 95000,
    editorial_score: 4.6,
    distance_note: 'Cách 500m · Đi bộ 6 phút',
    distance_note_en: '500m away · 6 min walk'
  },
  {
    place_id: 'p-quan-bui',
    place_name: 'Quán Bụi — Hương Vị Đồng Quê',
    category: 'food',
    description: 'Món ngon ba miền chuẩn vị gia đình ngay trung tâm Quận 1.',
    address: '19 Ngô Văn Năm, Bến Nghé, Quận 1',
    district: 'Quận 1',
    latitude: 10.781,
    longitude: 106.704,
    estimated_cost: 90000,
    editorial_score: 4.5,
    distance_note: 'Cách 750m · Gần bờ sông',
    distance_note_en: '750m away · Riverside'
  },
  {
    place_id: 'p-bep-me-in',
    place_name: 'Bếp Mẹ Ỉn — Đặc Sản Bánh Xèo',
    category: 'food',
    description: 'Bánh xèo giòn và các món ăn đường phố Sài Gòn (Michelin Bib Gourmand).',
    address: '136 Lê Thánh Tôn, Bến Thành, Quận 1',
    district: 'Quận 1',
    latitude: 10.773,
    longitude: 106.697,
    estimated_cost: 85000,
    editorial_score: 4.7,
    distance_note: 'Cách 600m · Đi bộ 7 phút',
    distance_note_en: '600m away · 7 min walk'
  }
];

function formatAltDistanceNote(alt, lang) {
  if (alt?.distance_km != null && Number.isFinite(Number(alt.distance_km))) {
    const distKm = Number(alt.distance_km);
    const distText =
      distKm < 1 ? `${Math.max(50, Math.round(distKm * 1000))}m` : `${distKm.toFixed(1)} km`;
    return lang === 'vi' ? `Cách ~${distText} · Trong nhà` : `~${distText} away · Indoor`;
  }
  if (lang === 'en') {
    if (alt?.distance_note_en) return alt.distance_note_en;
    if (alt?.district) return `${alt.district} · Indoor`;
  }
  return alt?.distance_note || '';
}

const BUDGET_REPLACEMENT = {
  place_id: 'p-com-tam-ba-ghien',
  place_name: 'Cơm Tấm Ba Ghiền',
  category: 'food',
  description: 'Quán cơm tấm sườn nướng than hoa đạt chứng nhận Michelin Bib Gourmand.',
  address: '84 Đặng Văn Ngữ, Phường 10, Phú Nhuận / Q3',
  district: 'Phú Nhuận',
  latitude: 10.7925,
  longitude: 106.671,
  estimated_cost: 55000,
  editorial_score: 4.7,
  is_indoor: true,
  is_lunch: true
};

const ROUTE_EASE = [0.23, 1, 0.32, 1];

const ROUTE_LINE = {
  hidden: { scaleY: 0 },
  visible: { scaleY: 1, transition: { duration: 0.55, ease: ROUTE_EASE } }
};

const ROUTE_STOP = {
  hidden: { opacity: 0, y: 10 },
  visible: (index) => ({
    opacity: 1,
    y: 0,
    transition: { duration: 0.34, delay: 0.14 + Math.min(index, 5) * 0.06, ease: ROUTE_EASE }
  })
};

const PACKING_ITEM_IDS = ['1', '2', '3', '4', '5', '6', '7'];
const GOOGLE_CALENDAR_IMPORT_URL = 'https://calendar.google.com/calendar/r/settings/export';

export default function ItineraryPanel({
  trip,
  items = [],
  budget,
  status,
  activeDay,
  onSelectDay,
  onSwap,
  onToggleAccept,
  onToggleRain,
  onToggleTraffic,
  onOptimizeBudget,
  onToggleVisited,
  onSaveCheckin,
  onOpenLiveMode,
  onOpenExpenseTracker,
  onOpenRecap,
  onShare,
  onDuplicate,
  resolvedAnchors = null,
  returnLegs = [],
  onSetDayStart = null,
  onResetDayStart = null,
  onSetDayEnd = null,
  onClearDayEnd = null,
  onToggleReturnVisited = null,
  duplicating = false,
  swappingKey,
  loading,
  actions,
  className,
  demo = DEMO
}) {
  const { lang, t } = useI18n();
  const openPlace = useOpenPlace();
  const { syncStopItems } = usePlaceDrawer();
  const adaptiveStorageKey = trip?.id ? `saigon-guide-adaptive-${trip.id}` : null;
  const readAdaptiveDayState = useCallback(
    (day, dayStops) => {
      const dayKey = String(day);
      const activeStops = dayStops.filter((it) => !it.visited);
      if (adaptiveStorageKey && typeof window !== 'undefined') {
        try {
          const raw = window.localStorage.getItem(adaptiveStorageKey);
          if (raw) {
            const parsed = JSON.parse(raw);
            const hasRainEntry =
              parsed?.rainDays && Object.prototype.hasOwnProperty.call(parsed.rainDays, dayKey);
            const hasTrafficEntry =
              parsed?.trafficDays &&
              Object.prototype.hasOwnProperty.call(parsed.trafficDays, dayKey);
            if (hasRainEntry || hasTrafficEntry) {
              return {
                rainMode: hasRainEntry
                  ? Boolean(parsed.rainDays[dayKey])
                  : activeStops.some((it) => Boolean(it.transit_info?.is_rain_mode)),
                trafficMode: hasTrafficEntry
                  ? Boolean(parsed.trafficDays[dayKey])
                  : activeStops.some((it) => Boolean(it.transit_info?.is_rush_hour))
              };
            }
          }
        } catch {
          // Ignore storage errors
        }
      }
      return {
        rainMode: activeStops.some((it) => Boolean(it.transit_info?.is_rain_mode)),
        trafficMode: activeStops.some((it) => Boolean(it.transit_info?.is_rush_hour))
      };
    },
    [adaptiveStorageKey]
  );

  const timelineRef = useRef(null);
  useEffect(() => {
    if (timelineRef.current && window.matchMedia('(width < 768px)').matches) {
      timelineRef.current.scrollTop = 0;
    }
  }, [activeDay]);

  const [focusRequest, setFocusRequest] = useState(null);
  const [rainMode, setRainMode] = useState(false);
  const [trafficMode, setTrafficMode] = useState(false);
  const [highlight, setHighlight] = useState(null);
  const [showRainModal, setShowRainModal] = useState(false);
  const [rainAlternatives, setRainAlternatives] = useState([]);
  const [rainAlternativesLoading, setRainAlternativesLoading] = useState(false);
  const [showTrafficModal, setShowTrafficModal] = useState(false);
  const [showBudgetModal, setShowBudgetModal] = useState(false);
  const [showCalendarModal, setShowCalendarModal] = useState(false);
  const [showChecklistModal, setShowChecklistModal] = useState(false);
  const [calendarFeedback, setCalendarFeedback] = useState(null);
  const [calendarBusy, setCalendarBusy] = useState(false);
  const [checkedItems, setCheckedItems] = useState(['1', '4', '6']);
  const [anchorModal, setAnchorModal] = useState(null); // { mode: 'start' | 'end', day: number } | null
  const [anchorGpsLoading, setAnchorGpsLoading] = useState(false);
  const [anchorGpsNotice, setAnchorGpsNotice] = useState('');
  const [returnRideOpen, setReturnRideOpen] = useState(false);

  const reduced = useReducedMotion();
  const revealedRoute = useRef('');

  const routeSignature = useMemo(
    () =>
      items
        .map(
          (item) =>
            `${item.day_number}.${item.order_index}.${item.place_id || item.place_name}`
        )
        .join('|'),
    [items]
  );

  const drawRoute = Boolean(routeSignature) && !reduced && revealedRoute.current !== routeSignature;

  useEffect(() => {
    if (routeSignature) revealedRoute.current = routeSignature;
  }, [routeSignature]);

  const handleLocate = useCallback((item) => {
    setFocusRequest({
      key: `${item.day_number}-${item.order_index}`,
      token: Date.now()
    });
  }, []);

  const handleSelectDay = (day) => {
    setFocusRequest(null);
    onSelectDay(day);
  };

  const itemsByDay = useMemo(() => {
    const map = new Map();
    for (const item of items) {
      const day = Number(item.day_number);
      if (!map.has(day)) map.set(day, []);
      map.get(day).push(item);
    }
    for (const list of map.values()) {
      list.sort((a, b) => a.order_index - b.order_index);
    }
    return map;
  }, [items]);

  const dayItems = itemsByDay.get(activeDay) || [];
  const mode = trip?.transport_mode || dayItems.find(item => item.transit_info?.mode)?.transit_info.mode || 'grab_bike';
  const canEditAnchors = !demo && Boolean(onSetDayStart && onSetDayEnd);
  const tripStartPoint = useMemo(() => {
    const coords = resolveCoords(trip?.start_lat, trip?.start_lng);
    return coords ? { source: 'trip_start', label: String(trip?.start_location || '').trim(), ...coords } : null;
  }, [trip?.start_lat, trip?.start_lng, trip?.start_location]);

  const activeDayAnchor = resolvedAnchors?.days?.[Number(activeDay)] || null;
  const start = useMemo(() => {
    if (activeDayAnchor?.start) return activeDayAnchor.start;
    return tripStartPoint;
  }, [activeDayAnchor, tripStartPoint]);

  const end = useMemo(() => activeDayAnchor?.end || null, [activeDayAnchor]);
  const activeReturnLeg = useMemo(
    () => (Array.isArray(returnLegs) ? returnLegs.find((l) => Number(l.day_number) === Number(activeDay)) || null : null),
    [returnLegs, activeDay]
  );

  const entries = dayItems.map((item, index) => ({
    index,
    kind: 'stop',
    point: resolveCoords(item.latitude, item.longitude)
  })).filter(entry => entry.point);
  if (start) entries.unshift({ index: -1, kind: 'start', point: { lat: start.lat, lng: start.lng } });
  if (end && dayItems.length > 0) entries.push({ index: dayItems.length, kind: 'end', point: { lat: end.lat, lng: end.lng } });
  const points = entries.map(entry => entry.point);
  const requestKey = dayRouteKey(points, mode);
  const [result, setResult] = useState(null);
  const route = !demo && result?.key === requestKey ? result.route : null;
  useEffect(() => {
    if (demo) return;
    const [transport, coordinates] = JSON.parse(requestKey);
    const controller = new AbortController();
    Promise.resolve().then(() => fetchDayRoute(
      coordinates.map(([lat, lng]) => ({ lat, lng })), transport, controller.signal
    ))
      .then(route => {
        if (!controller.signal.aborted) setResult({ key: requestKey, route });
      });
    return () => controller.abort();
  }, [requestKey, activeDay, demo]);
  const effectiveDayMapsMode = resolveEffectiveGoogleMapsMode({ tripMode: mode, rainMode });
  const directions = (destination, origin, waypoints, transportMode = effectiveDayMapsMode) =>
    googleMapsDirectionsUrl({
      ...destination,
      origin,
      waypoints,
      transportMode
    });
  const mapsLink = (href, label, extraClass = '') => (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={cn(
        'inline-flex min-h-9 items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-semibold text-vn-lacquer-deep underline underline-offset-2 transition-colors hover:bg-vn-lacquer/5',
        extraClass
      )}
    >
      <ExternalLink size={14} aria-hidden="true" />
      <span>{t(label)}</span>
      <span className="sr-only"> ({t('trip.route.newTab')})</span>
    </a>
  );
  const dayCount = Number(trip?.days) || 1;
  const memberCount = Number(trip?.member_count) || (trip?.companion === 'solo' ? 1 : 4);

  const allDayVisited = useMemo(
    () => dayItems.length > 0 && dayItems.every((it) => it.visited),
    [dayItems]
  );
  const hasUnvisitedTransitLeg = useMemo(
    () => dayItems.some((it) => !it.visited && Boolean(it.transit_info)),
    [dayItems]
  );
  const rainTargetStop = useMemo(() => selectRainTargetStop(dayItems), [dayItems]);

  const hasOnlyVisitedOutdoor = useMemo(
    () => !rainTargetStop && dayItems.some((it) => !it.is_indoor),
    [rainTargetStop, dayItems]
  );

  const buildPlaceActions = useCallback(
    (stop) => {
      const stopDayNum = Number(stop?.day_number);
      const dayList = itemsByDay.get(stopDayNum) || [];
      const stopIdx = dayList.findIndex(
        (it) => it.day_number === stop?.day_number && it.order_index === stop?.order_index
      );
      const stopDayStart = resolvedAnchors?.days?.[stopDayNum]?.start || tripStartPoint;
      const originStop =
        stopIdx > 0
          ? dayList[stopIdx - 1]
          : stopDayStart
            ? {
                place_name: stopDayStart.label || t('trip.route.start'),
                latitude: stopDayStart.lat,
                longitude: stopDayStart.lng
              }
            : null;
      let routeLeg = null;
      if (stopDayNum === Number(activeDay) && route?.legs?.length) {
        const dayEntries = dayList
          .map((it, idx) => ({ index: idx, kind: 'stop', point: resolveCoords(it.latitude, it.longitude) }))
          .filter((entry) => entry.point);
        if (start) dayEntries.unshift({ index: -1, kind: 'start', point: { lat: start.lat, lng: start.lng } });
        const pos = dayEntries.findIndex((entry) => entry.kind === 'stop' && entry.index === stopIdx);
        const rawLeg = pos > 0 ? route.legs[pos - 1] : null;
        if (rawLeg && Number.isFinite(Number(rawLeg.distance_km)) && Number(rawLeg.distance_km) > 0) {
          routeLeg = {
            distance_km: Number(rawLeg.distance_km),
            duration_min: Math.max(1, Math.round(Number(rawLeg.duration_min) || 0))
          };
        }
      }
      return {
        stop,
        originStop,
        routeLeg,
        memberCount,
        transportMode: resolveEffectiveGoogleMapsMode({
          tripMode: trip?.transport_mode,
          legMode: stop?.transit_info?.mode,
          rainMode: Number(stop?.day_number) === Number(activeDay) && rainMode,
          visited: Boolean(stop?.visited)
        }),
        swapping: Boolean(swappingKey),
        onToggleAccept,
        onSwap,
        onToggleVisited,
        onLocate: handleLocate,
        allowBookRide: !stop.visited && trip?.transport_mode !== 'self_drive' && stop.transit_info?.mode !== 'self_drive',
        onOpenCheckin: onOpenLiveMode
          ? () => {
              onOpenLiveMode();
            }
          : undefined
      };
    },
    [
      activeDay,
      itemsByDay,
      resolvedAnchors,
      tripStartPoint,
      start,
      route,
      t,
      memberCount,
      trip?.transport_mode,
      rainMode,
      swappingKey,
      onToggleAccept,
      onSwap,
      onToggleVisited,
      handleLocate,
      onOpenLiveMode
    ]
  );

  const handleOpenDetail = useCallback(
    (stop) => {
      if (!stop) return;
      openPlace({
        id: stop.place_id || stop.id,
        seed: stop,
        actions: buildPlaceActions(stop)
      });
    },
    [openPlace, buildPlaceActions]
  );

  useEffect(() => {
    syncStopItems(items, buildPlaceActions);
  }, [items, buildPlaceActions, syncStopItems]);

  const visitedCount = useMemo(
    () => dayItems.filter((i) => i.visited).length,
    [dayItems]
  );

  const acceptedCount = useMemo(
    () => dayItems.filter((i) => i.is_accepted).length,
    [dayItems]
  );

  const dayTotalEstimated = useMemo(() => {
    const acts = dayItems.reduce((acc, it) => acc + Number(it.estimated_cost || 0), 0) * memberCount;
    const stopTrans = dayItems.reduce(
      (acc, it) => acc + legCostForGroup(it.transit_info, memberCount, mode),
      0
    );
    const returnTrans = activeReturnLeg
      ? legCostForGroup(activeReturnLeg.transit_info, memberCount, mode)
      : 0;
    return acts + stopTrans + returnTrans;
  }, [dayItems, activeReturnLeg, memberCount, mode]);

  const saveAdaptiveState = useCallback(
    (day, nextRain, nextTraffic) => {
      if (!adaptiveStorageKey || typeof window === 'undefined') return;
      const dayKey = String(day);
      try {
        const existing = JSON.parse(window.localStorage.getItem(adaptiveStorageKey) || '{}');
        const next = {
          rainDays: { ...(existing?.rainDays || {}), [dayKey]: Boolean(nextRain) },
          trafficDays: { ...(existing?.trafficDays || {}), [dayKey]: Boolean(nextTraffic) }
        };
        window.localStorage.setItem(adaptiveStorageKey, JSON.stringify(next));
      } catch {
        // Ignore storage errors
      }
    },
    [adaptiveStorageKey]
  );

  useEffect(() => {
    const stored = readAdaptiveDayState(activeDay, dayItems);
    setRainMode(stored.rainMode);
    setTrafficMode(stored.trafficMode);
  }, [activeDay, dayItems, readAdaptiveDayState]);

  const rushTargetLeg = useMemo(() => selectRushTargetLeg(dayItems), [dayItems]);
  const rushTargetStop = rushTargetLeg?.targetStop || null;

  const rushAlternatives = useMemo(
    () =>
      rushTargetStop
        ? filterRushAlternatives(items, NEARBY_RUSH_ALTERNATIVES, rushTargetStop, rushTargetLeg?.fromStop)
        : [],
    [items, rushTargetStop, rushTargetLeg]
  );

  const budgetOptions = useMemo(
    () => ({
      memberCount,
      startPoint: start ? { lat: start.lat, lng: start.lng } : { lat: trip?.start_lat, lng: trip?.start_lng },
      defaultTransportMode: trip?.transport_mode || 'grab_bike'
    }),
    [memberCount, start, trip?.transport_mode, trip?.start_lat, trip?.start_lng]
  );

  const handleQuickGpsStart = useCallback(() => {
    if (!canEditAnchors || anchorGpsLoading) return;
    setAnchorGpsNotice('');
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setAnchorGpsNotice(t('form.address.geoUnsupported'));
      return;
    }
    setAnchorGpsLoading(true);
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        setAnchorGpsLoading(false);
        const nextLat = Math.round(pos.coords.latitude * 1e6) / 1e6;
        const nextLng = Math.round(pos.coords.longitude * 1e6) / 1e6;
        if (!isValidSouthVnCoord(nextLat, nextLng)) {
          setAnchorGpsNotice(t('form.address.geoOutOfRange'));
          return;
        }
        let resolvedLabel = t('trip.anchor.currentLocationFallback');
        try {
          const resolved = await geoApi.reverseAddress(nextLat, nextLng);
          if (resolved?.label) resolvedLabel = resolved.label;
        } catch {
          // Keep coordinate/current location fallback label
        }
        onSetDayStart?.(activeDay, { label: resolvedLabel, lat: nextLat, lng: nextLng });
      },
      (geoErr) => {
        setAnchorGpsLoading(false);
        setAnchorGpsNotice(
          geoErr?.code === 1 ? t('form.address.geoDenied') : t('form.address.geoError')
        );
      },
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 60_000 }
    );
  }, [canEditAnchors, anchorGpsLoading, activeDay, onSetDayStart, t]);

  useEffect(() => {
    setAnchorGpsNotice('');
    setReturnRideOpen(false);
  }, [activeDay]);

  const budgetTargetStop = useMemo(
    () => selectBudgetTargetStop(dayItems, budgetOptions),
    [dayItems, budgetOptions]
  );

  const budgetSwapImpact = useMemo(() => {
    if (!budgetTargetStop) return null;
    const sorted = sortDayStops(dayItems);
    const idx = sorted.indexOf(budgetTargetStop);
    if (idx === -1) return null;
    return estimateBudgetSwapImpact(sorted, idx, budgetOptions);
  }, [dayItems, budgetTargetStop, budgetOptions]);

  useEffect(() => {
    if (!showRainModal || !rainTargetStop) {
      setRainAlternatives([]);
      setRainAlternativesLoading(false);
      return;
    }

    const targetSlotGroup = stopSlotGroup(rainTargetStop);
    const rainFilterOptions = {
      targetStop: rainTargetStop,
      allItems: items,
      fallbackAlternatives: NEARBY_RAIN_ALTERNATIVES,
      lang,
      tripBudget: trip?.budget,
      dayCount,
      memberCount
    };

    const offlineFallback = buildRainAlternatives({
      ...rainFilterOptions,
      searchResults: null
    });

    if (!rainTargetStop.district) {
      setRainAlternativesLoading(false);
      setRainAlternatives(offlineFallback);
      return;
    }

    let cancelled = false;
    setRainAlternatives([]);
    setRainAlternativesLoading(true);
    api
      .searchPlaces({
        district: rainTargetStop.district || '',
        is_indoor: true,
        category: targetSlotGroup === 'meal' ? 'food' : targetSlotGroup === 'cafe' ? 'cafe' : '',
        limit: 20
      })
      .then((res) => {
        if (cancelled) return;
        const results = Array.isArray(res?.results) ? res.results : [];
        setRainAlternatives(
          buildRainAlternatives({
            ...rainFilterOptions,
            searchResults: results
          })
        );
        setRainAlternativesLoading(false);
      })
      .catch(() => {
        if (!cancelled) {
          setRainAlternatives(offlineFallback);
          setRainAlternativesLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [showRainModal, rainTargetStop, items, lang, trip?.budget, dayCount, memberCount]);

  const setDayRain = async (enabled, swap = {}) => {
    const ok = await onToggleRain?.(activeDay, enabled, { isTraffic: trafficMode, ...swap });
    if (ok !== false) {
      setRainMode(enabled);
      saveAdaptiveState(activeDay, enabled, trafficMode);
      setShowRainModal(false);
    }
  };
  const handleToggleRainMode = () => rainMode ? setDayRain(false) : setShowRainModal(true);
  const handleKeepOriginalRain = () => setDayRain(true);
  const handleSelectRainAlternative = (replacement) =>
    setDayRain(true, { target: rainTargetStop, replacement });

  const setDayTraffic = async (enabled, swap = {}) => {
    const ok = await onToggleTraffic?.(activeDay, enabled, { isRaining: rainMode, ...swap });
    if (ok !== false) {
      setTrafficMode(enabled);
      saveAdaptiveState(activeDay, rainMode, enabled);
      setShowTrafficModal(false);
    }
  };
  const handleToggleTrafficMode = () => trafficMode ? setDayTraffic(false) : setShowTrafficModal(true);
  const handleKeepOriginalTraffic = () => {
    if (!rushTargetLeg) return;
    setDayTraffic(true);
  };
  const handleSelectRushAlternative = (replacement) =>
    setDayTraffic(true, { target: rushTargetStop, replacement });

  const handleOpenBudgetOptimizer = () => {
    setShowBudgetModal(true);
  };

  const handleConfirmBudgetOptimization = async () => {
    setShowBudgetModal(false);
    if (!budgetTargetStop) return;
    if (onOptimizeBudget) {
      await onOptimizeBudget(activeDay, budgetTargetStop.order_index);
    } else if (onSwap) {
      await onSwap(budgetTargetStop, BUDGET_REPLACEMENT);
    }
  };

  const calendarStartDate = resolveTripStartDate(trip);
  const canExportCalendar = items.length > 0 || Boolean(trip?.id);

  const handleTriggerIcsDownload = async () => {
    if (calendarBusy || !canExportCalendar) return;
    setCalendarBusy(true);
    setCalendarFeedback(null);
    try {
      await downloadIcsFile(trip, items);
      setCalendarFeedback('ics');
    } catch {
      setCalendarFeedback('error');
    } finally {
      setCalendarBusy(false);
    }
  };

  const handleGoogleCalendarImport = async (event) => {
    if (calendarBusy || !canExportCalendar) {
      event.preventDefault();
      return;
    }
    setCalendarBusy(true);
    setCalendarFeedback(null);
    try {
      await downloadIcsFile(trip, items);
      setCalendarFeedback('google');
    } catch {
      setCalendarFeedback('error');
    } finally {
      setCalendarBusy(false);
    }
  };

  const handleToggleCheckItem = (id) => {
    setCheckedItems((prev) =>
      prev.includes(id) ? prev.filter((i) => i !== id) : [...prev, id]
    );
  };

  const scenarioItems = [];
  if (onToggleRain) {
    scenarioItems.push({
      id: 'rain-mode',
      label: t('itinerary.toolbar.rainMode'),
      icon: CloudRain,
      active: rainMode,
      badge: rainMode ? t('itinerary.toolbar.active') : undefined,
      onSelect: handleToggleRainMode
    });
  }
  if (onToggleTraffic) {
    scenarioItems.push({
      id: 'traffic-mode',
      label: t('itinerary.toolbar.trafficMode'),
      icon: AlertTriangle,
      active: trafficMode,
      badge: trafficMode ? t('itinerary.toolbar.active') : undefined,
      onSelect: handleToggleTrafficMode
    });
  }
  if (onOptimizeBudget) {
    scenarioItems.push({
      id: 'optimize-budget',
      label: t('itinerary.toolbar.optimizeBudget'),
      icon: Zap,
      onSelect: handleOpenBudgetOptimizer
    });
  }

  const utilityItems = [
    {
      id: 'packing-checklist',
      label: t('itinerary.toolbar.packingList'),
      icon: Briefcase,
      onSelect: () => setShowChecklistModal(true)
    }
  ];
  if (onDuplicate) {
    utilityItems.push({
      id: 'duplicate-trip',
      label: duplicating ? t('trip.actions.duplicating') : t('trip.actions.duplicate'),
      icon: Copy,
      disabled: duplicating,
      onSelect: onDuplicate
    });
  }

  const toolsMenuItems =
    scenarioItems.length > 0
      ? [...scenarioItems, { type: 'divider', id: 'tools-divider' }, ...utilityItems]
      : utilityItems;

  return (
    <>
      <section
        className={cn(
          'relative flex h-full flex-col overflow-hidden rounded-3xl border border-vn-rule bg-vn-paper-hi shadow-card',
          className
        )}
        aria-label={t('itinerary.title')}
      >
        {['budget_warning', 'district_warning', 'meal_warning'].map(key => trip?.[key] && (
          <p key={key} role="status" className="shrink-0 bg-amber-50 px-4 py-2 text-sm text-amber-900">{trip[key]}</p>
        ))}
        {/* THANH CÔNG CỤ GỌN: Chọn ngày + Chia sẻ + Xuất lịch + Menu tiện ích */}
        <header className="relative z-20 shrink-0 border-b border-vn-rule bg-vn-paper-hi px-3.5 py-2.5 sm:px-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            {/* Chọn ngày */}
            <nav
              aria-label={t('itinerary.panel.selectDay')}
              className="scrollbar-thin flex items-center gap-1.5 overflow-x-auto py-0.5"
            >
              {Array.from({ length: dayCount }, (_, index) => index + 1).map((day) => {
                const count = itemsByDay.get(day)?.length || 0;
                const isActive = day === activeDay;
                const label = formatDayLabel(lang, day);
                return (
                  <button
                    key={day}
                    type="button"
                    onClick={() => handleSelectDay(day)}
                    aria-label={t('itinerary.dayTabLabel', { day: label, count })}
                    aria-pressed={isActive}
                    className={cn(
                      'min-h-9 shrink-0 rounded-xl border px-3 py-1.5 text-xs font-bold transition-colors active:scale-[0.98]',
                      isActive
                        ? 'border-vn-lacquer bg-vn-lacquer text-white'
                        : 'border-vn-rule bg-vn-paper text-vn-ink-2 hover:border-vn-ink-2 hover:text-vn-ink'
                    )}
                  >
                    {label}
                    <span
                      aria-hidden="true"
                      className={cn(
                        'ml-1.5 rounded-full px-1.5 py-0.5 text-[10px] font-semibold tabular-nums',
                        isActive ? 'bg-white/20 text-white' : 'bg-vn-paper-2 text-vn-ink-2'
                      )}
                    >
                      {count}
                    </span>
                  </button>
                );
              })}
            </nav>

            {/* Hành động chính (tối đa 3 nút: Chia sẻ, Xuất lịch, Tiện ích "⋯") */}
            <div className="flex shrink-0 items-center gap-1.5">
              {actions}

              {onShare ? (
                <button
                  type="button"
                  onClick={onShare}
                  aria-label={t('trip.actions.share')}
                  className="inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-vn-rule bg-vn-paper-hi px-3 py-1.5 text-xs font-semibold text-vn-ink-2 transition-colors hover:border-vn-ink-2 hover:bg-vn-paper hover:text-vn-ink active:scale-[0.98]"
                >
                  <Share2 className="h-3.5 w-3.5 text-vn-muted" aria-hidden="true" />
                  <span className="hidden sm:inline">{t('trip.actions.share')}</span>
                </button>
              ) : null}

              <button
                type="button"
                onClick={() => setShowCalendarModal(true)}
                aria-label={t('itinerary.toolbar.exportCalendar')}
                className="inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-vn-lacquer-soft bg-vn-lacquer/10 px-3 py-1.5 text-xs font-semibold text-vn-lacquer-deep transition-colors hover:bg-vn-lacquer/15 active:scale-[0.98]"
              >
                <Calendar className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">{t('itinerary.toolbar.exportCalendar')}</span>
              </button>

              <OverflowMenu
                items={toolsMenuItems}
                label={t('itinerary.toolbar.moreTools')}
                triggerLabel={t('itinerary.panel.tools')}
                triggerIcon={SlidersHorizontal}
                indicator={rainMode || trafficMode}
              />
            </div>
          </div>
        </header>

        {/* NỘI DUNG CHÍNH: BẢN ĐỒ (TRÁI) & TIMELINE (PHẢI) */}
        {loading ? (
          <div className="flex-1 p-6">
            <PlanLoading />
          </div>
        ) : items.length === 0 ? (
          <div className="flex-1 p-6">
            <EmptyItinerary status={status} />
          </div>
        ) : (
          <div className="trip-itinerary-grid grid min-h-0 flex-1 grid-cols-1 overflow-hidden md:grid-cols-12">
            {/* Bản đồ trong ngày */}
            <div className="trip-itinerary-map flex h-full min-h-[320px] flex-col overflow-hidden border-b border-vn-rule bg-vn-map md:col-span-5 md:min-h-0 md:border-b-0 md:border-r">
              <Suspense
                fallback={
                  <div className="h-full w-full animate-pulse bg-vn-paper-2 p-6 text-xs text-vn-muted">
                    {t('itinerary.panel.loadingMap')}
                  </div>
                }
              >
                <TripMap
                  timelineRef={timelineRef}
                  stops={dayItems}
                  start={start}
                  end={end}
                  route={route}
                  activeDay={activeDay}
                  focusRequest={focusRequest}
                  onOpenDetail={handleOpenDetail}
                  highlightedLeg={highlight?.day === activeDay ? highlight.index : null}
                  trafficMode={trafficMode}
                  transportMode={trip?.transport_mode}
                  isPanelMode={true}
                  className="h-full w-full"
                />
              </Suspense>
            </div>

            {/* Danh sách điểm dừng */}
            <div className="flex h-full min-h-0 flex-col overflow-hidden bg-vn-paper-hi md:col-span-7">
              {/* Tổng ngân sách 1 dòng (bấm để mở chi tiết) */}
              <BudgetOverview
                budget={budget}
                tripBudget={trip?.budget}
                dayEstimated={dayTotalEstimated}
                activeDay={activeDay}
                memberCount={memberCount}
              />

              {/* Dòng tóm tắt ngày */}
              <div className="flex shrink-0 items-center justify-between border-b border-vn-rule/70 px-4 py-2 text-xs">
                <span className="font-display font-bold text-vn-ink">
                  {formatDayLabel(lang, activeDay)}
                  <span className="ml-1.5 font-sans font-normal text-vn-muted">
                    · {t('itinerary.stops', { count: dayItems.length })}
                  </span>
                </span>
                <span className="text-[11px] font-medium text-vn-muted tabular-nums">
                  {t('itinerary.panel.dayCounts', {
                    accepted: acceptedCount,
                    visited: visitedCount,
                    total: dayItems.length
                  })}
                </span>
              </div>

              {/* Thông báo trạng thái khi đang bật chế độ Mưa / Kẹt xe */}
              {rainMode ? (
                <div className="mx-4 mt-2 flex items-center justify-between gap-2 rounded-xl border border-sky-200 bg-sky-50 px-3 py-1.5 text-xs font-medium text-sky-900">
                  <span className="flex items-center gap-1.5">
                    <CloudRain className="h-3.5 w-3.5 shrink-0 text-sky-700" aria-hidden="true" />
                    <span>{t(mode === 'self_drive' ? 'itinerary.panel.selfDriveRain' : 'itinerary.panel.rainBanner')}</span>
                  </span>
                  <button
                    type="button"
                    onClick={handleToggleRainMode}
                    className="shrink-0 font-semibold text-sky-800 underline hover:text-sky-950"
                  >
                    {t('itinerary.panel.turnOff')}
                  </button>
                </div>
              ) : null}

              {trafficMode ? (
                <div className="mx-4 mt-2 flex items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs font-medium text-amber-900">
                  <span className="flex items-center gap-1.5">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-700" aria-hidden="true" />
                    <span>{t('itinerary.panel.trafficBanner')}</span>
                  </span>
                  <button
                    type="button"
                    onClick={handleToggleTrafficMode}
                    className="shrink-0 font-semibold text-amber-900 underline hover:text-amber-950"
                  >
                    {t('itinerary.panel.turnOff')}
                  </button>
                </div>
              ) : null}

              {/* Danh sách điểm dừng cuộn */}
              <div ref={timelineRef} className="scrollbar-thin flex-1 overflow-y-auto px-4 pb-28 pt-3">
                {points.length > 1 && (
                  <div className="mb-3 space-y-0.5">
                    {mapsLink(directions(points[points.length - 1], points[0], points.slice(1, -1)), 'trip.route.day', '-ml-2')}
                    {points.length - 2 > MAX_MAPS_WAYPOINTS && (
                      <p className="text-xs text-vn-muted">{t('trip.route.limit')}</p>
                    )}
                    <p className="text-xs text-vn-muted">{t('trip.route.hint')}</p>
                  </div>
                )}
                <div className="relative">
                  <motion.div
                    aria-hidden="true"
                    variants={ROUTE_LINE}
                    initial={drawRoute ? 'hidden' : false}
                    animate="visible"
                    className="absolute bottom-5 left-[15px] top-4 hidden w-px origin-top bg-vn-rule sm:block"
                  />

                  {dayItems.length === 0 ? (
                    <div className="rounded-2xl border border-dashed border-vn-rule bg-vn-paper px-4 py-8 text-center">
                      <p className="text-xs font-bold text-vn-ink-2">{t('itinerary.noStops')}</p>
                      <p className="mx-auto mt-1 max-w-xs text-xs text-vn-muted">
                        {t('itinerary.noStopsBody')}
                      </p>
                    </div>
                  ) : (
                    <>
                      {/* Điểm xuất phát của ngày đang chọn */}
                      {(start || canEditAnchors) && (
                        <div className="relative mb-2 sm:pl-10">
                          <span
                            aria-hidden="true"
                            className="absolute left-[7px] top-4 z-10 hidden h-4 w-4 place-items-center rounded-full border-2 border-vn-paper-hi bg-vn-ink text-[9px] font-bold text-vn-paper-hi sm:grid"
                          >
                            ◆
                          </span>
                          <div className="rounded-2xl border border-vn-rule bg-vn-paper px-3.5 py-2.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="inline-flex items-center gap-1 text-xs font-bold text-vn-ink">
                                    <MapPin className="h-3.5 w-3.5 shrink-0 text-vn-lacquer" aria-hidden="true" />
                                    <span>{t('trip.anchor.startTitle', { day: activeDay })}</span>
                                  </span>
                                  {start?.source === 'prev_day_end' ? (
                                    <span className="rounded-md bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900">
                                      {t('trip.anchor.sourcePrevDayEnd', { day: activeDay - 1 })}
                                    </span>
                                  ) : start?.source === 'custom' ? (
                                    <span className="rounded-md bg-vn-lacquer/10 px-1.5 py-0.5 text-[10px] font-semibold text-vn-lacquer-deep">
                                      {t('trip.anchor.sourceCustom')}
                                    </span>
                                  ) : start?.source === 'trip_start' && Number(activeDay) > 1 ? (
                                    <span className="rounded-md bg-vn-paper-2 px-1.5 py-0.5 text-[10px] font-semibold text-vn-ink-2">
                                      {t('trip.anchor.sourceTripStart')}
                                    </span>
                                  ) : null}
                                </div>
                                <p className="mt-0.5 truncate text-xs text-vn-ink-2">
                                  {start?.label || (start ? `${start.lat.toFixed(4)}, ${start.lng.toFixed(4)}` : t('trip.anchor.missingStartHint'))}
                                </p>
                              </div>

                              {canEditAnchors ? (
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={handleQuickGpsStart}
                                    disabled={anchorGpsLoading}
                                    className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-vn-rule bg-vn-paper-hi px-2 py-1 text-[11px] font-semibold text-vn-lacquer-deep transition-colors hover:border-vn-lacquer-soft hover:bg-vn-lacquer/5 disabled:opacity-60"
                                  >
                                    {anchorGpsLoading ? (
                                      <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                                    ) : (
                                      <LocateFixed className="h-3 w-3" aria-hidden="true" />
                                    )}
                                    <span>{anchorGpsLoading ? t('trip.anchor.locatingShort') : t('trip.anchor.useGpsShort')}</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setAnchorModal({ mode: 'start', day: activeDay })}
                                    className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-vn-rule bg-vn-paper-hi px-2 py-1 text-[11px] font-semibold text-vn-ink-2 transition-colors hover:border-vn-lacquer-soft hover:text-vn-ink"
                                  >
                                    <Edit2 className="h-3 w-3" aria-hidden="true" />
                                    <span>{start ? t('trip.anchor.editBtn') : t('trip.anchor.setStartBtn')}</span>
                                  </button>
                                </div>
                              ) : null}
                            </div>
                            {anchorGpsNotice ? (
                              <p role="status" className="mt-1.5 text-[11px] font-medium text-amber-800">
                                {anchorGpsNotice}
                              </p>
                            ) : null}
                          </div>
                        </div>
                      )}

                      {dayItems.map((item, index) => {
                      const key = `${item.day_number}-${item.order_index}`;
                      const position = entries.findIndex(entry => entry.kind === 'stop' && entry.index === index);
                      const previous = entries[position - 1];
                      const leg = route?.legs[position - 1];
                      const transit = leg ? { ...item.transit_info, mode: item.transit_info?.mode || mode, distance_km: leg.distance_km,
                        duration_min: Math.max(1, Math.round(leg.duration_min)), start_time: null } : item.transit_info;
                      return (
                        <div
                          key={key}
                          data-map-stop=""
                          id={`stop-${item.day_number}-${item.order_index}`}
                          className="scroll-mt-3"
                        >
                          {(index > 0 || previous) && (
                            <div className="flex min-w-0 items-center gap-1.5"
                              onPointerEnter={() => previous && setHighlight({ day: activeDay, index: position - 1 })}
                              onPointerLeave={() => setHighlight(null)}
                              onFocus={() => previous && setHighlight({ day: activeDay, index: position - 1 })}
                              onBlur={() => setHighlight(null)}>
                              {previous && (
                                <button type="button" className="trip-leg-badge min-h-6 min-w-6 focus-visible:outline"
                                  style={{ backgroundColor: legColor(position - 1) }}
                                  onClick={() => setHighlight({ day: activeDay, index: position - 1 })}>
                                  <span aria-hidden="true">{position}</span>
                                  <span className="sr-only">{t('trip.route.leg', { n: position })}</span>
                                </button>
                              )}
                              {mode === 'self_drive' || item.transit_info?.mode === 'self_drive' ? (
                            <div className="relative my-2 flex items-center py-0.5 sm:pl-10">
                              <span className="absolute left-4 top-1/2 hidden h-px w-4 bg-vn-rule sm:block" aria-hidden="true" />
                              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border border-vn-rule/80 bg-vn-paper px-3 py-1.5 text-xs text-vn-ink-2">
                                <span className="inline-flex items-center gap-1.5 font-semibold text-vn-ink">
                                  <Car className="h-3.5 w-3.5 shrink-0 text-vn-muted" aria-hidden="true" />
                                  <span>{t('trip.route.self')}</span>
                                </span>
                                {transit && (
                                  <>
                                    <span className="text-vn-rule" aria-hidden="true">·</span>
                                    <span className="tabular-nums">
                                      {transit.distance_km} km · {t('itinerary.transit.durationMin', { min: transit.duration_min })}
                                    </span>
                                  </>
                                )}
                              </div>
                            </div>
                          ) : <TransitConnector transit={transit} memberCount={memberCount} />}
                            </div>
                          )}
                          {previous && (
                            <div className="mb-1.5 flex items-center sm:pl-10">
                              {mapsLink(
                                directions(
                                  entries[position].point,
                                  previous.point,
                                  undefined,
                                  resolveEffectiveGoogleMapsMode({
                                    tripMode: mode,
                                    legMode: item.transit_info?.mode,
                                    rainMode,
                                    visited: Boolean(item.visited)
                                  })
                                ),
                                'trip.route.go',
                                '-ml-2'
                              )}
                            </div>
                          )}
                          <motion.div
                            className="relative sm:pl-10"
                            variants={ROUTE_STOP}
                            custom={index}
                            initial={drawRoute ? 'hidden' : false}
                            animate="visible"
                          >
                            <span
                              aria-hidden="true"
                              className="absolute left-[10px] top-5 z-10 hidden h-2.5 w-2.5 rounded-full border-2 border-vn-paper-hi bg-vn-lacquer sm:block"
                            />
                            {itineraryMeal(item) && <span className="mb-1 inline-block rounded-full bg-amber-100 px-2.5 py-1 text-xs font-semibold text-amber-900">
                              {t(`itinerary.meal.${itineraryMeal(item)}`)}
                            </span>}
                            <TimelineItem
                              item={item}
                              tripId={trip?.id}
                              memberCount={memberCount}
                              onSwap={onSwap}
                              onOpenDetail={handleOpenDetail}
                              swapping={swappingKey === key}
                              disabled={Boolean(swappingKey)}
                              priority={index === 0}
                            />
                          </motion.div>
                        </div>
                      );
                    })}

                      {/* Điểm kết thúc / Chặng quay về cuối ngày */}
                      {end && activeReturnLeg ? (() => {
                        const returnPosition = entries.findIndex((entry) => entry.kind === 'end');
                        const prevEntry = returnPosition > 0 ? entries[returnPosition - 1] : null;
                        const returnLegIdx = returnPosition - 1;
                        const returnRouteLegRaw = returnLegIdx >= 0 ? route?.legs?.[returnLegIdx] : null;
                        const returnRouteLeg =
                          returnRouteLegRaw &&
                          Number.isFinite(Number(returnRouteLegRaw.distance_km)) &&
                          Number(returnRouteLegRaw.distance_km) > 0
                            ? {
                                distance_km: Number(returnRouteLegRaw.distance_km),
                                duration_min: Math.max(1, Math.round(Number(returnRouteLegRaw.duration_min) || 0))
                              }
                            : null;
                        const returnTransit = returnRouteLeg
                          ? {
                              ...activeReturnLeg.transit_info,
                              mode: activeReturnLeg.transit_info?.mode || mode,
                              distance_km: returnRouteLeg.distance_km,
                              duration_min: returnRouteLeg.duration_min,
                              start_time: null
                            }
                          : activeReturnLeg.transit_info;
                        const isReturnToStart = end.mode === 'return_start' || isSameAnchorCoords(start, end);

                        return (
                          <div
                            key={`end-${activeDay}`}
                            data-map-stop=""
                            id={`stop-${activeDay}-end`}
                            className="scroll-mt-3"
                          >
                            {prevEntry && (
                              <div
                                className="flex min-w-0 items-center gap-1.5"
                                onPointerEnter={() => setHighlight({ day: activeDay, index: returnLegIdx })}
                                onPointerLeave={() => setHighlight(null)}
                                onFocus={() => setHighlight({ day: activeDay, index: returnLegIdx })}
                                onBlur={() => setHighlight(null)}
                              >
                                <button
                                  type="button"
                                  className="trip-leg-badge min-h-6 min-w-6 focus-visible:outline"
                                  style={{ backgroundColor: legColor(returnLegIdx) }}
                                  onClick={() => setHighlight({ day: activeDay, index: returnLegIdx })}
                                >
                                  <span aria-hidden="true">{returnPosition}</span>
                                  <span className="sr-only">{t('trip.route.leg', { n: returnPosition })}</span>
                                </button>
                                {mode === 'self_drive' || returnTransit?.mode === 'self_drive' ? (
                                  <div className="relative my-2 flex items-center py-0.5 sm:pl-10">
                                    <span className="absolute left-4 top-1/2 hidden h-px w-4 bg-vn-rule sm:block" aria-hidden="true" />
                                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border border-vn-rule/80 bg-vn-paper px-3 py-1.5 text-xs text-vn-ink-2">
                                      <span className="inline-flex items-center gap-1.5 font-semibold text-vn-ink">
                                        <Car className="h-3.5 w-3.5 shrink-0 text-vn-muted" aria-hidden="true" />
                                        <span>{t('trip.route.self')}</span>
                                      </span>
                                      {returnTransit && (
                                        <>
                                          <span className="text-vn-rule" aria-hidden="true">·</span>
                                          <span className="tabular-nums">
                                            {returnTransit.distance_km} km · {t('itinerary.transit.durationMin', { min: returnTransit.duration_min })}
                                          </span>
                                        </>
                                      )}
                                    </div>
                                  </div>
                                ) : (
                                  <TransitConnector transit={returnTransit} memberCount={memberCount} />
                                )}
                              </div>
                            )}

                            {prevEntry && (
                              <div className="mb-1.5 flex flex-wrap items-center gap-2 sm:pl-10">
                                {mapsLink(
                                  directions(
                                    entries[returnPosition].point,
                                    prevEntry.point,
                                    undefined,
                                    resolveEffectiveGoogleMapsMode({
                                      tripMode: mode,
                                      legMode: returnTransit?.mode,
                                      rainMode,
                                      visited: Boolean(activeReturnLeg.visited)
                                    })
                                  ),
                                  'trip.route.go',
                                  '-ml-2'
                                )}
                                {mode !== 'self_drive' && returnTransit?.mode !== 'self_drive' ? (
                                  <button
                                    type="button"
                                    onClick={() => setReturnRideOpen(true)}
                                    className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-[11px] font-bold text-emerald-800 transition-colors hover:bg-emerald-100"
                                  >
                                    <Bike className="h-3.5 w-3.5" aria-hidden="true" />
                                    <span>{t('trip.anchor.bookReturnRide')}</span>
                                  </button>
                                ) : null}
                              </div>
                            )}

                            <div className="relative sm:pl-10">
                              <span
                                aria-hidden="true"
                                className="absolute left-[7px] top-4 z-10 hidden h-4 w-4 place-items-center rounded-full border-2 border-vn-paper-hi bg-vn-jade-ink text-[9px] font-bold text-white sm:grid"
                              >
                                ⚑
                              </span>
                              <div className="rounded-2xl border border-vn-jade-soft/70 bg-vn-jade-soft/15 px-4 py-3">
                                <div className="flex flex-wrap items-start justify-between gap-2">
                                  <div className="min-w-0 flex-1">
                                    <p className="inline-flex items-center gap-1.5 text-xs font-extrabold text-vn-jade-ink">
                                      <Flag className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                      <span>
                                        {isReturnToStart
                                          ? t('trip.anchor.returnStartTitle')
                                          : t('trip.anchor.endTitle', { day: activeDay })}
                                      </span>
                                    </p>
                                    <p className="mt-0.5 truncate text-xs font-semibold text-vn-ink">
                                      {end.label || `${end.lat.toFixed(4)}, ${end.lng.toFixed(4)}`}
                                    </p>
                                    {Number(activeDay) < dayCount ? (
                                      <p className="mt-1 text-[11px] text-vn-ink-2">
                                        {t('trip.anchor.nextDayCarryHint', { nextDay: Number(activeDay) + 1 })}
                                      </p>
                                    ) : null}
                                  </div>

                                  {canEditAnchors ? (
                                    <div className="flex items-center gap-1.5">
                                      <button
                                        type="button"
                                        onClick={() => setAnchorModal({ mode: 'end', day: activeDay })}
                                        className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-vn-rule bg-vn-paper-hi px-2 py-1 text-[11px] font-semibold text-vn-ink-2 transition-colors hover:border-vn-lacquer-soft hover:text-vn-ink"
                                      >
                                        <Edit2 className="h-3 w-3" aria-hidden="true" />
                                        <span>{t('trip.anchor.editBtn')}</span>
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => onClearDayEnd?.(activeDay)}
                                        aria-label={t('trip.anchor.clearEndBtn')}
                                        className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-vn-rule bg-vn-paper-hi px-2 py-1 text-[11px] font-semibold text-rose-700 transition-colors hover:bg-rose-50"
                                      >
                                        <X className="h-3 w-3" aria-hidden="true" />
                                        <span>{t('trip.anchor.clearEndBtn')}</span>
                                      </button>
                                    </div>
                                  ) : null}
                                </div>
                              </div>
                            </div>
                          </div>
                        );
                      })() : canEditAnchors ? (
                        <div className="relative mt-3 sm:pl-10">
                          <span
                            aria-hidden="true"
                            className="absolute left-[10px] top-5 z-10 hidden h-2.5 w-2.5 rounded-full border-2 border-vn-paper-hi bg-vn-muted sm:block"
                          />
                          <div className="rounded-2xl border border-dashed border-vn-rule bg-vn-paper/80 px-4 py-3">
                            <p className="text-xs font-bold text-vn-ink">
                              {t('trip.anchor.endPromptTitle', { day: activeDay })}
                            </p>
                            <p className="mt-0.5 text-[11px] text-vn-muted">
                              {t('trip.anchor.endPromptBody')}
                            </p>
                            <div className="mt-2.5 flex flex-wrap gap-2">
                              {start ? (
                                <button
                                  type="button"
                                  onClick={() => onSetDayEnd?.(activeDay, { mode: 'return_start', visited: false })}
                                  className="inline-flex min-h-9 items-center gap-1.5 rounded-xl bg-vn-jade-ink px-3 py-1.5 text-xs font-bold text-white transition-colors hover:brightness-110"
                                >
                                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                                  <span>{t('trip.anchor.returnToStartBtn')}</span>
                                </button>
                              ) : null}
                              <button
                                type="button"
                                onClick={() => setAnchorModal({ mode: 'end', day: activeDay })}
                                className="inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-vn-rule bg-vn-paper-hi px-3 py-1.5 text-xs font-semibold text-vn-ink-2 transition-colors hover:border-vn-lacquer-soft hover:text-vn-ink"
                              >
                                <MapPin className="h-3.5 w-3.5 text-vn-lacquer" aria-hidden="true" />
                                <span>{t('trip.anchor.customDestinationBtn')}</span>
                              </button>
                            </div>
                          </div>
                        </div>
                      ) : null}
                    </>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}
      </section>

      {/* MODAL CHẾ ĐỘ TRỜI MƯA */}
      <Modal
        open={showRainModal}
        onClose={() => setShowRainModal(false)}
        title={t('itinerary.toolbar.rainMode')}
        className="max-w-lg"
      >
        <div className="space-y-4">
          <div className="rounded-xl border border-sky-200 bg-sky-50 p-3 text-xs text-sky-950">
            {allDayVisited ? (
              <p className="font-semibold">{t('itinerary.budget.allVisitedDay')}</p>
            ) : rainTargetStop ? (
              <p>
                {t('itinerary.panel.rainOutdoorAffected')}{' '}
                <strong className="font-bold">
                  {rainTargetStop.place_name}
                </strong>
                {rainTargetStop.district ? ` (${rainTargetStop.district})` : ''}. {t(mode === 'self_drive' ? 'itinerary.panel.selfDriveRain' : 'itinerary.panel.rainOutdoorHint')}
              </p>
            ) : hasOnlyVisitedOutdoor ? (
              <p>{t('itinerary.rain.allVisitedError')}</p>
            ) : !hasUnvisitedTransitLeg ? (
              <p>{t('itinerary.rain.noTransitLegs')}</p>
            ) : (
              <p>{t(mode === 'self_drive' ? 'itinerary.panel.selfDriveRain' : 'itinerary.panel.rainAllIndoor')}</p>
            )}
          </div>

          {rainTargetStop ? (
            <div className="space-y-2">
              <p className="text-xs font-bold text-slate-700">
                {t('itinerary.panel.rainSwapHeading')}
              </p>
              {rainAlternativesLoading ? (
                <p className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-4 text-center text-xs text-slate-500">
                  {t('itinerary.rain.loadingAlternatives')}
                </p>
              ) : rainAlternatives.length === 0 ? (
                <p className="rounded-xl border border-vn-rule bg-vn-paper px-3 py-4 text-center text-xs text-vn-muted">
                  {t('itinerary.rain.noAlternatives')}
                </p>
              ) : (
                rainAlternatives.map((alt) => (
                  <button
                    key={alt.place_id}
                    type="button"
                    onClick={() => handleSelectRainAlternative(alt)}
                    className="flex w-full items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3 text-left transition-colors hover:border-brand-300 hover:bg-brand-50/40"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-xs font-bold text-slate-900">
                        {alt.place_name}{' '}
                        <span className="font-semibold text-amber-700">★ {alt.editorial_score}</span>
                      </p>
                      <p className="mt-0.5 truncate text-[11px] text-vn-muted">
                        {alt.address} · {formatAltDistanceNote(alt, lang)}
                      </p>
                    </div>
                    <span className="shrink-0 text-xs font-bold text-brand-700 tabular-nums">
                      {formatVnd(alt.estimated_cost, lang)}
                    </span>
                  </button>
                ))
              )}
            </div>
          ) : null}

          <div className="border-t border-vn-rule/70 pt-3">
            <button
              type="button"
              disabled={allDayVisited || !hasUnvisitedTransitLeg}
              onClick={handleKeepOriginalRain}
              className="btn-primary w-full !py-2.5 text-xs disabled:cursor-not-allowed disabled:opacity-50"
            >
              <CloudRain className="h-4 w-4" aria-hidden="true" />
              <span>{t(mode === 'self_drive' ? 'itinerary.panel.keepSelfDrive' : 'itinerary.panel.rainKeepBtn')}</span>
            </button>
          </div>
        </div>
      </Modal>

      {/* MODAL GIỜ CAO ĐIỂM */}
      <Modal
        open={showTrafficModal}
        onClose={() => setShowTrafficModal(false)}
        title={t('itinerary.toolbar.trafficMode')}
        className="max-w-lg"
      >
        <div className="space-y-4">
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950">
            {rushTargetLeg ? (
              <>
                <p className="font-semibold">
                  {rushTargetLeg.fromStop?.place_name} → {rushTargetLeg.targetStop?.place_name}
                  {rushTargetLeg.targetStop?.time_slot || rushTargetLeg.targetStop?.start_time
                    ? ` (${rushTargetLeg.targetStop.time_slot || rushTargetLeg.targetStop.start_time})`
                    : ''}
                </p>
                <p className="mt-1 text-amber-900">
                  {t(
                    rushTargetLeg.isCrossDistrict
                      ? 'itinerary.panel.trafficDelayHint'
                      : 'itinerary.panel.trafficDelayHintSameDistrict'
                  )}
                </p>
              </>
            ) : (
              <p className="font-medium text-amber-900">
                {t('itinerary.panel.trafficNoRushLeg')}
              </p>
            )}
            {allDayVisited ? (
              <p className="mt-2 font-semibold text-amber-950">
                {t('itinerary.budget.allVisitedDay')}
              </p>
            ) : null}
          </div>

          {rushTargetLeg && rushAlternatives.length > 0 && (
            <div className="space-y-2">
              <p className="text-xs font-bold text-vn-ink-2">
                {t('itinerary.panel.trafficSwapHeading')}
              </p>
              {rushAlternatives.map((alt) => (
                <button
                  key={alt.place_id}
                  type="button"
                  disabled={allDayVisited}
                  onClick={() => handleSelectRushAlternative(alt)}
                  className="flex w-full items-center justify-between gap-3 rounded-xl border border-vn-rule bg-vn-paper-hi p-3 text-left transition-colors hover:border-vn-lacquer-soft hover:bg-vn-paper disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <div className="min-w-0">
                    <p className="truncate text-xs font-bold text-vn-ink">
                      {alt.place_name}{' '}
                      <span className="font-semibold text-amber-800">★ {alt.editorial_score}</span>
                    </p>
                    <p className="mt-0.5 truncate text-[11px] text-vn-muted">
                      {alt.address} · {formatAltDistanceNote(alt, lang)}
                    </p>
                  </div>
                  <span className="shrink-0 text-xs font-bold text-vn-lacquer-deep tabular-nums">
                    {formatVnd(alt.estimated_cost, lang)}
                  </span>
                </button>
              ))}
            </div>
          )}

          <div className="border-t border-vn-rule/70 pt-3">
            <button
              type="button"
              disabled={allDayVisited || !hasUnvisitedTransitLeg || !rushTargetLeg}
              onClick={handleKeepOriginalTraffic}
              className="btn-primary w-full !py-2.5 text-xs disabled:cursor-not-allowed disabled:opacity-50"
            >
              <AlertTriangle className="h-4 w-4" aria-hidden="true" />
              <span>{t('itinerary.panel.trafficKeepBtn')}</span>
            </button>
          </div>
        </div>
      </Modal>

      {/* MODAL TỐI ƯU CHI PHÍ */}
      <Modal
        open={showBudgetModal}
        onClose={() => setShowBudgetModal(false)}
        title={t('itinerary.toolbar.optimizeBudget')}
        className="max-w-md"
        footer={
          <>
            <button
              type="button"
              onClick={() => setShowBudgetModal(false)}
              className="btn-secondary !px-4 !py-2 text-xs"
            >
              {t('itinerary.panel.keepOriginal')}
            </button>
            <button
              type="button"
              disabled={!budgetTargetStop}
              onClick={handleConfirmBudgetOptimization}
              className="btn-primary !px-4 !py-2 text-xs disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Zap className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t('itinerary.panel.applySwap')}</span>
            </button>
          </>
        }
      >
        <div className="space-y-3 text-xs text-slate-600">
          {budgetTargetStop ? (
            <>
              <p className="leading-relaxed">
                {t('itinerary.panel.budgetModalBody')}
              </p>

              <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500">{t('itinerary.panel.budgetCurrent')}</span>
                  <span className="font-semibold text-slate-700 line-through">
                    {budgetTargetStop.place_name} ({formatVnd(budgetTargetStop.estimated_cost, lang)})
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 border-t border-slate-200/80 pt-2">
                  <span className="font-semibold text-emerald-800">
                    {t('itinerary.panel.budgetReplaceWith')}
                  </span>
                  <span className="font-bold text-emerald-900">
                    {BUDGET_REPLACEMENT.place_name} ({formatVnd(BUDGET_REPLACEMENT.estimated_cost, lang)})
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 border-t border-dashed border-emerald-200 pt-2 font-bold text-emerald-700">
                  <span>{t('itinerary.panel.budgetSavings')}</span>
                  <span>
                    -{formatVnd(budgetSwapImpact.netSavings, lang)}
                  </span>
                </div>
              </div>
            </>
          ) : (
            <p className="rounded-xl border border-amber-200 bg-amber-50 p-3 font-medium text-amber-950">
              {allDayVisited ? t('itinerary.budget.allVisitedDay') : t('itinerary.budget.noCheaperStop')}
            </p>
          )}
        </div>
      </Modal>

      {/* MODAL XUẤT LỊCH / GOOGLE CALENDAR (.ICS) */}
      <Modal
        open={showCalendarModal}
        onClose={() => {
          setShowCalendarModal(false);
          setCalendarFeedback(null);
        }}
        title={t('itinerary.toolbar.exportCalendar')}
        className="max-w-md"
      >
        <div className="space-y-4">
          <p className="text-xs leading-relaxed text-vn-ink-2">
            {t('itinerary.panel.calendarBody', { count: items.length })}
          </p>

          <ul className="space-y-1.5 rounded-xl border border-vn-rule/80 bg-vn-paper p-3 text-xs text-vn-ink-2">
            <li className="flex items-center gap-2">
              <Check className="h-3.5 w-3.5 shrink-0 text-vn-jade-ink" aria-hidden="true" />
              <span>{t('itinerary.panel.calendarBullet1')}</span>
            </li>
            <li className="flex items-center gap-2">
              <Check className="h-3.5 w-3.5 shrink-0 text-vn-jade-ink" aria-hidden="true" />
              <span>{t('itinerary.panel.calendarBullet2')}</span>
            </li>
            {calendarStartDate ? (
              <li className="flex items-center gap-2">
                <Check className="h-3.5 w-3.5 shrink-0 text-vn-jade-ink" aria-hidden="true" />
                <span>{t('itinerary.panel.calendarStartDateInfo', { date: calendarStartDate })}</span>
              </li>
            ) : null}
          </ul>

          {!calendarStartDate ? (
            <p className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs font-medium text-amber-950">
              {t('itinerary.panel.calendarNoDateNotice')}
            </p>
          ) : null}

          {calendarFeedback === 'ics' ? (
            <p
              role="status"
              className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs font-semibold text-emerald-800"
            >
              {t('itinerary.panel.calendarDownloaded')}
            </p>
          ) : null}

          {calendarFeedback === 'google' ? (
            <div
              role="status"
              className="space-y-1.5 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs font-semibold text-emerald-800"
            >
              <p>{t('itinerary.panel.calendarGoogleOpened')}</p>
              <a
                href={GOOGLE_CALENDAR_IMPORT_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-6 items-center gap-1 underline underline-offset-2 hover:text-emerald-950"
              >
                <span>{t('itinerary.panel.calendarOpenGoogleLink')}</span>
                <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
              </a>
            </div>
          ) : null}

          {calendarFeedback === 'error' ? (
            <p
              role="alert"
              className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs font-semibold text-rose-800"
            >
              {t('itinerary.panel.calendarError')}
            </p>
          ) : null}

          <div className="flex flex-col gap-2">
            <button
              type="button"
              onClick={handleTriggerIcsDownload}
              disabled={calendarBusy || !canExportCalendar}
              className="btn-primary w-full !py-2.5 text-xs disabled:cursor-not-allowed disabled:opacity-50"
            >
              {calendarBusy ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <Calendar className="h-4 w-4" aria-hidden="true" />
              )}
              <span>{t('itinerary.panel.calendarDownloadBtn')}</span>
            </button>

            <a
              href={GOOGLE_CALENDAR_IMPORT_URL}
              target="_blank"
              rel="noopener noreferrer"
              onClick={handleGoogleCalendarImport}
              aria-disabled={calendarBusy || !canExportCalendar || undefined}
              tabIndex={calendarBusy || !canExportCalendar ? -1 : undefined}
              className={cn(
                'btn-secondary w-full !py-2.5 text-xs',
                (calendarBusy || !canExportCalendar) && 'pointer-events-none opacity-50'
              )}
            >
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t('itinerary.panel.calendarGoogleBtn')}</span>
            </a>
            <p className="text-[11px] leading-relaxed text-vn-muted">
              {t('itinerary.panel.calendarGoogleHint')}
            </p>
          </div>
        </div>
      </Modal>

      {/* MODAL DANH SÁCH HÀNH LÝ */}
      <Modal
        open={showChecklistModal}
        onClose={() => setShowChecklistModal(false)}
        title={t('itinerary.toolbar.packingList')}
        className="max-w-md"
        footer={
          <button
            type="button"
            onClick={() => setShowChecklistModal(false)}
            className="btn-primary !px-4 !py-2 text-xs"
          >
            {t('itinerary.panel.done')}
          </button>
        }
      >
        <div className="space-y-2">
          <p className="text-xs text-vn-muted">
            {t('itinerary.panel.packingHint')}
          </p>
          <div className="max-h-64 space-y-1.5 overflow-y-auto pr-0.5">
            {PACKING_ITEM_IDS.map((itemId) => {
              const isChecked = checkedItems.includes(itemId);
              return (
                <label
                  key={itemId}
                  className={cn(
                    'flex cursor-pointer items-center gap-3 rounded-xl border p-2.5 text-xs font-medium transition-colors',
                    isChecked
                      ? 'border-vn-jade-soft bg-vn-jade-soft/25 text-vn-jade-ink line-through'
                      : 'border-vn-rule bg-vn-paper-hi text-vn-ink-2 hover:bg-vn-paper'
                  )}
                >
                  <input
                    type="checkbox"
                    checked={isChecked}
                    onChange={() => handleToggleCheckItem(itemId)}
                    className="h-4 w-4 rounded accent-vn-lacquer"
                  />
                  <span>{t(`itinerary.packing.${itemId}`)}</span>
                </label>
              );
            })}
          </div>
        </div>
      </Modal>

      <DayAnchorModal
        open={Boolean(anchorModal)}
        mode={anchorModal?.mode || 'start'}
        dayNumber={anchorModal?.day || activeDay}
        currentAnchor={anchorModal?.mode === 'end' ? end : start}
        dayStart={start}
        tripStart={tripStartPoint}
        prevDayEnd={
          Number(anchorModal?.day || activeDay) > 1
            ? resolvedAnchors?.days?.[Number(anchorModal?.day || activeDay) - 1]?.end || null
            : null
        }
        hasCustomOverride={Boolean(activeDayAnchor?.hasCustomStart)}
        onSave={(coordsPatch) => {
          const targetDay = anchorModal?.day || activeDay;
          if (anchorModal?.mode === 'end') {
            onSetDayEnd?.(targetDay, { mode: 'custom', ...coordsPatch, visited: false });
          } else {
            onSetDayStart?.(targetDay, coordsPatch);
          }
        }}
        onSelectReturnStart={() => {
          const targetDay = anchorModal?.day || activeDay;
          onSetDayEnd?.(targetDay, { mode: 'return_start', visited: false });
        }}
        onResetDefault={() => {
          const targetDay = anchorModal?.day || activeDay;
          onResetDayStart?.(targetDay);
        }}
        onClose={() => setAnchorModal(null)}
      />

      {returnRideOpen && end && activeReturnLeg ? (
        <RidePickerModal
          stop={{
            place_id: `day-${activeDay}-end`,
            place_name: end.label || t('trip.route.end'),
            address: end.label || 'TP. Hồ Chí Minh',
            latitude: end.lat,
            longitude: end.lng,
            transit_info: activeReturnLeg.transit_info,
            visited: Boolean(activeReturnLeg.visited)
          }}
          originStop={dayItems[dayItems.length - 1] || null}
          memberCount={memberCount}
          isOpen={returnRideOpen}
          transportMode={mode}
          onClose={() => setReturnRideOpen(false)}
        />
      ) : null}
    </>
  );
}
