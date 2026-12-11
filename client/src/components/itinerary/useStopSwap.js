import { useRef, useState } from 'react';
import { useSwapOptions } from '../../context/SwapOptionsContext.jsx';
import { useI18n } from '../../i18n/I18nContext.jsx';
import { api } from '../../lib/api.js';
import { isPlanLimitError } from '../../lib/billing.js';
import { formatSwapError } from '../../lib/errors.js';
import { mergeSwapOptions, placeIdOf, swapExcludeIds } from '../../lib/swapOptions.js';

const NO_EXTRA = { placeId: '', options: [], source: null, exhausted: false };
const NO_IDS = [];

/**
 * T-216: trạng thái modal đổi điểm của một thẻ lịch.
 * - Phương án tìm sẵn (SwapOptionsProvider) hiện ngay, không gọi AI; đang tìm thì hiện khung xương,
 *   lỗi thì có nút thử lại.
 * - "Thêm lựa chọn" gọi /ai/swap cho riêng điểm này, loại phương án đã hiện rồi nối vào cuối danh sách.
 *   Phương án thêm được giữ theo điểm, nên mở lại modal không tốn thêm lượt đổi.
 * - Không có phương án tìm sẵn (lịch demo, chạy không backend): mở modal là gọi /ai/swap như trước.
 */
export function useStopSwap({ item, tripId = null, onSwap }) {
  const { t } = useI18n();
  const prefetch = useSwapOptions();
  const placeId = placeIdOf(item);
  const tripPlaceIds = prefetch?.tripPlaceIds ?? NO_IDS;
  const legacy = !prefetch || prefetch.status === 'unsupported';

  const [isOpen, setIsOpen] = useState(false);
  const [frozen, setFrozen] = useState(null);
  const [extraState, setExtraState] = useState(NO_EXTRA);
  const [selectedId, setSelectedId] = useState('');
  const [reason, setReason] = useState('');
  const [moreLoading, setMoreLoading] = useState(false);
  const [moreError, setMoreError] = useState('');
  const [applyError, setApplyError] = useState('');
  const [announcement, setAnnouncement] = useState('');
  const busyRef = useRef(false);
  const lastAnnouncementRef = useRef('');

  const live = legacy ? null : prefetch.getOptions(item);
  // Modal đang mở thì giữ nguyên danh sách đã hiện: prefetch chạy lại (sau khi đổi điểm khác,
  // hay lượt hỏi AI bù) không được thay các lựa chọn ngay dưới tay người dùng.
  if (isOpen && live?.alternatives.length && frozen?.placeId !== placeId) {
    setFrozen({ placeId, entry: live });
  }
  const base = isOpen && frozen?.placeId === placeId ? frozen.entry : live;
  const extra = extraState.placeId === placeId ? extraState : NO_EXTRA;
  const { merged: options } = mergeSwapOptions(base?.alternatives, extra.options, {
    exclude: [placeId, ...tripPlaceIds]
  });
  const selected = options.find((option) => placeIdOf(option) === selectedId) ?? options[0] ?? null;
  const loading = options.length === 0 && (moreLoading || (!legacy && prefetch.status === 'loading'));

  let listError = '';
  if (!options.length && !loading) {
    if (!legacy && prefetch.status === 'error') {
      listError = formatSwapError(t, prefetch.error, 'itinerary.swap.loadError');
    } else if (legacy) {
      listError = moreError;
    }
  }
  const fallback = Boolean(
    (base?.alternatives?.length && base.source === 'fallback') ||
      (extra.options.length && extra.source === 'fallback')
  );

  // VoiceOver bỏ qua câu giống hệt câu trước (kể cả khi đã xoá giữa chừng): thêm 1 khoảng trắng không ngắt.
  const announce = (message) => {
    const text = message === lastAnnouncementRef.current ? `${message}\u00A0` : message;
    lastAnnouncementRef.current = text;
    setAnnouncement(text);
  };

  const close = () => {
    setIsOpen(false);
    setFrozen(null);
  };

  const markExhausted = (forPlace) =>
    setExtraState((prev) => ({
      ...(prev.placeId === forPlace ? prev : { ...NO_EXTRA, placeId: forPlace }),
      exhausted: true
    }));

  // reasonText: lý do người dùng gõ (không bắt buộc), AI dùng để chọn phương án thêm.
  const loadMore = async (reasonText = reason) => {
    if (busyRef.current) return;
    busyRef.current = true;
    const forPlace = placeId;
    const shown = options;
    setMoreLoading(true);
    setMoreError('');
    setAnnouncement('');
    try {
      const resolvedTripId = tripId || item.trip_id;
      const result = await api.suggestPlaceSwaps({
        ...(resolvedTripId ? { trip_id: String(resolvedTripId) } : {}),
        current_item: item,
        reason: String(reasonText || '').trim() || null,
        exclude_place_ids: swapExcludeIds(item, shown, tripPlaceIds)
      });
      const { added } = mergeSwapOptions(shown, result?.alternatives, {
        exclude: [forPlace, ...tripPlaceIds]
      });
      if (!added.length) {
        markExhausted(forPlace);
        return;
      }
      setExtraState((prev) => {
        const current = prev.placeId === forPlace ? prev : { ...NO_EXTRA, placeId: forPlace };
        return { ...current, options: [...current.options, ...added], source: result?.source || 'gemini' };
      });
      announce(t('itinerary.swap.added', { count: added.length }));
    } catch (error) {
      if (isPlanLimitError(error)) {
        close();
      } else if (error?.code === 'SWAP_NO_ALTERNATIVES') {
        markExhausted(forPlace);
      } else {
        setMoreError(formatSwapError(t, error, 'itinerary.swap.loadError'));
      }
    } finally {
      busyRef.current = false;
      setMoreLoading(false);
    }
  };

  const open = () => {
    setIsOpen(true);
    setFrozen(null);
    setSelectedId('');
    setReason('');
    setMoreError('');
    setApplyError('');
    setAnnouncement('');
    if (legacy && !extra.options.length && !extra.exhausted) loadMore('');
  };

  const confirm = async () => {
    if (!selected || !onSwap) return;
    setApplyError('');
    try {
      await onSwap(item, selected);
      close();
    } catch (error) {
      setApplyError(formatSwapError(t, error, 'itinerary.swap.applyError'));
    }
  };

  return {
    isOpen,
    open,
    close,
    options,
    selected,
    select: (option) => setSelectedId(placeIdOf(option)),
    loading,
    listError,
    retry: () => (legacy ? loadMore() : prefetch.retry()),
    fallback,
    reason,
    setReason,
    loadMore,
    moreLoading,
    // Lịch demo chưa có phương án nào: lỗi đã hiện ở khung danh sách.
    moreError: listError ? '' : moreError,
    exhausted: extra.exhausted,
    announcement,
    applyError,
    confirm
  };
}
