import {
  ArrowLeft,
  Award,
  Bike,
  Calendar,
  CalendarDays,
  Camera,
  CheckCircle2,
  Clock,
  ExternalLink,
  MapPin,
  TrendingDown,
  TrendingUp,
  Utensils,
  Wallet
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useI18n } from '../../i18n/I18nContext.jsx';
import { assetUrl, downloadIcsFile } from '../../lib/api.js';
import { cn } from '../../lib/cn.js';
import { formatDayLabel, formatVnd } from '../../lib/format.js';
import { computeSummaryExpenses, formatStopUnitCost, getSummaryProgressState } from '../../lib/tripSummary.js';

export default function TripSummaryView({
  trip,
  items = [],
  returnLegs = [],
  resolvedAnchors = null,
  onBackToItinerary,
  onOpenRecap
}) {
  const { lang, t } = useI18n();
  const [selectedDayTab, setSelectedDayTab] = useState('all');

  const dayCount = Number(trip?.days) || 1;
  const initialBudget = Number(trip?.budget) || 5000000;
  const memberCount = Number(trip?.member_count) || (trip?.companion === 'solo' ? 1 : 4);

  // Thống kê địa điểm đã đi
  const totalStops = items.length;
  const visitedStops = useMemo(() => items.filter((it) => it.visited), [items]);
  const visitedCount = visitedStops.length;
  const progressState = getSummaryProgressState(visitedCount, totalStops);
  const checkinPhotos = useMemo(() => items.filter((it) => it.checkin_photo), [items]);

  // Phân tích chi tiêu thực tế (khi chưa check-in điểm nào thì thống nhất 0 đ với tab Chi tiêu)
  const isNotStarted = progressState === 'not_started';
  const expenseStats = useMemo(
    () =>
      computeSummaryExpenses(items, {
        memberCount,
        initialBudget,
        onlyVisited: isNotStarted,
        returnLegs,
        transportMode: trip?.transport_mode
      }),
    [items, memberCount, initialBudget, isNotStarted, returnLegs, trip?.transport_mode]
  );
  const budgetPct = initialBudget > 0 ? Math.round((expenseStats.totalSpent / initialBudget) * 100) : 0;

  // Nhóm các điểm đến theo ngày
  const itemsByDay = useMemo(() => {
    const map = new Map();
    for (let day = 1; day <= dayCount; day++) {
      map.set(day, []);
    }
    for (const item of items) {
      if (!map.has(item.day_number)) map.set(item.day_number, []);
      map.get(item.day_number).push(item);
    }
    return map;
  }, [items, dayCount]);

  const displayedDays = selectedDayTab === 'all'
    ? Array.from({ length: dayCount }, (_, i) => i + 1)
    : [Number(selectedDayTab)];

  return (
    <div className="space-y-6 pb-12 animate-fade-in">
      {/* NÚT QUAY LẠI LỊCH TRÌNH */}
      <div className="flex items-center justify-between">
        <button
          type="button"
          onClick={onBackToItinerary}
          className="inline-flex items-center gap-1.5 rounded-xl border border-vn-rule bg-vn-paper-hi px-3.5 py-2 text-xs font-bold text-vn-ink-2 shadow-xs hover:bg-vn-paper transition-all"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>{t('companion.summary.backToItinerary')}</span>
        </button>

        <div className="flex items-center gap-2">
          {onOpenRecap && (
            <button
              type="button"
              onClick={onOpenRecap}
              className="inline-flex items-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2 text-xs font-extrabold text-amber-900 shadow-xs hover:bg-amber-100"
            >
              <Camera className="h-4 w-4 text-amber-600" />
              <span>{t('trip.actions.photobook')}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => downloadIcsFile(trip, items)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-blue-200 bg-blue-50 px-3.5 py-2 text-xs font-bold text-blue-700 shadow-xs hover:bg-blue-100"
            aria-label={t('companion.summary.exportIcs')}
          >
            <Calendar className="h-4 w-4 text-blue-600" />
            <span className="hidden sm:inline">{t('companion.summary.exportIcs')}</span>
          </button>
        </div>
      </div>

      {/* HERO BANNER: TỔNG KẾT CHUYẾN ĐI */}
      <div className="rounded-2xl bg-vn-ink p-6 text-white sm:p-8">
        <div className="max-w-3xl">
          <span
            className={cn(
              'inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-bold',
              progressState === 'completed'
                ? 'bg-emerald-500/20 text-emerald-300'
                : progressState === 'in_progress'
                  ? 'bg-amber-500/20 text-amber-200'
                  : 'bg-white/15 text-white/90'
            )}
          >
            {progressState === 'completed' ? (
              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <Clock className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {progressState === 'completed'
              ? t('companion.summary.completedBadge')
              : progressState === 'in_progress'
                ? t('companion.summary.inProgressBadge', { visited: visitedCount, total: totalStops })
                : t('companion.summary.notStartedBadge')}
          </span>

          <h2 className="mt-3 font-display text-2xl font-extrabold tracking-tight sm:text-3xl">
            {t('companion.summary.heading', { title: trip?.title || t('companion.recap.defaultTripTitle') })}
          </h2>

          <p className="mt-2 max-w-2xl text-sm leading-relaxed text-vn-rule">
            {t('companion.summary.heroBody', { days: dayCount })}
          </p>

          {/* 4 Thống kê nhanh */}
          <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-xl border border-vn-ink-2 bg-vn-ink p-3.5">
              <span className="block text-[11px] font-semibold text-vn-muted">
                {t('companion.summary.statDuration')}
              </span>
              <span className="mt-1 block font-display text-lg font-extrabold">
                {t('common.days', { count: dayCount })}
              </span>
            </div>

            <div className="rounded-xl border border-vn-ink-2 bg-vn-ink p-3.5">
              <span className="block text-[11px] font-semibold text-vn-muted">
                {t('companion.summary.statVisited')}
              </span>
              <span className="mt-1 block font-display text-lg font-extrabold text-amber-300">
                {visitedCount} / {totalStops}
              </span>
            </div>

            <div className="rounded-xl border border-vn-ink-2 bg-vn-ink p-3.5">
              <span className="block text-[11px] font-semibold text-vn-muted">
                {t('companion.summary.statSpent')}
              </span>
              <span className="mt-1 block font-display text-lg font-extrabold">
                {formatVnd(expenseStats.totalSpent, lang)}
              </span>
            </div>

            <div className="rounded-xl border border-vn-ink-2 bg-vn-ink p-3.5">
              <span className="block text-[11px] font-semibold text-vn-muted">
                {t('companion.summary.statBudgetStatus')}
              </span>
              <span className="mt-1 flex items-center gap-1 font-display text-sm font-extrabold text-emerald-300">
                {isNotStarted ? (
                  <span className="text-white/80">{t('companion.summary.notStartedShort')}</span>
                ) : expenseStats.isUnderBudget ? (
                  <>
                    <TrendingDown className="h-4 w-4" aria-hidden="true" />
                    <span>{t('companion.summary.underShort', { amount: formatVnd(expenseStats.remaining, lang) })}</span>
                  </>
                ) : (
                  <>
                    <TrendingUp className="h-4 w-4 text-rose-300" aria-hidden="true" />
                    <span className="text-rose-300">{t('companion.summary.overShort', { amount: formatVnd(expenseStats.remaining, lang) })}</span>
                  </>
                )}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* PHẦN 1: BÁO CÁO CHI TIÊU */}
      <div className="rounded-2xl border border-vn-rule bg-vn-paper-hi p-5 sm:p-7">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between border-b border-vn-rule pb-4">
          <div className="flex items-center gap-2.5">
            <span className="grid h-10 w-10 place-items-center rounded-2xl bg-emerald-50 text-emerald-600">
              <Wallet className="h-5 w-5" />
            </span>
            <div>
              <h3 className="font-display text-base sm:text-lg font-extrabold text-vn-ink">
                {t('companion.summary.reportTitle')}
              </h3>
              <p className="text-xs text-vn-muted">
                {t('companion.summary.reportBody')}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 text-xs font-bold text-vn-ink-2">
            <span>{t('companion.expense.initialBudget')}: <strong className="text-vn-ink">{formatVnd(initialBudget, lang)}</strong></span>
            <span>·</span>
            <span>{t('companion.expense.actualSpent')}: <strong className="text-emerald-700">{formatVnd(expenseStats.totalSpent, lang)}</strong></span>
          </div>
        </div>

        {/* 3 Cột phân loại chi phí */}
        <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-3">
          {/* Cột 1: Vé tham quan & Hoạt động */}
          <div className="rounded-2xl border border-blue-200/80 bg-blue-50/50 p-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-extrabold uppercase tracking-wider text-blue-900">
                {t('companion.summary.colActivities')}
              </span>
              <span className="grid h-7 w-7 place-items-center rounded-lg bg-blue-100 text-blue-700">
                <MapPin className="h-4 w-4" />
              </span>
            </div>
            <p className="mt-3 font-display text-xl font-extrabold text-blue-950">
              {formatVnd(expenseStats.activitiesCost, lang)}
            </p>
            <p className="mt-1 text-[11px] text-blue-800">
              {t('companion.summary.colActivitiesDesc')}
            </p>
          </div>

          {/* Cột 2: Ẩm thực & Cà phê */}
          <div className="rounded-2xl border border-amber-200/80 bg-amber-50/50 p-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-extrabold uppercase tracking-wider text-amber-900">
                {t('companion.summary.colDining')}
              </span>
              <span className="grid h-7 w-7 place-items-center rounded-lg bg-amber-100 text-amber-700">
                <Utensils className="h-4 w-4" />
              </span>
            </div>
            <p className="mt-3 font-display text-xl font-extrabold text-amber-950">
              {formatVnd(expenseStats.diningCost, lang)}
            </p>
            <p className="mt-1 text-[11px] text-amber-800">
              {t('companion.summary.colDiningDesc')}
            </p>
          </div>

          {/* Cột 3: Di chuyển xe (Grab, Xanh SM, Be) */}
          <div className="rounded-2xl border border-emerald-200/80 bg-emerald-50/50 p-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-extrabold uppercase tracking-wider text-emerald-900">
                {t('companion.expense.cat.transportLong')}
              </span>
              <span className="grid h-7 w-7 place-items-center rounded-lg bg-emerald-100 text-emerald-700">
                <Bike className="h-4 w-4" />
              </span>
            </div>
            <p className="mt-3 font-display text-xl font-extrabold text-emerald-950">
              {formatVnd(expenseStats.transportCost, lang)}
            </p>
            <p className="mt-1 text-[11px] text-emerald-800">
              {t('companion.summary.colTransportDesc')}
            </p>
          </div>
        </div>

        {/* Thanh so sánh ngân sách */}
        <div className="mt-5 rounded-2xl border border-vn-rule bg-vn-paper p-4">
          <div className="flex items-center justify-between text-xs font-bold text-vn-ink-2">
            <span>{t('companion.expense.budgetUsedLabel')}</span>
            <span className="tabular-nums">{budgetPct}%</span>
          </div>
          <div className="mt-2 h-2.5 w-full overflow-hidden rounded-full bg-vn-paper-2">
            <div
              className={cn(
                'h-full rounded-full transition-all duration-700',
                expenseStats.isUnderBudget ? 'bg-emerald-500' : 'bg-rose-500'
              )}
              style={{ width: `${Math.min(100, budgetPct)}%` }}
            />
          </div>
          <p className="mt-2 text-center text-xs font-semibold text-vn-ink-2">
            {isNotStarted
              ? t('companion.expense.noCheckinNotice')
              : expenseStats.isUnderBudget
                ? t('companion.summary.underSentence', { amount: formatVnd(expenseStats.remaining, lang) })
                : t('companion.summary.overSentence', { amount: formatVnd(expenseStats.remaining, lang) })}
          </p>
        </div>
      </div>

      {/* PHẦN 2: ĐÃ ĐI ĐẾN ĐÂU (DANH SÁCH LỘ TRÌNH ĐIỂM ĐẾN TỪNG NGÀY) */}
      <div className="rounded-2xl border border-vn-rule bg-vn-paper-hi p-5 sm:p-7">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between border-b border-vn-rule pb-4">
          <div className="flex items-center gap-2.5">
            <span className="grid h-10 w-10 place-items-center rounded-2xl bg-vn-lacquer/10 text-vn-lacquer-deep">
              <MapPin className="h-5 w-5" />
            </span>
            <div>
              <h3 className="font-display text-base sm:text-lg font-extrabold text-vn-ink">
                {t('companion.summary.placesTitle')}
              </h3>
              <p className="text-xs text-vn-muted">
                {t('companion.summary.placesBody')}
              </p>
            </div>
          </div>

          {/* Bộ lọc xem tất cả hoặc từng ngày */}
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1 sm:pb-0">
            <button
              type="button"
              onClick={() => setSelectedDayTab('all')}
              className={cn(
                'rounded-xl px-3 py-1.5 text-xs font-bold transition-all',
                selectedDayTab === 'all'
                  ? 'bg-vn-ink text-white shadow-xs'
                  : 'bg-vn-paper-2 text-vn-ink-2 hover:bg-vn-paper-2'
              )}
            >
              {t('companion.summary.allDays')}
            </button>

            {Array.from({ length: dayCount }, (_, i) => i + 1).map((day) => (
              <button
                key={day}
                type="button"
                onClick={() => setSelectedDayTab(String(day))}
                className={cn(
                  'rounded-xl px-3 py-1.5 text-xs font-bold transition-all',
                  selectedDayTab === String(day)
                    ? 'bg-vn-lacquer text-white shadow-xs'
                    : 'bg-vn-paper-2 text-vn-ink-2 hover:bg-vn-paper-2'
                )}
              >
                {formatDayLabel(lang, day)}
              </button>
            ))}
          </div>
        </div>

        {/* Danh sách từng ngày */}
        <div className="mt-6 space-y-8">
          {displayedDays.map((day) => {
            const dayStops = itemsByDay.get(day) || [];
            const dayStart = resolvedAnchors?.days?.[day]?.start;
            const dayReturnLeg = returnLegs.find((l) => Number(l.day_number) === day) || null;
            return (
              <div key={day} className="space-y-3">
                <div className="flex items-center justify-between border-b border-vn-rule pb-2">
                  <h4 className="flex items-center gap-2 font-display text-sm font-extrabold text-vn-lacquer-deep">
                    <CalendarDays className="h-4 w-4" />
                    <span>{formatDayLabel(lang, day)} ({t('itinerary.stops', { count: dayStops.length })})</span>
                  </h4>
                  <span className="text-xs font-bold text-vn-muted">
                    {t('companion.live.stopsVisitedCount', {
                      visited: dayStops.filter((s) => s.visited).length,
                      total: dayStops.length
                    })}
                  </span>
                </div>

                {(dayStart || dayReturnLeg) ? (
                  <div className="flex flex-wrap gap-x-4 gap-y-1 rounded-xl border border-vn-rule/80 bg-vn-paper px-3 py-2 text-[11px] text-vn-ink-2">
                    {dayStart ? (
                      <span>
                        <strong className="text-vn-ink">{t('companion.summary.dayStartLabel')}:</strong>{' '}
                        {dayStart.label || t('trip.route.start')}
                      </span>
                    ) : null}
                    {dayReturnLeg ? (
                      <span>
                        <strong className="text-vn-ink">{t('companion.summary.dayEndLabel')}:</strong>{' '}
                        {dayReturnLeg.anchor?.label || t('trip.route.end')}
                      </span>
                    ) : null}
                  </div>
                ) : null}

                <div className="grid gap-3 sm:grid-cols-2">
                  {dayStops.map((stop) => {
                    const isDone = Boolean(stop.visited);
                    const photo = stop.checkin_photo || assetUrl(stop.photo_url);

                    return (
                      <div
                        key={stop.place_id || stop.order_index}
                        className={cn(
                          'flex gap-3 rounded-2xl border p-3.5 transition-all',
                          isDone
                            ? 'border-emerald-200 bg-emerald-50/30'
                            : 'border-vn-rule bg-vn-paper-hi'
                        )}
                      >
                        {photo ? (
                          <div className="relative h-20 w-20 shrink-0 overflow-hidden rounded-xl bg-vn-paper-2">
                            <img
                              src={photo}
                              alt={stop.place_name}
                              className="h-full w-full object-cover"
                            />
                            {stop.checkin_photo && (
                              <span className="absolute bottom-1 right-1 rounded-md bg-emerald-700 px-1.5 py-0.5 text-[9px] font-bold text-white">
                                {t('companion.live.checkinShort')}
                              </span>
                            )}
                          </div>
                        ) : (
                          <div className="grid h-20 w-20 shrink-0 place-items-center rounded-xl bg-vn-paper-2 text-vn-muted">
                            <MapPin className="h-6 w-6" />
                          </div>
                        )}

                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="font-mono text-[11px] font-bold text-vn-muted">
                              {stop.time_slot}
                            </span>
                            {isDone && (
                              <span className="inline-flex items-center gap-0.5 rounded-full bg-emerald-100 px-1.5 py-0.2 text-[9px] font-extrabold text-emerald-800">
                                <CheckCircle2 className="h-2.5 w-2.5" aria-hidden="true" />
                                {t('itinerary.card.visited')}
                              </span>
                            )}
                          </div>

                          <h5 className="mt-0.5 truncate font-display text-sm font-extrabold text-vn-ink">
                            {stop.place_name}
                          </h5>

                          <p className="mt-0.5 text-[11px] tabular-nums text-vn-muted">
                            {stop.district} · {formatStopUnitCost(stop.estimated_cost, memberCount, formatVnd, lang, t)}
                          </p>

                          {stop.checkin_note && (
                            <p className="mt-1 line-clamp-1 italic text-[11px] text-emerald-800">
                              “{stop.checkin_note}”
                            </p>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* PHẦN 3: BỘ SƯU TẬP ẢNH CHECK-IN (NẾU CÓ) */}
      {checkinPhotos.length > 0 && (
        <div className="rounded-2xl border border-vn-rule bg-vn-paper-hi p-5 sm:p-7">
          <div className="flex items-center gap-2.5 border-b border-vn-rule pb-3">
            <span className="grid h-10 w-10 place-items-center rounded-xl bg-amber-50 text-amber-600">
              <Camera className="h-5 w-5" />
            </span>
            <div>
              <h3 className="font-display text-base sm:text-lg font-extrabold text-vn-ink">
                {t('companion.summary.photosTitle')}
              </h3>
              <p className="text-xs text-vn-muted">
                {t('companion.summary.photosCount', { count: checkinPhotos.length })}
              </p>
            </div>
          </div>

          <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
            {checkinPhotos.map((item) => (
              <div
                key={item.place_id || item.order_index}
                className="group relative overflow-hidden rounded-2xl border border-vn-rule bg-vn-paper-2 aspect-square"
              >
                <img
                  src={item.checkin_photo}
                  alt={item.place_name}
                  className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-105"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-vn-ink/80 via-transparent to-transparent opacity-80" />
                <div className="absolute bottom-2 left-2 right-2 text-white">
                  <p className="truncate font-display text-xs font-extrabold">{item.place_name}</p>
                  <p className="text-[10px] text-vn-rule">{formatDayLabel(lang, item.day_number)} · {item.checkin_time || item.time_slot}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* FOOTER ĐIỀU HƯỚNG */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-vn-rule bg-vn-paper-hi p-4 shadow-xs">
        <button
          type="button"
          onClick={onBackToItinerary}
          className="btn-secondary !py-2.5 text-xs font-bold"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>{t('companion.summary.backToTimeline')}</span>
        </button>

        <div className="flex items-center gap-2">
          {onOpenRecap && (
            <button
              type="button"
              onClick={onOpenRecap}
              className="btn-primary !py-2.5 text-xs font-extrabold shadow-sm"
            >
              <Camera className="h-4 w-4" />
              <span>{t('companion.summary.viewStoryCard')}</span>
            </button>
          )}

          <Link
            to="/"
            className="rounded-xl border border-vn-rule bg-vn-paper px-4 py-2.5 text-xs font-bold text-vn-ink-2 hover:bg-vn-paper-2 transition-all"
          >
            {t('companion.summary.planNewTrip')}
          </Link>
        </div>
      </div>
    </div>
  );
}
