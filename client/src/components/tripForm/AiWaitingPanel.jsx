import { Check } from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useFocusTrap } from '../../hooks/useFocusTrap.js';
import { cn } from '../../lib/cn.js';
import PlacePhotoFallback from '../place/PlacePhotoFallback.jsx';

const PHASE_KEYS = ['form.wait.phase1', 'form.wait.phase2', 'form.wait.phase3'];

// Không có tiến độ thật từ server → ước lượng theo thời gian, tiến dần và không bao giờ báo 100%
// trước khi xong. concept ≈ giai đoạn 1; generate ≈ giai đoạn 2 → 3; save = kết thúc giai đoạn 3.
export function waitingState(stage, elapsedSeconds) {
  const s = Math.max(0, Number(elapsedSeconds) || 0);
  if (stage === 'concept') {
    return { phase: 0, percent: Math.round(4 + 28 * (1 - Math.exp(-s / 12))), etaKey: 'form.wait.etaConcept' };
  }
  if (stage === 'generate') {
    return {
      phase: s < 18 ? 1 : 2,
      percent: Math.round(34 + 58 * (1 - Math.exp(-s / 20))),
      etaKey: 'form.wait.etaGenerate'
    };
  }
  return { phase: 2, percent: 96, etaKey: 'form.wait.etaSave' };
}

function useElapsedSeconds() {
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    const startedAt = Date.now();
    setElapsed(0);
    const timer = setInterval(() => {
      setElapsed(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
    }, 1000);
    return () => clearInterval(timer);
  }, []);
  return elapsed;
}

function PhotoStrip({ images, reducedMotion, t }) {
  const [index, setIndex] = useState(0);
  const [failedSrcs, setFailedSrcs] = useState(() => new Set());
  const count = images.length;

  const markFailed = (src) => {
    if (!src) return;
    setFailedSrcs((prev) => {
      if (prev.has(src)) return prev;
      const next = new Set(prev);
      next.add(src);
      return next;
    });
  };

  useEffect(() => {
    if (reducedMotion || count < 2) return undefined;
    const timer = setInterval(() => setIndex((cur) => (cur + 1) % count), 2800);
    return () => clearInterval(timer);
  }, [reducedMotion, count]);

  if (count === 0) return null;

  if (reducedMotion) {
    return (
      <div className="grid grid-cols-3 gap-2" aria-label={t('form.wait.photosLabel')} role="group">
        {images.slice(0, 3).map((image) =>
          failedSrcs.has(image.src) ? (
            <div key={image.src} className="aspect-[4/3] w-full overflow-hidden rounded-xl">
              <PlacePhotoFallback place={{ name_vi: image.alt }} variant="compact" className="h-full w-full rounded-xl" />
            </div>
          ) : (
            <img
              key={image.src}
              src={image.src}
              alt={image.alt}
              loading="lazy"
              decoding="async"
              width="240"
              height="180"
              onError={() => markFailed(image.src)}
              className="aspect-[4/3] w-full rounded-xl bg-vn-paper-2 object-cover"
            />
          )
        )}
      </div>
    );
  }

  const current = images[index % count];
  return (
    <figure className="m-0" aria-label={t('form.wait.photosLabel')}>
      <div className="relative aspect-[16/9] overflow-hidden rounded-2xl bg-vn-paper-2">
        <AnimatePresence initial={false}>
          {failedSrcs.has(current.src) ? (
            <PlacePhotoFallback
              key={`fb-${current.src}`}
              place={{ name_vi: current.alt }}
              variant="hero"
              className="absolute inset-0"
            />
          ) : (
            <motion.img
              key={current.src}
              src={current.src}
              alt={current.alt}
              decoding="async"
              width="640"
              height="360"
              onError={() => markFailed(current.src)}
              initial={{ opacity: 0, scale: 1.04 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0 }}
              transition={{ opacity: { duration: 0.5, ease: [0.23, 1, 0.32, 1] }, scale: { duration: 3, ease: 'linear' } }}
              className="absolute inset-0 h-full w-full object-cover"
            />
          )}
        </AnimatePresence>
      </div>
      <figcaption className="mt-1.5 flex items-center justify-between gap-2 text-xs text-vn-ink-2">
        <span className="truncate font-semibold">{current.alt}</span>
        <span aria-hidden="true" className="flex shrink-0 gap-1">
          {images.map((image, i) => (
            <span
              key={image.src}
              className={cn('h-1.5 w-1.5 rounded-full', i === index % count ? 'bg-vn-lacquer' : 'bg-vn-rule')}
            />
          ))}
        </span>
      </figcaption>
    </figure>
  );
}

export default function AiWaitingPanel({ stage, images = [], t, headingRef, titleId = 'trip-wait-title' }) {
  const reducedMotion = useReducedMotion();
  const elapsed = useElapsedSeconds();
  const { phase, percent } = waitingState(stage, elapsed);
  const activeLabel = t(PHASE_KEYS[phase]);
  const estimateLabel = stage === 'save' ? t('form.wait.etaSave') : t('form.wait.estimate');

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <h3
            id={titleId}
            ref={headingRef}
            tabIndex={-1}
            className="text-lg font-bold text-vn-ink outline-none focus-visible:ring-2 focus-visible:ring-vn-lacquer focus-visible:ring-offset-2"
          >
            {t('form.wait.title')}
          </h3>
          <p className="mt-0.5 text-xs font-semibold text-vn-ink-2">{estimateLabel}</p>
        </div>
        <span className="inline-flex shrink-0 items-center rounded-full border border-vn-rule bg-vn-paper px-2.5 py-1 text-xs font-semibold tabular-nums text-vn-ink">
          {t('form.wait.elapsed', { seconds: elapsed })}
        </span>
      </div>

      <div
        role="progressbar"
        aria-label={t('form.wait.progress')}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        aria-valuetext={`${percent}% · ${activeLabel}`}
        className="h-2 w-full overflow-hidden rounded-full bg-vn-paper-2"
      >
        <div
          className="h-full w-full origin-left rounded-full bg-vn-lacquer transition-transform duration-500 ease-out-strong"
          style={{ transform: `scaleX(${percent / 100})` }}
        />
      </div>

      <ol className="space-y-2">
        {PHASE_KEYS.map((key, i) => {
          const state = i < phase ? 'done' : i === phase ? 'active' : 'pending';
          return (
            <li
              key={key}
              aria-current={state === 'active' ? 'step' : undefined}
              className={cn(
                'flex items-center gap-2.5 rounded-xl border px-3 py-2 text-sm',
                state === 'active' && 'border-vn-lacquer-soft bg-vn-lacquer/10 font-bold text-vn-lacquer-deep',
                state === 'done' && 'border-vn-jade-soft bg-vn-jade-soft/30 font-semibold text-vn-jade-ink',
                state === 'pending' && 'border-vn-rule bg-vn-paper-hi text-vn-muted'
              )}
            >
              <span
                aria-hidden="true"
                className={cn(
                  'grid h-6 w-6 shrink-0 place-items-center rounded-full text-[11px] font-bold',
                  state === 'active' && 'bg-vn-lacquer text-white',
                  state === 'done' && 'bg-vn-jade-ink text-white',
                  state === 'pending' && 'border border-vn-rule bg-vn-paper text-vn-muted'
                )}
              >
                {state === 'done' ? (
                  <Check className="h-3.5 w-3.5" strokeWidth={3} />
                ) : state === 'active' && !reducedMotion ? (
                  <span className="h-2 w-2 animate-pulse-soft rounded-full bg-white" />
                ) : (
                  i + 1
                )}
              </span>
              <span className="min-w-0 flex-1">{t(key)}</span>
              <span className="sr-only">
                {t(state === 'done' ? 'form.wait.done' : state === 'active' ? 'form.wait.active' : 'form.wait.pending')}
              </span>
            </li>
          );
        })}
      </ol>

      <p className="sr-only" role="status" aria-live="polite">
        {activeLabel}
      </p>

      <PhotoStrip images={images} reducedMotion={reducedMotion} t={t} />

      <p className="text-xs text-vn-muted">{t('form.wait.keepOpen')}</p>
    </div>
  );
}

// Lớp phủ khi đang gọi concept (trước khi có ConceptDialog).
export function AiWaitingOverlay({ stage, images, t, onCancel }) {
  const panelRef = useRef(null);
  const headingRef = useRef(null);
  useFocusTrap({
    active: true,
    containerRef: panelRef,
    onClose: onCancel,
    initialFocusRef: headingRef,
    pauseEscape: false
  });

  const overlay = (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="trip-wait-title"
      data-lenis-prevent
      className="modal-backdrop fixed inset-0 z-[100] flex items-center justify-center bg-vn-ink/60 p-4"
    >
      <section
        ref={panelRef}
        tabIndex={-1}
        data-lenis-prevent
        className="modal-panel max-h-[90dvh] w-full max-w-md overflow-y-auto overscroll-contain rounded-3xl border border-vn-rule bg-vn-paper-hi p-5 shadow-soft outline-none sm:p-6"
      >
        <AiWaitingPanel stage={stage} images={images} t={t} headingRef={headingRef} />
        <div className="mt-5 flex justify-end border-t border-vn-rule/80 pt-4">
          <button
            type="button"
            onClick={onCancel}
            className="btn-secondary min-h-11 w-full justify-center sm:w-auto"
          >
            {t('form.wait.cancel')}
          </button>
        </div>
      </section>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(overlay, document.body) : overlay;
}
