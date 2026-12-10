import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api, isAbortError } from '../lib/api.js';
import {
  hasSwappableStops,
  indexSwapPrefetch,
  needsAiFollowUp,
  placeIdOf,
  swapItemsSignature,
  tripPlaceIdsOf,
  visibleSwapOptions
} from '../lib/swapOptions.js';

// T-216: phương án đổi điểm tìm sẵn cho cả lịch (POST /ai/swap-prefetch, T-212). Chạy nền sau khi
// lịch hiện ra và sau mỗi lần lịch đổi; modal đổi điểm đọc kết quả ở đây nên mở ra là có ngay.
const SwapOptionsContext = createContext(null);

// Gom các thay đổi liền nhau (đổi điểm, bật trời mưa…) thành 1 lượt, để lịch vẽ xong trước.
const PREFETCH_DELAY_MS = 400;
// Backend hỏi AI tối đa 1 lượt/30 giây cho mỗi lịch (swap_service.AI_COOLDOWN_SECONDS).
const AI_FOLLOW_UP_MS = 31_000;
const NO_OPTIONS = new Map();

/**
 * status: 'loading' | 'ready' | 'error' | 'unsupported'.
 * 'unsupported' = lịch không có ở backend (demo, chạy không backend): modal gọi /ai/swap như cũ.
 * Đang tải lại thì vẫn giữ kết quả cũ (lọc bỏ chỗ đã vào lịch) để modal hiện ngay.
 */
export function SwapOptionsProvider({ tripId, items, enabled = true, children }) {
  const signature = useMemo(() => swapItemsSignature(items), [items]);
  const tripPlaceIds = useMemo(() => tripPlaceIdsOf(items), [items]);
  const swappable = useMemo(() => hasSwappableStops(items), [items]);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState({ key: '', status: 'loading', byPlace: NO_OPTIONS, error: null });

  const active = Boolean(enabled && tripId && swappable);
  const requestKey = `${tripId}|${signature}|${attempt}`;

  useEffect(() => {
    if (!active) return undefined;
    let cancelled = false;
    let timer = 0;
    let controller = null;

    const run = async (followUp) => {
      controller = new AbortController();
      try {
        const data = await api.prefetchSwapOptions(tripId, { signal: controller.signal });
        if (cancelled) return;
        if (!data) {
          setResult({ key: requestKey, status: 'unsupported', byPlace: NO_OPTIONS, error: null });
          return;
        }
        setResult({ key: requestKey, status: 'ready', byPlace: indexSwapPrefetch(data), error: null });
        // Điểm vừa đổi trong lúc backend nghỉ AI chỉ có phương án từ danh mục: hỏi lại đúng 1 lần.
        if (!followUp && needsAiFollowUp(data)) timer = setTimeout(() => run(true), AI_FOLLOW_UP_MS);
      } catch (error) {
        // Lượt hỏi lại thất bại thì giữ phương án danh mục đang có.
        if (cancelled || followUp || isAbortError(error)) return;
        setResult((prev) => ({
          ...prev,
          key: requestKey,
          status: error?.status === 404 ? 'unsupported' : 'error',
          error
        }));
      }
    };

    timer = setTimeout(() => run(false), PREFETCH_DELAY_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      controller?.abort();
    };
  }, [active, requestKey, tripId]);

  const retry = useCallback(() => setAttempt((count) => count + 1), []);
  const { byPlace } = result;
  const getOptions = useCallback(
    (item) => visibleSwapOptions(byPlace.get(placeIdOf(item)), tripPlaceIds),
    [byPlace, tripPlaceIds]
  );
  const status = !active ? 'unsupported' : result.key === requestKey ? result.status : 'loading';
  const error = status === 'error' ? result.error : null;

  const value = useMemo(
    () => ({ status, error, tripPlaceIds, getOptions, retry }),
    [status, error, tripPlaceIds, getOptions, retry]
  );
  return <SwapOptionsContext.Provider value={value}>{children}</SwapOptionsContext.Provider>;
}

/** null khi không nằm trong SwapOptionsProvider (vd trang khác dùng lại thẻ lịch). */
export function useSwapOptions() {
  return useContext(SwapOptionsContext);
}
