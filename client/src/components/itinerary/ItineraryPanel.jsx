import { itineraryMeal } from "../../lib/mealPlanning.js";

import {
  AlertTriangle,
  Bike,
  Briefcase,
  Calendar,
  Car,
  Check,
  CloudRain,
  Edit2,
  ExternalLink,
  FileDown,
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
import { lazy, Suspense, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useOptionalNotifications } from '../../context/NotificationContext.jsx';
import { useOpenPlace, usePlaceDrawer } from '../../context/PlaceDrawerContext.jsx';
import { usePreferences } from '../../context/PreferencesContext.jsx';
import { DEMO } from '../../demo.jsx';
import { tripDayDate } from '../../hooks/useTripReminders.js';
import { useRainForecast } from '../../hooks/useRainForecast.js';
import { useI18n } from '../../i18n/I18nContext.jsx';
import { cleanAnchorLabel, useAddressedPoint } from '../../lib/anchorLabels.js';
import { api, downloadIcsFile, resolveTripStartDate } from '../../lib/api.js';
import { isSameAnchorCoords, legCostForGroup } from '../../lib/dayAnchors.js';
import { googleMapsDirectionsUrl, MAX_MAPS_WAYPOINTS, resolveCoords } from '../../lib/externalApps.js';
import { geoApi, isValidSouthVnCoord } from '../../lib/geoApi.js';
import { hasGoogleSignIn } from '../../lib/google.js';
import { detectInAppBrowser } from '../../lib/inAppBrowser.js';
import { hasStoredGoogleCalendar } from '../../lib/offlineScope.js';
import { dayRouteKey, fetchDayRoute } from '../../lib/routeApi.js';
import { cn } from '../../lib/cn.js';
import { formatDayLabel, formatVnd } from '../../lib/format.js';
import {
  formatAltDistance,
  isRushHourStop,
  listBudgetOptions,
  resolveEffectiveGoogleMapsMode,
  routeLegTransit,
  selectRushTargetLeg,
  toAlternativeRequestItem,
  toCatalogReplacement
} from '../../lib/itineraryAdaptive.js';
import { formatClockTime } from '../../lib/preferences.js';
import { firstRainyTripDate, stopRainOutlook } from '../../lib/rainForecast.js';
import { RUSH_HOUR_BUFFER_MIN } from '../../lib/transitPricing.js';
import { hcmcDate } from '../../lib/tripOptions.js';
import {
  dayBudgetStatus,
  estimateRainRideCost,
  explainNoSavings,
  pickRainTarget,
  previewRushSchedule
} from '../../lib/tripTools.js';
import RidePickerModal from '../common/RidePickerModal.jsx';
import Modal from '../Modal.jsx';
import BudgetOverview from './BudgetOverview.jsx';
import BudgetToolBody from './BudgetToolBody.jsx';
import DayAnchorModal from './DayAnchorModal.jsx';
import EmptyItinerary from './EmptyItinerary.jsx';
import LoadError from './LoadError.jsx';
import OverflowMenu from './OverflowMenu.jsx';
import PackingList from './PackingList.jsx';
import PlanLoading from './PlanLoading.jsx';
import RainNotice, { ForecastCredit } from './RainNotice.jsx';
import RushLegHint from './RushLegHint.jsx';
import TimelineItem from './TimelineItem.jsx';
import { getStopPinTone, legBadgeLabel, resolveDayLegStatuses, ROUTE_STATE_COLORS } from '../../lib/tripMapRouteStyle.js';
import TransitConnector from './TransitConnector.jsx';

const TripMap = lazy(() => import('./TripMap.jsx'));
const InAppPrintHelpModal = lazy(() =>
  import('../print/InAppPrintHelpModal.jsx').catch(() => ({ default: () => null }))
);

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
  onExportPdf = null,
  exportingPdf = false,
  resolvedAnchors = null,
  returnLegs = [],
  onSetDayStart = null,
  onResetDayStart = null,
  onSetDayEnd = null,
  onClearDayEnd = null,
  onToggleReturnVisited = null,
  packedItems = null,
  onTogglePacked = null,
  swappingKey,
  loading,
  actions,
  className,
  timelineEnd = null,
  demo = DEMO
}) {
  const { lang, t } = useI18n();
  const timeFormat = usePreferences()?.prefs?.timeFormat || '24h';
  const notifications = useOptionalNotifications();
  const notifyTripWarnings = notifications?.notifyTripWarnings;
  const dayRouteLimitId = useId();
  const openPlace = useOpenPlace();
  const { syncStopItems } = usePlaceDrawer();

  useEffect(() => {
    if (demo || loading || !trip?.id || !notifyTripWarnings) return;
    notifyTripWarnings(trip);
  }, [
    demo,
    loading,
    trip,
    notifyTripWarnings
  ]);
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
    if (timelineRef.current && window.matchMedia('(width < 48em)').matches) {
      timelineRef.current.scrollTop = 0;
    }
  }, [activeDay]);

  const [focusRequest, setFocusRequest] = useState(null);
  const [rainMode, setRainMode] = useState(false);
  const [trafficMode, setTrafficMode] = useState(false);
  const [highlight, setHighlight] = useState(null);
  const [showRainModal, setShowRainModal] = useState(false);
  // Stop whose rain line was tapped; null when rain mode is opened from the menu.
  const [rainStopOrder, setRainStopOrder] = useState(null);
  // T-220: catalog suggestions for the open adaptive modal ({ key, loading, targets }).
  const [alternatives, setAlternatives] = useState({ key: null, loading: false, targets: [] });
  const [alternativesTry, setAlternativesTry] = useState(0);
  // One adaptive change at a time: a second tap would undo or repeat the first.
  const adaptiveBusyRef = useRef(false);
  const [adaptiveBusy, setAdaptiveBusy] = useState(false);
  const [showTrafficModal, setShowTrafficModal] = useState(false);
  const [showBudgetModal, setShowBudgetModal] = useState(false);
  const [showCalendarModal, setShowCalendarModal] = useState(false);
  const [showChecklistModal, setShowChecklistModal] = useState(false);
  const [calendarFeedback, setCalendarFeedback] = useState(null);
  const [icsBusy, setIcsBusy] = useState(false);
  const [googleSyncing, setGoogleSyncing] = useState(false);
  const [googleScriptState, setGoogleScriptState] = useState('idle');
  const [googleSyncTick, setGoogleSyncTick] = useState(0);
  const [inAppCalendarCap, setInAppCalendarCap] = useState(null);
  const googleCalModuleRef = useRef(null);
  const googleClickLockRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!showCalendarModal || !hasGoogleSignIn) return undefined;
    setGoogleSyncTick((v) => v + 1);
    const inApp = detectInAppBrowser();
    if (inApp.isInApp) {
      setGoogleScriptState('ready');
      return undefined;
    }
    if (googleCalModuleRef.current && globalThis.window?.google?.accounts?.oauth2?.initTokenClient) {
      setGoogleScriptState('ready');
      return undefined;
    }
    let active = true;
    setGoogleScriptState('loading');
    import('../../lib/googleCalendar.js')
      .then(async (mod) => {
        googleCalModuleRef.current = mod;
        await mod.prepareGoogleCalendarAuth();
        if (active && mountedRef.current) {
          setGoogleScriptState('ready');
        }
      })
      .catch(() => {
        if (active && mountedRef.current) {
          setGoogleScriptState('error');
        }
      });
    return () => {
      active = false;
    };
  }, [showCalendarModal, trip?.id]);
  // T-218: nothing is packed until the traveller ticks it; the trip page stores the list.
  const [localPackedItems, setLocalPackedItems] = useState([]);
  const checkedItems = Array.isArray(packedItems) ? packedItems : localPackedItems;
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
    return coords ? { source: 'trip_start', label: cleanAnchorLabel(trip?.start_location), ...coords } : null;
  }, [trip?.start_lat, trip?.start_lng, trip?.start_location]);

  const activeDayAnchor = resolvedAnchors?.days?.[Number(activeDay)] || null;
  const start = useAddressedPoint(activeDayAnchor?.start || tripStartPoint);
  const end = useAddressedPoint(activeDayAnchor?.end || null);
  const activeReturnLeg = useMemo(
    () => (Array.isArray(returnLegs) ? returnLegs.find((l) => Number(l.day_number) === Number(activeDay)) || null : null),
    [returnLegs, activeDay]
  );

  const entries = dayItems
    .map((item, index) => {
      const coords = resolveCoords(item.latitude, item.longitude);
      if (!coords) return null;
      return {
        index,
        kind: 'stop',
        point: {
          ...coords,
          name: item.place_name,
          address: item.address
        }
      };
    })
    .filter(Boolean);
  if (start) {
    entries.unshift({
      index: -1,
      kind: 'start',
      point: { lat: start.lat, lng: start.lng, label: start.label }
    });
  }
  if (end && dayItems.length > 0) {
    entries.push({
      index: dayItems.length,
      kind: 'end',
      point: { lat: end.lat, lng: end.lng, label: end.label }
    });
  }
  const routeTargets = entries.map((entry) => entry.point);
  const points = entries.map((entry) => ({ lat: entry.point.lat, lng: entry.point.lng }));
  const dayLegStatuses = useMemo(
    () =>
      resolveDayLegStatuses({
        stops: dayItems.filter((item) => Boolean(resolveCoords(item.latitude, item.longitude))),
        hasStart: Boolean(start),
        end: dayItems.length > 0 ? end : null
      }),
    [dayItems, start, end]
  );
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
  const mapsLink = (href, label, extraClass = '', describedBy = undefined) => (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      aria-describedby={describedBy}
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

  const forecast = useRainForecast({
    travelDate: resolveTripStartDate(trip),
    dayCount,
    enabled: !demo && Boolean(onToggleRain)
  });
  const activeDate = tripDayDate(resolveTripStartDate(trip), activeDay);
  const forecastCoversDay =
    forecast.status !== 'off' && activeDate >= forecast.startDate && activeDate <= forecast.endDate;
  const rainOutlookOf = useCallback(
    (stop) => stopRainOutlook(forecast.forecast, activeDate, stop),
    [forecast.forecast, activeDate]
  );
  const outlookTime = (outlook) => formatClockTime(`${outlook.from} - ${outlook.to}`, timeFormat);
  const showsRainLine = (stop) => forecastCoversDay && stop.is_indoor === false && !stop.visited;
  const rainTargetStop = useMemo(
    () => pickRainTarget(dayItems, { orderIndex: rainStopOrder, isRainy: (stop) => Boolean(rainOutlookOf(stop)?.rain) }),
    [dayItems, rainStopOrder, rainOutlookOf]
  );
  const rainTargetOutlook = rainTargetStop ? rainOutlookOf(rainTargetStop) : null;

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
      const stopDayStart =
        stopDayNum === Number(activeDay)
          ? start
          : resolvedAnchors?.days?.[stopDayNum]?.start || tripStartPoint;
      const startClean = cleanAnchorLabel(stopDayStart?.label);
      const originStop =
        stopIdx > 0
          ? dayList[stopIdx - 1]
          : stopDayStart
            ? {
                place_name: startClean || t('trip.route.start'),
                address: startClean,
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
  const rushMoves = useMemo(
    () => previewRushSchedule(dayItems, activeDay).map((move) => ({
      ...move,
      from: formatClockTime(move.from, timeFormat),
      to: formatClockTime(move.to, timeFormat)
    })),
    [dayItems, activeDay, timeFormat]
  );
  // A day that is already over keeps its plan as it was.
  const dayIsOver = Boolean(activeDate) && activeDate < hcmcDate(Date.now());
  const isOpenRushLeg = (item, index) =>
    Boolean(onToggleTraffic) && !dayIsOver && !trafficMode && index > 0 && !item.visited &&
    Boolean(item.transit_info) && !item.transit_info.is_rush_hour && isRushHourStop(item);
  const openRushLegCount = dayItems.filter(isOpenRushLeg).length;
  const rainRideCost = useMemo(
    () => estimateRainRideCost({ dayItems, returnLeg: activeReturnLeg, memberCount, mode }),
    [dayItems, activeReturnLeg, memberCount, mode]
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

  const adaptiveMode = showRainModal ? 'rain' : showTrafficModal ? 'rush' : showBudgetModal ? 'budget' : null;
  const adaptiveTarget =
    adaptiveMode === 'rain' ? rainTargetStop : adaptiveMode === 'rush' ? rushTargetStop : null;
  const adaptiveKey =
    adaptiveMode && (adaptiveMode === 'budget' || adaptiveTarget) && !allDayVisited
      ? `${adaptiveMode}:${activeDay}:${adaptiveTarget?.order_index ?? ''}`
      : null;

  useEffect(() => {
    if (!adaptiveKey) return undefined;
    let cancelled = false;
    setAlternatives({ key: adaptiveKey, loading: true, targets: [] });
    api
      .getAdaptiveAlternatives({
        mode: adaptiveMode,
        dayNumber: activeDay,
        targetOrderIndex: adaptiveTarget?.order_index ?? null,
        items: items.map(toAlternativeRequestItem),
        memberCount
      })
      .then((res) => {
        if (!cancelled) {
          setAlternatives({ key: adaptiveKey, loading: false, targets: Array.isArray(res?.targets) ? res.targets : [] });
        }
      })
      .catch(() => {
        if (!cancelled) setAlternatives({ key: adaptiveKey, loading: false, failed: true, targets: [] });
      });
    return () => {
      cancelled = true;
    };
    // adaptiveMode and adaptiveTarget are encoded in adaptiveKey; items refresh the list after a swap.
  }, [adaptiveKey, items, memberCount, alternativesTry]);

  const currentAlternatives = alternatives.key === adaptiveKey ? alternatives : { loading: Boolean(adaptiveKey), targets: [] };
  const alternativesLoading = currentAlternatives.loading;
  const alternativesFailed = Boolean(currentAlternatives.failed);
  const retryAlternatives = () => setAlternativesTry((count) => count + 1);
  const rainAlternatives = adaptiveMode === 'rain' ? currentAlternatives.targets[0]?.alternatives || [] : [];
  const rushAlternatives = adaptiveMode === 'rush' ? currentAlternatives.targets[0]?.alternatives || [] : [];
  const budgetPlans = useMemo(
    () => (adaptiveMode === 'budget' ? listBudgetOptions(currentAlternatives.targets, dayItems, budgetOptions) : []),
    [adaptiveMode, currentAlternatives.targets, dayItems, budgetOptions]
  );
  const altDistanceNote = (alt, fromPrevious = false) => {
    const distance = formatAltDistance(alt?.distance_km);
    if (!distance) return alt?.district || '';
    return t(fromPrevious ? 'itinerary.adaptive.awayFromPrev' : 'itinerary.adaptive.away', { distance });
  };

  const runAdaptive = async (change) => {
    if (adaptiveBusyRef.current) return;
    adaptiveBusyRef.current = true;
    setAdaptiveBusy(true);
    try {
      await change();
    } finally {
      adaptiveBusyRef.current = false;
      setAdaptiveBusy(false);
    }
  };

  const setDayRain = (enabled, swap = {}) => runAdaptive(async () => {
    const ok = await onToggleRain?.(activeDay, enabled, { isTraffic: trafficMode, ...swap });
    if (ok !== false) {
      setRainMode(enabled);
      saveAdaptiveState(activeDay, enabled, trafficMode);
      setShowRainModal(false);
    }
  });
  const openRainModal = (stopOrder = null) => {
    setRainStopOrder(stopOrder);
    setShowRainModal(true);
  };
  const handleToggleRainMode = () => rainMode ? setDayRain(false) : openRainModal();
  const handleKeepOriginalRain = () => setDayRain(true);
  const handleSelectRainAlternative = (alt) =>
    setDayRain(true, { target: rainTargetStop, replacement: toCatalogReplacement(alt) });

  const setDayTraffic = (enabled, swap = {}) => runAdaptive(async () => {
    const ok = await onToggleTraffic?.(activeDay, enabled, { isRaining: rainMode, ...swap });
    if (ok !== false) {
      setTrafficMode(enabled);
      saveAdaptiveState(activeDay, rainMode, enabled);
      setShowTrafficModal(false);
    }
  });
  const handleToggleTrafficMode = () => trafficMode ? setDayTraffic(false) : setShowTrafficModal(true);
  const handleKeepOriginalTraffic = () => {
    if (!rushTargetLeg) return;
    setDayTraffic(true);
  };
  const handleSelectRushAlternative = (alt) =>
    setDayTraffic(true, { target: rushTargetStop, replacement: toCatalogReplacement(alt) });

  const handleOpenBudgetOptimizer = () => {
    setShowBudgetModal(true);
  };

  const handleSelectBudgetChoice = (target, choice) => runAdaptive(async () => {
    setShowBudgetModal(false);
    const replacement = toCatalogReplacement(choice.alt);
    if (onOptimizeBudget) {
      await onOptimizeBudget(activeDay, target.order_index, replacement);
    } else if (onSwap) {
      await onSwap(target, replacement);
    }
  });

  const calendarStartDate = resolveTripStartDate(trip);
  const canExportCalendar = items.length > 0 || Boolean(trip?.id);
  const hasGoogleCalendarSynced = useMemo(
    () => (googleSyncTick >= 0 ? hasStoredGoogleCalendar(trip?.id) : false),
    [trip?.id, googleSyncTick]
  );

  // `idle` lasts for the first frame only; a click there would open Google's window too late for Safari.
  const googlePreparing = googleScriptState === 'idle' || googleScriptState === 'loading';

  const handleTriggerIcsDownload = async () => {
    if (icsBusy || !canExportCalendar) return;
    setIcsBusy(true);
    setCalendarFeedback(null);
    try {
      await downloadIcsFile(trip, items, { lang });
      if (mountedRef.current) setCalendarFeedback({ type: 'ics_done' });
    } catch {
      if (mountedRef.current) setCalendarFeedback({ type: 'ics_error' });
    } finally {
      if (mountedRef.current) setIcsBusy(false);
    }
  };

  const startGoogleCalendarSync = (mod) => {
    googleClickLockRef.current = true;
    const syncPromise = mod.syncTripToGoogleCalendar({
      trip,
      items,
      lang,
      onProgress: ({ completed, total }) => {
        if (!mountedRef.current) return;
        setCalendarFeedback({ type: 'google_progress', done: completed, total });
      }
    });

    setGoogleSyncing(true);
    setCalendarFeedback({ type: 'google_progress', done: 0, total: items.length });

    syncPromise
      .then((result) => {
        if (!mountedRef.current) return;
        setGoogleSyncTick((v) => v + 1);
        if (!result || result.reason === 'busy') return;
        if (result.ok) {
          setCalendarFeedback({
            type: 'google_done',
            mode: result.mode,
            url: result.calendarUrl
          });
          return;
        }
        switch (result.reason) {
          case 'cancelled':
            setCalendarFeedback({ type: 'google_cancelled' });
            break;
          case 'popup_blocked':
            setCalendarFeedback({ type: 'google_popup_blocked' });
            break;
          case 'offline':
            setCalendarFeedback({ type: 'google_offline' });
            break;
          case 'partial_failure':
            setCalendarFeedback({
              type: 'google_partial',
              done: result.completed ?? 0,
              total: result.total ?? items.length
            });
            break;
          case 'auth_expired':
            setCalendarFeedback({ type: 'google_auth_expired' });
            break;
          default:
            setCalendarFeedback({ type: 'google_unavailable' });
            break;
        }
      })
      .catch(() => {
        if (mountedRef.current) {
          setCalendarFeedback({ type: 'google_unavailable' });
        }
      })
      .finally(() => {
        googleClickLockRef.current = false;
        if (mountedRef.current) {
          setGoogleSyncing(false);
        }
      });
  };

  const handleGoogleCalendarClick = (event) => {
    if (event?.detail > 1) return;
    if (googleClickLockRef.current || googleSyncing || items.length === 0) return;

    const inApp = detectInAppBrowser();
    if (inApp.isInApp) {
      setShowCalendarModal(false);
      setCalendarFeedback(null);
      setInAppCalendarCap(inApp);
      return;
    }

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setCalendarFeedback({ type: 'google_offline' });
      return;
    }

    if (
      googleScriptState === 'error' ||
      !googleCalModuleRef.current ||
      !globalThis.window?.google?.accounts?.oauth2?.initTokenClient
    ) {
      googleClickLockRef.current = true;
      setGoogleScriptState('loading');
      setCalendarFeedback(null);
      import('../../lib/googleCalendar.js')
        .then(async (mod) => {
          googleCalModuleRef.current = mod;
          await mod.prepareGoogleCalendarAuth();
          googleClickLockRef.current = false;
          if (mountedRef.current) {
            setGoogleScriptState('ready');
            startGoogleCalendarSync(mod);
          }
        })
        .catch(() => {
          googleClickLockRef.current = false;
          if (mountedRef.current) {
            setGoogleScriptState('error');
            setCalendarFeedback({
              type:
                typeof navigator !== 'undefined' && navigator.onLine === false
                  ? 'google_offline'
                  : 'google_unavailable'
            });
          }
        });
      return;
    }

    startGoogleCalendarSync(googleCalModuleRef.current);
  };

  const handleToggleCheckItem = (id) => {
    if (typeof onTogglePacked === 'function') {
      onTogglePacked(id);
      return;
    }
    setLocalPackedItems((prev) =>
      prev.includes(id) ? prev.filter((i) => i !== id) : [...prev, id]
    );
  };

  const roadItems = [
    onToggleRain && {
      id: 'rain-mode',
      label: t('itinerary.toolbar.rainMode'),
      description: t('itinerary.tools.menu.rainDesc'),
      icon: CloudRain,
      active: rainMode,
      badge: rainMode ? t('itinerary.toolbar.active') : undefined,
      onSelect: handleToggleRainMode
    },
    onToggleTraffic && {
      id: 'traffic-mode',
      label: t('itinerary.toolbar.trafficMode'),
      description: t('itinerary.tools.menu.rushDesc'),
      icon: AlertTriangle,
      active: trafficMode,
      badge: trafficMode ? t('itinerary.toolbar.active') : undefined,
      onSelect: handleToggleTrafficMode
    }
  ].filter(Boolean);
  const prepareItems = [
    onOptimizeBudget && {
      id: 'optimize-budget',
      label: t('itinerary.toolbar.optimizeBudget'),
      description: t('itinerary.tools.menu.budgetDesc'),
      icon: Zap,
      onSelect: handleOpenBudgetOptimizer
    },
    {
      id: 'packing-checklist',
      label: t('itinerary.toolbar.packingList'),
      description: t('itinerary.tools.menu.packingDesc'),
      icon: Briefcase,
      onSelect: () => setShowChecklistModal(true)
    }
  ].filter(Boolean);
  const toolsMenuItems = [
    ...(roadItems.length > 0
      ? [{ type: 'heading', id: 'on-road', label: t('itinerary.tools.menu.onRoad') }, ...roadItems]
      : []),
    { type: 'heading', id: 'before-trip', label: t('itinerary.tools.menu.beforeTrip') },
    ...prepareItems
  ];

  return (
    <>
      <section
        className={cn(
          'relative flex h-full flex-col overflow-hidden rounded-3xl border border-vn-rule bg-vn-paper-hi shadow-card',
          className
        )}
        aria-label={t('itinerary.title')}
      >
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
                      'min-h-9 shrink-0 rounded-xl border px-3 py-1.5 text-xs font-semibold transition-colors active:scale-[0.98]',
                      isActive
                        ? 'border-vn-lacquer bg-vn-lacquer text-white'
                        : 'border-vn-rule bg-vn-paper text-vn-ink-2 hover:border-vn-ink-2 hover:text-vn-ink'
                    )}
                  >
                    {label}
                    <span
                      aria-hidden="true"
                      className={cn(
                        'ml-1.5 rounded-full px-1.5 py-0.5 text-xs font-semibold tabular-nums',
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
            <div className="flex shrink-0 items-center gap-1.5 max-[19em]:max-w-full max-[19em]:shrink max-[19em]:flex-wrap">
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
                aria-busy={exportingPdf || undefined}
                className="inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-vn-lacquer-soft bg-vn-lacquer/10 px-3 py-1.5 text-xs font-semibold text-vn-lacquer-deep transition-colors hover:bg-vn-lacquer/15 active:scale-[0.98]"
              >
                {exportingPdf ? (
                  <Loader2 className="h-3.5 w-3.5 motion-safe:animate-spin" aria-hidden="true" />
                ) : (
                  <Calendar className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span className="hidden sm:inline">{t('itinerary.toolbar.exportCalendar')}</span>
              </button>

              <OverflowMenu
                items={toolsMenuItems}
                label={t('itinerary.toolbar.moreTools')}
                triggerLabel={t('itinerary.panel.tools')}
                triggerIcon={SlidersHorizontal}
                indicator={rainMode || trafficMode}
                menuClassName="w-80"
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
                <span className="font-display font-semibold text-vn-ink">
                  {formatDayLabel(lang, activeDay)}
                  <span className="ml-1.5 font-sans font-normal text-vn-muted">
                    · {t('itinerary.stops', { count: dayItems.length })}
                  </span>
                </span>
                <span className="text-xs text-vn-muted tabular-nums">
                  {t('itinerary.panel.dayCounts', {
                    accepted: acceptedCount,
                    visited: visitedCount,
                    total: dayItems.length
                  })}
                </span>
              </div>

              {/* Thông báo trạng thái khi đang bật chế độ Mưa / Kẹt xe */}
              {rainMode ? (
                <div className="mx-4 mt-2 flex items-center justify-between gap-2 rounded-xl border border-sky-200 bg-sky-50 px-3 py-1.5 text-sm text-sky-900">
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
                <div className="mx-4 mt-2 flex items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-1.5 text-sm text-amber-900">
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
              {/* relative: the screen-reader-only texts inside stay in this scroller. Without it they stretch
                  the clipped panel, which then scrolls on focus and leaves the page blank. */}
              <div ref={timelineRef} className="scrollbar-thin relative flex-1 overflow-y-auto px-4 pb-28 pt-3">
                {routeTargets.length > 1 && (
                  <div className="mb-2.5 flex items-center gap-x-1">
                    {mapsLink(
                      directions(
                        routeTargets[routeTargets.length - 1],
                        routeTargets[0],
                        routeTargets.slice(1, -1)
                      ),
                      'trip.route.day',
                      '-ml-2 shrink-0 max-w-[75%]',
                      routeTargets.length - 2 > MAX_MAPS_WAYPOINTS ? dayRouteLimitId : undefined
                    )}
                    {routeTargets.length - 2 > MAX_MAPS_WAYPOINTS && (
                      <span id={dayRouteLimitId} className="min-w-0 text-xs leading-tight text-vn-ink-2">
                        {t('trip.route.limit')}
                      </span>
                    )}
                  </div>
                )}
                <div className="relative">
                  <motion.div
                    aria-hidden="true"
                    variants={ROUTE_LINE}
                    initial={drawRoute ? 'hidden' : false}
                    animate="visible"
                    className="pointer-events-none absolute bottom-5 left-[15px] top-4 z-0 hidden w-px origin-top bg-vn-rule sm:block"
                  />

                  {dayItems.length === 0 ? (
                    <div className="rounded-2xl border border-dashed border-vn-rule bg-vn-paper px-4 py-8 text-center">
                      <p className="text-xs font-semibold text-vn-ink-2">{t('itinerary.noStops')}</p>
                      <p className="mx-auto mt-1 max-w-xs text-sm text-vn-muted">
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
                            className="absolute left-[7px] top-4 z-10 hidden h-4 w-4 place-items-center rounded-full border-2 border-vn-paper-hi bg-vn-ink sm:grid"
                          >
                            <span className="h-1.5 w-1.5 rotate-45 bg-vn-paper-hi" />
                          </span>
                          <div className="rounded-2xl border border-vn-rule bg-vn-paper px-3 py-2.5 sm:px-3.5">
                            <div className="flex flex-wrap items-center justify-between gap-x-1 gap-y-2">
                              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                                <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-xs font-semibold text-vn-ink">
                                  <MapPin className="h-3.5 w-3.5 shrink-0 text-vn-lacquer" aria-hidden="true" />
                                  <span>{t('trip.anchor.startTitle', { day: activeDay })}</span>
                                </span>
                                {start?.source === 'prev_day_end' ? (
                                  <span className="rounded-md bg-amber-100 px-1.5 py-0.5 text-xs font-medium text-amber-900">
                                    {t('trip.anchor.sourcePrevDayEnd', { day: activeDay - 1 })}
                                  </span>
                                ) : start?.source === 'custom' ? (
                                  <span className="rounded-md bg-vn-lacquer/10 px-1.5 py-0.5 text-xs font-medium text-vn-lacquer-deep">
                                    {t('trip.anchor.sourceCustom')}
                                  </span>
                                ) : start?.source === 'trip_start' && Number(activeDay) > 1 ? (
                                  <span className="rounded-md bg-vn-paper-2 px-1.5 py-0.5 text-xs font-medium text-vn-ink-2">
                                    {t('trip.anchor.sourceTripStart')}
                                  </span>
                                ) : null}
                              </div>

                              {canEditAnchors ? (
                                <div className="flex shrink-0 flex-wrap items-center gap-1 max-[19em]:shrink sm:gap-1.5">
                                  <button
                                    type="button"
                                    onClick={handleQuickGpsStart}
                                    disabled={anchorGpsLoading}
                                    className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-vn-rule bg-vn-paper-hi px-2 py-1 text-xs font-semibold text-vn-lacquer-deep transition-colors hover:border-vn-lacquer-soft hover:bg-vn-lacquer/5 disabled:opacity-60"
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
                                    className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-vn-rule bg-vn-paper-hi px-2 py-1 text-xs font-semibold text-vn-ink-2 transition-colors hover:border-vn-lacquer-soft hover:text-vn-ink"
                                  >
                                    <Edit2 className="h-3 w-3" aria-hidden="true" />
                                    <span>{start ? t('trip.anchor.editBtn') : t('trip.anchor.setStartBtn')}</span>
                                  </button>
                                </div>
                              ) : null}
                            </div>
                            <p
                              title={start ? start.label || t('trip.anchor.pinnedOnMap') : undefined}
                              className="mt-1 truncate text-xs text-vn-ink-2"
                            >
                              {start
                                ? start.label || t('trip.anchor.pinnedOnMap')
                                : t('trip.anchor.missingStartHint')}
                            </p>
                            {anchorGpsNotice ? (
                              <p role="status" className="mt-1.5 text-sm font-medium text-amber-800">
                                {anchorGpsNotice}
                              </p>
                            ) : null}
                          </div>
                        </div>
                      )}

                      {(() => {
                        const nextDayStopIdx = dayItems.findIndex((stopItem) => !stopItem.visited);
                        return dayItems.map((item, index) => {
                      const key = `${item.day_number}-${item.order_index}`;
                      const position = entries.findIndex(entry => entry.kind === 'stop' && entry.index === index);
                      const previous = entries[position - 1];
                      const leg = route?.legs[position - 1];
                      const transit = routeLegTransit(item.transit_info, leg, mode);
                      const stopOrder = Number.isFinite(Number(item.order_index)) && item.order_index !== '' && item.order_index !== null
                        ? Math.trunc(Number(item.order_index))
                        : index + 1;
                      const stopStatus = item.visited ? 'visited' : index === nextDayStopIdx ? 'next' : 'upcoming';
                      const stopTone = getStopPinTone(stopStatus);
                      const rainOutlook = showsRainLine(item) ? rainOutlookOf(item) : null;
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
                              {previous && (() => {
                                const legStatus = dayLegStatuses[position - 1] || 'upcoming';
                                const badgeColor = ROUTE_STATE_COLORS[legStatus] || ROUTE_STATE_COLORS.upcoming;
                                return (
                                  <button type="button" className="trip-leg-badge relative z-10 min-h-6 min-w-6 focus-visible:outline"
                                    style={{ backgroundColor: badgeColor }}
                                    onClick={() => setHighlight({ day: activeDay, index: position - 1 })}>
                                    <span aria-hidden="true">{legBadgeLabel(legStatus, position)}</span>
                                    <span className="sr-only">{t('trip.route.leg', { n: position })}</span>
                                  </button>
                                );
                              })()}
                              {mode === 'self_drive' || item.transit_info?.mode === 'self_drive' ? (
                            <div className="relative my-2 flex items-center py-0.5 sm:pl-10">
                              <span className="absolute left-4 top-1/2 hidden h-px w-4 bg-vn-rule sm:block" aria-hidden="true" />
                              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border border-vn-rule/80 bg-vn-paper px-3 py-1.5 text-xs text-vn-ink-2">
                                <span className="inline-flex items-center gap-1.5 font-medium text-vn-ink">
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
                                {item.transit_info?.is_rush_hour ? (
                                  <span className="inline-flex items-center gap-1 rounded-md bg-amber-100 px-1.5 py-0.5 text-xs font-medium text-amber-900">
                                    <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                                    {t('itinerary.transit.rushTag')}
                                  </span>
                                ) : null}
                              </div>
                            </div>
                          ) : <TransitConnector transit={transit} memberCount={memberCount} />}
                            </div>
                          )}
                          {isOpenRushLeg(item, index) ? (
                            <RushLegHint
                              item={item}
                              moves={rushMoves}
                              legCount={openRushLegCount}
                              busy={adaptiveBusy}
                              onApply={() => setDayTraffic(true)}
                            />
                          ) : null}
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
                              data-stop-order-badge={stopOrder}
                              className="mb-1.5 mr-1.5 inline-grid h-6 min-w-6 place-items-center rounded-full border-2 border-vn-paper-hi px-1 text-xs font-semibold leading-none text-white shadow-sm sm:absolute sm:left-[3px] sm:top-4 sm:z-10 sm:mb-0 sm:mr-0"
                              style={{ backgroundColor: stopTone }}
                            >
                              {stopOrder}
                            </span>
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
                              notice={showsRainLine(item) ? (
                                <RainNotice
                                  loading={forecast.status === 'loading'}
                                  outlook={rainOutlook}
                                  time={rainOutlook?.rain ? outlookTime(rainOutlook) : ''}
                                  placeName={item.place_name}
                                  onSwap={() => openRainModal(item.order_index)}
                                />
                              ) : null}
                            />
                          </motion.div>
                        </div>
                      );
                    });
                      })()}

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
                                {(() => {
                                  const returnLegStatus = dayLegStatuses[returnLegIdx] || 'upcoming';
                                  const returnBadgeColor = ROUTE_STATE_COLORS[returnLegStatus] || ROUTE_STATE_COLORS.upcoming;
                                  return (
                                    <button
                                      type="button"
                                      className="trip-leg-badge relative z-10 min-h-6 min-w-6 focus-visible:outline"
                                      style={{ backgroundColor: returnBadgeColor }}
                                      onClick={() => setHighlight({ day: activeDay, index: returnLegIdx })}
                                    >
                                      <span aria-hidden="true">{legBadgeLabel(returnLegStatus, returnPosition)}</span>
                                      <span className="sr-only">{t('trip.route.leg', { n: returnPosition })}</span>
                                    </button>
                                  );
                                })()}
                                {mode === 'self_drive' || returnTransit?.mode === 'self_drive' ? (
                                  <div className="relative my-2 flex items-center py-0.5 sm:pl-10">
                                    <span className="absolute left-4 top-1/2 hidden h-px w-4 bg-vn-rule sm:block" aria-hidden="true" />
                                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border border-vn-rule/80 bg-vn-paper px-3 py-1.5 text-xs text-vn-ink-2">
                                      <span className="inline-flex items-center gap-1.5 font-medium text-vn-ink">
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
                                    className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-800 transition-colors hover:bg-emerald-100"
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
                                className="absolute left-[7px] top-4 z-10 hidden h-4 w-4 place-items-center rounded-full border-2 border-vn-paper-hi bg-vn-jade-ink sm:grid"
                              >
                                <span className="h-1.5 w-1.5 bg-white" />
                              </span>
                              <div className="rounded-2xl border border-vn-jade-soft/70 bg-vn-jade-soft/15 px-4 py-3">
                                <div className="flex flex-wrap items-start justify-between gap-2">
                                  <div className="min-w-0 flex-1">
                                    <p className="inline-flex items-center gap-1.5 text-xs font-semibold text-vn-jade-ink">
                                      <Flag className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                      <span>
                                        {isReturnToStart
                                          ? t('trip.anchor.returnStartTitle')
                                          : t('trip.anchor.endTitle', { day: activeDay })}
                                      </span>
                                    </p>
                                    <p
                                      title={end.label || t('trip.anchor.pinnedOnMap')}
                                      className="mt-0.5 truncate text-xs font-medium text-vn-ink"
                                    >
                                      {end.label || t('trip.anchor.pinnedOnMap')}
                                    </p>
                                    {Number(activeDay) < dayCount ? (
                                      <p className="mt-1 text-sm text-vn-ink-2">
                                        {t('trip.anchor.nextDayCarryHint', { nextDay: Number(activeDay) + 1 })}
                                      </p>
                                    ) : null}
                                  </div>

                                  {canEditAnchors ? (
                                    <div className="flex items-center gap-1.5">
                                      <button
                                        type="button"
                                        onClick={() => setAnchorModal({ mode: 'end', day: activeDay })}
                                        className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-vn-rule bg-vn-paper-hi px-2 py-1 text-xs font-semibold text-vn-ink-2 transition-colors hover:border-vn-lacquer-soft hover:text-vn-ink"
                                      >
                                        <Edit2 className="h-3 w-3" aria-hidden="true" />
                                        <span>{t('trip.anchor.editBtn')}</span>
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => onClearDayEnd?.(activeDay)}
                                        aria-label={t('trip.anchor.clearEndBtn')}
                                        className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-vn-rule bg-vn-paper-hi px-2 py-1 text-xs font-semibold text-rose-700 transition-colors hover:bg-rose-50"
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
                            <p className="text-sm font-semibold text-vn-ink">
                              {t('trip.anchor.endPromptTitle', { day: activeDay })}
                            </p>
                            <p className="mt-0.5 text-sm text-vn-muted">
                              {t('trip.anchor.endPromptBody')}
                            </p>
                            <div className="mt-2.5 flex flex-wrap gap-2">
                              {start ? (
                                <button
                                  type="button"
                                  onClick={() => onSetDayEnd?.(activeDay, { mode: 'return_start', visited: false })}
                                  className="inline-flex min-h-9 items-center gap-1.5 rounded-xl bg-vn-jade-ink px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:brightness-110"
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
                {forecast.status === 'ready' && dayItems.some((stop) => showsRainLine(stop) && rainOutlookOf(stop)) ? (
                  <ForecastCredit className="mt-4 text-xs text-vn-muted sm:pl-10" />
                ) : null}
                {timelineEnd}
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
          <div className="rounded-xl border border-sky-200 bg-sky-50 p-3 text-sm text-sky-950">
            {allDayVisited ? (
              <p className="font-medium">{t('itinerary.budget.allVisitedDay')}</p>
            ) : rainTargetStop ? (
              <p>
                {t('itinerary.panel.rainOutdoorAffected')}{' '}
                <strong className="font-semibold">
                  {rainTargetStop.place_name}
                </strong>
                {rainTargetStop.district ? ` (${rainTargetStop.district})` : ''}.{' '}
                {rainTargetOutlook?.rain ? `${t('itinerary.tools.rain.wet', { time: outlookTime(rainTargetOutlook) })}. ` : ''}
                {t(mode === 'self_drive' ? 'itinerary.panel.selfDriveRain' : 'itinerary.panel.rainOutdoorHint')}
              </p>
            ) : hasOnlyVisitedOutdoor ? (
              <p>{t('itinerary.rain.allVisitedError')}</p>
            ) : !hasUnvisitedTransitLeg ? (
              <p>{t('itinerary.rain.noTransitLegs')}</p>
            ) : (
              <p>{t(mode === 'self_drive' ? 'itinerary.panel.selfDriveRain' : 'itinerary.panel.rainAllIndoor')}</p>
            )}
            {!rainMode && hasUnvisitedTransitLeg ? (
              <p className="mt-2 font-medium tabular-nums">
                {mode === 'self_drive'
                  ? t('itinerary.tools.rain.ridesOwn')
                  : t('itinerary.tools.rain.rides', {
                      before: formatVnd(rainRideCost.before, lang).replace(/\s/g, '\xa0'),
                      after: formatVnd(rainRideCost.after, lang).replace(/\s/g, '\xa0')
                    })}
              </p>
            ) : null}
            {rainTargetOutlook ? <ForecastCredit className="mt-2 text-xs text-sky-900" /> : null}
          </div>

          {rainTargetStop ? (
            <div className="space-y-2">
              <p className="text-xs font-semibold text-vn-ink-2">
                {t('itinerary.panel.rainSwapHeading')}
              </p>
              {alternativesLoading ? (
                <p className="rounded-xl border border-vn-rule bg-vn-paper px-3 py-4 text-center text-xs text-vn-muted">
                  {t('itinerary.rain.loadingAlternatives')}
                </p>
              ) : alternativesFailed ? (
                <LoadError onRetry={retryAlternatives} />
              ) : rainAlternatives.length === 0 ? (
                <p className="rounded-xl border border-vn-rule bg-vn-paper px-3 py-4 text-center text-sm text-vn-muted">
                  {t('itinerary.rain.noAlternatives')}
                </p>
              ) : (
                rainAlternatives.map((alt) => (
                  <button
                    key={alt.place_id}
                    type="button"
                    disabled={adaptiveBusy}
                    onClick={() => handleSelectRainAlternative(alt)}
                    className="flex w-full items-center justify-between gap-3 rounded-xl border border-vn-rule bg-vn-paper-hi p-3 text-left transition-colors hover:border-vn-lacquer-soft hover:bg-vn-paper disabled:cursor-wait disabled:opacity-50"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold text-vn-ink">
                        {alt.place_name}{' '}
                        <span className="font-medium text-amber-800">★ {alt.editorial_score}</span>
                      </p>
                      <p className="mt-0.5 truncate text-xs text-vn-muted">
                        {alt.address} · {altDistanceNote(alt)} · {t('itinerary.adaptive.indoor')}
                      </p>
                    </div>
                    <span className="shrink-0 text-xs font-semibold text-vn-lacquer-deep tabular-nums">
                      {formatVnd(alt.estimated_cost, lang)}
                    </span>
                  </button>
                ))
              )}
            </div>
          ) : null}

          {rainMode ? null : (
            <div className="border-t border-vn-rule/70 pt-3">
              <button
                type="button"
                disabled={allDayVisited || !hasUnvisitedTransitLeg || adaptiveBusy}
                onClick={handleKeepOriginalRain}
                className="btn-primary w-full !py-2.5 text-xs disabled:cursor-not-allowed disabled:opacity-50"
              >
                <CloudRain className="h-4 w-4" aria-hidden="true" />
                <span>{t(mode === 'self_drive' ? 'itinerary.panel.keepSelfDrive' : 'itinerary.panel.rainKeepBtn')}</span>
              </button>
            </div>
          )}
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
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
            {rushTargetLeg ? (
              <>
                <p className="font-medium">
                  {rushTargetLeg.fromStop?.place_name} → {rushTargetLeg.targetStop?.place_name}
                  {rushTargetLeg.targetStop?.time_slot || rushTargetLeg.targetStop?.start_time
                    ? ` (${rushTargetLeg.targetStop.time_slot || rushTargetLeg.targetStop.start_time})`
                    : ''}
                </p>
                <p className="mt-1 text-amber-900">{t('itinerary.panel.trafficDelayHint')}</p>
                {rushMoves.length > 0 ? (
                  <>
                    <p className="mt-2 font-medium">
                      {t('itinerary.tools.rush.previewHeading', { min: RUSH_HOUR_BUFFER_MIN })}
                    </p>
                    <ul className="mt-1 space-y-0.5 tabular-nums">
                      {rushMoves.map((move) => (
                        <li key={move.orderIndex}>{move.name}: {move.from} → {move.to}</li>
                      ))}
                    </ul>
                  </>
                ) : (
                  <p className="mt-1">{t('itinerary.tools.rush.noMove')}</p>
                )}
              </>
            ) : (
              <p className="font-medium text-amber-900">
                {t('itinerary.panel.trafficNoRushLeg')}
              </p>
            )}
            {allDayVisited ? (
              <p className="mt-2 font-medium text-amber-950">
                {t('itinerary.budget.allVisitedDay')}
              </p>
            ) : null}
          </div>

          {rushTargetLeg && !allDayVisited && (
            <div className="space-y-2">
              <p className="text-xs font-semibold text-vn-ink-2">
                {t('itinerary.panel.trafficSwapHeading')}
              </p>
              {alternativesLoading ? (
                <p role="status" className="rounded-xl border border-vn-rule bg-vn-paper px-3 py-4 text-center text-sm text-vn-muted">
                  {t('itinerary.adaptive.searching')}
                </p>
              ) : alternativesFailed ? (
                <LoadError onRetry={retryAlternatives} />
              ) : rushAlternatives.length === 0 ? (
                <p role="status" className="rounded-xl border border-vn-rule bg-vn-paper px-3 py-4 text-center text-sm text-vn-muted">
                  {t('itinerary.traffic.noAlternatives')}
                </p>
              ) : null}
              {rushAlternatives.map((alt) => (
                <button
                  key={alt.place_id}
                  type="button"
                  disabled={allDayVisited || adaptiveBusy}
                  onClick={() => handleSelectRushAlternative(alt)}
                  className="flex w-full items-center justify-between gap-3 rounded-xl border border-vn-rule bg-vn-paper-hi p-3 text-left transition-colors hover:border-vn-lacquer-soft hover:bg-vn-paper disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-vn-ink">
                      {alt.place_name}{' '}
                      <span className="font-medium text-amber-800">★ {alt.editorial_score}</span>
                    </p>
                    <p className="mt-0.5 truncate text-xs text-vn-muted">
                      {alt.address} · {altDistanceNote(alt, true)}
                    </p>
                  </div>
                  <span className="shrink-0 text-xs font-semibold text-vn-lacquer-deep tabular-nums">
                    {formatVnd(alt.estimated_cost, lang)}
                  </span>
                </button>
              ))}
            </div>
          )}

          <div className="border-t border-vn-rule/70 pt-3">
            <button
              type="button"
              disabled={allDayVisited || !hasUnvisitedTransitLeg || !rushTargetLeg || adaptiveBusy}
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
          <button
            type="button"
            onClick={() => setShowBudgetModal(false)}
            className="btn-secondary !px-4 !py-2 text-xs"
          >
            {t('itinerary.panel.keepOriginal')}
          </button>
        }
      >
        <BudgetToolBody
          status={dayBudgetStatus({
            tripBudget: budget?.total_budget ?? trip?.budget,
            dayCount,
            dayEstimated: dayTotalEstimated,
            tripEstimated: budget?.total_estimated ?? null
          })}
          day={activeDay}
          estimated={dayTotalEstimated}
          memberCount={memberCount}
          loading={alternativesLoading}
          failed={alternativesFailed}
          onRetry={retryAlternatives}
          plans={budgetPlans}
          noSavingReason={explainNoSavings(dayItems, currentAlternatives.targets)}
          busy={adaptiveBusy}
          distanceNote={altDistanceNote}
          onChoose={handleSelectBudgetChoice}
        />
      </Modal>

      {/* MODAL XUẤT LỊCH / PDF & GOOGLE CALENDAR (.ICS) */}
      <Modal
        open={showCalendarModal}
        onClose={() => {
          setShowCalendarModal(false);
          if (!googleSyncing) {
            setCalendarFeedback(null);
          }
        }}
        title={t('itinerary.toolbar.exportCalendar')}
        className="max-w-md"
      >
        <div className="space-y-4">
          {onExportPdf ? (
            <div>
              <p className="text-sm leading-relaxed text-vn-ink-2">{t('pdf.modal.cardDesc')}</p>
              <button
                type="button"
                onClick={(event) => {
                  if (event.detail > 1) return; // A double click must not print twice.
                  // Close first: the in-app-browser help dialog must not stack on top of this one.
                  setShowCalendarModal(false);
                  setCalendarFeedback(null);
                  onExportPdf();
                }}
                disabled={exportingPdf || items.length === 0}
                className="btn-secondary mt-3 w-full !py-2.5 text-xs disabled:cursor-not-allowed disabled:opacity-50"
              >
                {exportingPdf ? (
                  <Loader2 className="h-4 w-4 motion-safe:animate-spin" aria-hidden="true" />
                ) : (
                  <FileDown className="h-4 w-4 text-vn-lacquer-deep" aria-hidden="true" />
                )}
                <span>
                  {exportingPdf ? t('pdf.modal.preparing') : t('pdf.modal.downloadBtn')}
                </span>
              </button>
            </div>
          ) : null}

          <div className={cn(onExportPdf && 'border-t border-vn-rule/80 pt-3.5', 'space-y-3')}>
            <p className="text-sm leading-relaxed text-vn-ink-2">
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
            <p className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
              {t('itinerary.panel.calendarNoDateNotice')}
            </p>
          ) : null}

          {calendarFeedback?.type === 'ics_done' ? (
            <p
              role="status"
              className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm font-semibold text-emerald-800"
            >
              {t('itinerary.panel.calendarDownloaded')}
            </p>
          ) : null}

          {calendarFeedback?.type === 'google_progress' ? (
            <p
              role="status"
              className="rounded-xl border border-vn-rule bg-vn-paper p-3 text-sm font-medium tabular-nums text-vn-ink-2"
            >
              {t('itinerary.panel.calendarGoogleProgress', {
                done: calendarFeedback.done,
                total: calendarFeedback.total
              })}
            </p>
          ) : null}

          {calendarFeedback?.type === 'google_done' ? (
            <div
              role="status"
              className="space-y-1.5 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs font-semibold text-emerald-800"
            >
              <p>
                {calendarFeedback.mode === 'updated'
                  ? t('itinerary.panel.calendarGoogleUpdated')
                  : t('itinerary.panel.calendarGoogleAdded')}
              </p>
              {calendarFeedback.url ? (
                <a
                  href={calendarFeedback.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-6 items-center gap-1 underline underline-offset-2 hover:text-emerald-950"
                >
                  <span>{t('itinerary.panel.calendarGoogleOpenDay')}</span>
                  <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
                </a>
              ) : null}
            </div>
          ) : null}

          {calendarFeedback?.type === 'google_cancelled' ? (
            <p
              role="status"
              className="rounded-xl border border-vn-rule bg-vn-paper p-3 text-sm text-vn-ink-2"
            >
              {t('itinerary.panel.calendarGoogleCancelled')}
            </p>
          ) : null}

          {calendarFeedback?.type === 'google_popup_blocked' ? (
            <p
              role="alert"
              className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm font-medium text-amber-950"
            >
              {t('itinerary.panel.calendarGooglePopupBlocked')}
            </p>
          ) : null}

          {calendarFeedback?.type === 'google_offline' ? (
            <p
              role="alert"
              className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm font-semibold text-rose-800"
            >
              {t('itinerary.panel.calendarGoogleOffline')}
            </p>
          ) : null}

          {calendarFeedback?.type === 'google_partial' ? (
            <p
              role="alert"
              className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm font-semibold tabular-nums text-amber-950"
            >
              {t('itinerary.panel.calendarGooglePartial', {
                done: calendarFeedback.done,
                total: calendarFeedback.total
              })}
            </p>
          ) : null}

          {calendarFeedback?.type === 'google_auth_expired' ? (
            <p
              role="alert"
              className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm font-medium text-amber-950"
            >
              {t('itinerary.panel.calendarGoogleAuthExpired')}
            </p>
          ) : null}

          {calendarFeedback?.type === 'google_unavailable' ? (
            <p
              role="alert"
              className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm font-semibold text-rose-800"
            >
              {t('itinerary.panel.calendarGoogleUnavailable')}
            </p>
          ) : null}

          {calendarFeedback?.type === 'ics_error' ? (
            <p
              role="alert"
              className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm font-semibold text-rose-800"
            >
              {t('itinerary.panel.calendarError')}
            </p>
          ) : null}

          <div className="flex flex-col gap-2">
            {hasGoogleSignIn ? (
              <button
                type="button"
                onClick={handleGoogleCalendarClick}
                disabled={googlePreparing || googleSyncing || items.length === 0}
                className="btn-primary w-full !py-2.5 text-xs disabled:cursor-not-allowed disabled:opacity-50"
              >
                {googlePreparing || googleSyncing ? (
                  <Loader2 className="h-4 w-4 motion-safe:animate-spin" aria-hidden="true" />
                ) : (
                  <Calendar className="h-4 w-4" aria-hidden="true" />
                )}
                <span>
                  {googlePreparing
                    ? t('itinerary.panel.calendarGooglePreparing')
                    : hasGoogleCalendarSynced
                      ? t('itinerary.panel.calendarGoogleUpdateBtn')
                      : t('itinerary.panel.calendarGoogleAddBtn')}
                </span>
              </button>
            ) : null}

            <button
              type="button"
              onClick={handleTriggerIcsDownload}
              disabled={icsBusy || !canExportCalendar}
              className="btn-secondary w-full !py-2.5 text-xs disabled:cursor-not-allowed disabled:opacity-50"
            >
              {icsBusy ? (
                <Loader2 className="h-4 w-4 motion-safe:animate-spin" aria-hidden="true" />
              ) : (
                <FileDown className="h-4 w-4 text-vn-lacquer-deep" aria-hidden="true" />
              )}
              <span>{t('itinerary.panel.calendarDownloadBtn')}</span>
            </button>
          </div>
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
        <PackingList
          trip={trip}
          items={items}
          checked={checkedItems}
          rainDate={firstRainyTripDate(forecast.forecast, resolveTripStartDate(trip), dayCount)}
          onToggle={handleToggleCheckItem}
        />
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

      {inAppCalendarCap ? (
        <Suspense fallback={null}>
          <InAppPrintHelpModal
            open={Boolean(inAppCalendarCap)}
            capability={inAppCalendarCap}
            feature="calendar"
            onClose={() => setInAppCalendarCap(null)}
          />
        </Suspense>
      ) : null}

      {returnRideOpen && end && activeReturnLeg ? (
        <RidePickerModal
          stop={{
            place_id: `day-${activeDay}-end`,
            place_name: end.label || t('trip.route.end'),
            address: end.label || '',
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
