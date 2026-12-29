import { Check, Copy, ExternalLink, Loader2, MapPin, Smartphone, X } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useFocusTrap } from '../../hooks/useFocusTrap.js';
import { useI18n } from '../../i18n/I18nContext.jsx';
import { api, isBackendEnabled } from '../../lib/api.js';
import {
  detectPlatform,
  GOOGLE_MAPS_LOGO,
  googleMapsDirectionsUrl,
  googlePlayStoreUrl,
  iosAppStoreUrl,
  RIDE_APPS,
  rideAppLaunchPlan,
  rideDestinationText
} from '../../lib/externalApps.js';
import { formatVnd } from '../../lib/format.js';
import {
  carsNeededForGroup,
  estimateBrandFares,
  MIN_FARE_KM,
  resolvePointCoords,
  resolveRideLegMetrics,
  WALK_THRESHOLD_KM
} from '../../lib/transitPricing.js';

// Màu lấy đúng từ file logo chính hãng (client/public/images/brands/*): Grab #00B14F,
// Xanh SM #28BDBF, Be #0A60B0. Màu chữ chọn theo tương phản WCAG AA ≥ 4.5:1
// (chữ trắng trên Grab/Xanh SM chỉ đạt 2.84 / 2.30 nên dùng chữ đậm #0F172A).
const BRAND_STYLES = {
  grab: {
    border: 'border-[#00B14F]/50',
    bg: 'bg-[#00B14F]/10',
    btn: 'bg-[#00B14F] text-vn-ink hover:brightness-95'
  },
  xanhsm: {
    border: 'border-[#28BDBF]/60',
    bg: 'bg-[#28BDBF]/10',
    btn: 'bg-[#28BDBF] text-vn-ink hover:brightness-95'
  },
  be: {
    border: 'border-[#0A60B0]/50',
    bg: 'bg-[#0A60B0]/10',
    btn: 'bg-[#0A60B0] text-white hover:brightness-110'
  }
};

export default function RidePickerModal({
  stop,
  originStop = null,
  routeLeg = null,
  memberCount = 1,
  isOpen,
  onClose,
  transportMode,
  platformOverride
}) {
  const { lang, t } = useI18n();
  const titleId = useId();
  const [selectedService, setSelectedService] = useState('grab');
  const [copyState, setCopyState] = useState('idle'); // 'idle' | 'copied' | 'manual'
  const [estimateState, setEstimateState] = useState({ status: 'idle', data: null });
  const panelRef = useRef(null);
  const closeBtnRef = useRef(null);
  const manualInputRef = useRef(null);

  const platform = useMemo(() => {
    if (platformOverride) return platformOverride;
    return detectPlatform(
      typeof navigator !== 'undefined' ? navigator.userAgent : '',
      typeof navigator !== 'undefined' ? navigator.maxTouchPoints : 0
    );
  }, [platformOverride]);

  const stopKey = `${stop?.place_id || stop?.place_name || ''}-${stop?.address || ''}-${stop?.latitude ?? stop?.lat ?? ''},${stop?.longitude ?? stop?.lng ?? ''}`;
  const originKey = `${originStop?.place_id || originStop?.place_name || ''}-${originStop?.latitude ?? originStop?.lat ?? ''},${originStop?.longitude ?? originStop?.lng ?? ''}`;
  const active = Boolean(isOpen && stop);
  const isRaining = Boolean(stop?.transit_info?.is_rain_mode);
  const baseMode = transportMode || stop?.transit_info?.mode || 'grab_bike';
  const isSelfDrive = baseMode === 'self_drive' || stop?.transit_info?.mode === 'self_drive';
  const backendEnabled = isBackendEnabled();

  useEffect(() => {
    setCopyState('idle');
  }, [isOpen, stopKey]);

  useEffect(() => {
    if (!active || isSelfDrive) {
      setEstimateState({ status: 'idle', data: null });
      return;
    }

    const originCoords = resolvePointCoords(originStop);
    const destCoords = resolvePointCoords(stop);
    const samePoint =
      originCoords &&
      destCoords &&
      Math.abs(originCoords.lat - destCoords.lat) < 1e-6 &&
      Math.abs(originCoords.lng - destCoords.lng) < 1e-6;

    if (!originCoords || !destCoords || samePoint) {
      setEstimateState({ status: 'unavailable', data: null });
      return;
    }

    if (typeof api.estimateTransit !== 'function') {
      setEstimateState({ status: 'unavailable', data: null });
      return;
    }

    let cancelled = false;
    setEstimateState({ status: 'loading', data: null });

    api
      .estimateTransit({
        originLat: originCoords.lat,
        originLng: originCoords.lng,
        destLat: destCoords.lat,
        destLng: destCoords.lng,
        isRaining
      })
      .then((res) => {
        if (cancelled) return;
        if (res && Number.isFinite(Number(res.distance_km))) {
          setEstimateState({ status: 'ready', data: res });
        } else {
          setEstimateState({ status: 'error', data: null });
        }
      })
      .catch(() => {
        if (!cancelled) setEstimateState({ status: 'error', data: null });
      });

    return () => {
      cancelled = true;
    };
  }, [active, stopKey, originKey, isRaining, backendEnabled, isSelfDrive]);

  useFocusTrap({
    active,
    containerRef: panelRef,
    onClose,
    initialFocusRef: closeBtnRef
  });

  useEffect(() => {
    if (copyState === 'manual' && manualInputRef.current) {
      manualInputRef.current.focus();
      manualInputRef.current.select();
    }
  }, [copyState]);

  if (!active) return null;

  const live = estimateState.status === 'ready' ? estimateState.data : null;
  const { hasReliableDistance, distanceKm, estimatedMin, providers: matchedProviders } =
    resolveRideLegMetrics({ stop, originStop, routeLeg, live });

  const safeMemberCount = Math.max(1, Math.round(Number(memberCount) || 1));
  const carsNeeded = Math.max(
    Number(stop.transit_info?.cars_needed) || 1,
    carsNeededForGroup(safeMemberCount)
  );
  const effectiveMode = isRaining && !isSelfDrive ? 'grab_car' : baseMode;
  const preferCar = effectiveMode === 'grab_car' || safeMemberCount > 2;

  const brandFares = hasReliableDistance && !isSelfDrive
    ? estimateBrandFares(distanceKm, {
        isRaining,
        memberCount: safeMemberCount,
        providers: matchedProviders
      })
    : [];
  const selectedFareInfo = brandFares.find((b) => b.id === selectedService) || brandFares[0] || null;
  const estimatedFare = selectedFareInfo
    ? preferCar
      ? selectedFareInfo.totalCarFareVnd
      : selectedFareInfo.totalBikeFareVnd
    : null;

  const isMinFare = hasReliableDistance && distanceKm <= MIN_FARE_KM;
  const isShortWalk =
    hasReliableDistance && distanceKm > 0 && distanceKm < WALK_THRESHOLD_KM && !isRaining;
  const shortWalkMeters = hasReliableDistance ? Math.max(50, Math.round(distanceKm * 1000)) : 0;
  const shortWalkMin = hasReliableDistance ? Math.max(1, Math.round((distanceKm / 5) * 60)) : 0;

  const destinationText = rideDestinationText(stop);
  const selectedApp = RIDE_APPS.find((app) => app.id === selectedService) || RIDE_APPS[0];
  const selectedPlan = rideAppLaunchPlan(selectedApp.id, platform);
  const isDesktop = selectedPlan.kind === 'desktop';

  const directionsUrl = googleMapsDirectionsUrl({
    origin: originStop
      ? {
          lat: originStop.latitude ?? originStop.lat,
          lng: originStop.longitude ?? originStop.lng,
          name: originStop.place_name || originStop.name,
          address: originStop.address,
          label: originStop.label
        }
      : undefined,
    lat: stop.latitude ?? stop.lat,
    lng: stop.longitude ?? stop.lng,
    name: stop.place_name || stop.name,
    address: stop.address,
    label: stop.label,
    transportMode: effectiveMode
  });

  const copyDestinationInClick = () => {
    if (!destinationText) return;
    if (typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function') {
      try {
        navigator.clipboard
          .writeText(destinationText)
          .then(() => {
            setCopyState('copied');
          })
          .catch(() => {
            setCopyState('manual');
          });
      } catch {
        setCopyState('manual');
      }
    } else {
      setCopyState('manual');
    }
  };

  const formattedFare = estimatedFare != null ? formatVnd(estimatedFare, lang) : null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      data-lenis-prevent
      className="modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-vn-ink/70 p-3 sm:p-4"
      onClick={onClose}
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        data-lenis-prevent
        onClick={(e) => e.stopPropagation()}
        className="modal-panel relative flex max-h-[90dvh] w-full max-w-lg flex-col overflow-y-auto overscroll-contain rounded-3xl border border-vn-rule bg-vn-paper-hi p-5 shadow-soft outline-none sm:p-6"
      >
        <button
          ref={closeBtnRef}
          type="button"
          onClick={onClose}
          aria-label={t('common.close')}
          className="absolute right-4 top-4 grid h-9 w-9 place-items-center rounded-full bg-vn-paper-2 text-vn-ink-2 transition-colors hover:bg-vn-paper-2 hover:text-vn-ink"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>

        {isSelfDrive ? (
          <div className="space-y-2 pr-10">
            <h3 id={titleId} className="font-bold">{t('trip.route.self')}</h3>
            <p>{destinationText}</p>
            {directionsUrl && <a href={directionsUrl} target="_blank" rel="noopener noreferrer" className="btn-secondary">
              <ExternalLink size={16} aria-hidden="true" />{t('trip.route.go')}
              <span className="sr-only"> ({t('trip.route.newTab')})</span>
            </a>}
          </div>
        ) : <>
        {/* Tiêu đề Modal */}
        <div className="flex items-center gap-2.5 border-b border-vn-rule pb-3.5 pr-10">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-vn-lacquer text-white">
            <MapPin className="h-5 w-5" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h3 id={titleId} className="font-display text-base font-extrabold text-vn-ink sm:text-lg">
              {t('ride.modalTitle')}
            </h3>
            <p className="text-xs text-vn-ink-2">{t('ride.modalSubtitle')}</p>
          </div>
        </div>

        {/* Thông tin điểm đến & Ước tính cước của ứng dụng */}
        <div className="mt-3.5 rounded-2xl border border-vn-rule bg-vn-paper p-3.5 text-xs">
          <div className="flex items-start gap-2">
            <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-vn-lacquer-deep" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <span className="text-[11px] font-semibold text-vn-ink-2">
                {t('ride.destinationLabel')}
              </span>
              <p
                title={stop.place_name || stop.name}
                className="truncate font-display text-sm font-bold text-vn-ink"
              >
                {stop.place_name || stop.name}
              </p>
              {stop.address ? (
                <p title={stop.address} className="line-clamp-1 text-xs text-vn-ink-2">
                  {stop.address}
                </p>
              ) : null}
            </div>
          </div>

          <div aria-live="polite" aria-atomic="true">
            {estimateState.status === 'loading' && (
              <p role="status" className="flex items-center gap-2">
                <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />{t('ride.estimateLoading')}
              </p>
            )}
            {estimateState.status === 'error' && <p>{t('ride.estimateError')}</p>}
          </div>
          {hasReliableDistance ? (
            <>
              <div className="mt-2.5 flex items-center justify-between border-t border-slate-200 pt-2 text-xs font-semibold text-slate-700">
                <span className="inline-flex flex-wrap items-center gap-1.5 tabular-nums">
                  <span>{t('ride.tripEstimateMeta', { km: distanceKm, min: estimatedMin })}</span>
                  {isRaining ? (
                    <span className="rounded-md bg-sky-100 px-1.5 py-0.5 text-[10px] font-bold text-sky-800">
                      {t('ride.rainModeTag')}
                    </span>
                  ) : null}
                  {carsNeeded > 1 && preferCar ? (
                    <span className="rounded-md bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-800">
                      {t('ride.carsCount', { cars: carsNeeded })}
                    </span>
                  ) : null}
                  {!preferCar && safeMemberCount > 1 ? (
                    <span className="rounded-md bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-800">
                      {t('itinerary.transit.bikesCount', { count: safeMemberCount })}
                    </span>
                  ) : null}
                </span>
                <span className="font-bold text-emerald-700 tabular-nums">
                  {t('ride.estimatedFare', { fare: formattedFare })}
                </span>
              </div>

              {isMinFare ? (
                <p className="mt-2 rounded-xl bg-amber-50/90 px-2.5 py-1.5 text-[11px] leading-snug text-amber-900">
                  {isRaining ? t('ride.minFareRainNote') : t('ride.minFareNote')}
                </p>
              ) : null}

              {safeMemberCount > 4 ? (
                <p className="mt-1.5 rounded-xl bg-slate-100 px-2.5 py-1.5 text-[11px] leading-snug text-slate-700">
                  {t('ride.groupCarsNote', { count: safeMemberCount, cars: carsNeeded })}
                </p>
              ) : null}

              {isShortWalk ? (
                <p className="mt-1.5 rounded-xl bg-emerald-50 px-2.5 py-1.5 text-[11px] font-medium leading-snug text-emerald-800">
                  {t('ride.shortWalkHint', { meters: shortWalkMeters, min: shortWalkMin })}
                </p>
              ) : null}
            </>
          ) : (
            <p className="mt-2.5 border-t border-slate-200 pt-2 text-[11px] leading-snug text-slate-600">
              {t('ride.estimateUnavailable')} {t('ride.noOriginEstimateHint')}
            </p>
          )}
        </div>

        {/* Toast sao chép thành công */}
        {copyState === 'copied' ? (
          <div
            role="status"
            aria-live="polite"
            className="mt-3 flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-2.5 text-xs font-semibold text-emerald-900"
          >
            <Check className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700" aria-hidden="true" />
            <span>{t('ride.copiedToast')}</span>
          </div>
        ) : null}

        {/* Ô chọn & sao chép thủ công khi Clipboard API lỗi / không khả dụng */}
        {copyState === 'manual' && destinationText ? (
          <div
            role="status"
            aria-live="polite"
            className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950"
          >
            <label htmlFor="ride-manual-copy-input" className="block font-semibold">
              {t('ride.manualCopyHint')}
            </label>
            <input
              id="ride-manual-copy-input"
              ref={manualInputRef}
              type="text"
              readOnly
              value={destinationText}
              aria-label={t('ride.manualCopyLabel')}
              onFocus={(e) => e.target.select()}
              onClick={(e) => e.target.select()}
              className="mt-1.5 w-full select-all rounded-lg border border-amber-300 bg-vn-paper-hi px-2.5 py-1.5 font-sans text-base sm:text-xs font-medium text-vn-ink outline-none focus:border-vn-lacquer"
            />
          </div>
        ) : null}

        {/* 3 LỰA CHỌN: GRAB · XANH SM · BE */}
        <div className="mt-4 space-y-2.5">
          <p className="text-xs font-bold text-vn-ink-2">{t('ride.selectProvider')}</p>

          {RIDE_APPS.map((app) => {
            const isSelected = selectedService === app.id;
            const style = BRAND_STYLES[app.id] || BRAND_STYLES.grab;
            const plan = rideAppLaunchPlan(app.id, platform);
            const fareInfo = brandFares.find((b) => b.id === app.id) || null;
            const primaryFareVnd = fareInfo
              ? preferCar
                ? fareInfo.totalCarFareVnd
                : fareInfo.totalBikeFareVnd
              : null;
            const rawPrimaryLabel = fareInfo ? (preferCar ? fareInfo.carType : fareInfo.bikeType) : null;
            const primaryLabel =
              app.id === 'xanhsm' && rawPrimaryLabel
                ? t(preferCar ? 'ride.vehicleType.xanhsm_car' : 'ride.vehicleType.xanhsm_bike')
                : rawPrimaryLabel;
            const isCheapest = fareInfo
              ? preferCar
                ? fareInfo.isCheapestCar
                : fareInfo.isCheapestBike
              : false;

            return (
              <div
                key={app.id}
                className={`group relative flex items-center justify-between gap-3 rounded-2xl border p-3.5 transition-colors ${
                  isSelected
                    ? `${style.border} ${style.bg}`
                    : 'border-vn-rule bg-vn-paper-hi hover:border-vn-rule hover:bg-vn-paper'
                }`}
              >
                <button
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => setSelectedService(app.id)}
                  className="flex min-w-0 flex-1 items-center justify-between gap-3 rounded-xl text-left"
                >
                  <span className="flex min-w-0 items-center gap-3">
                    <span className="flex h-11 w-20 shrink-0 items-center justify-center rounded-xl border border-vn-rule bg-vn-paper-hi px-2 py-1.5">
                      <img
                        src={app.logo}
                        alt={app.name}
                        width="80"
                        height="28"
                        decoding="async"
                        className="h-6 max-w-full object-contain sm:h-7"
                      />
                    </span>

                    <span className="min-w-0">
                      <span className="flex flex-wrap items-center gap-1.5">
                        <span className="font-display text-sm font-bold text-slate-900">
                          {app.name}
                        </span>
                        {isCheapest ? (
                          <span className="rounded-md bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-800">
                            {t('ride.cheapestBadge')}
                          </span>
                        ) : null}
                        {app.id === 'xanhsm' ? (
                          <span className="rounded-md bg-teal-100 px-1.5 py-0.5 text-[10px] font-bold text-teal-800">
                            {t('ride.electricBadge')}
                          </span>
                        ) : null}
                        {app.id === 'grab' && !isCheapest ? (
                          <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-700">
                            {t('ride.popularBadge')}
                          </span>
                        ) : null}
                      </span>
                      <span className="mt-0.5 block text-xs text-slate-600">
                        {primaryLabel ? `${primaryLabel} · ` : ''}{t(`ride.vehicles.${app.id}`)}
                      </span>
                      {fareInfo ? (
                        <span className="mt-0.5 block text-[11px] font-bold text-slate-900 tabular-nums">
                          ~{formatVnd(primaryFareVnd, lang)}{' '}
                          <span className="font-sans font-normal text-slate-600">
                            ({t('ride.carSummaryLine', {
                              carFare: formatVnd(fareInfo.totalCarFareVnd, lang),
                              bikeFare: formatVnd(fareInfo.totalBikeFareVnd, lang)
                            })})
                          </span>
                        </span>
                      ) : null}
                    </span>
                  </span>

                  {plan.kind === 'desktop' || !plan.href ? (
                    <span
                      aria-hidden="true"
                      className={`grid h-6 w-6 shrink-0 place-items-center rounded-full border transition-colors ${
                        isSelected
                          ? 'border-vn-lacquer bg-vn-lacquer text-white'
                          : 'border-vn-rule bg-vn-paper-hi text-transparent'
                      }`}
                    >
                      <Check className="h-3.5 w-3.5" strokeWidth={3} />
                    </span>
                  ) : null}
                </button>

                {plan.kind !== 'desktop' && plan.href ? (
                  <a
                    href={plan.href}
                    rel="noopener noreferrer"
                    onClick={() => {
                      setSelectedService(app.id);
                      copyDestinationInClick();
                    }}
                    className={`inline-flex min-h-9 shrink-0 items-center gap-1 rounded-xl px-3 py-2 text-xs font-bold transition-[filter,transform] active:scale-95 ${style.btn}`}
                  >
                    <span>{t('ride.openApp', { name: app.name })}</span>
                    <ExternalLink className="h-3 w-3" aria-hidden="true" />
                  </a>
                ) : null}
              </div>
            );
          })}
        </div>

        {/* Khối hướng dẫn riêng cho Desktop (macOS / Windows / Linux) */}
        {isDesktop ? (
          <div className="mt-4 rounded-2xl border border-vn-rule bg-vn-paper p-4 text-xs">
            <div className="flex items-start gap-2.5">
              <Smartphone className="mt-0.5 h-4 w-4 shrink-0 text-vn-ink-2" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <p className="font-display text-xs font-bold text-vn-ink sm:text-sm">
                  {t('ride.desktopOnlyTitle')}
                </p>
                <p className="mt-0.5 text-xs text-vn-ink-2">
                  {t('ride.desktopOnlyBody', { name: selectedApp.name })}
                </p>
              </div>
            </div>

            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={copyDestinationInClick}
                className="inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-vn-rule bg-vn-paper-hi px-3 py-2 text-xs font-semibold text-vn-ink transition-colors hover:border-vn-rule hover:bg-vn-paper-2 active:scale-[0.98]"
              >
                {copyState === 'copied' ? (
                  <Check className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />
                ) : (
                  <Copy className="h-3.5 w-3.5 text-vn-muted" aria-hidden="true" />
                )}
                <span>
                  {copyState === 'copied' ? t('ride.copiedShort') : t('ride.copyDestination')}
                </span>
              </button>

              <a
                href={iosAppStoreUrl(selectedApp)}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-9 items-center gap-1 rounded-xl border border-vn-rule bg-vn-paper-hi px-3 py-2 text-xs font-semibold text-vn-ink-2 transition-colors hover:border-vn-rule hover:bg-vn-paper-2"
              >
                <span>
                  {selectedApp.name} · {t('ride.appStore')}
                </span>
                <ExternalLink className="h-3 w-3 text-vn-muted" aria-hidden="true" />
              </a>

              <a
                href={googlePlayStoreUrl(selectedApp)}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-9 items-center gap-1 rounded-xl border border-vn-rule bg-vn-paper-hi px-3 py-2 text-xs font-semibold text-vn-ink-2 transition-colors hover:border-vn-rule hover:bg-vn-paper-2"
              >
                <span>
                  {selectedApp.name} · {t('ride.googlePlay')}
                </span>
                <ExternalLink className="h-3 w-3 text-vn-muted" aria-hidden="true" />
              </a>

              {directionsUrl ? (
                <a
                  href={directionsUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-vn-rule bg-vn-paper-hi px-3.5 py-2 text-xs font-semibold text-[#1A73E8] shadow-sm transition-colors hover:border-[#1A73E8]/50 hover:bg-[#1A73E8]/5 active:scale-[0.98]"
                >
                  <span className="grid h-5 w-5 shrink-0 place-items-center rounded-md bg-vn-paper-hi p-0.5">
                    <img
                      src={GOOGLE_MAPS_LOGO}
                      alt=""
                      aria-hidden="true"
                      className="h-3.5 w-3.5 object-contain"
                    />
                  </span>
                  <span>{t('ride.googleMapsDirections')}</span>
                  <ExternalLink className="h-3 w-3 opacity-80" aria-hidden="true" />
                </a>
              ) : null}
            </div>
          </div>
        ) : null}

        {/* Nút hành động cuối modal */}
        <div className="mt-5 flex items-center justify-end gap-2 border-t border-vn-rule pt-3">
          <button
            type="button"
            onClick={onClose}
            className="btn-secondary !px-4 !py-2 text-xs"
          >
            {t('common.close')}
          </button>

          {!isDesktop && selectedPlan.href ? (
            <a
              href={selectedPlan.href}
              rel="noopener noreferrer"
              onClick={copyDestinationInClick}
              className="btn-primary !px-5 !py-2 text-xs"
            >
              <span>{t('ride.openApp', { name: selectedApp.name })}</span>
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            </a>
          ) : null}
        </div>
        </>}
      </div>
    </div>
  );
}
