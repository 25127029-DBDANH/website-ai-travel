import {
  Check,
  CheckCircle2,
  Info,
  Loader2,
  RefreshCw
} from 'lucide-react';
import { usePreferences } from '../../context/PreferencesContext.jsx';
import { useI18n } from '../../i18n/I18nContext.jsx';
import { cn } from '../../lib/cn.js';
import { formatVnd } from '../../lib/format.js';
import { placeDescription } from '../../lib/placeDescription.js';
import { formatClockTime } from '../../lib/preferences.js';
import PlacePhotoFallback from '../place/PlacePhotoFallback.jsx';
import StopSwapModal from './StopSwapModal.jsx';
import { useStopPhoto } from './useStopPhoto.js';
import { useStopSwap } from './useStopSwap.js';

export default function TimelineItem({
  item,
  tripId = null,
  memberCount = 1,
  onSwap,
  onOpenDetail,
  swapping = false,
  disabled = false,
  priority = false,
  notice = null
}) {
  const { lang, t } = useI18n();
  const prefCtx = usePreferences();
  const timeFormat = prefCtx?.prefs?.timeFormat || '24h';
  // T-216: phương án đổi tìm sẵn hiện ngay khi mở modal; "Thêm lựa chọn" mới gọi AI.
  const swap = useStopSwap({ item, tripId, onSwap });

  const isAccepted = Boolean(item.is_accepted);
  const isVisited = Boolean(item.visited);
  const photo = useStopPhoto(item);
  const rawTimeSlot = item.time_slot || `${item.start_time || '08:30'} - ${item.end_time || '10:15'}`;
  const timeSlot = formatClockTime(rawTimeSlot, timeFormat);
  const description = placeDescription(item, lang);

  const handleOpenSwapModal = (e) => {
    e?.stopPropagation?.();
    swap.open();
  };

  const handleNameClick = (e) => {
    e?.stopPropagation?.();
    if (onOpenDetail) {
      onOpenDetail(item);
    }
  };

  return (
    <>
      <article
        className={cn(
          'rounded-2xl border p-3 transition-[border-color,box-shadow,background-color] duration-200 ease-out-strong sm:p-3.5',
          isVisited
            ? 'border-vn-jade-soft bg-vn-jade-soft/25'
            : isAccepted
            ? 'border-vn-jade-soft bg-vn-paper-hi ring-1 ring-vn-jade/15'
            : 'border-vn-rule bg-vn-paper-hi hover:border-vn-ink-2/50 hover:shadow-card'
        )}
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
          {/* Ảnh gọn 4:3 trên desktop, 16:9 trên mobile (cùng kích thước khi có ảnh và khi thay thế để không nhảy bố cục) */}
          <div className="aspect-[16/9] max-h-36 w-full shrink-0 overflow-hidden rounded-xl bg-vn-paper-2 sm:aspect-[4/3] sm:max-h-none sm:w-28">
            {photo.src ? (
              <img
                key={photo.url}
                src={photo.src}
                srcSet={photo.srcSet || undefined}
                sizes={photo.srcSet ? '(min-width: 640px) 112px, 100vw' : undefined}
                alt={item.place_name}
                loading={priority ? 'eager' : 'lazy'}
                fetchpriority={priority ? 'high' : undefined}
                decoding="async"
                width="224"
                height="168"
                onError={photo.onError}
                className="h-full w-full object-cover"
              />
            ) : (
              <PlacePhotoFallback
                place={photo.catalogPlace ? { ...photo.catalogPlace, ...item } : item}
                variant="card"
              />
            )}
          </div>

          {/* Thông tin cốt lõi: giờ, trạng thái, chi phí, tên, 1 dòng mô tả */}
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <div className="flex items-start justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <span
                  className={cn(
                    'rounded-lg px-2 py-0.5 text-xs font-semibold tabular-nums',
                    isVisited
                      ? 'bg-vn-jade-ink text-white'
                      : 'bg-vn-ink text-vn-paper-hi'
                  )}
                >
                  {timeSlot}
                </span>
                {isVisited ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-vn-jade-soft/50 px-2 py-0.5 text-xs font-semibold text-vn-jade-ink">
                    <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                    {t('itinerary.card.visited')}
                  </span>
                ) : isAccepted ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-vn-jade-soft/35 px-2 py-0.5 text-xs font-semibold text-vn-jade-ink">
                    <Check className="h-3 w-3" aria-hidden="true" />
                    {t('itinerary.card.accepted')}
                  </span>
                ) : null}
              </div>

              <span
                className={cn(
                  'shrink-0 font-display text-sm font-semibold tabular-nums',
                  item.estimated_cost > 0 ? 'text-vn-ink' : 'text-vn-jade-ink'
                )}
              >
                {item.estimated_cost > 0
                  ? formatVnd(item.estimated_cost, lang)
                  : t('itinerary.free')}
                {item.estimated_cost > 0 && memberCount > 1 ? (
                  <span className="ml-0.5 text-xs font-medium text-vn-muted">
                    /{t('itinerary.card.perPersonShort')}
                  </span>
                ) : null}
              </span>
            </div>

            <div className="min-w-0">
              <h3 className="line-clamp-2 break-words font-display text-base font-bold text-vn-ink">
                {item.place_name}
              </h3>
              {description ? (
                <p className="mt-0.5 line-clamp-1 text-xs text-vn-ink-2">
                  {description}
                </p>
              ) : null}
            </div>

            {/* Thanh thao tác: Chi tiết và Đổi địa điểm */}
            {onOpenDetail || (!isVisited && onSwap) ? (
              <div className="flex flex-wrap items-center gap-1.5 border-t border-vn-rule/60 pt-2">
                {onOpenDetail ? (
                  <button
                    type="button"
                    onClick={handleNameClick}
                    className="inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-vn-rule bg-vn-paper-hi px-3 py-1.5 text-xs font-semibold text-vn-ink-2 transition-colors hover:border-vn-lacquer-soft hover:bg-vn-paper hover:text-vn-lacquer-deep active:scale-[0.98]"
                  >
                    <Info className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{t('itinerary.card.details')}</span>
                  </button>
                ) : null}

                {!isVisited && onSwap ? (
                  <button
                    type="button"
                    onClick={handleOpenSwapModal}
                    disabled={disabled || swapping}
                    className="inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-vn-rule bg-vn-paper-hi px-3 py-1.5 text-xs font-semibold text-vn-ink-2 transition-colors hover:border-vn-lacquer-soft hover:bg-vn-paper hover:text-vn-lacquer-deep active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {swapping ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-vn-lacquer" aria-hidden="true" />
                    ) : (
                      <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    <span>{swapping ? t('itinerary.card.swapping') : t('itinerary.card.swap')}</span>
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>
        {notice}
      </article>

      <StopSwapModal item={item} swap={swap} swapping={swapping} />
    </>
  );
}
