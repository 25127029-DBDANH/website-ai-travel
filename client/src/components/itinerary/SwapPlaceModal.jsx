import { Check, MapPin, RefreshCw, Sparkles, Star, Tag, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useI18n } from '../../i18n/I18nContext.jsx';
import { getSwapAlternatives } from '../../lib/catalogService.js';
import { cn } from '../../lib/cn.js';
import { formatVnd } from '../../lib/format.js';
import { assetUrl } from '../../lib/api.js';
import { sizedPhotoUrl } from '../../lib/itineraryPhoto.js';
import Modal from '../Modal.jsx';
import PlacePhotoFallback from '../place/PlacePhotoFallback.jsx';

export default function SwapPlaceModal({
  open,
  onClose,
  targetItem,
  itineraryItems = [],
  onSelectReplacement,
  onRequestAi
}) {
  const { lang, t } = useI18n();
  const [activeTab, setActiveTab] = useState('catalog'); // 'catalog' | 'ai'
  const [customPrompt, setCustomPrompt] = useState('');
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

  const alternatives = useMemo(() => {
    if (!open || !targetItem) return [];
    return getSwapAlternatives(targetItem, itineraryItems, 3);
  }, [open, targetItem, itineraryItems]);

  if (!targetItem) return null;

  const handleSelect = (replacement) => {
    onSelectReplacement?.(targetItem, replacement);
    onClose?.();
  };

  const handleAiSubmit = (e) => {
    e.preventDefault();
    if (!customPrompt.trim()) return;
    onRequestAi?.(targetItem, customPrompt.trim());
    onClose?.();
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={
        <div className="flex items-center gap-2">
          <span className="grid h-7 w-7 place-items-center rounded-lg bg-vn-lacquer/10 text-vn-lacquer-deep">
            <RefreshCw className="h-4 w-4" />
          </span>
          <div>
            <span className="text-xs font-semibold text-vn-lacquer-deep">
              Gợi ý đổi điểm
            </span>
            <h3 className="font-display text-sm font-semibold text-vn-ink line-clamp-1">
              Đổi điểm: {targetItem.place_name}
            </h3>
          </div>
        </div>
      }
      className="max-w-xl"
    >
      <div className="space-y-4">
        {/* Điểm hiện tại đang xét */}
        <div className="flex items-center justify-between rounded-xl border border-vn-rule bg-vn-paper p-3 text-xs">
          <div className="min-w-0 flex-1">
            <span className="text-xs font-semibold text-vn-muted">Điểm đang chọn:</span>
            <p className="font-semibold text-vn-ink truncate">{targetItem.place_name}</p>
            <p className="text-xs text-vn-muted truncate">{targetItem.address}</p>
          </div>
          <span className="font-semibold text-vn-ink-2 shrink-0 ml-3 tabular-nums">
            {formatVnd(targetItem.estimated_cost || 0, lang)}
          </span>
        </div>

        {/* Tabs chọn: Gợi ý có sẵn vs Nhờ gợi ý riêng */}
        <div className="flex items-center gap-1 rounded-xl border border-vn-rule bg-vn-paper p-1 text-xs">
          <button
            type="button"
            onClick={() => setActiveTab('catalog')}
            className={cn(
              'flex-1 rounded-lg py-1.5 font-semibold transition-colors',
              activeTab === 'catalog'
                ? 'bg-vn-paper-hi text-vn-ink shadow-sm'
                : 'text-vn-muted hover:text-vn-ink'
            )}
          >
            Quán tương tự ({alternatives.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('ai')}
            className={cn(
              'flex items-center justify-center gap-1 flex-1 rounded-lg py-1.5 font-semibold transition-colors',
              activeTab === 'ai'
                ? 'bg-vn-paper-hi text-vn-lacquer-deep shadow-sm'
                : 'text-vn-muted hover:text-vn-ink'
            )}
          >
            <Sparkles className="h-3 w-3" />
            Tìm theo yêu cầu
          </button>
        </div>

        {activeTab === 'catalog' ? (
          <div className="space-y-2.5">
            {alternatives.length === 0 ? (
              <div className="rounded-xl border border-dashed border-vn-rule p-6 text-center text-sm text-vn-muted">
                Chưa có điểm tương tự trong danh mục. Hãy thử nhập yêu cầu ở tab bên cạnh.
              </div>
            ) : (
              alternatives.map((alt) => {
                const altPhoto = alt.photo_url ? assetUrl(sizedPhotoUrl(alt.photo_url, 240, 180)) : null;
                const showAltPhoto = Boolean(altPhoto && !failedUrls.has(altPhoto));
                return (
                <div
                  key={alt.place_id || alt.place_name}
                  className="group relative flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 rounded-2xl border border-vn-rule bg-vn-paper-hi p-3 shadow-sm hover:border-vn-lacquer-soft hover:shadow-soft transition-[border-color,box-shadow]"
                >
                  <div className="flex items-start gap-3 min-w-0">
                    {showAltPhoto ? (
                      <img
                        src={altPhoto}
                        alt={alt.place_name}
                        width="80"
                        height="64"
                        onError={() => markFailed(altPhoto)}
                        className="h-16 w-20 shrink-0 rounded-xl object-cover border border-vn-rule/60"
                        loading="lazy"
                        decoding="async"
                      />
                    ) : (
                      <PlacePhotoFallback
                        place={alt}
                        variant="compact"
                        className="h-16 w-20 shrink-0 rounded-xl"
                      />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="rounded-md bg-vn-lacquer/10 px-2 py-0.5 text-xs font-semibold text-vn-lacquer-deep">
                          {alt.swap_reason || alt.district}
                        </span>
                        {alt.rating && (
                          <span className="inline-flex items-center gap-0.5 text-xs font-semibold text-amber-800">
                            <Star className="h-3 w-3 fill-amber-500 text-amber-500" />
                            {alt.rating.toFixed(1)}
                          </span>
                        )}
                        {alt.is_indoor && (
                          <span className="rounded bg-vn-jade-soft/40 px-1.5 py-0.5 text-xs font-semibold text-vn-jade-ink">
                            Máy lạnh
                          </span>
                        )}
                      </div>
                      <h4 className="mt-1 font-display text-sm font-semibold text-vn-ink group-hover:text-vn-lacquer-deep transition-colors">
                        {alt.place_name}
                      </h4>
                      <p className="mt-0.5 line-clamp-1 text-xs text-vn-muted flex items-center gap-1">
                        <MapPin className="h-3 w-3 shrink-0 text-vn-muted" />
                        {alt.address}
                      </p>
                      <p className="mt-1 text-sm font-semibold tabular-nums text-vn-ink">
                        {formatVnd(alt.estimated_cost, lang)}
                      </p>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => handleSelect(alt)}
                    className="w-full sm:w-auto shrink-0 inline-flex items-center justify-center gap-1.5 rounded-xl bg-vn-lacquer px-3.5 py-2 text-xs font-semibold text-white shadow-sm hover:bg-vn-lacquer-hover active:scale-[0.98] transition-[transform,background-color]"
                  >
                    <Check className="h-3.5 w-3.5" />
                    Chọn điểm này
                  </button>
                </div>
                );
              })
            )}
          </div>
        ) : (
          <form onSubmit={handleAiSubmit} className="space-y-3">
            <div>
              <label className="text-xs font-semibold text-vn-ink-2 block mb-1">
                Mô tả mong muốn thay thế của bạn:
              </label>
              <textarea
                rows={3}
                value={customPrompt}
                onChange={(e) => setCustomPrompt(e.target.value)}
                placeholder="Ví dụ: Tìm một quán cafe rooftop ngắm hoàng hôn gần đây, hoặc quán ăn chay thanh tịnh..."
                className="input text-base sm:text-sm w-full resize-none p-3"
                maxLength={200}
              />
            </div>
            <button
              type="submit"
              disabled={!customPrompt.trim()}
              className="btn-primary w-full !py-2.5 text-xs"
            >
              <Sparkles className="h-3.5 w-3.5" />
              Gợi ý ngay cho mình
            </button>
          </form>
        )}
      </div>
    </Modal>
  );
}

