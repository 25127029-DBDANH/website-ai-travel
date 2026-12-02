import { ArrowRight, Loader2, Sparkles, X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useFocusTrap } from '../../hooks/useFocusTrap.js';
import AiWaitingPanel from './AiWaitingPanel.jsx';

export default function ConceptDialog({
  concept,
  submitting,
  submissionStage,
  error,
  lang,
  t,
  waitingImages = [],
  onClose,
  onCancel,
  onApprove
}) {
  const panelRef = useRef(null);
  const closeBtnRef = useRef(null);
  const waitingHeadingRef = useRef(null);
  const vi = lang === 'vi';
  const handleDismiss = submitting ? onCancel : onClose;

  useFocusTrap({
    active: true,
    containerRef: panelRef,
    onClose: handleDismiss,
    initialFocusRef: closeBtnRef,
    pauseEscape: false
  });

  useEffect(() => {
    if (submitting) {
      waitingHeadingRef.current?.focus();
    }
  }, [submitting]);

  const dialog = (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="trip-concept-title"
      className="modal-backdrop fixed inset-0 z-[100] flex items-center justify-center bg-vn-ink/60 p-4 outline-none"
    >
      <section
        ref={panelRef}
        tabIndex={-1}
        className="modal-panel w-full max-w-xl overflow-hidden rounded-3xl border border-vn-rule bg-vn-paper-hi shadow-soft outline-none"
      >
        <header className="flex items-start justify-between gap-4 border-b border-vn-rule/80 bg-vn-paper p-5 sm:p-6">
          <div>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-vn-lacquer-soft bg-vn-paper-hi px-2.5 py-1 text-[11px] font-bold text-vn-lacquer-deep">
              <Sparkles className="h-3 w-3" aria-hidden="true" />
              {concept.source === 'fallback'
                ? vi
                  ? 'Gợi ý dự phòng'
                  : 'Fallback suggestion'
                : vi
                  ? 'Đề xuất từ Gemini'
                  : 'Gemini suggestion'}
            </span>
            <h2 id="trip-concept-title" className="mt-2 font-serif text-xl font-bold text-vn-ink">
              {vi ? 'Concept chuyến đi của bạn' : 'Your trip concept'}
            </h2>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            onClick={handleDismiss}
            aria-label={submitting ? t('form.wait.closeCancel') : vi ? 'Đóng concept' : 'Close concept'}
            className="grid h-11 w-11 shrink-0 place-items-center rounded-full text-vn-ink-2 hover:bg-vn-paper-2 hover:text-vn-ink"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </header>

        <div className="max-h-[70dvh] space-y-4 overflow-y-auto overscroll-contain p-5 sm:p-6">
          {submitting ? (
            <AiWaitingPanel
              stage={submissionStage || 'generate'}
              images={waitingImages}
              t={t}
              headingRef={waitingHeadingRef}
              titleId="trip-concept-wait-title"
            />
          ) : (
            <>
            {concept.source === 'fallback' && (
              <p
                role="status"
                className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs font-semibold text-amber-900"
              >
                {concept.fallback_reason
                  ? vi
                    ? 'Không kết nối được Gemini. Khi bạn đồng ý, hệ thống sẽ tạo lịch trình dự phòng và báo rõ nguồn kết quả.'
                    : 'Could not reach Gemini. If you approve, the app will create a fallback itinerary and label its source.'
                  : vi
                    ? 'Gemini chưa trả lời được. Đây là concept dự phòng được tạo từ danh sách địa điểm có sẵn.'
                    : 'Gemini did not respond. This fallback concept was created from the available place catalog.'}
              </p>
            )}
            <p className="text-sm leading-relaxed text-vn-ink-2">{concept.summary}</p>
            {concept.highlights?.length > 0 && (
              <section>
                <h3 className="text-xs font-bold uppercase tracking-wide text-vn-muted">
                  {vi ? 'Điểm nổi bật' : 'Highlights'}
                </h3>
                <ul className="mt-2 space-y-1.5">
                  {concept.highlights.map((highlight, index) => (
                    <li key={`${highlight}-${index}`} className="flex gap-2 text-sm text-vn-ink-2">
                      <span className="text-vn-lacquer" aria-hidden="true">
                        •
                      </span>
                      <span>{highlight}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {concept.recommended_districts?.length > 0 && (
              <section>
                <h3 className="text-xs font-bold uppercase tracking-wide text-vn-muted">
                  {vi ? 'Các quận dự kiến' : 'Recommended districts'}
                </h3>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {concept.recommended_districts.map((district) => (
                    <span
                      key={district}
                      className="rounded-full border border-vn-lacquer-soft bg-vn-lacquer/10 px-3 py-1 text-xs font-bold text-vn-lacquer-deep"
                    >
                      {district}
                    </span>
                  ))}
                </div>
              </section>
            )}
            <section>
              <h3 className="text-xs font-bold uppercase tracking-wide text-vn-muted">
                {vi ? 'Lộ trình gợi ý' : 'Suggested route'}
              </h3>
              <p className="mt-1 text-sm text-vn-ink-2">{concept.route_overview}</p>
            </section>
            <p className="rounded-xl border border-vn-rule/80 bg-vn-paper p-3 text-sm font-semibold text-vn-ink">
              {concept.confirmation_question}
            </p>
            </>
          )}
          {error && (
            <p
              role="alert"
              className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs font-semibold text-rose-700"
            >
              {error}
            </p>
          )}
        </div>

        <footer className="flex flex-col-reverse gap-2 border-t border-vn-rule/80 p-5 sm:flex-row sm:justify-end sm:p-6">
          <button type="button" onClick={handleDismiss} className="btn-secondary min-h-11">
            {submitting ? t('form.wait.cancel') : vi ? 'Để sau' : 'Not now'}
          </button>
          <button type="button" disabled={submitting} onClick={onApprove} className="btn-primary min-h-11">
            {submitting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            {submitting
              ? vi
                ? 'Đang xử lý...'
                : 'Working...'
              : vi
                ? 'Đồng ý, tạo lịch trình'
                : 'Approve and create itinerary'}
            {!submitting && <ArrowRight className="h-4 w-4" aria-hidden="true" />}
          </button>
        </footer>
      </section>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(dialog, document.body) : dialog;
}
