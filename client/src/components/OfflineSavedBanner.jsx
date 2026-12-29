import { CloudOff, RefreshCw, WifiOff } from 'lucide-react';
import { useI18n } from '../i18n/I18nContext.jsx';
import { localeTag } from '../i18n/localeTag.js';
import { cn } from '../lib/cn.js';

export function formatOfflineSavedAt(savedAt, lang = 'vi') {
  if (!savedAt) return '';
  const date = new Date(savedAt);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat(localeTag(lang), {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  }).format(date);
}

export default function OfflineSavedBanner({
  offlineMeta,
  refreshing = false,
  onRefresh,
  className = ''
}) {
  const { lang, t } = useI18n();
  if (!offlineMeta?.fromCache) return null;

  const isServerIssue =
    offlineMeta.reason === 'server_error' || offlineMeta.reason === 'timeout';
  const Icon = isServerIssue ? CloudOff : WifiOff;
  const formattedTime = formatOfflineSavedAt(offlineMeta.savedAt, lang);

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="offline-saved-banner"
      className={cn(
        'flex flex-wrap items-center justify-between gap-2.5 rounded-2xl border border-amber-300/90 bg-amber-50 px-3.5 py-2.5 text-vn-ink',
        className
      )}
    >
      <div className="flex min-w-0 flex-1 items-start gap-2.5">
        <span className="mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-xl bg-amber-200/70 text-amber-900">
          <Icon className="h-4 w-4" aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <p className="text-sm font-semibold leading-snug text-vn-ink">
            {formattedTime
              ? t(
                  isServerIssue
                    ? 'offline.banner.serverSavedAt'
                    : 'offline.banner.viewingSavedAt',
                  { time: formattedTime }
                )
              : t('offline.banner.viewingSaved')}
          </p>
          <p className="mt-0.5 text-xs leading-normal text-vn-ink-2">
            {t('offline.banner.tempNote')}
          </p>
        </div>
      </div>

      {onRefresh ? (
        <button
          type="button"
          onClick={onRefresh}
          disabled={refreshing}
          className="inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-xl border border-amber-400/80 bg-white px-3.5 py-2 text-xs font-semibold text-vn-ink transition-colors hover:bg-amber-100/70 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-vn-lacquer active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-60"
        >
          <RefreshCw
            className={cn('h-3.5 w-3.5', refreshing && 'motion-safe:animate-spin')}
            aria-hidden="true"
          />
          <span>{refreshing ? t('offline.banner.refreshing') : t('offline.banner.refresh')}</span>
        </button>
      ) : null}
    </div>
  );
}
