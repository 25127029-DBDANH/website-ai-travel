import { itineraryMeal } from "../../lib/mealPlanning.js";

import {
  Bike,
  Camera,
  Check,
  CheckCircle2,
  Compass,
  Edit2,
  Flag,
  MapPin,
  RotateCcw
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { useI18n } from '../../i18n/I18nContext.jsx';
import { cleanAnchorLabel, useAddressedPoint } from '../../lib/anchorLabels.js';
import { cn } from '../../lib/cn.js';
import { GOOGLE_MAPS_LOGO, googleMapsDirectionsUrl, resolveCoords } from '../../lib/externalApps.js';
import { formatDayLabel, formatDistance, formatVnd } from '../../lib/format.js';
import { resolveEffectiveGoogleMapsMode } from '../../lib/itineraryAdaptive.js';
import { placeDescription } from '../../lib/placeDescription.js';
import { formatStopUnitCost, stopDurationMinutes } from '../../lib/tripSummary.js';
import RidePickerModal from '../common/RidePickerModal.jsx';
import DayAnchorModal from '../itinerary/DayAnchorModal.jsx';
import { useStopPhoto } from '../itinerary/useStopPhoto.js';
import PlacePhotoFallback from '../place/PlacePhotoFallback.jsx';
import CheckinModal from './CheckinModal.jsx';
import CompanionAlerts from './CompanionAlerts.jsx';

export default function LiveCompanionView({
  trip,
  items = [],
  activeDay = 1,
  onSelectDay,
  onSaveCheckin,
  onToggleVisited,
  resolvedAnchors = null,
  returnLegs = [],
  onSetDayStart = null,
  onResetDayStart = null,
  onSetDayEnd = null,
  onClearDayEnd = null,
  onToggleReturnVisited = null,
  onFinishTrip
}) {
  const { lang, t } = useI18n();
  const [checkinModalStop, setCheckinModalStop] = useState(null);
  const [ridePickerStop, setRidePickerStop] = useState(null);
  const [anchorModalMode, setAnchorModalMode] = useState(null); // 'start' | 'end' | null
  const [failedCheckinPhoto, setFailedCheckinPhoto] = useState(null);

  const dayCount = Number(trip?.days) || 1;
  const dayItems = useMemo(() => {
    return items
      .filter((it) => it.day_number === activeDay)
      .sort((a, b) => a.order_index - b.order_index);
  }, [items, activeDay]);

  // Tìm điểm tiếp theo chưa được check-in
  const nextStop = useMemo(() => {
    return dayItems.find((it) => !it.visited) || dayItems[dayItems.length - 1];
  }, [dayItems]);

  const visitedCount = dayItems.filter((it) => it.visited).length;
  const memberCount = Number(trip?.member_count) || (trip?.companion === 'solo' ? 1 : 4);
  const tripStart = useMemo(() => {
    const coords = resolveCoords(trip?.start_lat, trip?.start_lng);
    return coords ? { source: 'trip_start', label: cleanAnchorLabel(trip?.start_location), ...coords } : null;
  }, [trip?.start_lat, trip?.start_lng, trip?.start_location]);
  const activeDayAnchor = resolvedAnchors?.days?.[Number(activeDay)] || null;
  const activeStart = useAddressedPoint(activeDayAnchor?.start || tripStart);
  const activeEnd = useAddressedPoint(activeDayAnchor?.end || null);
  const activeReturnLeg = useMemo(
    () => (Array.isArray(returnLegs) ? returnLegs.find((l) => Number(l.day_number) === Number(activeDay)) || null : null),
    [returnLegs, activeDay]
  );

  const rideOriginStop = useMemo(() => {
    if (!ridePickerStop) return null;
    if (ridePickerStop.__isReturnLeg) {
      return dayItems[dayItems.length - 1] || null;
    }
    const idx = dayItems.findIndex(
      (it) =>
        it.day_number === ridePickerStop.day_number &&
        it.order_index === ridePickerStop.order_index
    );
    if (idx > 0) return dayItems[idx - 1];
    if (idx === 0 && activeStart) {
      return {
        place_name: activeStart.label || t('trip.route.start'),
        address: activeStart.label || '',
        latitude: activeStart.lat,
        longitude: activeStart.lng
      };
    }
    return null;
  }, [dayItems, ridePickerStop, activeStart, t]);

  const progressPercent = dayItems.length > 0 ? Math.round((visitedCount / dayItems.length) * 100) : 0;
  const checkinPhoto =
    nextStop?.checkin_photo && nextStop.checkin_photo !== failedCheckinPhoto ? nextStop.checkin_photo : null;
  // Same recovery as the timeline card: a dead link saved in an old trip falls back to the catalog photo.
  const stopPhoto = useStopPhoto(checkinPhoto ? null : nextStop);
  const nextPhotoSrc = checkinPhoto || stopPhoto.src;
  const nextStopDescription = placeDescription(nextStop, lang);

  const getStopDirectionsUrl = (stop) => {
    if (!stop) return null;
    const previous = dayItems[dayItems.indexOf(stop) - 1];
    const origin = previous
      ? {
          lat: previous.latitude,
          lng: previous.longitude,
          name: previous.place_name,
          address: previous.address
        }
      : activeStart
        ? { lat: activeStart.lat, lng: activeStart.lng, label: activeStart.label }
        : undefined;
    return googleMapsDirectionsUrl({
      origin,
      lat: stop.latitude ?? stop.lat,
      lng: stop.longitude ?? stop.lng,
      name: stop.place_name,
      address: stop.address,
      transportMode: resolveEffectiveGoogleMapsMode({
        tripMode: trip?.transport_mode,
        legMode: stop.transit_info?.mode,
        rainMode: Boolean(stop.transit_info?.is_rain_mode),
        visited: Boolean(stop.visited)
      })
    });
  };

  const getReturnDirectionsUrl = () => {
    if (!activeEnd || dayItems.length === 0) return null;
    const lastStop = dayItems[dayItems.length - 1];
    return googleMapsDirectionsUrl({
      origin: lastStop
        ? {
            lat: lastStop.latitude,
            lng: lastStop.longitude,
            name: lastStop.place_name,
            address: lastStop.address
          }
        : undefined,
      lat: activeEnd.lat,
      lng: activeEnd.lng,
      label: activeEnd.label,
      transportMode: resolveEffectiveGoogleMapsMode({
        tripMode: trip?.transport_mode,
        legMode: activeReturnLeg?.transit_info?.mode,
        rainMode: Boolean(activeReturnLeg?.transit_info?.is_rain_mode),
        visited: Boolean(activeReturnLeg?.visited)
      })
    });
  };

  const handleConfirmCheckin = async (data) => {
    if (!checkinModalStop || checkinModalStop.visited || !onSaveCheckin) return false;
    const ok = await onSaveCheckin(checkinModalStop, data);
    if (ok !== false) {
      setCheckinModalStop(null);
    }
    return ok;
  };

  return (
    <div className="space-y-5 animate-fade-in">
      {/* THANH BANNER CHẾ ĐỘ ĐỒNG HÀNH */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-emerald-200 bg-emerald-50 p-4">
        <div className="flex items-center gap-3">
          <span aria-hidden="true" className="inline-flex h-2.5 w-2.5 shrink-0 rounded-full bg-emerald-600" />
          <div>
            <h3 className="font-display text-base font-bold text-emerald-950">
              {t('companion.live.bannerTitle')}
            </h3>
            <p className="text-sm text-emerald-800">
              {t('companion.live.bannerBody')}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Bộ chọn ngày */}
          <div className="flex flex-wrap items-center gap-1.5">
            {Array.from({ length: dayCount }, (_, i) => i + 1).map((day) => (
              <button
                key={day}
                type="button"
                aria-pressed={activeDay === day}
                onClick={() => onSelectDay(day)}
                className={cn(
                  'min-h-11 sm:min-h-8 rounded-xl px-3 py-1.5 text-xs font-semibold transition-colors',
                  activeDay === day
                    ? 'bg-emerald-700 text-white'
                    : 'border border-emerald-200 bg-vn-paper-hi text-vn-ink-2 hover:bg-emerald-100/60'
                )}
              >
                {formatDayLabel(lang, day)}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* TIẾN TRÌNH TRONG NGÀY */}
      <div className="rounded-2xl border border-vn-rule bg-vn-paper-hi p-4">
        <div className="flex items-center justify-between text-xs font-semibold text-vn-ink-2">
          <span className="flex items-center gap-1.5">
            <Compass className="h-4 w-4 text-vn-lacquer-deep" aria-hidden="true" />
            <span>{t('companion.live.dayProgressLabel', { day: activeDay })}</span>
            <span className="tabular-nums text-vn-lacquer-deep">
              {t('companion.live.stopsVisitedCount', { visited: visitedCount, total: dayItems.length })}
            </span>
          </span>
          <span className="tabular-nums font-semibold text-emerald-700">{progressPercent}%</span>
        </div>
        <div
          role="progressbar"
          aria-label={t('companion.live.dayProgressAria', { day: activeDay })}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={progressPercent}
          className="mt-2.5 h-2 w-full overflow-hidden rounded-full bg-vn-paper-2"
        >
          <div
            className="h-full w-full origin-left rounded-full bg-vn-lacquer transition-transform duration-300 ease-out-strong"
            style={{ transform: `scaleX(${progressPercent / 100})` }}
          />
        </div>
      </div>

      <CompanionAlerts dayItems={dayItems} onToggleVisited={onToggleVisited} />

      {/* THẺ ĐIỂM ĐẾN TIẾP THEO */}
      {nextStop && (
        <div className="overflow-hidden rounded-2xl border border-vn-rule bg-vn-paper-hi">
          <div className="bg-vn-lacquer px-5 py-3 text-white">
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold">
                <Compass className="h-3.5 w-3.5" aria-hidden="true" />
                {t('companion.live.nextStop')}
              </span>
              <span className="text-xs font-semibold tabular-nums text-[#D8CFC0]">
                {nextStop.time_slot}
              </span>
            </div>
          </div>

          <div className="grid gap-6 p-5 sm:grid-cols-[200px_minmax(0,1fr)] sm:p-6">
            <div className="relative h-48 w-full overflow-hidden rounded-xl bg-vn-paper-2 sm:h-full">
              {nextPhotoSrc ? (
                <img
                  key={nextPhotoSrc}
                  src={nextPhotoSrc}
                  alt={nextStop.place_name}
                  width="400"
                  height="300"
                  loading="lazy"
                  decoding="async"
                  onError={checkinPhoto ? () => setFailedCheckinPhoto(checkinPhoto) : stopPhoto.onError}
                  className="h-full w-full object-cover"
                />
              ) : (
                <PlacePhotoFallback
                  place={stopPhoto.catalogPlace ? { ...stopPhoto.catalogPlace, ...nextStop } : nextStop}
                  variant="card"
                  className="h-full w-full"
                />
              )}
              <span className="absolute bottom-2 left-2 rounded-lg bg-vn-ink/85 px-2 py-0.5 text-xs font-semibold text-white">
                {nextStop.district}
              </span>
              {checkinPhoto && (
                <span className="absolute left-2 top-2 inline-flex items-center gap-1 rounded-lg bg-emerald-700 px-2 py-0.5 text-xs font-semibold text-white">
                  <Camera className="h-3 w-3" aria-hidden="true" />
                  {t('companion.checkin.photoBadge')}
                </span>
              )}
            </div>

            <div className="flex min-w-0 flex-col justify-between">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h4 className="min-w-0 break-words font-display text-xl font-bold text-vn-ink">
                    {nextStop.place_name}
                  </h4>
                  {itineraryMeal(nextStop) && (
                    <span className="shrink-0 rounded-md bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-800">
                      {t(`itinerary.meal.${itineraryMeal(nextStop)}`)}
                    </span>
                  )}
                </div>

                <p className="mt-1 flex items-start gap-1.5 text-xs text-vn-ink-2">
                  <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-vn-lacquer" aria-hidden="true" />
                  <span className="min-w-0 break-words">{nextStop.address}</span>
                </p>

                {nextStopDescription ? (
                  <p className="mt-3 text-sm leading-relaxed text-vn-ink-2">
                    {nextStopDescription}
                  </p>
                ) : null}

                {nextStop.checkin_note && (
                  <div className="mt-2.5 rounded-xl border border-emerald-200 bg-emerald-50 p-2 text-sm text-emerald-900">
                    <strong>{t('companion.live.notePrefix')}</strong> “{nextStop.checkin_note}”
                  </div>
                )}

                <div className="mt-3 flex flex-wrap items-center gap-3 text-sm tabular-nums text-vn-ink-2">
                  <span>
                    {t('companion.live.estimatedCostPrefix')}{' '}
                    <strong className="text-vn-lacquer-deep">
                      {formatStopUnitCost(nextStop.estimated_cost, memberCount, formatVnd, lang, t)}
                    </strong>
                  </span>
                  <span>·</span>
                  <span>
                    {t('companion.live.durationPrefix')}{' '}
                    <strong>
                      {t('itinerary.transit.durationMin', { min: stopDurationMinutes(nextStop) })}
                    </strong>
                  </span>
                </div>
              </div>

              {/* 3 NÚT HÀNH ĐỘNG: CHỈ ĐƯỜNG, ĐẶT XE (GRAB / XANH SM / BE), VÀ CHỤP ẢNH */}
              <div className="mt-5 flex flex-wrap items-center gap-2.5 border-t border-vn-rule pt-3">
                <a
                  href={getStopDirectionsUrl(nextStop) || 'https://www.google.com/maps'}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-11 sm:min-h-9 items-center gap-1.5 rounded-xl border border-vn-rule bg-vn-paper-hi px-3.5 py-2.5 text-xs font-semibold text-[#1A73E8] shadow-sm transition-colors hover:border-[#1A73E8]/50 hover:bg-[#1A73E8]/5 active:scale-[0.98]"
                >
                  <span className="grid h-5 w-5 shrink-0 place-items-center rounded-md bg-vn-paper-hi p-0.5">
                    <img
                      src={GOOGLE_MAPS_LOGO}
                      alt=""
                      aria-hidden="true"
                      className="h-3.5 w-3.5 object-contain"
                    />
                  </span>
                  <span>{t('ride.googleMapsDirections')}</span><span className="sr-only"> ({t('trip.route.newTab')})</span>
                </a>

                {/* NÚT ĐẶT XE DI CHUYỂN (GRAB / XANH SM / BE) */}
                {nextStop.visited ? null : (trip?.transport_mode || nextStop.transit_info?.mode) === 'self_drive' ? <span className="text-xs font-medium">{t('trip.route.self')}</span> : (<button
                  type="button"
                  onClick={() => setRidePickerStop(nextStop)}
                  className="inline-flex min-h-10 items-center gap-1.5 rounded-xl bg-emerald-700 px-3.5 py-2.5 text-xs font-semibold text-white hover:bg-emerald-800 active:scale-[0.98]"
                  title={t('companion.live.chooseRideTitle')}
                >
                  <Bike className="h-4 w-4" aria-hidden="true" />
                  <span>{t('companion.live.bookRideBtn')}</span>
                </button>)}

                {nextStop?.visited && !nextStop?.checkin_photo ? (
                  <span className="inline-flex min-h-11 sm:min-h-10 items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-semibold text-emerald-800">
                    <Check className="h-4 w-4 text-emerald-700" aria-hidden="true" />
                    <span>{t('itinerary.card.visitedLocked')}</span>
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => setCheckinModalStop(nextStop)}
                    className="inline-flex min-h-11 sm:min-h-10 items-center gap-1.5 rounded-xl border border-brand-200 bg-brand-50 px-3.5 py-2.5 text-xs font-semibold text-brand-800 hover:bg-brand-100 active:scale-[0.98]"
                  >
                    <Camera className="h-4 w-4 text-brand-600" aria-hidden="true" />
                    <span>
                      {nextStop.checkin_photo
                        ? t('companion.live.viewCheckinPhoto')
                        : t('companion.checkin.title')}
                    </span>
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* DANH SÁCH LỘ TRÌNH CHI TIẾT TRONG NGÀY */}
      <div className="rounded-2xl border border-vn-rule bg-vn-paper-hi p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="font-display text-sm font-semibold text-vn-ink">
            {t('companion.live.dayScheduleTitle', { day: activeDay })}
          </h4>
          {onSetDayStart ? (
            <button
              type="button"
              onClick={() => setAnchorModalMode('start')}
              className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-vn-rule bg-vn-paper px-2.5 py-1 text-xs font-semibold text-vn-ink-2 transition-colors hover:border-vn-lacquer-soft hover:text-vn-ink"
            >
              <Edit2 className="h-3 w-3" aria-hidden="true" />
              <span>{t('trip.anchor.startTitle', { day: activeDay })}</span>
            </button>
          ) : null}
        </div>

        {activeStart ? (
          <div className="mt-3 flex items-center gap-2 rounded-xl border border-vn-rule/80 bg-vn-paper px-3 py-2 text-xs text-vn-ink-2 max-[19em]:block">
            <span className="shrink-0 font-semibold text-vn-lacquer-deep">◆ {t('companion.live.departFrom')}:</span>
            <span
              title={activeStart.label || t('trip.anchor.pinnedOnMap')}
              className="min-w-0 flex-1 truncate font-medium text-vn-ink max-[19em]:whitespace-normal"
            >
              {activeStart.label || t('trip.anchor.pinnedOnMap')}
            </span>
          </div>
        ) : null}

        <div className="mt-4 space-y-3">
          {dayItems.map((item) => {
            const isNext = nextStop?.place_id === item.place_id && !item.visited;
            const isDone = Boolean(item.visited);

            return (
              <div
                key={item.place_id || item.order_index}
                className={cn(
                  'flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-2xl border p-3.5 transition-colors',
                  isDone
                    ? 'border-emerald-200 bg-emerald-50/50'
                    : isNext
                    ? 'border-vn-lacquer-soft bg-vn-lacquer/10'
                    : 'border-vn-rule bg-vn-paper-hi'
                )}
              >
                <div className="flex min-w-0 flex-[1_1_15rem] items-center gap-3">
                  <button
                    type="button"
                    disabled={isDone}
                    aria-pressed={isDone}
                    aria-label={
                      isDone
                        ? `${t('itinerary.card.visitedLocked')}: ${item.place_name}`
                        : t('companion.live.markVisitedAria', { name: item.place_name })
                    }
                    onClick={() => {
                      if (!isDone && onToggleVisited) onToggleVisited(item);
                    }}
                    className={cn(
                      'grid h-11 w-11 sm:h-8 sm:w-8 shrink-0 place-items-center rounded-xl text-xs font-semibold transition-colors',
                      isDone
                        ? 'cursor-default bg-emerald-700 text-white'
                        : isNext
                        ? 'bg-vn-lacquer text-white hover:bg-emerald-700'
                        : 'bg-vn-paper-2 text-vn-ink-2 hover:bg-emerald-100 hover:text-emerald-800'
                    )}
                    title={
                      isDone
                        ? t('itinerary.card.visitedLocked')
                        : t('companion.live.markVisitedAria', { name: item.place_name })
                    }
                  >
                    {isDone ? <Check className="h-4 w-4" aria-hidden="true" /> : item.order_index}
                  </button>

                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold tabular-nums text-vn-ink-2">
                        {item.time_slot}
                      </span>
                      {isDone ? (
                        <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-semibold text-emerald-800">
                          {t('itinerary.card.visited')}
                        </span>
                      ) : isNext ? (
                        <span className="rounded-full bg-vn-lacquer px-2 py-0.5 text-xs font-semibold text-white">
                          {t('companion.live.nextBadge')}
                        </span>
                      ) : null}
                      {item.checkin_photo && (
                        <span className="inline-flex items-center gap-1 rounded-md bg-emerald-100 px-1.5 py-0.5 text-xs font-semibold text-emerald-800">
                          <Camera className="h-2.5 w-2.5" aria-hidden="true" />
                          {t('companion.live.hasPhotoBadge')}
                        </span>
                      )}
                    </div>
                    <p
                      title={item.place_name}
                      className={cn('truncate font-display text-sm font-semibold max-[19em]:whitespace-normal', isDone ? 'text-emerald-950' : 'text-vn-ink')}
                    >
                      {item.place_name}
                    </p>
                    <p title={item.address} className="line-clamp-1 text-xs text-vn-ink-2">
                      {item.address}
                    </p>
                  </div>
                </div>

                <div className="ml-auto flex flex-wrap items-center gap-1.5 sm:gap-2">
                  <a
                    href={getStopDirectionsUrl(item) || 'https://www.google.com/maps'}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="grid h-11 w-11 sm:h-8 sm:w-8 place-items-center rounded-lg border border-vn-rule bg-vn-paper-hi text-vn-ink-2 transition-colors hover:border-vn-lacquer-soft hover:bg-vn-lacquer/10"
                    title={t('ride.googleMapsDirections')}
                    aria-label={`${t('ride.googleMapsDirections')}: ${item.place_name} (${t('trip.route.newTab')})`}
                  >
                    <img
                      src={GOOGLE_MAPS_LOGO}
                      alt=""
                      aria-hidden="true"
                      className="h-4 w-4 object-contain"
                    />
                  </a>

                  {/* Nút đặt xe mở modal 3 app */}
                  {isDone ? null : (trip?.transport_mode || item.transit_info?.mode) === 'self_drive' ? <span className="text-xs font-medium">{t('trip.route.self')}</span> : (<button
                    type="button"
                    onClick={() => setRidePickerStop(item)}
                    className="grid h-8 w-8 place-items-center rounded-lg border border-emerald-300 text-emerald-700 hover:bg-emerald-50"
                    title={t('companion.live.bookRideBtn')}
                    aria-label={t('companion.live.bookRideToAria', { name: item.place_name })}
                  >
                    <Bike className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>)}

                {isDone && !item.checkin_photo ? (
                    <span className="inline-flex min-h-11 sm:min-h-8 items-center gap-1 rounded-xl border border-emerald-200 bg-emerald-100 px-2.5 py-1.5 text-xs font-semibold text-emerald-800 sm:px-3">
                      <Check className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{t('itinerary.card.visited')}</span>
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setCheckinModalStop(item)}
                      className={cn(
                        'inline-flex min-h-11 sm:min-h-8 items-center gap-1 rounded-xl px-2.5 py-1.5 text-xs font-semibold transition-colors sm:px-3',
                        item.checkin_photo
                          ? 'border border-emerald-300 bg-emerald-100 text-emerald-800'
                          : 'border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                      )}
                    >
                      <Camera className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>
                        {item.checkin_photo
                          ? t('companion.live.hasPhotoBadge')
                          : t('companion.live.checkinShort')}
                      </span>
                    </button>
                  )}
                </div>
              </div>
            );
          })}

          {dayItems.length > 0 && activeReturnLeg && activeEnd ? (
            <div
              className={cn(
                'flex items-center justify-between gap-3 rounded-2xl border p-3.5 transition-colors',
                activeReturnLeg.visited
                  ? 'border-emerald-200 bg-emerald-50/50'
                  : 'border-vn-jade-soft bg-vn-jade-soft/15'
              )}
            >
              <div className="flex min-w-0 flex-1 items-center gap-3">
                <button
                  type="button"
                  aria-pressed={Boolean(activeReturnLeg.visited)}
                  aria-label={t('companion.live.markReturnArrivedAria', {
                    name: activeEnd.label || t('trip.route.end')
                  })}
                  onClick={() => onToggleReturnVisited?.(activeDay)}
                  className={cn(
                    'grid h-11 w-11 shrink-0 place-items-center rounded-xl text-xs font-semibold transition-colors sm:h-8 sm:w-8',
                    activeReturnLeg.visited
                      ? 'bg-emerald-700 text-white'
                      : 'bg-vn-jade-ink text-white hover:brightness-110'
                  )}
                >
                  {activeReturnLeg.visited ? <Check className="h-4 w-4" aria-hidden="true" /> : <Flag className="h-3.5 w-3.5" aria-hidden="true" />}
                </button>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-full bg-vn-jade-ink/10 px-2 py-0.5 text-xs font-semibold text-vn-jade-ink">
                      {t('companion.live.returnLegTitle')}
                    </span>
                    {activeReturnLeg.visited ? (
                      <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-semibold text-emerald-800">
                        {t('companion.live.returnArrived')}
                      </span>
                    ) : null}
                  </div>
                  <p className="mt-0.5 truncate font-display text-sm font-semibold text-vn-ink">
                    {activeEnd.label || t('trip.route.end')}
                  </p>
                  <p className="text-xs tabular-nums text-vn-ink-2">
                    {formatDistance(activeReturnLeg.transit_info?.distance_km || 0)} ·{' '}
                    {t('itinerary.transit.durationMin', { min: activeReturnLeg.transit_info?.duration_min || 0 })} ·{' '}
                    {(trip?.transport_mode || activeReturnLeg.transit_info?.mode) === 'self_drive' || activeReturnLeg.transit_info?.mode === 'walk'
                      ? t('itinerary.free')
                      : formatVnd(
                          activeReturnLeg.transit_info?.mode === 'grab_bike' && memberCount > 1
                            ? (activeReturnLeg.transit_info?.estimated_fare_vnd || 0) * memberCount
                            : activeReturnLeg.transit_info?.estimated_fare_vnd || 0,
                          lang
                        )}
                  </p>
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
                <a
                  href={getReturnDirectionsUrl() || 'https://www.google.com/maps'}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="grid h-11 w-11 place-items-center rounded-lg border border-vn-rule bg-vn-paper-hi text-vn-ink-2 transition-colors hover:border-vn-lacquer-soft hover:bg-vn-lacquer/10 sm:h-8 sm:w-8"
                  title={t('ride.googleMapsDirections')}
                  aria-label={`${t('ride.googleMapsDirections')}: ${activeEnd.label || t('trip.route.end')} (${t('trip.route.newTab')})`}
                >
                  <img
                    src={GOOGLE_MAPS_LOGO}
                    alt=""
                    aria-hidden="true"
                    className="h-4 w-4 object-contain"
                  />
                </a>
                {!activeReturnLeg.visited && (trip?.transport_mode || activeReturnLeg.transit_info?.mode) !== 'self_drive' ? (
                  <button
                    type="button"
                    onClick={() =>
                      setRidePickerStop({
                        __isReturnLeg: true,
                        place_id: `day-${activeDay}-end`,
                        place_name: activeEnd.label || t('trip.route.end'),
                        address: activeEnd.label || '',
                        latitude: activeEnd.lat,
                        longitude: activeEnd.lng,
                        transit_info: activeReturnLeg.transit_info,
                        visited: Boolean(activeReturnLeg.visited)
                      })
                    }
                    className="grid h-8 w-8 place-items-center rounded-lg border border-emerald-300 text-emerald-700 hover:bg-emerald-50"
                    title={t('trip.anchor.bookReturnRide')}
                    aria-label={t('companion.live.bookRideToAria', { name: activeEnd.label || t('trip.route.end') })}
                  >
                    <Bike className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                ) : null}
                {onSetDayEnd ? (
                  <button
                    type="button"
                    onClick={() => setAnchorModalMode('end')}
                    className="inline-flex min-h-8 items-center rounded-lg border border-vn-rule bg-vn-paper-hi px-2 py-1 text-xs font-semibold text-vn-ink-2 hover:text-vn-ink"
                  >
                    {t('trip.anchor.editBtn')}
                  </button>
                ) : null}
              </div>
            </div>
          ) : dayItems.length > 0 && onSetDayEnd ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-dashed border-vn-rule bg-vn-paper p-3 text-sm">
              <span className="font-medium text-vn-ink-2">{t('companion.live.addReturnHint')}</span>
              <div className="flex flex-wrap gap-1.5">
                {activeStart ? (
                  <button
                    type="button"
                    onClick={() => onSetDayEnd(activeDay, { mode: 'return_start', visited: false })}
                    className="inline-flex min-h-8 items-center gap-1 rounded-lg bg-vn-jade-ink px-2.5 py-1 text-xs font-semibold text-white hover:brightness-110"
                  >
                    <RotateCcw className="h-3 w-3" aria-hidden="true" />
                    <span>{t('trip.anchor.returnToStartBtn')}</span>
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => setAnchorModalMode('end')}
                  className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-vn-rule bg-vn-paper-hi px-2.5 py-1 text-xs font-semibold text-vn-ink-2 hover:text-vn-ink"
                >
                  <MapPin className="h-3 w-3 text-vn-lacquer" aria-hidden="true" />
                  <span>{t('trip.anchor.customDestinationBtn')}</span>
                </button>
              </div>
            </div>
          ) : null}
        </div>
      </div>

      {/* BANNER HOÀN THÀNH CHUYẾN ĐI */}
      <div className="flex flex-col gap-4 rounded-2xl bg-vn-ink p-6 text-white sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h4 className="font-display text-xl font-bold">
            {t('companion.live.finishBannerTitle')}
          </h4>
          <p className="mt-1 max-w-xl text-sm leading-relaxed text-vn-rule">
            {t('companion.live.finishBannerBody')}
          </p>
        </div>

        {onFinishTrip && (
          <button
            type="button"
            onClick={onFinishTrip}
            className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl bg-vn-paper-hi px-5 py-3 text-sm font-semibold text-vn-ink hover:bg-vn-paper-2 active:scale-[0.97]"
          >
            <CheckCircle2 className="h-4 w-4 text-emerald-600" aria-hidden="true" />
            <span>{t('companion.live.finishTrip')}</span>
          </button>
        )}
      </div>

      {/* MODAL ĐẶT XE (GRAB - XANH SM - BE) */}
      {ridePickerStop && (
        <RidePickerModal
          stop={ridePickerStop}
          originStop={rideOriginStop}
          memberCount={memberCount}
          isOpen={Boolean(ridePickerStop)}
          transportMode={trip?.transport_mode}
          onClose={() => setRidePickerStop(null)}
        />
      )}

      {/* MODAL CHỤP ẢNH CHECK-IN CAMERA / UPLOAD */}
      {checkinModalStop && (
        <CheckinModal
          stop={checkinModalStop}
          readOnly={Boolean(checkinModalStop?.visited)}
          onConfirm={handleConfirmCheckin}
          onClose={() => setCheckinModalStop(null)}
        />
      )}

      {onSetDayStart && onSetDayEnd ? (
        <DayAnchorModal
          open={Boolean(anchorModalMode)}
          mode={anchorModalMode || 'start'}
          dayNumber={activeDay}
          currentAnchor={anchorModalMode === 'end' ? activeEnd : activeStart}
          dayStart={activeStart}
          tripStart={tripStart}
          prevDayEnd={
            Number(activeDay) > 1
              ? resolvedAnchors?.days?.[Number(activeDay) - 1]?.end || null
              : null
          }
          hasCustomOverride={Boolean(activeDayAnchor?.hasCustomStart)}
          onSave={(coordsPatch) => {
            if (anchorModalMode === 'end') {
              onSetDayEnd(activeDay, { mode: 'custom', ...coordsPatch, visited: false });
            } else {
              onSetDayStart(activeDay, coordsPatch);
            }
          }}
          onSelectReturnStart={() => onSetDayEnd(activeDay, { mode: 'return_start', visited: false })}
          onResetDefault={() => onResetDayStart?.(activeDay)}
          onClose={() => setAnchorModalMode(null)}
        />
      ) : null}
    </div>
  );
}
