import { itineraryMeal } from "../../lib/mealPlanning.js";

import {
  AlertCircle,
  Bike,
  Check,
  CheckCircle2,
  DollarSign,
  Edit2,
  Filter,
  MapPin,
  Minus,
  Navigation,
  Plus,
  TrendingDown,
  TrendingUp,
  Users,
  Utensils,
  Wallet,
  X
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useI18n } from '../../i18n/I18nContext.jsx';
import { cn } from '../../lib/cn.js';
import { formatDayLabel, formatVnd } from '../../lib/format.js';
import {
  applyExpenseState,
  buildExpenseAriaLabels,
  getExpenseDiffTone,
  newCustomExpenseId,
  normalizeExpenseState,
  shouldAutoFocusExpenseInput,
  withActualAmount,
  withCustomExpense,
  withoutExpense
} from '../../lib/expenseTrackerLogic.js';
import { initialExpenseActual, shouldShowExpenseDiff } from '../../lib/tripSummary.js';
import { legCostForGroup } from '../../lib/dayAnchors.js';
import { isImeComposing } from '../../lib/tripWizardLogic.js';

const EXPENSE_CATEGORY_BADGES = {
  transport: { className: 'bg-teal-100 text-teal-800', key: 'companion.expense.cat.transport' },
  food: { className: 'bg-amber-100 text-amber-800', key: 'companion.expense.cat.food' },
  cafe: { className: 'bg-orange-100 text-orange-800', key: 'companion.expense.cat.cafe' },
  sightseeing: { className: 'bg-blue-100 text-blue-800', key: 'companion.expense.cat.sightseeingShort' }
};

function buildPlannedExpenseRows(
  items = [],
  returnLegs = [],
  { memberCount = 1, tripTransportMode = null, lang = 'vi', t }
) {
  const list = [];
  items.forEach((it, idx) => {
    // 1. Khoản chi cho địa điểm (vé tham quan / bữa ăn / cà phê)
    const unitCost = Number(it.estimated_cost) || 0;
    const totalPlaceCost = unitCost * memberCount;
    const placeLabel = memberCount > 1 && unitCost > 0
      ? t('companion.expense.placeGroupItem', {
          name: it.place_name,
          unit: formatVnd(unitCost, lang),
          count: memberCount
        })
      : `${it.place_name} (${formatDayLabel(lang, it.day_number)})`;

    list.push({
      id: `exp-place-${it.day_number}-${it.order_index}-${idx}`,
      name: placeLabel,
      planned: totalPlaceCost,
      actual: initialExpenseActual(totalPlaceCost, Boolean(it.visited)),
      isRecorded: Boolean(it.visited),
      category: itineraryMeal(it) ? 'food' : (it.category || 'sightseeing'),
      dayNumber: it.day_number,
      isTransit: false
    });

    // 2. Khoản chi cho chặng di chuyển (Grab / Xanh SM / Be / Đi bộ)
    if (it.transit_info) {
      const fare = Number(it.transit_info.estimated_fare_vnd) || 0;
      const isWalk = it.transit_info.mode === 'walk' || tripTransportMode === 'self_drive' || it.transit_info.mode === 'self_drive';
      const isBike = it.transit_info.mode === 'grab_bike';
      const transitCost = legCostForGroup(it.transit_info, memberCount, tripTransportMode);

      let modeLabel = 'GrabBike';
      if (tripTransportMode === 'self_drive' || it.transit_info.mode === 'self_drive') {
        modeLabel = t('trip.route.self');
      } else if (isWalk) {
        modeLabel = t('itinerary.transit.modeWalk');
      } else if (it.transit_info.mode === 'grab_car') {
        modeLabel = 'GrabCar / Taxi';
      } else if (isBike && memberCount > 1) {
        modeLabel = `${memberCount} × GrabBike`;
      }

      const transitName = isBike && memberCount > 1
        ? t('companion.expense.transitBikeGroup', {
            order: it.order_index,
            name: it.place_name,
            fare: formatVnd(fare, lang),
            count: memberCount
          })
        : t('companion.expense.transitLeg', {
            order: it.order_index,
            name: it.place_name,
            mode: modeLabel
          });

      list.push({
        id: `exp-transit-${it.day_number}-${it.order_index}-${idx}`,
        name: transitName,
        planned: transitCost,
        actual: initialExpenseActual(transitCost, Boolean(it.visited)),
        isRecorded: Boolean(it.visited),
        category: 'transport',
        dayNumber: it.day_number,
        isTransit: true,
        modeLabel
      });
    }
  });

  // 3. Khoản chi cho chặng quay về / điểm kết thúc cuối ngày
  if (Array.isArray(returnLegs)) {
    for (const leg of returnLegs) {
      if (!leg?.transit_info) continue;
      const fare = Number(leg.transit_info.estimated_fare_vnd) || 0;
      const isWalk = leg.transit_info.mode === 'walk' || tripTransportMode === 'self_drive' || leg.transit_info.mode === 'self_drive';
      const isBike = leg.transit_info.mode === 'grab_bike';
      const transitCost = legCostForGroup(leg.transit_info, memberCount, tripTransportMode);

      let modeLabel = 'GrabBike';
      if (tripTransportMode === 'self_drive' || leg.transit_info.mode === 'self_drive') {
        modeLabel = t('trip.route.self');
      } else if (isWalk) {
        modeLabel = t('itinerary.transit.modeWalk');
      } else if (leg.transit_info.mode === 'grab_car') {
        modeLabel = 'GrabCar / Taxi';
      } else if (isBike && memberCount > 1) {
        modeLabel = `${memberCount} × GrabBike`;
      }

      const destName = leg.anchor?.label || t('trip.route.end');
      const transitName = isBike && memberCount > 1
        ? t('companion.expense.returnLegBikeGroup', {
            day: leg.day_number,
            name: destName,
            fare: formatVnd(fare, lang),
            count: memberCount
          })
        : t('companion.expense.returnLeg', {
            day: leg.day_number,
            name: destName,
            mode: modeLabel
          });

      list.push({
        id: `exp-return-day-${leg.day_number}`,
        name: transitName,
        planned: transitCost,
        actual: initialExpenseActual(transitCost, Boolean(leg.visited)),
        isRecorded: Boolean(leg.visited),
        category: 'transport',
        dayNumber: leg.day_number,
        isTransit: true,
        isReturnLeg: true,
        modeLabel
      });
    }
  }

  return list;
}

export default function ExpenseTrackerView({
  trip,
  items = [],
  returnLegs = [],
  expenseState = null,
  onExpenseStateChange = null,
  activeDay = 1,
  dayCount = null
}) {
  const { lang, t } = useI18n();
  const totalBudget = Number(trip?.budget) || 5000000;
  const memberCount = Number(trip?.member_count) || (trip?.companion === 'solo' ? 1 : 4);
  const tripTransportMode = trip?.transport_mode || null;
  const totalDays = Math.max(
    1,
    Math.trunc(Number(dayCount ?? trip?.days) || 1),
    ...items.map((it) => Number(it?.day_number) || 1)
  );

  // Dự trù lấy từ ĐIỂM ĐẾN, CHẶNG DI CHUYỂN và CHẶNG VỀ CUỐI NGÀY; phần người dùng sửa
  // (thực chi, khoản tự thêm, dòng đã xoá) lưu theo chuyến ở backend (T-218).
  const plannedRows = useMemo(
    () => buildPlannedExpenseRows(items, returnLegs, { memberCount, tripTransportMode, lang, t }),
    [items, returnLegs, memberCount, tripTransportMode, lang, t]
  );
  const isControlled = typeof onExpenseStateChange === 'function';
  const [localExpenseState, setLocalExpenseState] = useState(() => normalizeExpenseState(null));
  const currentExpenseState = isControlled ? expenseState : localExpenseState;
  const commitExpenseState = useCallback(
    (updater) => {
      if (isControlled) onExpenseStateChange(updater);
      else setLocalExpenseState((prev) => updater(prev));
    },
    [isControlled, onExpenseStateChange]
  );
  const expenses = useMemo(
    () =>
      applyExpenseState(plannedRows, currentExpenseState, {
        formatDay: (n) => formatDayLabel(lang, n)
      }),
    [plannedRows, currentExpenseState, lang]
  );

  const [activeCategoryFilter, setActiveCategoryFilter] = useState('all');
  const [customName, setCustomName] = useState('');
  const [customAmount, setCustomAmount] = useState('');
  const [customCategory, setCustomCategory] = useState('other');
  const [customDay, setCustomDay] = useState(1);
  const [showAddModal, setShowAddModal] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [editValue, setEditValue] = useState('');
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(min-width: 768px)').matches
      : false
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const mq = window.matchMedia('(min-width: 768px)');
    setIsDesktop(mq.matches);
    const onChange = (event) => setIsDesktop(event.matches);
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);

  const totalPlanned = expenses.reduce((sum, e) => sum + e.planned, 0);
  const totalActual = expenses.reduce((sum, e) => sum + e.actual, 0);
  const remaining = totalBudget - totalActual;
  const percentUsed = totalBudget > 0 ? Math.round((totalActual / totalBudget) * 100) : 0;

  // Thống kê riêng tiền di chuyển
  const transitTotal = useMemo(() => {
    return expenses
      .filter((e) => e.category === 'transport')
      .reduce((sum, e) => sum + e.actual, 0);
  }, [expenses]);

  const handleUpdateActual = (id, newAmount) => {
    const val = Number(newAmount);
    if (!Number.isNaN(val)) {
      commitExpenseState((prev) => withActualAmount(prev, id, val));
    }
    setEditingId(null);
  };

  const openAddModal = () => {
    setCustomDay(Math.min(totalDays, Math.max(1, Math.trunc(Number(activeDay) || 1))));
    setShowAddModal(true);
  };

  const handleAddExpense = (e) => {
    e.preventDefault();
    if (!customName.trim() || !customAmount) return;

    const entry = {
      id: newCustomExpenseId(),
      name: customName.trim(),
      amount: Math.max(0, Number(customAmount) || 0),
      category: customCategory,
      dayNumber: customDay,
      maxDay: totalDays
    };
    commitExpenseState((prev) => withCustomExpense(prev, entry));
    setCustomName('');
    setCustomAmount('');
    setCustomCategory('other');
    setShowAddModal(false);
  };

  const handleDeleteExpense = (id) => {
    commitExpenseState((prev) => withoutExpense(prev, id));
  };

  // Lọc danh sách theo danh mục
  const filteredExpenses = useMemo(() => {
    if (activeCategoryFilter === 'all') return expenses;
    return expenses.filter((e) => e.category === activeCategoryFilter);
  }, [expenses, activeCategoryFilter]);

  const hasVisitedStops = useMemo(
    () =>
      items.some((it) => Boolean(it.visited)) ||
      (Array.isArray(returnLegs) && returnLegs.some((leg) => Boolean(leg.visited))) ||
      expenses.some((exp) => Boolean(exp.isRecorded)),
    [items, returnLegs, expenses]
  );

  const renderCategoryBadge = (category) => {
    const badge = EXPENSE_CATEGORY_BADGES[category] || {
      className: 'bg-vn-paper-2 text-vn-ink-2',
      key: 'companion.expense.cat.otherShort'
    };
    return (
      <span className={cn('inline-flex items-center gap-1 whitespace-nowrap rounded-md px-2 py-0.5 text-[10px] font-bold', badge.className)}>
        {t(badge.key)}
      </span>
    );
  };

  const renderDiffValue = (exp) => {
    if (!shouldShowExpenseDiff(exp)) {
      return <span className="whitespace-nowrap font-mono tabular-nums font-bold text-vn-muted">—</span>;
    }
    const diff = exp.actual - exp.planned;
    const tone = getExpenseDiffTone(diff);
    if (diff === 0) {
      return <span className={cn('whitespace-nowrap font-mono tabular-nums font-bold', tone)}>{formatVnd(0, lang)}</span>;
    }
    if (diff > 0) {
      return (
        <span className={cn('inline-flex items-center gap-0.5 whitespace-nowrap font-mono tabular-nums font-bold', tone)}>
          <TrendingUp className="h-3 w-3 shrink-0" aria-hidden="true" />
          +{formatVnd(diff, lang)}
        </span>
      );
    }
    return (
      <span className={cn('inline-flex items-center gap-0.5 whitespace-nowrap font-mono tabular-nums font-bold', tone)}>
        <TrendingDown className="h-3 w-3 shrink-0" aria-hidden="true" />
        {formatVnd(diff, lang)}
      </span>
    );
  };

  const renderActualEditor = (exp, { mobile = false } = {}) => {
    const { editInputLabel } = buildExpenseAriaLabels(exp, t);
    if (editingId === exp.id) {
      return (
        <div className={cn(mobile ? 'mt-1 flex items-center gap-1.5' : 'inline-flex items-center justify-end gap-1')}>
          <input
            type="number"
            min="0"
            inputMode="numeric"
            aria-label={editInputLabel}
            value={editValue}
            onChange={(e) => setEditValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !isImeComposing(e)) {
                e.preventDefault();
                handleUpdateActual(exp.id, editValue);
              }
              if (e.key === 'Escape') setEditingId(null);
            }}
            className={cn(
              'rounded-xl border border-vn-lacquer bg-vn-paper-hi text-right font-mono font-bold tabular-nums focus:outline-none focus:ring-2 focus:ring-vn-lacquer-soft/60',
              mobile ? 'min-h-11 min-w-0 flex-1 px-3 py-2 text-base' : 'w-28 rounded-lg px-2 py-1 text-xs'
            )}
            placeholder="0"
            autoFocus={shouldAutoFocusExpenseInput({ mobile, isDesktop })}
          />
          <button
            type="button"
            onClick={() => handleUpdateActual(exp.id, editValue)}
            className={cn(
              'shrink-0 bg-vn-lacquer font-bold text-white hover:bg-vn-lacquer-hover',
              mobile ? 'min-h-11 rounded-xl px-3 text-xs' : 'rounded-lg px-2 py-1 text-[11px]'
            )}
          >
            {t('common.save')}
          </button>
          <button
            type="button"
            onClick={() => setEditingId(null)}
            aria-label={t('common.cancel')}
            className={cn(
              'grid shrink-0 place-items-center bg-vn-paper-2 text-vn-ink-2 hover:bg-vn-paper-2',
              mobile ? 'h-11 w-11 rounded-xl' : 'h-8 w-8 rounded-lg'
            )}
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      );
    }

    return (
      <button
        type="button"
        onClick={() => {
          setEditingId(exp.id);
          setEditValue(String(exp.actual));
        }}
        className={cn(
          'group inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg px-2 font-mono font-bold tabular-nums transition-colors',
          mobile ? 'min-h-11 rounded-xl px-2.5' : 'py-1',
          exp.isTransit
            ? 'border border-teal-200 bg-teal-50 text-teal-900 hover:bg-teal-100'
            : 'text-vn-ink hover:bg-vn-paper-2 hover:text-vn-lacquer-deep'
        )}
        aria-label={editInputLabel}
        title={editInputLabel}
      >
        <span>{formatVnd(exp.actual, lang)}</span>
        <Edit2 className="h-3 w-3 shrink-0 text-vn-muted group-hover:text-vn-lacquer-deep" aria-hidden="true" />
      </button>
    );
  };

  return (
    <div className="min-w-0 space-y-5 animate-fade-in">
      {memberCount > 1 && (
        <div className="flex items-center gap-2 rounded-2xl border border-vn-lacquer-soft bg-vn-lacquer/10 p-3 text-xs font-semibold text-vn-ink">
          <Users className="h-4 w-4 shrink-0 text-vn-lacquer-deep" />
          <span>{t('companion.expense.groupNotice', { count: memberCount })}</span>
        </div>
      )}

      {items.length > 0 && !hasVisitedStops && (
        <div className="flex items-center gap-2 rounded-2xl border border-vn-rule bg-vn-paper p-3 text-xs font-medium text-vn-ink-2">
          <AlertCircle className="h-4 w-4 shrink-0 text-vn-muted" aria-hidden="true" />
          <span>{t('companion.expense.noCheckinNotice')}</span>
        </div>
      )}

      {/* 4 THẺ TỔNG QUAN TÀI CHÍNH VÀ TIỀN DI CHUYỂN */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {/* Card 1: Ngân sách */}
        <div className="rounded-2xl border border-vn-rule bg-vn-paper-hi p-4">
          <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-vn-muted">
            <Wallet className="h-3.5 w-3.5 text-vn-muted" />
            <span>{t('companion.expense.initialBudget')}</span>
          </p>
          <p className="mt-1 font-display text-2xl font-extrabold text-vn-ink">
            {formatVnd(totalBudget, lang)}
          </p>
          <p className="mt-1 text-[11px] text-vn-muted">
            {t('companion.expense.plannedTotal')}
          </p>
        </div>

        {/* Card 2: Thực tế đã chi */}
        <div className="rounded-2xl border border-vn-lacquer-soft bg-vn-lacquer/10 p-4">
          <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-vn-lacquer-deep">
            <DollarSign className="h-3.5 w-3.5 text-vn-lacquer-deep" />
            <span>{t('companion.expense.actualSpent')}</span>
          </p>
          <p className="mt-1 font-display text-2xl font-extrabold text-vn-ink-2">
            {formatVnd(totalActual, lang)}
          </p>
          <p className="mt-1 text-[11px] font-semibold text-vn-lacquer-deep">
            {t('companion.expense.percentOfBudget', { percent: percentUsed })}
          </p>
        </div>

        {/* Card 3: Chi phí di chuyển xe (Grab / Xanh SM / Be) */}
        <div className="rounded-2xl border border-teal-200 bg-teal-50 p-4">
          <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-teal-800">
            <Bike className="h-3.5 w-3.5 text-teal-600" />
            <span>{t('companion.expense.ridesTransit')}</span>
          </p>
          <p className="mt-1 font-display text-2xl font-extrabold text-teal-900">
            {formatVnd(transitTotal, lang)}
          </p>
          <p className="mt-1 text-[11px] font-semibold text-teal-700">
            {t('companion.expense.clickToEditHint')}
          </p>
        </div>

        {/* Card 4: Số dư còn lại */}
        <div
          className={cn(
            'rounded-2xl border p-4',
            remaining >= 0
              ? 'border-emerald-200 bg-emerald-50 text-emerald-950'
              : 'border-rose-200 bg-rose-50 text-rose-950'
          )}
        >
          <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-vn-ink-2">
            {remaining >= 0 ? <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" /> : <AlertCircle className="h-3.5 w-3.5 text-rose-600" />}
            <span>{remaining >= 0 ? t('companion.expense.remaining') : t('itinerary.budget.health.over')}</span>
          </p>
          <p
            className={cn(
              'mt-1 font-display text-2xl font-extrabold',
              remaining >= 0 ? 'text-emerald-700' : 'text-rose-700'
            )}
          >
            {formatVnd(Math.abs(remaining), lang)}
          </p>
          <p className="mt-1 text-[11px] font-semibold text-vn-ink-2">
            {remaining >= 0
              ? t('companion.expense.withinPlanned')
              : t('companion.expense.abovePlanned')}
          </p>
        </div>
      </div>

      {/* THANH TIẾN TRÌNH CHI TIÊU */}
      <div className="rounded-2xl border border-vn-rule bg-vn-paper-hi p-4">
        <div className="flex items-center justify-between text-xs font-bold text-vn-ink-2">
          <span>{t('companion.expense.budgetUsedLabel')}</span>
          <span className={cn('font-mono font-extrabold', percentUsed > 100 ? 'text-rose-600' : 'text-emerald-700')}>
            {percentUsed}%
          </span>
        </div>
        <div className="mt-2.5 h-3 w-full overflow-hidden rounded-full bg-vn-paper-2">
          <div
            className={cn(
              'h-full rounded-full transition-all duration-500',
              percentUsed > 100
                ? 'bg-rose-500'
                : percentUsed > 85
                ? 'bg-amber-500'
                : 'bg-emerald-500'
            )}
            style={{ width: `${Math.min(100, percentUsed)}%` }}
          />
        </div>
      </div>

      {/* BẢNG SO SÁNH DỰ KIẾN VS THỰC CHI VÀ ĐIỀN CƯỚC DI CHUYỂN */}
      <div className="min-w-0 rounded-2xl border border-vn-rule bg-vn-paper-hi p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-vn-rule pb-4">
          <div>
            <h4 className="font-display text-base font-extrabold text-vn-ink">
              {t('companion.expense.ledgerTitle')}
            </h4>
            <p className="text-xs text-vn-muted">
              {t('companion.expense.ledgerHint')}
            </p>
          </div>

          <button
            type="button"
            onClick={openAddModal}
            className="btn-primary !py-2 text-xs font-bold"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{t('companion.expense.addBtn')}</span>
          </button>
        </div>

        {/* THANH LỌC DANH MỤC */}
        <div className="mt-3.5 flex flex-wrap items-center gap-1.5 border-b border-vn-rule pb-3">
          <span className="mr-1 flex items-center gap-1 text-[11px] font-bold text-vn-muted">
            <Filter className="h-3 w-3" />
            {t('companion.expense.filterLabel')}
          </span>
          {[
            { id: 'all', label: t('companion.expense.cat.all') },
            { id: 'transport', label: t('companion.expense.cat.transportLong') },
            { id: 'sightseeing', label: t('companion.expense.cat.sightseeing') },
            { id: 'food', label: t('companion.expense.cat.food') },
            { id: 'cafe', label: t('companion.expense.cat.cafe') },
            { id: 'other', label: t('companion.expense.cat.other') }
          ].map((cat) => (
            <button
              key={cat.id}
              type="button"
              aria-pressed={activeCategoryFilter === cat.id}
              onClick={() => setActiveCategoryFilter(cat.id)}
              className={cn(
                'min-h-11 rounded-xl px-3 py-1.5 text-xs font-bold transition-colors',
                activeCategoryFilter === cat.id
                  ? 'bg-vn-ink text-white'
                  : 'bg-vn-paper-2 text-vn-ink-2 hover:bg-vn-paper-2'
              )}
            >
              {cat.label}
            </button>
          ))}
        </div>

        {/* DANH SÁCH THẺ GỌN TRÊN MOBILE (< md) */}
        <div className="mt-3 md:hidden">
          {filteredExpenses.length === 0 ? (
            <p className="py-8 text-center text-xs text-vn-muted">
              {t('companion.expense.emptyCategory')}
            </p>
          ) : (
            <ul className="space-y-2.5">
              {filteredExpenses.map((exp) => {
                const diff = exp.actual - exp.planned;
                const isEditing = editingId === exp.id;
                const { deleteButtonLabel } = buildExpenseAriaLabels(exp, t);

                return (
                  <li key={exp.id} className="min-w-0 rounded-2xl border border-vn-rule bg-vn-paper p-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <p className={cn('break-words text-sm font-bold text-vn-ink', exp.isTransit && 'font-extrabold text-teal-900')}>
                          {exp.name}
                        </p>
                        <div className="mt-1">{renderCategoryBadge(exp.category)}</div>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleDeleteExpense(exp.id)}
                        className="inline-grid h-11 w-11 shrink-0 place-items-center rounded-xl text-vn-muted transition-colors hover:bg-rose-50 hover:text-rose-700"
                        aria-label={deleteButtonLabel}
                        title={deleteButtonLabel}
                      >
                        <X className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </div>

                    <div className="mt-2.5 grid grid-cols-2 gap-x-3 gap-y-2 border-t border-vn-rule/80 pt-2.5 text-xs">
                      <div className="min-w-0">
                        <span className="block text-[11px] font-semibold text-vn-muted">
                          {t('companion.expense.col.estimated')}
                        </span>
                        <span className="mt-0.5 block whitespace-nowrap font-mono font-semibold tabular-nums text-vn-ink-2">
                          {formatVnd(exp.planned, lang)}
                        </span>
                      </div>
                      <div className="min-w-0 text-right">
                        <span className="block text-[11px] font-semibold text-vn-muted">
                          {t('companion.expense.col.diff')}
                        </span>
                        <div className="mt-0.5">{renderDiffValue(exp)}</div>
                      </div>
                      <div className="col-span-2 min-w-0">
                        {isEditing ? (
                          <div>
                            <span className="block text-[11px] font-semibold text-vn-muted">
                              {t('companion.expense.actualSpent')}
                            </span>
                            {renderActualEditor(exp, { mobile: true })}
                          </div>
                        ) : (
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-[11px] font-semibold text-vn-muted">
                              {t('companion.expense.actualSpent')}
                            </span>
                            {renderActualEditor(exp, { mobile: true })}
                          </div>
                        )}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* BẢNG CHI TIÊU TRÊN MÀN HÌNH LỚN (>= md) */}
        <div className="mt-3 hidden divide-y divide-vn-rule overflow-x-auto md:block">
          <table className="w-full min-w-[640px] text-left text-xs">
            <thead>
              <tr className="border-b border-vn-rule font-bold text-vn-muted">
                <th className="whitespace-nowrap pb-3 pl-1 font-extrabold">{t('companion.expense.col.item')}</th>
                <th className="whitespace-nowrap pb-3 text-center">{t('companion.expense.col.category')}</th>
                <th className="whitespace-nowrap pb-3 text-right">{t('companion.expense.col.estimated')}</th>
                <th className="whitespace-nowrap pb-3 text-right">{t('companion.expense.actualSpent')}</th>
                <th className="whitespace-nowrap pb-3 text-right">{t('companion.expense.col.diff')}</th>
                <th className="whitespace-nowrap pb-3 pr-1 text-center">{t('common.delete')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-vn-rule font-medium">
              {filteredExpenses.length === 0 ? (
                <tr>
                  <td colSpan="6" className="py-8 text-center text-xs text-vn-muted">
                    {t('companion.expense.emptyCategory')}
                  </td>
                </tr>
              ) : (
                filteredExpenses.map((exp) => {
                  const diff = exp.actual - exp.planned;
                  const { deleteButtonLabel } = buildExpenseAriaLabels(exp, t);

                  return (
                    <tr key={exp.id} className="hover:bg-vn-paper transition-colors">
                      <td className="max-w-[280px] py-3 pl-1 font-bold text-vn-ink">
                        <span className={cn(exp.isTransit ? 'text-teal-900 font-extrabold' : '')}>
                          {exp.name}
                        </span>
                      </td>

                      <td className="py-3 text-center">{renderCategoryBadge(exp.category)}</td>

                      <td className="whitespace-nowrap py-3 text-right font-mono tabular-nums text-vn-muted">
                        {formatVnd(exp.planned, lang)}
                      </td>

                      <td className="whitespace-nowrap py-3 text-right font-mono tabular-nums">
                        {renderActualEditor(exp)}
                      </td>

                      <td className="whitespace-nowrap py-3 text-right font-mono font-bold tabular-nums">
                        {renderDiffValue(exp)}
                      </td>

                      <td className="py-3 pr-1 text-center">
                        <button
                          type="button"
                          onClick={() => handleDeleteExpense(exp.id)}
                          className="inline-grid h-9 w-9 place-items-center rounded-lg text-vn-muted hover:bg-rose-50 hover:text-rose-700 transition-colors"
                          aria-label={deleteButtonLabel}
                          title={deleteButtonLabel}
                        >
                          <X className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* MODAL THÊM KHOẢN CHI MỚI */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-vn-ink/60 p-4 animate-fade-in">
          <form
            onSubmit={handleAddExpense}
            className="w-full max-w-sm rounded-2xl border border-vn-rule bg-vn-paper-hi p-5 shadow-soft animate-scale-up"
          >
            <div className="flex items-center justify-between border-b border-vn-rule pb-3">
              <h4 className="font-display text-base font-extrabold text-vn-ink">
                {t('companion.expense.addModalTitle')}
              </h4>
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                aria-label={t('common.close')}
                className="grid h-8 w-8 place-items-center rounded-full text-vn-muted hover:bg-vn-paper-2 hover:text-vn-ink-2"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-3">
              <div>
                <label htmlFor="expense-custom-name" className="label">
                  {t('companion.expense.titleLabel')}
                </label>
                <input
                  id="expense-custom-name"
                  type="text"
                  placeholder={t('companion.expense.titlePlaceholder')}
                  value={customName}
                  onChange={(e) => setCustomName(e.target.value)}
                  className="input"
                  required
                />
              </div>

              <div>
                <label htmlFor="expense-custom-cat" className="label">
                  {t('companion.expense.col.category')}
                </label>
                <select
                  id="expense-custom-cat"
                  value={customCategory}
                  onChange={(e) => setCustomCategory(e.target.value)}
                  className="input"
                >
                  <option value="transport">{t('companion.expense.cat.transportLong')}</option>
                  <option value="food">{t('companion.expense.cat.food')}</option>
                  <option value="cafe">{t('companion.expense.cat.cafe')}</option>
                  <option value="sightseeing">{t('companion.expense.cat.sightseeing')}</option>
                  <option value="other">{t('companion.expense.cat.other')}</option>
                </select>
              </div>

              <div>
                <label htmlFor="expense-custom-day" className="label">
                  {t('companion.expense.dayLabel')}
                </label>
                <select
                  id="expense-custom-day"
                  value={customDay}
                  onChange={(e) => setCustomDay(Number(e.target.value) || 1)}
                  className="input"
                >
                  {Array.from({ length: totalDays }, (_, index) => index + 1).map((day) => (
                    <option key={day} value={day}>
                      {formatDayLabel(lang, day)}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="expense-custom-amount" className="label">
                  {t('companion.expense.amountVndLabel')}
                </label>
                <input
                  id="expense-custom-amount"
                  type="number"
                  placeholder="50000"
                  value={customAmount}
                  onChange={(e) => setCustomAmount(e.target.value)}
                  className="input font-mono font-bold"
                  required
                />
              </div>
            </div>

            <div className="mt-5 flex gap-2">
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                className="btn-secondary flex-1 !py-2.5 text-xs"
              >
                {t('common.cancel')}
              </button>
              <button
                type="submit"
                className="btn-primary flex-1 !py-2.5 text-xs font-bold"
              >
                {t('companion.expense.submitAdd')}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
