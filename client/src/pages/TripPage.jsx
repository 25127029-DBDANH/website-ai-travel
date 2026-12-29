import {
  AlertCircle,
  CalendarDays,
  Camera,
  Compass,
  Copy,
  FileDown,
  Loader2,
  MapPin,
  Share2,
  Wallet
} from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import ExpenseTrackerView from '../components/companion/ExpenseTrackerView.jsx';
import LiveCompanionView from '../components/companion/LiveCompanionView.jsx';
import TripReminders from '../components/companion/TripReminders.jsx';
import TripRecapModal from '../components/companion/TripRecapModal.jsx';
import ItineraryPanel from '../components/itinerary/ItineraryPanel.jsx';
import OverflowMenu from '../components/itinerary/OverflowMenu.jsx';
import Modal from '../components/Modal.jsx';
import OfflineSavedBanner from '../components/OfflineSavedBanner.jsx';
import SaveTripPrompt from '../components/SaveTripPrompt.jsx';
import ShareDialog from '../components/ShareDialog.jsx';
import SiteHeader from '../components/SiteHeader.jsx';
import Toast from '../components/Toast.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { useEntitlements } from '../context/EntitlementsContext.jsx';
import { useAiModelName } from '../context/NotificationContext.jsx';
import { SwapOptionsProvider } from '../context/SwapOptionsContext.jsx';
import { useI18n } from '../i18n/I18nContext.jsx';
import { api, ApiError, isBackendEnabled } from '../lib/api.js';
import { isPlanLimitError } from '../lib/billing.js';
import { cn } from '../lib/cn.js';
import { translateApiError } from '../lib/errors.js';
import { OFFLINE_PURGE_SIGNAL_KEY } from '../lib/offlineScope.js';
import {
  adjustBudgetWithDayAnchors,
  applyDayAnchorsToItems,
  clearLegacyDayAnchors,
  computeReturnLegs,
  readDayAnchors,
  resolveAllDayAnchors,
  sanitizeDayAnchors
} from '../lib/dayAnchors.js';
import { useAddressedDayAnchors } from '../lib/anchorLabels.js';
import { formatVnd } from '../lib/format.js';
import {
  clampAnchorTransit,
  normalizeCompanion,
  planLegacyAnchorMigration,
  togglePacked
} from '../lib/tripCompanion.js';
import { getSummaryProgressState } from '../lib/tripSummary.js';

// An optional card: if its chunk fails to load, the trip page simply goes without it.
const TripFeedbackPrompt = lazy(() =>
  import('../components/feedback/TripFeedbackPrompt.jsx').catch(() => ({ default: () => null }))
);
const InAppPrintHelpModal = lazy(() =>
  import('../components/print/InAppPrintHelpModal.jsx').catch(() => ({ default: () => null }))
);

let LoadedTripPrintSheet = null;
function loadTripPrintSheetModule() {
  if (LoadedTripPrintSheet) return Promise.resolve(LoadedTripPrintSheet);
  return import('../components/print/TripPrintSheet.jsx')
    .then((m) => {
      LoadedTripPrintSheet = m?.default || null;
      return LoadedTripPrintSheet;
    })
    .catch(() => null);
}

const EMPTY_COMPANION = normalizeCompanion(null);

function PageShell({ children }) {
  return (
    <div className="min-h-screen bg-vn-paper">
      <SiteHeader />
      <main className="mx-auto w-full max-w-[1400px] px-3 pb-8 pt-4 sm:px-5 lg:px-8 lg:pt-6">
        {children}
      </main>
    </div>
  );
}

function LoadingState() {
  const { t } = useI18n();
  return (
    <PageShell>
      <div className="mb-4 h-6 w-56 animate-pulse rounded-lg bg-vn-paper-2" />
      <div className="grid h-[65vh] place-items-center rounded-3xl border border-vn-rule bg-vn-paper-hi shadow-card">
        <div className="flex flex-col items-center gap-2 text-xs font-medium text-vn-muted">
          <Loader2 className="h-6 w-6 animate-spin text-vn-lacquer" aria-hidden="true" />
          {t('itinerary.loading')}
        </div>
      </div>
    </PageShell>
  );
}

export default function TripPage() {
  const { id } = useParams();
  const { lang, t } = useI18n();
  const { user } = useAuth();
  const { refreshEntitlements } = useEntitlements();
  const aiModel = useAiModelName();
  const location = useLocation();
  const navigate = useNavigate();

  const [trip, setTrip] = useState(null);
  const [items, setItems] = useState([]);
  const [budget, setBudget] = useState(null);
  const [offlineMeta, setOfflineMeta] = useState(null);
  const [refreshingOffline, setRefreshingOffline] = useState(false);
  const [printMounted, setPrintMounted] = useState(false);
  const [printEagerImages, setPrintEagerImages] = useState(false);
  const [exportingPdf, setExportingPdf] = useState(false);
  const [inAppPrintCap, setInAppPrintCap] = useState(null);
  // T-218: expenses, day anchors and packing are stored with the trip on the backend.
  const [companion, setCompanion] = useState(EMPTY_COMPANION);
  const [companionReady, setCompanionReady] = useState(false);
  const dayAnchors = companion.anchors;
  const [activeDay, setActiveDay] = useState(1);
  const [loading, setLoading] = useState(true);
  const [swappingKey, setSwappingKey] = useState(null);
  const [toast, setToast] = useState(null);
  const [notFound, setNotFound] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [shareOpen, setShareOpen] = useState(false);
  const [duplicating, setDuplicating] = useState(false);

  // Chế độ xem: 'itinerary' | 'live' | 'expense'. T-213 bỏ tab "Tổng kết" (thông tin đã có ở các tab trước).
  const [viewMode, setViewMode] = useState('itinerary');
  const [showRecapModal, setShowRecapModal] = useState(false);
  const [confirmVisitedStop, setConfirmVisitedStop] = useState(null);

  const requestIdRef = useRef(0);
  const aiNoticeHandledRef = useRef(false);
  const tRef = useRef(t);
  tRef.current = t;
  const idRef = useRef(id);
  idRef.current = id;
  const offlineMetaRef = useRef(null);
  offlineMetaRef.current = offlineMeta;
  const printRootRef = useRef(null);
  const prevUserIdRef = useRef(user?.id ?? null);
  const companionRef = useRef(EMPTY_COMPANION);
  const companionQueueRef = useRef(Promise.resolve());
  const canPersistCompanionRef = useRef(false);

  const isOfflineWriteBlocked = useCallback(() => {
    if (!isBackendEnabled()) return false;
    return (
      Boolean(offlineMetaRef.current?.fromCache) ||
      (typeof navigator !== 'undefined' && navigator.onLine === false)
    );
  }, []);

  // Saves run one after another so an older PATCH never lands after a newer one.
  const persistCompanion = useCallback((patch, rollbackSnapshot = null) => {
    if (!canPersistCompanionRef.current) return Promise.resolve(false);
    const tripId = idRef.current;
    const run = companionQueueRef.current.then(async () => {
      try {
        const res = await api.updateTripCompanion(tripId, patch);
        if (tripId === idRef.current && res?.budget_summary) setBudget(res.budget_summary);
        return true;
      } catch {
        if (tripId === idRef.current) {
          if (rollbackSnapshot) {
            companionRef.current = rollbackSnapshot;
            setCompanion(rollbackSnapshot);
          }
          setToast({ message: tRef.current('trip.companion.saveError'), tone: 'error' });
        }
        return false;
      }
    });
    companionQueueRef.current = run;
    return run;
  }, []);

  const updateCompanion = useCallback(
    (section, updater) => {
      if (canPersistCompanionRef.current && isOfflineWriteBlocked()) {
        setToast({ message: tRef.current('offline.needNetworkAction'), tone: 'error' });
        return Promise.resolve(false);
      }
      const prevSnapshot = companionRef.current;
      const prevValue = prevSnapshot[section];
      const nextValue = typeof updater === 'function' ? updater(prevValue) : updater;
      const next = { ...prevSnapshot, [section]: nextValue };
      companionRef.current = next;
      setCompanion(next);
      return persistCompanion({ [section]: nextValue }, prevSnapshot);
    },
    [isOfflineWriteBlocked, persistCompanion]
  );

  const updateDayAnchors = useCallback(
    (updater) =>
      updateCompanion('anchors', (prev) =>
        sanitizeDayAnchors(typeof updater === 'function' ? updater(prev) : updater)
      ),
    [updateCompanion]
  );

  const handleExpenseStateChange = useCallback(
    (updater) => {
      updateCompanion('expenses', updater);
    },
    [updateCompanion]
  );

  const handleTogglePacked = useCallback(
    (itemId) => {
      updateCompanion('packing', (prev) => togglePacked(prev, itemId));
    },
    [updateCompanion]
  );

  const handleSetDayStart = useCallback(
    (day, { label, lat, lng }) => {
      const dayKey = String(day);
      updateDayAnchors((prev) => ({
        ...prev,
        [dayKey]: {
          ...(prev?.[dayKey] || {}),
          start: { mode: 'custom', label, lat, lng }
        }
      })).then((saved) => {
        if (saved) {
          setToast({
            message: tRef.current('trip.anchor.toastStartUpdated', { day }),
            tone: 'success'
          });
        }
      });
    },
    [updateDayAnchors]
  );

  const handleResetDayStart = useCallback(
    (day) => {
      const dayKey = String(day);
      updateDayAnchors((prev) => {
        const next = { ...(prev || {}) };
        if (next[dayKey]) {
          const rest = { ...next[dayKey] };
          delete rest.start;
          if (rest.end) next[dayKey] = rest;
          else delete next[dayKey];
        }
        return next;
      }).then((saved) => {
        if (saved) {
          setToast({
            message: tRef.current('trip.anchor.toastStartReset', { day }),
            tone: 'success'
          });
        }
      });
    },
    [updateDayAnchors]
  );

  const handleSetDayEnd = useCallback(
    (day, endSpec) => {
      const dayKey = String(day);
      updateDayAnchors((prev) => ({
        ...prev,
        [dayKey]: {
          ...(prev?.[dayKey] || {}),
          end: {
            ...(endSpec || { mode: 'return_start' }),
            visited: Boolean(endSpec?.visited ?? prev?.[dayKey]?.end?.visited)
          }
        }
      })).then((saved) => {
        if (saved) {
          setToast({
            message: tRef.current('trip.anchor.toastEndUpdated', { day }),
            tone: 'success'
          });
        }
      });
    },
    [updateDayAnchors]
  );

  const handleClearDayEnd = useCallback(
    (day) => {
      const dayKey = String(day);
      updateDayAnchors((prev) => {
        const next = { ...(prev || {}) };
        if (next[dayKey]) {
          const rest = { ...next[dayKey] };
          delete rest.end;
          if (rest.start) next[dayKey] = rest;
          else delete next[dayKey];
        }
        return next;
      }).then((saved) => {
        if (saved) {
          setToast({
            message: tRef.current('trip.anchor.toastEndCleared', { day }),
            tone: 'success'
          });
        }
      });
    },
    [updateDayAnchors]
  );

  const handleToggleReturnVisited = useCallback(
    (day) => {
      const dayKey = String(day);
      updateDayAnchors((prev) => {
        const entry = prev?.[dayKey];
        if (!entry?.end) return prev;
        return {
          ...prev,
          [dayKey]: {
            ...entry,
            end: {
              ...entry.end,
              visited: !entry.end.visited
            }
          }
        };
      });
    },
    [updateDayAnchors]
  );

  const maxItemDay = useMemo(
    () => items.reduce((maxDay, it) => Math.max(maxDay, Number(it?.day_number) || 0), 1),
    [items]
  );
  const effectiveDayCount = Math.max(Number(trip?.days) || 1, maxItemDay);

  const rawResolvedAnchors = useMemo(
    () => resolveAllDayAnchors(trip, dayAnchors, effectiveDayCount),
    [trip, dayAnchors, effectiveDayCount]
  );
  const resolvedAnchors = useAddressedDayAnchors(rawResolvedAnchors);

  const effectiveItems = useMemo(
    () => applyDayAnchorsToItems(trip, items, resolvedAnchors),
    [trip, items, resolvedAnchors]
  );

  const returnLegs = useMemo(
    () => computeReturnLegs(trip, effectiveItems, resolvedAnchors),
    [trip, effectiveItems, resolvedAnchors]
  );

  const effectiveBudget = useMemo(
    () => adjustBudgetWithDayAnchors(trip, items, budget, effectiveItems, returnLegs),
    [trip, items, budget, effectiveItems, returnLegs]
  );

  // My Trips reads the backend total; keep the anchor leg cost stored there equal to the
  // one this page computes so both show the same number (T-218 #10).
  const anchorTransitCost = clampAnchorTransit(effectiveBudget?.anchor_transit_cost);
  useEffect(() => {
    if (!companionReady || !trip || loading || offlineMeta?.fromCache) return;
    if (anchorTransitCost === companionRef.current.anchor_transit_vnd) return;
    updateCompanion('anchor_transit_vnd', anchorTransitCost);
  }, [companionReady, trip, loading, offlineMeta, anchorTransitCost, updateCompanion]);

  const dismissToast = useCallback(() => setToast(null), []);

  const loadTrip = useCallback(
    async ({ background = false } = {}) => {
      const token = ++requestIdRef.current;
      if (background) {
        setRefreshingOffline(true);
      } else {
        setLoading(true);
        setLoadError('');
        setNotFound(false);
      }
      try {
        const tripData = await api.getTrip(id);
        if (token !== requestIdRef.current) return;
        const fromOfflineCache = Boolean(tripData.offlineMeta?.fromCache);
        const wasOfflineCache = Boolean(offlineMetaRef.current?.fromCache);

        setTrip(tripData.trip);
        setItems(tripData.itinerary_items || []);
        setBudget(tripData.budget_summary || null);
        setOfflineMeta(tripData.offlineMeta || null);

        const persistable = tripData.trip?.source !== 'demo' && id !== 'demo';
        let loadedCompanion = normalizeCompanion(tripData.companion);
        const migration =
          persistable && !fromOfflineCache
            ? planLegacyAnchorMigration(loadedCompanion.anchors, readDayAnchors(id))
            : { upload: null, clearLegacy: false };
        if (migration.upload) loadedCompanion = { ...loadedCompanion, anchors: migration.upload };
        companionRef.current = loadedCompanion;
        canPersistCompanionRef.current = persistable;
        setCompanion(loadedCompanion);
        setCompanionReady(persistable);

        if (migration.upload) {
          // One-time hand-off: the old key is removed only once the backend has the data.
          persistCompanion({ anchors: migration.upload }).then((saved) => {
            if (saved) clearLegacyDayAnchors(id);
          });
        } else if (migration.clearLegacy) {
          clearLegacyDayAnchors(id);
        }

        if (background && wasOfflineCache && !fromOfflineCache) {
          setToast({ message: tRef.current('offline.refreshedToast'), tone: 'success' });
        }
      } catch (error) {
        if (token !== requestIdRef.current) return;
        if (background && offlineMetaRef.current?.fromCache) {
          return;
        }
        setOfflineMeta(null);
        if (error instanceof ApiError && error.status === 404) {
          setNotFound(true);
        } else {
          setLoadError(translateApiError(tRef.current, error));
        }
      } finally {
        if (token === requestIdRef.current) {
          if (background) setRefreshingOffline(false);
          else setLoading(false);
        }
      }
    },
    [id, persistCompanion]
  );

  useEffect(() => {
    setTrip(null);
    setItems([]);
    setBudget(null);
    setOfflineMeta(null);
    setRefreshingOffline(false);
    setPrintEagerImages(false);
    setExportingPdf(false);
    setInAppPrintCap(null);
    companionRef.current = EMPTY_COMPANION;
    canPersistCompanionRef.current = false;
    setCompanion(EMPTY_COMPANION);
    setCompanionReady(false);
    setActiveDay(1);
    setSwappingKey(null);
    setToast(null);
    setShareOpen(false);
    setDuplicating(false);
    setViewMode('itinerary');
    setShowRecapModal(false);
    loadTrip();
  }, [id, loadTrip]);

  // Immediately drop any account-owned or cached view if the signed-in user signs out, switches accounts, or is banned;
  // conversely, if GET /auth/me just resolved a signed-in user after an online trip loaded, persist under user:<id>.
  useEffect(() => {
    const prevId = prevUserIdRef.current;
    const nextId = user?.id ?? null;
    prevUserIdRef.current = nextId;

    if (prevId && prevId !== nextId) {
      setTrip(null);
      setItems([]);
      setOfflineMeta(null);
      loadTrip();
      return;
    }

    if (!prevId && nextId && trip && trip.source !== 'demo' && !offlineMetaRef.current?.fromCache) {
      const userScope = `user:${String(nextId).trim()}`;
      import('../lib/tripOfflineStore.js')
        .then((m) =>
          m.saveOfflineTrip(
            { trip, itinerary_items: items, budget_summary: budget, companion },
            { scope: userScope, cachePhotos: false }
          )
        )
        .catch(() => {});
    }
  }, [user?.id, trip, items, budget, companion, loadTrip]);

  // Automatically fetch the fresh copy as soon as connectivity or sleeping server recovers.
  useEffect(() => {
    if (!offlineMeta?.fromCache) return undefined;
    const refresh = () => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      loadTrip({ background: true });
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    window.addEventListener('online', refresh);
    document.addEventListener('visibilitychange', onVisibility);

    let retryTimer = null;
    if (offlineMeta.reason === 'server_error' || offlineMeta.reason === 'timeout') {
      retryTimer = window.setInterval(() => {
        if (document.visibilityState === 'visible') refresh();
      }, 15_000);
    }
    return () => {
      window.removeEventListener('online', refresh);
      document.removeEventListener('visibilitychange', onVisibility);
      if (retryTimer !== null) window.clearInterval(retryTimer);
    };
  }, [offlineMeta, loadTrip]);

  useEffect(() => {
    const onStorage = (event) => {
      if (event.key === OFFLINE_PURGE_SIGNAL_KEY && offlineMetaRef.current?.fromCache) {
        setTrip(null);
        setItems([]);
        setOfflineMeta(null);
        loadTrip();
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [loadTrip]);

  // Mount the print sheet only when printing is actually triggered (PDF button or Cmd+P/Ctrl+P).
  // Preloading the JS chunk during idle time causes zero extra re-renders while browsing.
  useEffect(() => {
    if (!trip) return undefined;
    let cancelled = false;
    const onBeforePrint = () => {
      if (LoadedTripPrintSheet) {
        flushSync(() => {
          setPrintMounted(true);
          setPrintEagerImages(true);
        });
      } else {
        loadTripPrintSheetModule().then((Comp) => {
          if (!cancelled && Comp) {
            setPrintMounted(true);
            setPrintEagerImages(true);
          }
        });
      }
    };
    window.addEventListener('beforeprint', onBeforePrint);
    let idleId = null;
    let timerId = null;
    if (typeof window.requestIdleCallback === 'function') {
      idleId = window.requestIdleCallback(() => loadTripPrintSheetModule(), { timeout: 3000 });
    } else {
      timerId = window.setTimeout(() => loadTripPrintSheetModule(), 1800);
    }
    return () => {
      cancelled = true;
      window.removeEventListener('beforeprint', onBeforePrint);
      if (idleId !== null && typeof window.cancelIdleCallback === 'function') {
        window.cancelIdleCallback(idleId);
      }
      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, [trip]);

  useEffect(() => {
    const { aiConceptSource, aiGenerationSource } = location.state || {};
    if (!aiGenerationSource || aiNoticeHandledRef.current) return;

    aiNoticeHandledRef.current = true;
    const usedFallback = aiConceptSource === 'fallback' || aiGenerationSource === 'fallback';
    setToast({
      message: usedFallback
        ? t('trip.toast.createdFallback', { model: aiModel })
        : t('trip.toast.createdSuccess'),
      tone: usedFallback ? 'error' : 'success'
    });
    navigate(location.pathname, { replace: true, state: null });
  }, [t, aiModel, location.key, location.pathname, location.state, navigate]);

  const displayTitle = useMemo(() => {
    if (!trip) return '';
    return trip.title || t('trip.title', { days: Number(trip.days) || 1, prefs: 'Sài Gòn' });
  }, [trip, t]);

  // Đổi địa điểm trực tiếp (Direct Place Swap)
  const handleSwap = async (item, replacement) => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setToast({ message: tRef.current('offline.needNetworkAction'), tone: 'error' });
      return;
    }
    const key = `${item.day_number}-${item.order_index}`;
    setSwappingKey(key);
    try {
      const res = await api.swapPlace(id, item.day_number, item.order_index, replacement);
      setItems([...res.items]);
      setBudget(res.budget_summary);
      setToast({
        message: t('trip.toast.swapped', { name: replacement.place_name }),
        tone: 'success'
      });
    } catch (error) {
      setToast({ message: translateApiError(tRef.current, error), tone: 'error' });
    } finally {
      setSwappingKey(null);
    }
  };

  // Kịch bản Trời mưa (gộp swap điểm + bật/tắt GrabCar trong 1 lần gọi atomic)
  const handleToggleRain = async (day, enable, replacementSwap = null) => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setToast({ message: tRef.current('offline.needNetworkAction'), tone: 'error' });
      return false;
    }
    try {
      const res = await api.applyRainMode(id, day, enable, replacementSwap);
      setItems([...res.items]);
      setBudget(res.budget_summary);
      setToast({
        message: [
          replacementSwap?.replacement && t('trip.toast.swapped', { name: replacementSwap.replacement.place_name }),
          enable && trip?.transport_mode === 'self_drive'
            ? t('trip.toast.rainOnSelfDrive')
            : t(enable ? 'trip.toast.rainOn' : 'trip.toast.rainOff')
        ].filter(Boolean).join(' '),
        tone: 'success'
      });
      return true;
    } catch (err) {
      setToast({ message: translateApiError(tRef.current, err), tone: 'error' });
      return false;
    }
  };

  // Kịch bản Giờ cao điểm (gộp swap + buffer 20 phút trong 1 lần gọi atomic)
  const handleToggleTraffic = async (day, enable, replacementSwap = null) => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setToast({ message: tRef.current('offline.needNetworkAction'), tone: 'error' });
      return false;
    }
    try {
      const res = await api.applyTrafficMode(id, day, enable, replacementSwap);
      setItems([...res.items]);
      setBudget(res.budget_summary);
      setToast({
        message: [
          replacementSwap?.replacement && t('trip.toast.swapped', { name: replacementSwap.replacement.place_name }),
          t(enable ? 'trip.toast.trafficOn' : 'trip.toast.trafficOff')
        ].filter(Boolean).join(' '),
        tone: 'success'
      });
      return true;
    } catch (err) {
      setToast({ message: translateApiError(tRef.current, err), tone: 'error' });
      return false;
    }
  };

  // Tinh chỉnh AI: Giảm chi phí (bỏ qua các điểm đã check-in)
  const handleOptimizeBudget = async (day, targetOrderIndex, replacement) => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setToast({ message: tRef.current('offline.needNetworkAction'), tone: 'error' });
      return;
    }
    try {
      const res = await api.optimizeBudget(id, day, targetOrderIndex, replacement);
      setItems([...res.items]);
      setBudget(res.budget_summary);
      setToast({
        message: [t('trip.toast.swapped', { name: replacement.place_name }), t('trip.toast.budgetOptimized')].join(' '),
        tone: 'success'
      });
    } catch (err) {
      setToast({ message: translateApiError(tRef.current, err), tone: 'error' });
    }
  };

  // Check-in (Companion - 1 chiều, xác nhận trước khi khóa điểm)
  const executeToggleVisited = async (item) => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setToast({ message: tRef.current('offline.needNetworkAction'), tone: 'error' });
      return;
    }
    try {
      const res = await api.toggleVisited(id, item.day_number, item.order_index);
      setItems([...res.items]);
      setToast({
        message: t('trip.toast.checkedIn', { name: item.place_name }),
        tone: 'success'
      });
    } catch (err) {
      setToast({ message: translateApiError(tRef.current, err), tone: 'error' });
    }
  };

  const handleToggleVisited = (item) => {
    if (!item || item.visited) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setToast({ message: tRef.current('offline.needNetworkAction'), tone: 'error' });
      return;
    }
    setConfirmVisitedStop(item);
  };

  // Chốt địa điểm / Phê duyệt (Accept stop)
  const handleToggleAccept = async (item) => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setToast({ message: tRef.current('offline.needNetworkAction'), tone: 'error' });
      return;
    }
    try {
      const res = await api.toggleAcceptPlace(id, item.day_number, item.order_index);
      setItems([...res.items]);
      const updated = res.items.find(
        (it) => it.day_number === item.day_number && it.order_index === item.order_index
      );
      setToast({
        message: updated?.is_accepted
          ? t('trip.toast.confirmed', { name: item.place_name })
          : t('trip.toast.unconfirmed', { name: item.place_name }),
        tone: 'success'
      });
    } catch (err) {
      setToast({ message: translateApiError(tRef.current, err), tone: 'error' });
    }
  };

  // Lưu ảnh check-in chụp bằng camera hoặc tải lên
  const handleSaveCheckin = async (item, data) => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setToast({ message: tRef.current('offline.needNetworkAction'), tone: 'error' });
      return false;
    }
    try {
      const res = await api.saveCheckin(id, item.day_number, item.order_index, data);
      setItems([...res.items]);
      setToast({
        message: t('trip.toast.checkinSaved', { name: item.place_name }),
        tone: 'success'
      });
      return true;
    } catch (err) {
      setToast({ message: translateApiError(tRef.current, err), tone: 'error' });
      return false;
    }
  };

  const handleExportPdf = useCallback(async () => {
    if (!trip || exportingPdf) return;
    setExportingPdf(true);
    try {
      const [pdfMod] = await Promise.all([
        import('../lib/tripPdf.js'),
        loadTripPrintSheetModule()
      ]);
      const cap = pdfMod.detectPrintCapability();
      if (!cap.canPrint) {
        setInAppPrintCap(cap);
        return;
      }

      flushSync(() => {
        setPrintMounted(true);
        setPrintEagerImages(true);
      });

      await pdfMod.waitForPrintAssets(printRootRef.current);

      const originalTitle = document.title;
      const suggestedTitle = pdfMod.buildSuggestedPdfTitle(displayTitle);
      let restored = false;
      const restoreTitle = () => {
        if (restored) return;
        restored = true;
        document.title = originalTitle;
        window.removeEventListener('afterprint', restoreTitle);
      };
      window.addEventListener('afterprint', restoreTitle);
      window.setTimeout(restoreTitle, 4000);
      document.title = suggestedTitle;

      try {
        window.print();
      } catch {
        restoreTitle();
        setInAppPrintCap({
          ...cap,
          canPrint: false,
          reason: 'print_failed'
        });
      }
    } finally {
      setExportingPdf(false);
    }
  }, [trip, exportingPdf, displayTitle]);

  const handleDuplicate = async () => {
    if (duplicating) return;
    if (isOfflineWriteBlocked()) {
      setToast({ message: tRef.current('offline.needNetworkAction'), tone: 'error' });
      return;
    }
    setDuplicating(true);
    try {
      const { id: copyId } = await api.duplicateTrip(id);
      refreshEntitlements();
      navigate(`/trip/${copyId}`);
    } catch (error) {
      if (!isPlanLimitError(error)) {
        setToast({ message: translateApiError(tRef.current, error), tone: 'error' });
      }
      setDuplicating(false);
    }
  };

  const pageOverflowItems = [
    {
      id: 'export-pdf',
      label: exportingPdf ? t('pdf.modal.preparing') : t('pdf.toolbar.exportPdfMenu'),
      icon: FileDown,
      disabled: exportingPdf || items.length === 0,
      onSelect: handleExportPdf
    },
    {
      id: 'photobook',
      label: t('trip.actions.photobook'),
      icon: Camera,
      onSelect: () => setShowRecapModal(true)
    },
    ...(viewMode !== 'itinerary'
      ? [
          {
            id: 'share',
            label: t('trip.actions.share'),
            icon: Share2,
            onSelect: () => setShareOpen(true)
          }
        ]
      : []),
    {
      id: 'duplicate',
      label: duplicating ? t('trip.actions.duplicating') : t('trip.actions.duplicate'),
      icon: Copy,
      disabled: duplicating,
      onSelect: handleDuplicate
    }
  ];

  if (loading) return <LoadingState />;

  if (notFound) {
    return (
      <PageShell>
        <div className="mx-auto mt-12 flex max-w-md flex-col items-center rounded-3xl border border-vn-rule bg-vn-paper-hi p-8 text-center shadow-card sm:mt-16">
          <span className="grid h-16 w-16 place-items-center rounded-3xl bg-vn-lacquer/10 text-vn-lacquer-deep">
            <MapPin className="h-7 w-7" aria-hidden="true" />
          </span>
          <h1 className="mt-5 font-display text-xl font-bold text-vn-ink">
            {t('itinerary.notFound.title')}
          </h1>
          <p className="mt-2 text-sm text-vn-ink-2">{t('itinerary.notFound.body')}</p>
          <Link to="/" className="btn-primary mt-6">
            {t('nav.backHome')}
          </Link>
        </div>
      </PageShell>
    );
  }

  if (!trip) {
    return (
      <PageShell>
        <div className="mx-auto mt-12 flex max-w-md flex-col items-center rounded-3xl border border-vn-rule bg-vn-paper-hi p-8 text-center shadow-card sm:mt-16">
          <span className="grid h-16 w-16 place-items-center rounded-3xl bg-rose-50 text-rose-700">
            <AlertCircle className="h-7 w-7" aria-hidden="true" />
          </span>
          <h1 className="mt-5 font-display text-xl font-bold text-vn-ink">
            {t('chat.error')}
          </h1>
          <p className="mt-2 text-sm text-vn-ink-2">{loadError}</p>
          <button type="button" onClick={loadTrip} className="btn-primary mt-6">
            {t('common.retry')}
          </button>
        </div>
      </PageShell>
    );
  }

  // T-257: ask about the plan only on a real saved trip that is not being travelled right now.
  const canAskFeedback =
    isBackendEnabled() &&
    trip.source !== 'demo' &&
    trip.id !== 'demo' &&
    items.length > 0 &&
    getSummaryProgressState(items.filter((item) => item.visited).length, items.length) !== 'in_progress';

  const memberLabel =
    Number(trip.member_count) > 1
      ? t('trip.membersMany', { count: trip.member_count })
      : t('trip.membersOne');

  return (
    // T-216: tìm sẵn phương án đổi điểm ở nền (sau khi lịch hiện ra và sau mỗi lần lịch đổi).
    <SwapOptionsProvider key={trip.id || id} tripId={trip.id || id} items={items}>
      <div data-lenis-prevent className="flex min-h-screen flex-col bg-vn-paper pb-10">
        <SiteHeader />
        <TripReminders tripId={trip.id || id} items={effectiveItems} travelDate={trip.travel_date} />
        <main className="mx-auto flex w-full max-w-[1360px] flex-1 flex-col px-3 pt-3 sm:px-6 lg:px-8 lg:pt-5">
          {offlineMeta?.fromCache ? (
            <OfflineSavedBanner
              offlineMeta={offlineMeta}
              refreshing={refreshingOffline}
              onRefresh={() => loadTrip({ background: true })}
              className="mb-3"
            />
          ) : null}
          <SaveTripPrompt hasItinerary={items.length > 0 && !offlineMeta?.fromCache} />

          {/* Tiêu đề gọn + 1 dòng tóm tắt chuyến đi */}
          <div className="relative z-30 mb-3 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
            <div className="min-w-0 sm:flex-[1_1_16rem]">
              <h1 title={displayTitle} className="line-clamp-2 text-xl font-bold leading-snug tracking-tight text-vn-ink sm:line-clamp-1 sm:text-2xl">
                {displayTitle}
              </h1>
              <p className="mt-0.5 text-xs font-medium text-vn-muted">
                {t('common.days', { count: Number(trip.days) || 1 })} · {memberLabel} ·{' '}
                <span className="tabular-nums">{formatVnd(trip.budget, lang)}</span>
              </p>
            </div>

            {/* 3 tab chế độ đồng nhất + menu "⋯" cho thao tác phụ */}
            <div className="flex min-w-0 items-center gap-2">
              <div
                role="tablist"
                aria-label={t('trip.viewsLabel')}
                className="scrollbar-thin flex min-w-0 flex-1 items-center gap-1 overflow-x-auto rounded-2xl border border-vn-rule bg-vn-paper-hi p-1 sm:flex-none"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={viewMode === 'itinerary'}
                  onClick={() => setViewMode('itinerary')}
                  className={cn(
                    'inline-flex min-h-9 shrink-0 items-center gap-1 rounded-xl px-2 py-1.5 text-xs font-semibold transition-colors sm:gap-1.5 sm:px-3',
                    viewMode === 'itinerary'
                      ? 'bg-vn-lacquer text-white'
                      : 'text-vn-ink-2 hover:bg-vn-paper hover:text-vn-ink'
                  )}
                >
                  <CalendarDays className="h-3 w-3 shrink-0 sm:h-3.5 sm:w-3.5" aria-hidden="true" />
                  <span>{t('trip.tabs.itinerary')}</span>
                </button>

                <button
                  type="button"
                  role="tab"
                  aria-selected={viewMode === 'live'}
                  onClick={() => setViewMode('live')}
                  className={cn(
                    'inline-flex min-h-9 shrink-0 items-center gap-1 rounded-xl px-2 py-1.5 text-xs font-semibold transition-colors sm:gap-1.5 sm:px-3',
                    viewMode === 'live'
                      ? 'bg-vn-lacquer text-white'
                      : 'text-vn-ink-2 hover:bg-vn-paper hover:text-vn-ink'
                  )}
                >
                  <Compass className="h-3 w-3 shrink-0 sm:h-3.5 sm:w-3.5" aria-hidden="true" />
                  <span>{t('trip.tabs.live')}</span>
                </button>

                <button
                  type="button"
                  role="tab"
                  aria-selected={viewMode === 'expense'}
                  onClick={() => setViewMode('expense')}
                  className={cn(
                    'inline-flex min-h-9 shrink-0 items-center gap-1 rounded-xl px-2 py-1.5 text-xs font-semibold transition-colors sm:gap-1.5 sm:px-3',
                    viewMode === 'expense'
                      ? 'bg-vn-lacquer text-white'
                      : 'text-vn-ink-2 hover:bg-vn-paper hover:text-vn-ink'
                  )}
                >
                  <Wallet className="h-3 w-3 shrink-0 sm:h-3.5 sm:w-3.5" aria-hidden="true" />
                  <span>{t('trip.tabs.expense')}</span>
                </button>

              </div>

              <OverflowMenu
                items={pageOverflowItems}
                label={t('trip.actions.more')}
              />
            </div>
          </div>

          {/* Nội dung theo chế độ đang chọn */}
          {viewMode === 'itinerary' && (
            <div className="h-[calc(100dvh-190px)] min-h-[560px] w-full max-[19em]:min-h-[44rem]">
              <ItineraryPanel
                trip={trip}
                items={effectiveItems}
                budget={effectiveBudget}
                status={trip.status}
                activeDay={activeDay}
                onSelectDay={setActiveDay}
                onSwap={handleSwap}
                onToggleAccept={handleToggleAccept}
                onToggleRain={handleToggleRain}
                onToggleTraffic={handleToggleTraffic}
                onOptimizeBudget={handleOptimizeBudget}
                onToggleVisited={handleToggleVisited}
                onSaveCheckin={handleSaveCheckin}
                onOpenLiveMode={() => setViewMode('live')}
                onOpenExpenseTracker={() => setViewMode('expense')}
                onOpenRecap={() => setShowRecapModal(true)}
                onShare={() => setShareOpen(true)}
                onExportPdf={handleExportPdf}
                exportingPdf={exportingPdf}
                resolvedAnchors={resolvedAnchors}
                returnLegs={returnLegs}
                onSetDayStart={handleSetDayStart}
                onResetDayStart={handleResetDayStart}
                onSetDayEnd={handleSetDayEnd}
                onClearDayEnd={handleClearDayEnd}
                onToggleReturnVisited={handleToggleReturnVisited}
                packedItems={companion.packing}
                onTogglePacked={handleTogglePacked}
                swappingKey={swappingKey}
                loading={false}
                timelineEnd={
                  canAskFeedback ? (
                    <Suspense fallback={null}>
                      <TripFeedbackPrompt key={trip.id} tripId={trip.id} />
                    </Suspense>
                  ) : null
                }
              />
            </div>
          )}

          {viewMode === 'live' && (
            <div className="w-full">
              <LiveCompanionView
                trip={trip}
                items={effectiveItems}
                activeDay={activeDay}
                onSelectDay={setActiveDay}
                onToggleVisited={handleToggleVisited}
                onSaveCheckin={handleSaveCheckin}
                onSwap={handleSwap}
                resolvedAnchors={resolvedAnchors}
                returnLegs={returnLegs}
                onSetDayStart={handleSetDayStart}
                onResetDayStart={handleResetDayStart}
                onSetDayEnd={handleSetDayEnd}
                onClearDayEnd={handleClearDayEnd}
                onToggleReturnVisited={handleToggleReturnVisited}
                onFinishTrip={() => setShowRecapModal(true)}
              />
            </div>
          )}

          {viewMode === 'expense' && (
            <div className="w-full">
              <ExpenseTrackerView
                trip={trip}
                items={effectiveItems}
                returnLegs={returnLegs}
                expenseState={companion.expenses}
                onExpenseStateChange={handleExpenseStateChange}
                activeDay={activeDay}
                dayCount={effectiveDayCount}
              />
            </div>
          )}

        </main>

        {showRecapModal && (
          <TripRecapModal
            trip={trip}
            items={effectiveItems}
            onClose={() => setShowRecapModal(false)}
          />
        )}

        <ShareDialog
          open={shareOpen}
          tripId={id}
          onClose={() => setShareOpen(false)}
          onToast={setToast}
        />

        <Modal
          open={Boolean(confirmVisitedStop)}
          onClose={() => setConfirmVisitedStop(null)}
          title={t('itinerary.visitedConfirm.title')}
          footer={
            <>
              <button
                type="button"
                onClick={() => setConfirmVisitedStop(null)}
                className="btn-secondary !px-3.5 !py-2 text-xs"
              >
                {t('common.cancel')}
              </button>
              {viewMode !== 'live' ? (
                <button
                  type="button"
                  onClick={() => {
                    const target = confirmVisitedStop;
                    setConfirmVisitedStop(null);
                    if (target?.day_number) setActiveDay(target.day_number);
                    setViewMode('live');
                  }}
                  className="btn-secondary !px-3.5 !py-2 text-xs"
                >
                  <Camera className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t('itinerary.visitedConfirm.addPhotoFirst')}</span>
                </button>
              ) : null}
              <button
                type="button"
                onClick={async () => {
                  const target = confirmVisitedStop;
                  setConfirmVisitedStop(null);
                  if (target) await executeToggleVisited(target);
                }}
                className="btn-primary !px-3.5 !py-2 text-xs"
              >
                {t('itinerary.visitedConfirm.confirm')}
              </button>
            </>
          }
        >
          <p className="text-sm leading-relaxed text-slate-700">
            {t('itinerary.visitedConfirm.body', {
              name: confirmVisitedStop?.place_name || ''
            })}
          </p>
        </Modal>

        <Toast message={toast?.message} tone={toast?.tone} onClose={dismissToast} />

        {printMounted && LoadedTripPrintSheet ? (
          <LoadedTripPrintSheet
            ref={printRootRef}
            trip={trip}
            items={items}
            displayTitle={displayTitle}
            appTotal={effectiveBudget?.total_estimated}
            eagerImages={printEagerImages}
          />
        ) : null}

        {inAppPrintCap ? (
          <Suspense fallback={null}>
            <InAppPrintHelpModal
              open={Boolean(inAppPrintCap)}
              capability={inAppPrintCap}
              onClose={() => setInAppPrintCap(null)}
            />
          </Suspense>
        ) : null}
      </div>
    </SwapOptionsProvider>
  );
}
