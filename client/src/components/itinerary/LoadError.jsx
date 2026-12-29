import { RotateCcw } from 'lucide-react';
import { useI18n } from '../../i18n/I18nContext.jsx';

// T-264: a failed request is not "nothing found": say so and offer another try.
export default function LoadError({ onRetry }) {
  const { t } = useI18n();
  return (
    <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-vn-rule bg-vn-paper px-3 py-3 text-xs text-vn-ink-2">
      <span className="min-w-0 flex-1 basis-48">{t('itinerary.tools.loadError')}</span>
      <button type="button" onClick={onRetry} className="btn-secondary !px-3 !py-2 text-xs">
        <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
        {t('itinerary.tools.retry')}
      </button>
    </div>
  );
}
