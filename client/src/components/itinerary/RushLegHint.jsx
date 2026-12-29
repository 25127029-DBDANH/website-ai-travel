import { AlertTriangle, Loader2 } from 'lucide-react';
import { useI18n } from '../../i18n/I18nContext.jsx';
import { RUSH_HOUR_BUFFER_MIN } from '../../lib/transitPricing.js';

// T-264: sits under a leg that falls inside 17:00–19:00. Nothing changes until it is tapped.
export default function RushLegHint({ item, moves, legCount, busy, onApply }) {
  const { t } = useI18n();
  const own = moves.find((move) => move.orderIndex === item.order_index);
  const others = moves.length - (own ? 1 : 0);

  return (
    <div className="mb-2 sm:pl-10">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-950">
        <p className="min-w-0 flex-1 basis-48 leading-relaxed">
          <span className="font-semibold">{t('itinerary.panel.trafficDelayHint')}</span>{' '}
          {own ? <span className="tabular-nums">{t('itinerary.tools.rush.move', { from: own.from, to: own.to })} </span> : null}
          {others > 0 ? t('itinerary.tools.rush.moveOthers', { count: others }) : null}
          {moves.length === 0 ? t('itinerary.tools.rush.noMove') : null}
        </p>
        <button
          type="button"
          onClick={onApply}
          disabled={busy}
          className="inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-lg border border-amber-300 bg-vn-paper-hi px-3 py-1.5 font-semibold text-amber-950 transition-colors hover:bg-amber-100 disabled:cursor-wait disabled:opacity-60"
        >
          {busy ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
          ) : (
            <AlertTriangle className="h-3.5 w-3.5 text-amber-700" aria-hidden="true" />
          )}
          {legCount > 1
            ? t('itinerary.tools.rush.addAll', { min: RUSH_HOUR_BUFFER_MIN, count: legCount })
            : t('itinerary.tools.rush.add', { min: RUSH_HOUR_BUFFER_MIN })}
        </button>
      </div>
    </div>
  );
}
