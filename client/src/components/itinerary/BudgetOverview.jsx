import { ChevronDown, Wallet } from 'lucide-react';
import { useId, useState } from 'react';
import { useI18n } from '../../i18n/I18nContext.jsx';
import { cn } from '../../lib/cn.js';
import { formatVnd } from '../../lib/format.js';

const HEALTH = {
  under_budget: {
    labelKey: 'itinerary.budget.health.under',
    badge: 'border-vn-jade-soft bg-vn-jade-soft/35 text-vn-jade-ink',
    bar: 'bg-vn-jade',
    dot: 'bg-vn-jade'
  },
  near_budget: {
    labelKey: 'itinerary.budget.health.near',
    badge: 'border-amber-200 bg-amber-50 text-amber-800',
    bar: 'bg-amber-500',
    dot: 'bg-amber-500'
  },
  over_budget: {
    labelKey: 'itinerary.budget.health.over',
    badge: 'border-rose-200 bg-rose-50 text-rose-700',
    bar: 'bg-rose-500',
    dot: 'bg-rose-500'
  }
};

export default function BudgetOverview({
  budget,
  tripBudget,
  dayEstimated = null,
  activeDay = null,
  memberCount = 1,
  className
}) {
  const { lang, t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const detailsId = useId();

  const totalBudget = budget?.total_budget ?? tripBudget ?? 0;
  const summary = budget || null;
  const health = HEALTH[summary?.health] || HEALTH.under_budget;
  const rawPercentage = Math.max(0, Number(summary?.percentage) || 0);
  const percentage = Math.min(100, rawPercentage);
  const overBudget = summary?.health === 'over_budget';
  const effectiveMembers = summary?.member_count || memberCount || 1;
  const displayAmount = summary ? summary.total_estimated : totalBudget;

  return (
    <section
      aria-label={t('itinerary.budget.title')}
      className={cn(
        'border-b border-vn-rule/80 bg-vn-paper/75',
        className
      )}
    >
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        aria-expanded={expanded}
        aria-controls={detailsId}
        aria-label={expanded ? t('itinerary.budget.hideDetails') : t('itinerary.budget.showDetails')}
        className="flex w-full items-center justify-between gap-2 px-4 py-2.5 text-left transition-colors max-[19em]:flex-wrap hover:bg-vn-paper-2/60"
      >
        <div className="flex min-w-0 items-center gap-2 max-[19em]:shrink-0 max-[19em]:max-w-full">
          <Wallet className="h-4 w-4 shrink-0 text-vn-muted" aria-hidden="true" />
          <span className="truncate text-xs text-vn-ink-2 max-[19em]:whitespace-normal">
            <span className="font-medium text-vn-ink tabular-nums">
              {formatVnd(displayAmount, lang)}
            </span>
            {summary && totalBudget > 0 ? (
              <span className="ml-1 text-vn-muted tabular-nums">
                / {formatVnd(totalBudget, lang)}
              </span>
            ) : null}
          </span>
          {summary ? (
            <span
              className={cn(
                'hidden shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium sm:inline-flex',
                health.badge
              )}
            >
              <span className={cn('h-1.5 w-1.5 rounded-full', health.dot)} aria-hidden="true" />
              {t(health.labelKey)}
            </span>
          ) : null}
        </div>

        <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-vn-ink-2">
          {summary ? (
            <span className={cn('tabular-nums', overBudget ? 'text-rose-700' : 'text-vn-muted')}>
              {Math.round(rawPercentage)}%
            </span>
          ) : null}
          <ChevronDown
            className={cn(
              'h-4 w-4 text-vn-muted transition-transform duration-200 ease-out-strong',
              expanded && 'rotate-180'
            )}
            aria-hidden="true"
          />
        </span>
      </button>

      {expanded ? (
        <div id={detailsId} className="space-y-3 border-t border-vn-rule/70 bg-vn-paper-hi px-4 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-medium text-vn-ink-2">
              {summary ? t('itinerary.budget.estimated') : t('itinerary.budget.total')}
              {effectiveMembers > 1 && summary
                ? ` · ~${formatVnd(
                    summary.per_person_estimated || Math.round(summary.total_estimated / effectiveMembers),
                    lang
                  )}/${t('itinerary.card.perPerson')}`
                : ''}
            </span>
            {summary ? (
              <span
                className={cn(
                  'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium sm:hidden',
                  health.badge
                )}
              >
                <span className={cn('h-1.5 w-1.5 rounded-full', health.dot)} aria-hidden="true" />
                {t(health.labelKey)}
              </span>
            ) : null}
          </div>

          <div
            role="progressbar"
            aria-label={t('itinerary.budget.title')}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={summary ? Math.round(percentage) : undefined}
            className="h-1.5 overflow-hidden rounded-full bg-vn-paper-2"
          >
            <div
              className={cn(
                'h-full w-full origin-left rounded-full transition-transform duration-500 ease-out-strong',
                summary ? health.bar : 'bg-vn-lacquer'
              )}
              style={{ transform: `scaleX(${(summary ? percentage : 0) / 100})` }}
            />
          </div>

          {summary ? (
            <dl className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-3">
              <div>
                <dt className="text-xs font-medium text-vn-muted">
                  {t('itinerary.budget.activities')}
                </dt>
                <dd className="mt-0.5 font-medium text-vn-ink tabular-nums">
                  {formatVnd(summary.activities_cost, lang)}
                </dd>
              </div>
              <div>
                <dt className="text-xs font-medium text-vn-muted">
                  {t('itinerary.budget.transit')}
                </dt>
                <dd className="mt-0.5 font-medium text-vn-ink tabular-nums">
                  {formatVnd(summary.transit_cost, lang)}
                </dd>
              </div>
              {dayEstimated !== null && activeDay ? (
                <div className="col-span-2 sm:col-span-1">
                  <dt className="text-xs font-medium text-vn-muted">
                    {t('itinerary.budget.dayEstimated', { day: activeDay })}
                  </dt>
                  <dd className="mt-0.5 font-medium text-vn-lacquer-deep tabular-nums">
                    {formatVnd(dayEstimated, lang)}
                  </dd>
                </div>
              ) : null}
            </dl>
          ) : (
            <p className="text-xs text-vn-muted">{t('itinerary.budget.pending')}</p>
          )}

          {overBudget ? (
            <p className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
              {t('itinerary.budget.overHint')}
            </p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
