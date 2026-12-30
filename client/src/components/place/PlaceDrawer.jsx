import { itineraryMeal } from "../../lib/mealPlanning.js";

import {
  AlertCircle,
  ArrowLeft,
  Bike,
  Camera,
  Check,
  CheckCircle2,
  Copy,
  ChevronDown,
  ExternalLink,
  MapPin,
  RefreshCw,
  Utensils,
  X
} from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useFocusTrap } from '../../hooks/useFocusTrap.js';
import { useI18n } from '../../i18n/I18nContext.jsx';
import { api, assetUrl } from '../../lib/api.js';
import { cn } from '../../lib/cn.js';
import {
  GOOGLE_MAPS_LOGO,
  googleMapsSearchUrl,
  resolveGoogleMapsSourceUrl
} from '../../lib/externalApps.js';
import { formatVnd } from '../../lib/format.js';
import { placeDescription } from '../../lib/placeDescription.js';
import {
  getDisplayPlaceName,
  photoCreditText,
  resolveCategoryKey,
  resolvePlacePhoto,
  resolvePlacePhotos,
  sanitizeHttpUrl
} from '../../lib/placeDetail.js';
import CategoryTile from '../CategoryTile.jsx';
import RidePickerModal from '../common/RidePickerModal.jsx';
import NearbyPlaces from './NearbyPlaces.jsx';
import PlaceFacts from './PlaceFacts.jsx';
import PlaceGallery from './PlaceGallery.jsx';
import PlacePhotoFallback from './PlacePhotoFallback.jsx';

const DRAWER_EASE = [0.23, 1, 0.32, 1];

const ACTION_BTN_BASE =
  'inline-flex min-h-11 min-w-0 items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-center text-xs font-semibold leading-tight transition-[background-color,border-color,color,transform] duration-150 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-vn-lacquer focus-visible:ring-offset-2';
const ACTION_BTN_PRIMARY =
  'border-vn-lacquer bg-vn-lacquer text-white hover:border-vn-lacquer-hover hover:bg-vn-lacquer-hover';
const ACTION_BTN_SECONDARY =
  'border-vn-rule bg-vn-paper-hi text-vn-ink hover:border-vn-ink-2/40 hover:bg-vn-paper';
const ACTION_BTN_ACTIVE =
  'border-vn-jade-ink bg-vn-jade-ink text-white hover:border-vn-jade hover:bg-vn-jade';

function useIsDesktop() {
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(min-width: 48em)').matches : true
  );

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const mq = window.matchMedia('(min-width: 48em)');
    const onChange = (event) => setIsDesktop(event.matches);
    setIsDesktop(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  return isDesktop;
}

async function copyText(text) {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  const ok = document.execCommand('copy');
  document.body.removeChild(textarea);
  if (!ok) throw new Error('Copy failed');
}

export default function PlaceDrawer({
  isOpen,
  entry,
  canGoBack = false,
  onBack,
  onClose,
  onSelectNearby
}) {
  const { lang, t } = useI18n();
  const reduced = useReducedMotion();
  const isDesktop = useIsDesktop();
  const titleId = useId();
  const swapPanelId = useId();
  const actionsHeadingId = useId();
  const goGroupId = useId();
  const statusGroupId = useId();
  const panelRef = useRef(null);
  const closeBtnRef = useRef(null);
  const scrollRef = useRef(null);

  const [imageFailed, setImageFailed] = useState(false);
  const [copyState, setCopyState] = useState('idle');
  const [showSwapList, setShowSwapList] = useState(false);
  const [selectedReplacement, setSelectedReplacement] = useState(null);
  const [showRideModal, setShowRideModal] = useState(false);

  const entryKey = entry?.entryKey ?? null;
  const place = entry?.place ?? null;
  const actions = entry?.actions ?? null;
  const stop = actions?.stop ?? entry?.rawStop ?? null;
  const memberCount = Number(actions?.memberCount) || 1;
  const swapping = Boolean(actions?.swapping);
  const loadingDetail = Boolean(entry?.loadingDetail);
  const detailError = Boolean(entry?.detailError);
  const notFound = Boolean(entry?.notFound);
  const nearby = entry?.nearby ?? [];
  const loadingNearby = Boolean(entry?.loadingNearby);

  useEffect(() => {
    setImageFailed(false);
    setCopyState('idle');
    setShowSwapList(false);
    setSelectedReplacement(null);
    setShowRideModal(false);
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [entryKey, isOpen]);

  useEffect(() => {
    if (copyState === 'idle') return undefined;
    const timer = window.setTimeout(() => setCopyState('idle'), 2200);
    return () => window.clearTimeout(timer);
  }, [copyState]);

  useFocusTrap({
    active: isOpen,
    containerRef: panelRef,
    onClose,
    initialFocusRef: closeBtnRef,
    pauseEscape: showRideModal,
    pauseTrap: showRideModal
  });

  const alternatives = useMemo(() => {
    if (!stop || !actions?.onSwap) return [];
    return api.getAlternatives(stop);
  }, [stop, actions?.onSwap]);

  const displayName = place
    ? getDisplayPlaceName(place, lang)
    : notFound
      ? t('place.notFoundTitle')
      : t('place.loadingTitle');
  const displayDescription = place ? placeDescription(place, lang) : '';

  const categoryKey = place?.category ? resolveCategoryKey(place.category) : null;
  const galleryPhotos = useMemo(
    () =>
      resolvePlacePhotos(place).map((item) => ({
        ...item,
        url: assetUrl(item.url) || item.url
      })),
    [place]
  );
  const showGallery = Boolean(!stop?.checkin_photo && galleryPhotos.length > 1);
  const resolvedPhotoInfo = resolvePlacePhoto(place);
  const resolvedPhoto = resolvedPhotoInfo ? assetUrl(resolvedPhotoInfo.url) : null;
  const candidatePhoto = stop?.checkin_photo || resolvedPhoto;

  useEffect(() => {
    setImageFailed(false);
  }, [candidatePhoto]);

  const displayPhoto = !imageFailed ? candidatePhoto : null;
  const showCheckinBadge = Boolean(displayPhoto && stop?.checkin_photo);
  const activeSinglePhoto = place?.photo || galleryPhotos[0] || null;
  const photoCredit = photoCreditText(activeSinglePhoto, lang);
  const photoSourceUrl = sanitizeHttpUrl(place?.photo?.sourceUrl);
  const photoLicense = String(activeSinglePhoto?.license || '').trim();
  const photoLicenseUrl = sanitizeHttpUrl(activeSinglePhoto?.licenseUrl);
  const showPhotoCredit = Boolean(
    displayPhoto && !stop?.checkin_photo && (resolvedPhotoInfo?.credit || galleryPhotos.length > 0) && photoCredit
  );

  const rawSourceUrl =
    place?.sourceUrl ||
    entry?.detail?.sourceUrl ||
    entry?.detail?.source_url ||
    stop?.sourceUrl ||
    stop?.source_url ||
    '';
  const mapsUrl = place
    ? googleMapsSearchUrl({
        sourceUrl: rawSourceUrl,
        lat: place.lat,
        lng: place.lng,
        name: displayName,
        address: place.address
      })
    : resolveGoogleMapsSourceUrl(rawSourceUrl);
  const isAccepted = Boolean(stop?.is_accepted);
  const isVisited = Boolean(stop?.visited);
  const timeSlot =
    stop?.time_slot || (stop?.start_time && stop?.end_time ? `${stop.start_time} - ${stop.end_time}` : '');

  const canBookRide = Boolean(!isVisited && actions?.allowBookRide);
  const canLocate = Boolean(actions?.onLocate);
  const goActionCount = Number(Boolean(mapsUrl)) + Number(canBookRide) + Number(canLocate);
  const hasGoActions = goActionCount > 0;

  const canToggleAccept = Boolean(!isVisited && actions?.onToggleAccept);
  const canMarkVisited = Boolean(!isVisited && actions?.onToggleVisited);
  const showVisitedStatus = Boolean(isVisited && actions);
  const canCheckin = Boolean(!isVisited && actions?.onOpenCheckin);
  const statusActionCount =
    Number(canToggleAccept) +
    Number(canMarkVisited || showVisitedStatus) +
    Number(canCheckin);
  const hasStatusActions = statusActionCount > 0;

  const canSwap = Boolean(!isVisited && actions?.onSwap);
  const hasAnyActions = hasGoActions || hasStatusActions || canSwap;

  const rideStop = place
    ? {
        place_name: displayName,
        address: place.address,
        latitude: place.lat,
        longitude: place.lng,
        transit_info: stop?.transit_info
      }
    : null;

  const handleCopyAddress = async () => {
    if (!place?.address) return;
    try {
      await copyText(place.address);
      setCopyState('copied');
    } catch {
      setCopyState('error');
    }
  };

  const handleConfirmSwap = () => {
    if (!selectedReplacement || !actions?.onSwap || !stop) return;
    actions.onSwap(stop, selectedReplacement);
    setShowSwapList(false);
    onClose();
  };

  const handleLocate = () => {
    if (!actions?.onLocate || !stop) return;
    actions.onLocate(stop);
    if (!isDesktop) onClose();
  };

  const panelInitial = reduced
    ? { opacity: 1 }
    : isDesktop
      ? { x: '100%', opacity: 0.7 }
      : { y: '100%', opacity: 0.7 };
  const panelAnimate = reduced ? { opacity: 1 } : { x: 0, y: 0, opacity: 1 };
  const panelExit = reduced
    ? { opacity: 0 }
    : isDesktop
      ? { x: '100%', opacity: 0.7 }
      : { y: '100%', opacity: 0.7 };

  return (
    <>
      <AnimatePresence>
        {isOpen && entry ? (
          <div className="fixed inset-0 z-50 flex items-end justify-center md:items-stretch md:justify-end">
            <motion.div
              aria-hidden="true"
              onClick={onClose}
              initial={{ opacity: reduced ? 1 : 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: reduced ? 0 : 0.18, ease: DRAWER_EASE }}
              className="fixed inset-0 bg-vn-ink/20"
            />

            <motion.aside
              ref={panelRef}
              role="dialog"
              aria-modal="true"
              aria-labelledby={titleId}
              tabIndex={-1}
              initial={panelInitial}
              animate={panelAnimate}
              exit={panelExit}
              transition={{ duration: reduced ? 0 : 0.2, ease: DRAWER_EASE }}
              className="relative z-10 flex max-h-[85dvh] w-full flex-col overflow-hidden rounded-t-3xl border-t border-vn-rule bg-vn-paper-hi pb-[env(safe-area-inset-bottom)] shadow-soft outline-none md:h-full md:max-h-none md:w-[min(440px,100vw)] md:rounded-none md:border-l md:border-t-0 md:pb-0"
            >
              {/* Mobile drag indicator (decorative) */}
              <div
                aria-hidden="true"
                className="flex shrink-0 justify-center pb-1.5 pt-2.5 md:hidden"
              >
                <span className="h-1 w-10 rounded-full bg-vn-rule" />
              </div>

              {/* Floating Back & Close controls */}
              <div className="pointer-events-none absolute inset-x-0 top-6 z-20 flex items-center justify-between px-3.5 md:top-3.5">
                <div>
                  {canGoBack ? (
                    <button
                      type="button"
                      onClick={onBack}
                      className="pointer-events-auto inline-flex min-h-10 items-center gap-1.5 rounded-full bg-vn-ink/75 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-vn-ink active:scale-[0.97]"
                    >
                      <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{t('place.back')}</span>
                    </button>
                  ) : null}
                </div>

                <button
                  ref={closeBtnRef}
                  type="button"
                  onClick={onClose}
                  aria-label={t('common.close')}
                  className="pointer-events-auto grid h-10 w-10 place-items-center rounded-full bg-vn-ink/75 text-white transition-colors hover:bg-vn-ink active:scale-[0.97]"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>

              {/* Scrollable drawer content */}
              <div
                ref={scrollRef}
                data-lenis-prevent
                className="scrollbar-thin min-h-0 flex-1 overflow-y-auto overscroll-contain"
              >
                {notFound && !place ? (
                  <div className="flex flex-col items-center justify-center px-6 py-20 text-center">
                    <span className="grid h-14 w-14 place-items-center rounded-2xl border border-vn-rule bg-vn-paper text-vn-muted">
                      <MapPin className="h-6 w-6" aria-hidden="true" />
                    </span>
                    <h2
                      id={titleId}
                      className="mt-4 font-display text-xl font-bold text-vn-ink"
                    >
                      {t('place.notFoundTitle')}
                    </h2>
                    <p className="mt-1.5 max-w-xs text-sm text-vn-ink-2">
                      {t('place.notFoundBody')}
                    </p>
                    <button
                      type="button"
                      onClick={onClose}
                      className="mt-5 inline-flex min-h-11 items-center rounded-xl border border-vn-rule bg-vn-paper-hi px-4 py-2 text-sm font-semibold text-vn-ink-2 transition-colors hover:bg-vn-paper active:scale-[0.97]"
                    >
                      {t('common.close')}
                    </button>
                  </div>
                ) : (
                  <>
                    {/* 1. Hero photo gallery or single 16:9 photo */}
                    {showGallery ? (
                      <PlaceGallery
                        photos={galleryPhotos}
                        place={place || stop}
                        placeName={displayName}
                        categoryKey={categoryKey}
                        fallbackSourceUrl={mapsUrl}
                        lang={lang}
                        t={t}
                      />
                    ) : (
                      <>
                        <div className="relative aspect-[16/9] w-full shrink-0 overflow-hidden bg-vn-paper-2">
                          {String(displayPhoto || '').trim() ? (
                            <img
                              src={displayPhoto}
                              alt={displayName}
                              width="640"
                              height="360"
                              decoding="async"
                              onError={() => setImageFailed(true)}
                              className="h-full w-full object-cover"
                            />
                          ) : loadingDetail && !place ? (
                            <div className="h-full w-full animate-pulse bg-vn-paper-2" />
                          ) : (
                            <PlacePhotoFallback
                              place={place || stop || { category: categoryKey || 'sightseeing' }}
                              variant="hero"
                              note={t('place.noPhoto')}
                            />
                          )}

                          {showCheckinBadge ? (
                            <>
                              <div
                                aria-hidden="true"
                                className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-vn-ink/70 to-transparent"
                              />
                              <span className="absolute bottom-2.5 right-3 inline-flex items-center gap-1 rounded-full bg-emerald-700 px-2.5 py-0.5 text-xs font-semibold text-white">
                                <Camera className="h-3 w-3" aria-hidden="true" />
                                <span>{t('place.checkedIn')}</span>
                              </span>
                            </>
                          ) : null}
                        </div>

                        {showPhotoCredit ? (
                          <div className="flex flex-wrap items-center justify-end gap-x-2 gap-y-0.5 border-b border-vn-rule bg-vn-paper px-4 py-1.5 text-xs font-medium text-vn-ink-2 sm:px-5">
                            {photoSourceUrl ? (
                              <a
                                href={photoSourceUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 transition-colors hover:text-vn-lacquer-deep hover:underline"
                              >
                                <span>{photoCredit}</span>
                                <ExternalLink className="h-3 w-3 opacity-75" aria-hidden="true" />
                              </a>
                            ) : (
                              <span>{photoCredit}</span>
                            )}
                            {photoLicense ? (
                              <>
                                <span aria-hidden="true">·</span>
                                {photoLicenseUrl ? (
                                  <a
                                    href={photoLicenseUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="font-semibold transition-colors hover:text-vn-lacquer-deep hover:underline"
                                  >
                                    {photoLicense}
                                  </a>
                                ) : (
                                  <span className="font-medium">{photoLicense}</span>
                                )}
                              </>
                            ) : null}
                          </div>
                        ) : null}
                      </>
                    )}

                    <div className="space-y-5 p-4 sm:p-5">
                      {/* 2. Title + Category & District chips */}
                      <div>
                        <h2
                          id={titleId}
                          className="font-display text-xl font-bold leading-snug text-vn-ink"
                        >
                          {displayName}
                        </h2>

                        <div className="mt-2 flex flex-wrap items-center gap-1.5">
                          {categoryKey ? (
                            <span className="inline-flex items-center rounded-full border border-vn-rule bg-vn-paper px-2.5 py-0.5 text-xs font-semibold text-vn-ink-2">
                              {t(`category.${categoryKey}`)}
                            </span>
                          ) : null}

                          {place?.district ? (
                            <span className="inline-flex items-center rounded-full border border-vn-rule bg-vn-paper-hi px-2.5 py-0.5 text-xs font-semibold text-vn-ink-2">
                              {place.district}
                            </span>
                          ) : null}

                          {timeSlot ? (
                            <span className="inline-flex items-center rounded-full bg-vn-ink px-2.5 py-0.5 text-xs font-semibold text-white tabular-nums">
                              {timeSlot}
                            </span>
                          ) : null}

                          {itineraryMeal(stop) ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-semibold text-amber-900">
                              <Utensils className="h-3 w-3" aria-hidden="true" />
                              <span>{t(`itinerary.meal.${itineraryMeal(stop)}`)}</span>
                            </span>
                          ) : null}
                        </div>
                      </div>

                      {/* Itinerary stop status banners */}
                      {isVisited ? (
                        <div className="flex items-start gap-2.5 rounded-xl border border-vn-jade-soft bg-vn-jade-soft/35 p-3 text-sm text-vn-jade-ink">
                          <CheckCircle2
                            className="mt-0.5 h-4 w-4 shrink-0 text-vn-jade-ink"
                            aria-hidden="true"
                          />
                          <div>
                            <p className="font-semibold">{t('place.visitedBannerTitle')}</p>
                            <p className="mt-0.5 text-vn-ink-2">
                              {t('place.visitedBannerBody')}
                            </p>
                          </div>
                        </div>
                      ) : isAccepted ? (
                        <div className="flex items-center gap-2 rounded-xl border border-vn-jade-soft bg-vn-jade-soft/30 px-3 py-2 text-xs font-semibold text-vn-jade-ink">
                          <CheckCircle2
                            className="h-4 w-4 shrink-0 text-vn-jade-ink"
                            aria-hidden="true"
                          />
                          <span>{t('place.acceptedBanner')}</span>
                        </div>
                      ) : null}

                      {/* Non-blocking error note when enrichment fails */}
                      {detailError ? (
                        <p
                          role="status"
                          className="flex items-center gap-1.5 text-sm text-vn-muted"
                        >
                          <AlertCircle className="h-3.5 w-3.5 shrink-0 text-vn-muted" aria-hidden="true" />
                          <span>{t('place.loadError')}</span>
                        </p>
                      ) : null}

                      {/* 3. Quick facts grid */}
                      <PlaceFacts
                        place={place}
                        stop={stop}
                        memberCount={memberCount}
                        loading={loadingDetail}
                      />

                      {/* 4. Description, stop notes, and check-in memory */}
                      {displayDescription ? (
                        <div>
                          <h3 className="font-display text-sm font-semibold text-vn-ink">
                            {t('place.section.about')}
                          </h3>
                          <p className="mt-1.5 text-sm leading-relaxed text-vn-ink-2">
                            {displayDescription}
                          </p>
                        </div>
                      ) : loadingDetail ? (
                        <div className="space-y-2" aria-hidden="true">
                          <div className="h-3.5 w-20 animate-pulse rounded bg-vn-paper-2" />
                          <div className="h-3 w-full animate-pulse rounded bg-vn-paper-2" />
                          <div className="h-3 w-4/5 animate-pulse rounded bg-vn-paper-2" />
                        </div>
                      ) : null}

                      {stop?.notes ? (
                        <p className="rounded-xl border border-vn-rule bg-vn-paper px-3 py-2.5 text-sm leading-relaxed text-vn-ink-2">
                          <strong className="font-medium text-vn-ink">
                            {t('place.section.note')}:{' '}
                          </strong>
                          {stop.notes}
                        </p>
                      ) : null}

                      {stop?.checkin_photo ? (
                        <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-3 text-xs">
                          <div className="flex items-center gap-2 font-semibold text-emerald-900">
                            <Camera className="h-4 w-4 text-emerald-700" aria-hidden="true" />
                            <span>{t('place.checkinPhotoTitle')}</span>
                            {stop.checkin_time ? (
                              <span className="font-normal text-emerald-700">
                                ({stop.checkin_time})
                              </span>
                            ) : null}
                          </div>
                          {stop.checkin_note ? (
                            <p className="mt-1 text-emerald-800">“{stop.checkin_note}”</p>
                          ) : null}
                        </div>
                      ) : null}

                      {/* 5. Tags */}
                      {place?.tags?.length > 0 ? (
                        <div className="flex flex-wrap gap-1.5">
                          {place.tags.map((tag) => (
                            <span
                              key={tag}
                              className="rounded-full border border-vn-rule bg-vn-paper px-2.5 py-0.5 text-xs font-medium text-vn-ink-2"
                            >
                              {tag}
                            </span>
                          ))}
                        </div>
                      ) : null}

                      {/* 6. Address + Copy */}
                      {place?.address ? (
                        <div className="rounded-xl border border-vn-rule bg-vn-paper-hi p-3.5">
                          <div className="flex items-start justify-between gap-3 text-sm text-vn-ink-2">
                            <div className="flex min-w-0 flex-1 items-start gap-2.5">
                              <MapPin
                                className="mt-0.5 h-4 w-4 shrink-0 text-vn-lacquer-deep"
                                aria-hidden="true"
                              />
                              <div className="min-w-0 flex-1">
                                <p className="text-xs font-medium text-vn-muted">
                                  {t('place.section.address')}
                                </p>
                                <p className="mt-0.5 break-words text-sm leading-relaxed text-vn-ink">
                                  {place.address}
                                </p>
                              </div>
                            </div>

                            <button
                              type="button"
                              onClick={handleCopyAddress}
                              className="inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-xl border border-vn-rule bg-vn-paper px-3 py-2 text-xs font-semibold text-vn-ink-2 transition-colors hover:border-vn-ink-2/40 hover:bg-vn-paper-2 active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-vn-lacquer focus-visible:ring-offset-2"
                            >
                              {copyState === 'copied' ? (
                                <Check className="h-3.5 w-3.5 text-vn-jade-ink" aria-hidden="true" />
                              ) : (
                                <Copy className="h-3.5 w-3.5 text-vn-muted" aria-hidden="true" />
                              )}
                              <span>
                                {copyState === 'copied'
                                  ? t('place.copied')
                                  : copyState === 'error'
                                    ? t('place.copyError')
                                    : t('place.copyAddress')}
                              </span>
                            </button>
                          </div>

                          <span
                            role="status"
                            aria-live="polite"
                            aria-atomic="true"
                            className="sr-only"
                          >
                            {copyState === 'copied'
                              ? t('place.copied')
                              : copyState === 'error'
                                ? t('place.copyError')
                                : ''}
                          </span>
                        </div>
                      ) : null}

                      {/* 7. Grouped actions: Go -> Status -> Swap */}
                      {hasAnyActions ? (
                        <section
                          aria-labelledby={actionsHeadingId}
                          className="space-y-4 border-t border-vn-rule pt-4"
                        >
                          <h3
                            id={actionsHeadingId}
                            className="font-display text-sm font-semibold text-vn-ink"
                          >
                            {t('place.section.actions')}
                          </h3>

                          {hasGoActions ? (
                            <div
                              role="group"
                              aria-labelledby={goGroupId}
                              className="space-y-2"
                            >
                              <p
                                id={goGroupId}
                                className="text-xs font-medium text-vn-muted"
                              >
                                {t('place.actions.go')}
                              </p>
                              <div className="grid grid-cols-2 gap-2 lg:grid-flow-col lg:auto-cols-fr">
                                {mapsUrl ? (
                                  <a
                                    href={mapsUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className={cn(
                                      ACTION_BTN_BASE,
                                      ACTION_BTN_PRIMARY,
                                      'px-2.5 sm:px-3',
                                      goActionCount !== 2 && 'col-span-2 lg:col-span-1'
                                    )}
                                  >
                                    <span className="grid h-4 w-4 shrink-0 place-items-center rounded bg-white/95 p-0.5">
                                      <img
                                        src={GOOGLE_MAPS_LOGO}
                                        alt=""
                                        aria-hidden="true"
                                        className="h-3 w-3 object-contain"
                                      />
                                    </span>
                                    <span className="whitespace-nowrap">{t('place.directions')}</span>
                                    <ExternalLink className="h-3 w-3 shrink-0 opacity-85" aria-hidden="true" />
                                  </a>
                                ) : null}

                                {canBookRide ? (
                                  <button
                                    type="button"
                                    onClick={() => setShowRideModal(true)}
                                    className={cn(
                                      ACTION_BTN_BASE,
                                      ACTION_BTN_SECONDARY,
                                      'px-2.5 sm:px-3',
                                      goActionCount === 1 && 'col-span-2 lg:col-span-1'
                                    )}
                                  >
                                    <Bike className="h-3.5 w-3.5 shrink-0 text-vn-ink-2" aria-hidden="true" />
                                    <span>{t('place.bookRide')}</span>
                                  </button>
                                ) : null}

                                {canLocate ? (
                                  <button
                                    type="button"
                                    onClick={handleLocate}
                                    className={cn(
                                      ACTION_BTN_BASE,
                                      ACTION_BTN_SECONDARY,
                                      goActionCount === 1 && 'col-span-2 lg:col-span-1'
                                    )}
                                  >
                                    <MapPin className="h-3.5 w-3.5 shrink-0 text-vn-ink-2" aria-hidden="true" />
                                    <span>{t('itinerary.card.showOnMap')}</span>
                                  </button>
                                ) : null}
                              </div>
                            </div>
                          ) : null}

                          {hasStatusActions ? (
                            <div
                              role="group"
                              aria-labelledby={statusGroupId}
                              className="space-y-2"
                            >
                              <p
                                id={statusGroupId}
                                className="text-xs font-medium text-vn-muted"
                              >
                                {t('place.actions.status')}
                              </p>
                              <div className="grid grid-cols-2 gap-2 lg:grid-flow-col lg:auto-cols-fr">
                                {canToggleAccept ? (
                                  <button
                                    type="button"
                                    onClick={() => actions.onToggleAccept(stop)}
                                    className={cn(
                                      ACTION_BTN_BASE,
                                      isAccepted
                                        ? ACTION_BTN_ACTIVE
                                        : cn(
                                            ACTION_BTN_SECONDARY,
                                            'hover:border-vn-jade hover:bg-vn-jade-soft/20 hover:text-vn-jade-ink'
                                          ),
                                      statusActionCount === 1 && 'col-span-2 lg:col-span-1'
                                    )}
                                  >
                                    {isAccepted ? (
                                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                    ) : (
                                      <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                    )}
                                    <span>
                                      {isAccepted
                                        ? t('itinerary.card.unaccept')
                                        : t('itinerary.card.accept')}
                                    </span>
                                  </button>
                                ) : null}

                                {canMarkVisited ? (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      onClose();
                                      actions.onToggleVisited(stop);
                                    }}
                                    className={cn(
                                      ACTION_BTN_BASE,
                                      ACTION_BTN_SECONDARY,
                                      'hover:border-vn-jade hover:bg-vn-jade-soft/20 hover:text-vn-jade-ink',
                                      statusActionCount === 1 && 'col-span-2 lg:col-span-1'
                                    )}
                                  >
                                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                    <span>{t('itinerary.card.markVisited')}</span>
                                  </button>
                                ) : showVisitedStatus ? (
                                  <span
                                    className={cn(
                                      ACTION_BTN_BASE,
                                      'border-vn-jade-soft bg-vn-jade-soft/45 text-vn-jade-ink',
                                      statusActionCount === 1 && 'col-span-2 lg:col-span-1'
                                    )}
                                  >
                                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                    <span>{t('itinerary.card.visitedLocked')}</span>
                                  </span>
                                ) : null}

                                {canCheckin ? (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      onClose();
                                      actions.onOpenCheckin(stop);
                                    }}
                                    className={cn(
                                      ACTION_BTN_BASE,
                                      ACTION_BTN_SECONDARY,
                                      (statusActionCount === 1 || statusActionCount === 3) &&
                                        'col-span-2 lg:col-span-1'
                                    )}
                                  >
                                    <Camera className="h-3.5 w-3.5 shrink-0 text-vn-ink-2" aria-hidden="true" />
                                    <span>{t('place.checkin')}</span>
                                  </button>
                                ) : null}
                              </div>
                            </div>
                          ) : null}

                          {canSwap ? (
                            <div className="border-t border-vn-rule/70 pt-3">
                              <button
                                type="button"
                                onClick={() => setShowSwapList((prev) => !prev)}
                                aria-expanded={showSwapList}
                                aria-controls={swapPanelId}
                                className={cn(
                                  ACTION_BTN_BASE,
                                  'w-full lg:w-auto',
                                  showSwapList
                                    ? 'border-vn-lacquer-soft bg-vn-lacquer/10 text-vn-lacquer-deep'
                                    : 'border-vn-rule bg-vn-paper text-vn-ink-2 hover:border-vn-lacquer-soft hover:bg-vn-lacquer/10 hover:text-vn-lacquer-deep'
                                )}
                              >
                                <RefreshCw className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                <span>{t('itinerary.card.swap')}</span>
                                <ChevronDown
                                  className={cn('h-3.5 w-3.5 shrink-0 transition-transform duration-150 motion-reduce:transition-none', showSwapList && 'rotate-180')}
                                  aria-hidden="true"
                                />
                              </button>
                            </div>
                          ) : null}

                          {/* Inline swap alternatives picker */}
                          {canSwap && showSwapList ? (
                            <div
                              id={swapPanelId}
                              className="space-y-2.5 rounded-2xl border border-vn-rule bg-vn-paper p-3.5"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <h4 className="font-display text-sm font-semibold text-vn-ink">
                                  {t('place.swap.title')}
                                </h4>
                              </div>

                              {alternatives.length === 0 ? (
                                <p className="text-xs text-vn-muted">{t('place.swap.empty')}</p>
                              ) : (
                                <>
                                  <div className="max-h-56 space-y-2 overflow-y-auto pr-0.5">
                                    {alternatives.map((alt) => {
                                      const isSelected =
                                        selectedReplacement?.place_id === alt.place_id;
                                      const altCatKey = resolveCategoryKey(alt.category);
                                      return (
                                        <button
                                          key={alt.place_id}
                                          type="button"
                                          onClick={() => setSelectedReplacement(alt)}
                                          aria-pressed={isSelected}
                                          className={cn(
                                            'flex w-full items-center justify-between gap-3 rounded-xl border p-2.5 text-left transition-colors',
                                            isSelected
                                              ? 'border-vn-lacquer bg-vn-lacquer/10 ring-1 ring-vn-lacquer-soft/60'
                                              : 'border-vn-rule bg-vn-paper-hi hover:border-vn-rule'
                                          )}
                                        >
                                          <div className="flex min-w-0 items-center gap-2.5">
                                            <span
                                              aria-hidden="true"
                                              className={cn(
                                                'grid h-5 w-5 shrink-0 place-items-center rounded-full border',
                                                isSelected
                                                  ? 'border-vn-lacquer bg-vn-lacquer text-white'
                                                  : 'border-vn-rule bg-vn-paper-hi text-transparent'
                                              )}
                                            >
                                              <Check className="h-3 w-3" strokeWidth={3} />
                                            </span>
                                            <div className="min-w-0">
                                              <p className="truncate text-sm font-semibold text-vn-ink">
                                                {alt.place_name}
                                              </p>
                                              <p className="text-xs text-vn-muted">
                                                {alt.district} ·{' '}
                                                {alt.estimated_cost > 0
                                                  ? formatVnd(alt.estimated_cost, lang)
                                                  : t('place.fact.free')}
                                              </p>
                                            </div>
                                          </div>
                                          <span className="shrink-0 rounded-md bg-vn-paper-2 px-2 py-0.5 text-xs font-medium text-vn-ink-2">
                                            {t(`category.${altCatKey}`)}
                                          </span>
                                        </button>
                                      );
                                    })}
                                  </div>

                                  <div className="flex items-center justify-end gap-2 pt-1">
                                    <button
                                      type="button"
                                      disabled={!selectedReplacement || swapping}
                                      onClick={handleConfirmSwap}
                                      className="inline-flex min-h-9 items-center gap-1.5 rounded-xl bg-vn-lacquer px-3.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-vn-lacquer-hover disabled:cursor-not-allowed disabled:opacity-50"
                                    >
                                      <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                                      <span>{t('place.swap.confirm')}</span>
                                    </button>
                                  </div>
                                </>
                              )}
                            </div>
                          ) : null}
                        </section>
                      ) : null}

                      {/* 8. Nearby places */}
                      <NearbyPlaces
                        places={nearby}
                        loading={loadingNearby}
                        onSelect={onSelectNearby}
                      />
                    </div>
                  </>
                )}
              </div>
            </motion.aside>
          </div>
        ) : null}
      </AnimatePresence>

      <RidePickerModal
        stop={rideStop}
        originStop={actions?.originStop || null}
        routeLeg={actions?.routeLeg || null}
        memberCount={actions?.memberCount || 1}
        transportMode={actions?.transportMode}
        isOpen={Boolean(showRideModal && rideStop)}
        onClose={() => setShowRideModal(false)}
      />
    </>
  );
}
