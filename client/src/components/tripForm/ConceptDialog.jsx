import { ArrowRight, ChevronDown, ChevronUp, Loader2, Sparkles, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useAiModelLabel } from '../../context/NotificationContext.jsx';
import { useFocusTrap } from '../../hooks/useFocusTrap.js';
import { compactHighlights, parseRouteOverviewDays, splitRouteSteps, truncateSentence } from '../../lib/conceptFormat.js';
import { formatVnd } from '../../lib/format.js';
import AiWaitingPanel from './AiWaitingPanel.jsx';

export default function ConceptDialog({
  concept,
  tripRequest = null,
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
  const model = useAiModelLabel() ?? t('ai.defaultName');
  const panelRef = useRef(null);
  const closeBtnRef = useRef(null);
  const waitingHeadingRef = useRef(null);
  const [showDetails, setShowDetails] = useState(false);
  const handleDismiss = submitting ? onCancel : onClose;

  useEffect(() => {
    setShowDetails(false);
  }, [concept]);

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

  const MAX_PREVIEW_DAYS = 3;
  const summaryInfo = truncateSentence(concept?.summary, 125);
  const highlightInfo = compactHighlights(concept?.highlights, 3);
  const dayRoutes = parseRouteOverviewDays(concept?.route_overview);
  const fallbackSteps = dayRoutes.length === 0 ? splitRouteSteps(concept?.route_overview) : [];
  const routeTextInfo = truncateSentence(fallbackSteps.join(' · ') || concept?.route_overview, 130);
  const hasExpandableDetails =
    summaryInfo.hasMore ||
    highlightInfo.hiddenCount > 0 ||
    highlightInfo.visible.some((item) => item.length > 90) ||
    dayRoutes.length > MAX_PREVIEW_DAYS ||
    (dayRoutes.length === 0 && (fallbackSteps.length > 3 || routeTextInfo.hasMore)) ||
    dayRoutes.some((day) => day.body.length > 88);

  const visibleHighlights = showDetails ? highlightInfo.all : highlightInfo.visible;
  const visibleDays = showDetails ? dayRoutes : dayRoutes.slice(0, MAX_PREVIEW_DAYS);
  const tripDaysCount = Number(tripRequest?.days) || 0;
  const tripMembersCount = Number(tripRequest?.member_count) || 0;
  const tripBudgetVnd = Number(tripRequest?.budget) || 0;
  const showFactsStrip = !submitting && (tripDaysCount > 0 || tripMembersCount > 0 || tripBudgetVnd > 0);

  const dialog = (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="trip-concept-title"
      data-lenis-prevent
      className="modal-backdrop fixed inset-0 z-[100] flex items-center justify-center bg-vn-ink/60 p-4 outline-none"
    >
      <section
        ref={panelRef}
        tabIndex={-1}
        data-lenis-prevent
        className="modal-panel flex max-h-[88dvh] w-full max-w-lg flex-col overflow-hidden rounded-3xl border border-vn-rule bg-vn-paper-hi shadow-soft outline-none"
      >
        <header className="flex shrink-0 items-start justify-between gap-3 border-b border-vn-rule/80 bg-vn-paper px-5 py-4 sm:px-6">
          <div className="min-w-0">
            <span className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-vn-lacquer-soft bg-vn-paper-hi px-2.5 py-0.5 text-[11px] font-bold text-vn-lacquer-deep">
              <Sparkles className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span className="truncate">
                {concept.source === 'fallback'
                  ? t('form.concept.badgeFallback')
                  : t('form.concept.badgeAi', { model })}
              </span>
            </span>
            <h2 id="trip-concept-title" className="mt-1.5 font-sans text-lg font-bold text-vn-ink sm:text-xl">
              {t('form.concept.title')}
            </h2>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            onClick={handleDismiss}
            aria-label={submitting ? t('form.wait.closeCancel') : t('form.concept.close')}
            className="grid h-10 w-10 shrink-0 place-items-center rounded-full text-vn-ink-2 transition-colors hover:bg-vn-paper-2 hover:text-vn-ink"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </header>

        <div
          data-lenis-prevent
          className="scrollbar-thin min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-5 py-4 sm:px-6 sm:py-5"
        >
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
                  className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900"
                >
                  {concept.fallback_reason
                    ? t('form.concept.fallbackUnreachable', { model })
                    : t('form.concept.fallbackNoReply', { model })}
                </p>
              )}

              {showFactsStrip && (
                <div className="flex flex-wrap items-center gap-1.5 text-xs font-semibold text-vn-ink">
                  {tripDaysCount > 0 && (
                    <span className="rounded-lg border border-vn-rule bg-vn-paper px-2.5 py-1">
                      {t('common.days', { count: tripDaysCount })}
                    </span>
                  )}
                  {tripMembersCount > 0 && (
                    <span className="rounded-lg border border-vn-rule bg-vn-paper px-2.5 py-1">
                      {t('form.options.groupCount', { count: tripMembersCount })}
                    </span>
                  )}
                  {tripBudgetVnd > 0 && (
                    <span className="rounded-lg border border-vn-rule bg-vn-paper px-2.5 py-1 tabular-nums">
                      {formatVnd(tripBudgetVnd, lang)}
                    </span>
                  )}
                </div>
              )}

              {concept.recommended_districts?.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="mr-1 text-[11px] font-bold uppercase tracking-wide text-vn-muted">
                    {t('form.concept.recommendedDistricts')}:
                  </span>
                  {concept.recommended_districts.map((district) => (
                    <span
                      key={district}
                      className="rounded-full border border-vn-lacquer-soft bg-vn-lacquer/10 px-2.5 py-0.5 text-xs font-bold text-vn-lacquer-deep"
                    >
                      {district}
                    </span>
                  ))}
                </div>
              )}

              {summaryInfo.preview && (
                <p className="text-sm leading-relaxed text-vn-ink-2">
                  {showDetails ? summaryInfo.full : summaryInfo.preview}
                </p>
              )}

              {visibleHighlights.length > 0 && (
                <section>
                  <h3 className="text-[11px] font-bold uppercase tracking-wider text-vn-muted">
                    {t('form.concept.highlights')}
                  </h3>
                  <ul className="mt-1.5 space-y-1.5">
                    {visibleHighlights.map((highlight, index) => {
                      const hlInfo = truncateSentence(highlight, 90);
                      return (
                        <li key={`${highlight}-${index}`} className="flex items-start gap-2 text-[13px] leading-snug text-vn-ink">
                          <span className="mt-0.5 text-vn-lacquer" aria-hidden="true">•</span>
                          <span>{showDetails ? hlInfo.full : hlInfo.preview}</span>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              )}

              {(dayRoutes.length > 0 || routeTextInfo.preview) && (
                <section>
                  <h3 className="text-[11px] font-bold uppercase tracking-wider text-vn-muted">
                    {t('form.concept.routeOverview')}
                  </h3>
                  {dayRoutes.length > 0 ? (
                    <ol className="mt-2 space-y-2">
                      {visibleDays.map((day, idx) => {
                        const itemInfo = truncateSentence(day.body, 88);
                        const hasMultiSteps = showDetails && Array.isArray(day.steps) && day.steps.length > 1;
                        return (
                          <li
                            key={`${day.label}-${idx}`}
                            className="flex items-start gap-2.5 rounded-xl border border-vn-rule/70 bg-vn-paper px-3 py-2.5 text-xs leading-relaxed text-vn-ink-2"
                          >
                            <span className="mt-0.5 shrink-0 rounded-md bg-vn-lacquer/10 px-2 py-0.5 text-[11px] font-bold text-vn-lacquer-deep">
                              {day.label}
                            </span>
                            {hasMultiSteps ? (
                              <ul className="min-w-0 flex-1 space-y-1">
                                {day.steps.map((stepText, stepIdx) => (
                                  <li key={`${stepIdx}-${stepText.slice(0, 12)}`} className="flex items-start gap-1.5">
                                    <span className="mt-1 h-1 w-1 shrink-0 rounded-full bg-vn-lacquer-soft" aria-hidden="true" />
                                    <span className="min-w-0 flex-1">{stepText}</span>
                                  </li>
                                ))}
                              </ul>
                            ) : (
                              <span className="min-w-0 flex-1">{showDetails ? itemInfo.full : itemInfo.preview}</span>
                            )}
                          </li>
                        );
                      })}
                    </ol>
                  ) : fallbackSteps.length > 1 ? (
                    <ol className="mt-2 space-y-1.5">
                      {(showDetails ? fallbackSteps : fallbackSteps.slice(0, MAX_PREVIEW_DAYS)).map((stepText, idx) => (
                        <li
                          key={`${idx}-${stepText.slice(0, 12)}`}
                          className="flex items-start gap-2 rounded-xl border border-vn-rule/70 bg-vn-paper px-3 py-2 text-xs leading-relaxed text-vn-ink-2"
                        >
                          <span className="mt-0.5 shrink-0 font-bold tabular-nums text-vn-lacquer-deep">
                            {idx + 1}.
                          </span>
                          <span className="min-w-0 flex-1">{stepText}</span>
                        </li>
                      ))}
                    </ol>
                  ) : (
                    <p className="mt-1.5 rounded-xl border border-vn-rule/70 bg-vn-paper px-3 py-2 text-xs leading-relaxed text-vn-ink-2">
                      {showDetails ? routeTextInfo.full : routeTextInfo.preview}
                    </p>
                  )}
                </section>
              )}

              {hasExpandableDetails && (
                <button
                  type="button"
                  onClick={() => setShowDetails((cur) => !cur)}
                  className="inline-flex items-center gap-1 text-xs font-bold text-vn-lacquer-deep hover:underline"
                >
                  {showDetails ? (
                    <>
                      <span>{t('form.concept.showLess')}</span>
                      <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                    </>
                  ) : (
                    <>
                      <span>{t('form.concept.showMore')}</span>
                      <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                    </>
                  )}
                </button>
              )}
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

        <footer className="flex shrink-0 flex-col-reverse gap-2 border-t border-vn-rule/80 bg-vn-paper/60 px-5 py-4 sm:flex-row sm:justify-end sm:px-6">
          <button type="button" onClick={handleDismiss} className="btn-secondary min-h-11">
            {submitting ? t('form.wait.cancel') : t('form.concept.later')}
          </button>
          <button type="button" disabled={submitting} onClick={onApprove} className="btn-primary min-h-11">
            {submitting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            {submitting ? t('form.concept.working') : t('form.concept.approve')}
            {!submitting && <ArrowRight className="h-4 w-4" aria-hidden="true" />}
          </button>
        </footer>
      </section>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(dialog, document.body) : dialog;
}
