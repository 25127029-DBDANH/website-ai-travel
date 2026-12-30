import { Check, Loader2, Plus, RefreshCw, RotateCcw } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useI18n } from '../../i18n/I18nContext.jsx';
import { assetUrl } from '../../lib/api.js';
import { cn } from '../../lib/cn.js';
import { formatVnd } from '../../lib/format.js';
import { sizedPhotoUrl } from '../../lib/itineraryPhoto.js';
import { placeDescription } from '../../lib/placeDescription.js';
import { placeIdOf } from '../../lib/swapOptions.js';
import { isImeComposing } from '../../lib/tripWizardLogic.js';
import Modal from '../Modal.jsx';
import PlacePhotoFallback from '../place/PlacePhotoFallback.jsx';

const SKELETON_ROWS = 3;

// Khung xương cùng dáng thẻ phương án: ảnh 56×48 + 3 dòng chữ.
function OptionSkeleton() {
  return (
    <div aria-hidden="true" className="flex items-center gap-3 rounded-2xl border border-vn-rule bg-vn-paper-hi p-3">
      <div className="h-12 w-14 shrink-0 rounded-xl bg-vn-paper-2 motion-safe:animate-pulse" />
      <div className="min-w-0 flex-1 space-y-2">
        <div className="h-3.5 w-2/3 rounded bg-vn-paper-2 motion-safe:animate-pulse" />
        <div className="h-3 w-5/6 rounded bg-vn-paper-2 motion-safe:animate-pulse" />
        <div className="h-3 w-1/3 rounded bg-vn-paper-2 motion-safe:animate-pulse" />
      </div>
    </div>
  );
}

/** Modal đổi điểm (T-216). `swap` là kết quả của useStopSwap. */
export default function StopSwapModal({ item, swap, swapping = false }) {
  const { lang, t } = useI18n();
  const reasonId = useId();
  const listRef = useRef(null);
  const firstOptionRef = useRef(null);
  const shownRef = useRef(0);
  const [failedUrls, setFailedUrls] = useState(() => new Set());
  const markFailed = (url) => {
    if (!url) return;
    setFailedUrls((prev) => {
      if (prev.has(url)) return prev;
      const next = new Set(prev);
      next.add(url);
      return next;
    });
  };
  // Mở modal: focus lựa chọn đầu; chưa có thì focus khung danh sách (aria-busy) rồi chuyển vào lựa chọn đầu.
  const initialFocusRef = useMemo(
    () => ({
      get current() {
        return firstOptionRef.current ?? listRef.current;
      }
    }),
    []
  );
  const { isOpen, options, loading, exhausted } = swap;

  useEffect(() => {
    if (!isOpen) {
      shownRef.current = 0;
      return;
    }
    const previous = shownRef.current;
    shownRef.current = options.length;
    const list = listRef.current;
    if (!list || options.length === 0) return;
    if (document.activeElement === list) {
      firstOptionRef.current?.focus();
    } else if (previous > 0 && options.length > previous) {
      // "Thêm lựa chọn": đưa phương án mới đầu tiên vào tầm nhìn, focus vẫn ở nút.
      list.children[previous]?.scrollIntoView?.({ block: 'nearest' });
    }
  }, [isOpen, options.length]);

  useEffect(() => {
    // Hết điểm cùng loại thì nút "Thêm lựa chọn" biến mất: đưa focus về lựa chọn đang chọn.
    if (!isOpen || !exhausted) return;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    const list = listRef.current;
    (list?.querySelector('[aria-pressed="true"]') ?? list)?.focus();
  }, [isOpen, exhausted]);

  if (!item) return null;

  const handleReasonKeyDown = (event) => {
    if (event.key !== 'Enter' || isImeComposing(event)) return;
    event.preventDefault();
    swap.loadMore();
  };

  return (
    <Modal
      open={isOpen}
      onClose={swap.close}
      title={t('itinerary.swap.title')}
      className="max-w-lg"
      initialFocusRef={initialFocusRef}
      footer={
        <>
          <button
            type="button"
            onClick={swap.close}
            className="btn-secondary !px-4 !py-2 text-xs"
          >
            {t('common.close')}
          </button>
          <button
            type="button"
            disabled={!swap.selected || swapping || loading}
            onClick={swap.confirm}
            className="btn-primary !px-4 !py-2 text-xs"
          >
            {swapping ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>{t('itinerary.swap.confirm')}</span>
          </button>
        </>
      }
    >
      <div className="space-y-3.5">
        <p className="text-xs text-vn-ink-2">
          {t('itinerary.swap.replacing')}{' '}
          <strong className="font-medium text-vn-ink">{item.place_name}</strong>
          {item.time_slot ? ` (${item.time_slot})` : ''}
        </p>

        {swap.fallback && !loading ? (
          <p
            role="status"
            className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm font-medium text-amber-900"
          >
            {t('itinerary.swap.fallbackNotice')}
          </p>
        ) : null}

        {swap.applyError ? (
          <p
            role="alert"
            className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm font-medium text-rose-700"
          >
            {swap.applyError}
          </p>
        ) : null}

        <div
          ref={listRef}
          role="group"
          aria-label={t('itinerary.swap.optionsLabel')}
          aria-busy={loading || swap.moreLoading}
          tabIndex={-1}
          className="space-y-2 focus:outline-none"
        >
          {loading ? (
            <>
              {Array.from({ length: SKELETON_ROWS }, (_, index) => (
                <OptionSkeleton key={index} />
              ))}
              <p className="sr-only">{t('itinerary.swap.loading')}</p>
            </>
          ) : swap.listError ? (
            <div className="rounded-xl border border-rose-200 bg-rose-50 p-3">
              <p role="alert" className="text-sm font-medium text-rose-700">
                {swap.listError}
              </p>
              <button
                type="button"
                onClick={() => {
                  // Nút này biến mất khi tải lại: giữ focus ở khung danh sách để có kết quả thì vào lựa chọn đầu.
                  listRef.current?.focus();
                  swap.retry();
                }}
                className="btn-secondary mt-2 !px-3 !py-1.5 text-xs"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t('common.retry')}</span>
              </button>
            </div>
          ) : options.length === 0 ? (
            exhausted ? null : (
              <p className="py-6 text-center text-xs text-vn-muted">{t('itinerary.swap.empty')}</p>
            )
          ) : (
            <>
              {options.map((alt, index) => {
                const altId = placeIdOf(alt);
                const isSelected = placeIdOf(swap.selected) === altId;
                const altPhoto = alt.photo_url ? assetUrl(sizedPhotoUrl(alt.photo_url, 160, 120)) : null;
                const showAltPhoto = Boolean(altPhoto && !failedUrls.has(altPhoto));
                const altDescription = placeDescription(alt, lang);
                return (
                  <button
                    key={altId}
                    ref={index === 0 ? firstOptionRef : undefined}
                    type="button"
                    data-place-id={altId}
                    onClick={() => swap.select(alt)}
                    aria-pressed={isSelected}
                    className={cn(
                      'flex w-full items-center justify-between gap-3 rounded-2xl border p-3 text-left transition-colors',
                      isSelected
                        ? 'border-vn-lacquer bg-vn-lacquer/[0.08] ring-1 ring-vn-lacquer-soft'
                        : 'border-vn-rule bg-vn-paper-hi hover:border-vn-ink-2/60 hover:bg-vn-paper'
                    )}
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      {showAltPhoto ? (
                        <img
                          src={altPhoto}
                          alt=""
                          width="56"
                          height="48"
                          loading="lazy"
                          decoding="async"
                          onError={() => markFailed(altPhoto)}
                          className="h-12 w-14 shrink-0 rounded-xl object-cover"
                        />
                      ) : (
                        <PlacePhotoFallback
                          place={alt}
                          variant="compact"
                          className="h-12 w-14 shrink-0 rounded-xl"
                        />
                      )}
                      <div className="min-w-0">
                        <p className="truncate font-display text-sm font-semibold text-vn-ink">
                          {alt.place_name}
                        </p>
                        {altDescription ? (
                          <p className="line-clamp-1 text-xs text-vn-muted">{altDescription}</p>
                        ) : null}
                        {alt.replacement_reason ? (
                          <p className="mt-0.5 line-clamp-1 text-xs font-medium text-vn-jade-ink">
                            {alt.replacement_reason}
                          </p>
                        ) : null}
                        <p className="mt-1 text-xs font-medium text-vn-muted">
                          {alt.district}
                          {alt.editorial_score ? ` · ★ ${alt.editorial_score}` : ''}
                          {' · '}
                          <span className="text-vn-ink">
                            {alt.estimated_cost > 0
                              ? formatVnd(alt.estimated_cost, lang)
                              : t('itinerary.free')}
                          </span>
                        </p>
                      </div>
                    </div>

                    <span
                      aria-hidden="true"
                      className={cn(
                        'grid h-5 w-5 shrink-0 place-items-center rounded-full border transition-colors',
                        isSelected
                          ? 'border-vn-lacquer bg-vn-lacquer text-white'
                          : 'border-vn-rule bg-vn-paper-hi text-transparent'
                      )}
                    >
                      <Check className="h-3 w-3" strokeWidth={3} />
                    </span>
                  </button>
                );
              })}
              {swap.moreLoading ? <OptionSkeleton /> : null}
            </>
          )}
        </div>

        {!loading && !swap.listError && !exhausted ? (
          <div className="space-y-1.5 border-t border-vn-rule/60 pt-3">
            <label className="block text-xs font-semibold text-vn-ink-2" htmlFor={reasonId}>
              {t('itinerary.swap.reasonLabel')}
            </label>
            <div className="flex flex-wrap gap-2">
              <input
                id={reasonId}
                type="text"
                value={swap.reason}
                onChange={(event) => swap.setReason(event.target.value)}
                onKeyDown={handleReasonKeyDown}
                maxLength={300}
                placeholder={t('itinerary.swap.reasonPlaceholder')}
                className="input min-w-[10rem] flex-1 !py-2 text-base sm:text-sm"
              />
              <button
                type="button"
                onClick={() => swap.loadMore()}
                aria-disabled={swap.moreLoading || undefined}
                className="btn-secondary shrink-0 !px-3 !py-2 text-xs aria-disabled:cursor-wait aria-disabled:opacity-70"
              >
                {swap.moreLoading ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>{swap.moreLoading ? t('itinerary.swap.moreLoading') : t('itinerary.swap.more')}</span>
              </button>
            </div>
          </div>
        ) : null}

        {swap.moreError ? (
          <p role="alert" className="text-sm font-medium text-rose-700">
            {swap.moreError}
          </p>
        ) : null}

        <p role="status" className={exhausted && !loading ? 'text-xs font-medium text-vn-muted' : 'sr-only'}>
          {exhausted ? t('error.SWAP_NO_ALTERNATIVES') : swap.announcement}
        </p>
      </div>
    </Modal>
  );
}
