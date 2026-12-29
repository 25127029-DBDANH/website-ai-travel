import { useState } from 'react';
import { usePreferences } from '../../context/PreferencesContext.jsx';
import { useI18n } from '../../i18n/I18nContext.jsx';
import { cn } from '../../lib/cn.js';
import { formatVnd } from '../../lib/format.js';
import { formatClockTime } from '../../lib/preferences.js';
import LoadError from './LoadError.jsx';

const NO_SAVING_COPY = {
  visited: 'itinerary.budget.allVisitedDay',
  free: 'itinerary.tools.budget.free',
  rides: 'itinerary.tools.budget.rides',
  none: 'itinerary.budget.noCheaperStop'
};

function BudgetStatus({ status, day, estimated, memberCount }) {
  const { lang, t } = useI18n();
  // The amount and its ₫ stay on one line inside a sentence.
  const money = (value) => formatVnd(Math.abs(value), lang).replace(/\s/g, '\xa0');
  if (!status) {
    return (
      <p className="rounded-xl border border-vn-rule bg-vn-paper p-3 leading-relaxed text-vn-ink-2">
        {t('itinerary.tools.budget.none', { day, estimated: money(estimated), people: memberCount })}
      </p>
    );
  }
  const over = status.dayLeft < 0;
  const basis = { estimated: money(estimated), people: memberCount, budget: money(status.budget), days: status.days, share: money(status.share) };
  return (
    <div
      className={cn(
        'rounded-xl border p-3 leading-relaxed',
        over ? 'border-rose-200 bg-rose-50 text-rose-900' : 'border-vn-jade-soft bg-vn-jade-soft/25 text-vn-jade-ink'
      )}
    >
      <p className="font-display text-base font-extrabold tabular-nums">
        {t(over ? 'itinerary.tools.budget.dayOver' : 'itinerary.tools.budget.dayLeft', { day, amount: money(status.dayLeft) })}
      </p>
      <p className="mt-0.5 text-vn-ink-2">
        {t(status.days > 1 ? 'itinerary.tools.budget.basis' : 'itinerary.tools.budget.basisOneDay', basis)}
        {status.days > 1 && status.tripLeft !== null ? (
          <>
            {' '}
            {t(status.tripLeft < 0 ? 'itinerary.tools.budget.tripOver' : 'itinerary.tools.budget.tripLeft', {
              amount: money(status.tripLeft)
            })}
          </>
        ) : null}
      </p>
    </div>
  );
}

function BudgetStop({ plan, memberCount, busy, distanceNote, onChoose }) {
  const { lang, t } = useI18n();
  const timeFormat = usePreferences()?.prefs?.timeFormat || '24h';
  const [expanded, setExpanded] = useState(false);
  const { stop, choices } = plan;
  const shown = expanded ? choices : choices.slice(0, 1);
  const price = (value) =>
    `${formatVnd(value, lang)}${Number(value) > 0 && memberCount > 1 ? `/${t('itinerary.card.perPersonShort')}` : ''}`;

  return (
    <li className="space-y-1.5">
      <p className="flex items-baseline justify-between gap-3">
        <span className="min-w-0 font-bold text-vn-ink">
          <span className="line-clamp-2 break-words">{stop.place_name}</span>
        </span>
        <span className="shrink-0 tabular-nums text-vn-muted">
          {stop.start_time ? `${formatClockTime(stop.start_time, timeFormat)} · ` : ''}
          {price(stop.estimated_cost)}
        </span>
      </p>
      {shown.map((choice) => (
        <button
          key={choice.alt.place_id}
          type="button"
          disabled={busy}
          onClick={() => onChoose(stop, choice)}
          className="flex w-full items-center justify-between gap-3 rounded-xl border border-vn-rule bg-vn-paper-hi p-3 text-left transition-colors hover:border-vn-lacquer-soft hover:bg-vn-paper disabled:cursor-wait disabled:opacity-60"
        >
          <span className="min-w-0">
            <span className="flex items-baseline gap-1.5 font-bold text-vn-ink">
              <span className="min-w-0 truncate">{choice.alt.place_name}</span>
              <span className="shrink-0 font-semibold text-amber-800">★ {choice.alt.editorial_score}</span>
            </span>
            <span className="mt-0.5 block truncate text-[11px] text-vn-muted">
              {distanceNote(choice.alt)} · {choice.alt.address}
            </span>
          </span>
          <span className="shrink-0 text-right tabular-nums">
            <span className="block font-bold text-vn-ink">{price(choice.alt.estimated_cost)}</span>
            <span className="block text-[11px] font-semibold text-emerald-700">
              {t('itinerary.panel.budgetSavings')} {formatVnd(choice.netSavings, lang)}
            </span>
          </span>
        </button>
      ))}
      {choices.length > 1 ? (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
          className="min-h-9 rounded-lg px-1 font-semibold text-vn-lacquer-deep underline underline-offset-2"
        >
          {expanded ? t('itinerary.tools.budget.less') : t('itinerary.tools.budget.more', { count: choices.length - 1 })}
        </button>
      ) : null}
    </li>
  );
}

/** T-264: where the day stands against the budget, then every stop that can be swapped for less. */
export default function BudgetToolBody({
  status, day, estimated, memberCount, loading, failed, onRetry, plans, noSavingReason, busy, distanceNote, onChoose
}) {
  const { t } = useI18n();
  return (
    <div className="space-y-3 text-xs text-vn-ink-2">
      <BudgetStatus status={status} day={day} estimated={estimated} memberCount={memberCount} />
      {loading ? (
        <p role="status" className="rounded-xl border border-vn-rule bg-vn-paper px-3 py-4 text-center text-vn-muted">
          {t('itinerary.adaptive.searching')}
        </p>
      ) : failed ? (
        <LoadError onRetry={onRetry} />
      ) : plans.length > 0 ? (
        <>
          <p className="leading-relaxed">{t('itinerary.panel.budgetModalBody')}</p>
          <ul className="space-y-4">
            {plans.map((plan) => (
              <BudgetStop
                key={plan.stop.order_index}
                plan={plan}
                memberCount={memberCount}
                busy={busy}
                distanceNote={distanceNote}
                onChoose={onChoose}
              />
            ))}
          </ul>
        </>
      ) : (
        <p role="status" className="rounded-xl border border-vn-rule bg-vn-paper p-3 font-medium">
          {t(NO_SAVING_COPY[noSavingReason])}
        </p>
      )}
    </div>
  );
}
