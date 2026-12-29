import { ChevronRight, CloudRain } from 'lucide-react';
import { useI18n } from '../../i18n/I18nContext.jsx';

/**
 * T-264: rain line of one outdoor stop. The slot keeps one height while the forecast loads, so
 * a late answer never moves the list. No data or a source error leaves it blank on purpose.
 */
export default function RainNotice({ loading, outlook, time, placeName, onSwap }) {
  const { t } = useI18n();

  return (
    <div className="mt-2 flex min-h-[3.25rem] items-center text-xs max-[22.4375em]:min-h-[4.5rem]" data-rain-notice="">
      {outlook?.rain ? (
        <button
          type="button"
          onClick={onSwap}
          className="flex min-h-[3.25rem] w-full items-center gap-2.5 max-[22.4375em]:min-h-[4.5rem] rounded-xl border border-sky-200 bg-sky-50 px-3 py-1.5 text-left text-sky-950 transition-colors hover:border-sky-300 hover:bg-sky-100"
        >
          <CloudRain className="h-4 w-4 shrink-0 text-sky-700" aria-hidden="true" />
          <span className="min-w-0 flex-1">
            <span className="block font-medium tabular-nums">{t('itinerary.tools.rain.wet', { time })}</span>
            <span className="block text-sky-900 underline underline-offset-2">{t('itinerary.tools.rain.swap')}</span>
            <span className="sr-only">, {placeName}</span>
          </span>
          <ChevronRight className="h-4 w-4 shrink-0 text-sky-700" aria-hidden="true" />
        </button>
      ) : loading || outlook ? (
        <p className="flex items-center gap-2 text-vn-muted">
          <CloudRain className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          {t(loading ? 'itinerary.tools.rain.loading' : 'itinerary.tools.rain.dry')}
        </p>
      ) : null}
    </div>
  );
}

// MET Norway data is CC BY 4.0: name the source wherever its forecast is shown.
export function ForecastCredit({ className }) {
  const { t } = useI18n();
  return (
    <p className={className}>
      {t('itinerary.tools.rain.credit')}{' '}
      <a
        href="https://www.met.no/en"
        target="_blank"
        rel="noopener noreferrer"
        className="inline-block py-1 font-semibold underline underline-offset-2 hover:text-vn-ink"
      >
        MET Norway
        <span className="sr-only"> ({t('trip.route.newTab')})</span>
      </a>{' '}
      (CC BY 4.0)
    </p>
  );
}
