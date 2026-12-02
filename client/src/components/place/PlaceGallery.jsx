import { ChevronLeft, ChevronRight, ExternalLink } from 'lucide-react';
import { useReducedMotion } from 'motion/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { cn } from '../../lib/cn.js';
import {
  buildSlideMeta,
  clampSlideIndex,
  nextSlideIndex,
  photoCreditText,
  prevSlideIndex,
  resolveGalleryKeyAction
} from '../../lib/placeDetail.js';
import CategoryTile from '../CategoryTile.jsx';

export {
  buildSlideMeta,
  clampSlideIndex,
  nextSlideIndex,
  prevSlideIndex,
  resolveGalleryKeyAction
};

const EMPTY_PHOTOS = [];
const PROGRAMMATIC_SCROLL_TIMEOUT_MS = 550;

function scrollTrackTo(el, left, behavior) {
  if (!el) return;
  if (typeof el.scrollTo === 'function') {
    el.scrollTo({ left, behavior });
  } else {
    el.scrollLeft = left;
  }
}

export default function PlaceGallery({
  photos = EMPTY_PHOTOS,
  placeName = '',
  categoryKey = null,
  fallbackSourceUrl = null,
  lang = 'vi',
  t
}) {
  const reduced = useReducedMotion();
  const trackRef = useRef(null);
  const rafRef = useRef(null);
  const programmaticTargetRef = useRef(null);
  const programmaticTimerRef = useRef(null);

  const [activeIndex, setActiveIndex] = useState(0);
  const [hasNavigated, setHasNavigated] = useState(false);
  const [failedUrls, setFailedUrls] = useState(() => new Set());

  const total = photos.length;
  const photosKey = photos.map((item) => item.url).join('|');

  const clearProgrammaticLock = useCallback(() => {
    programmaticTargetRef.current = null;
    if (programmaticTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(programmaticTimerRef.current);
      programmaticTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    clearProgrammaticLock();
    setActiveIndex(0);
    setHasNavigated(false);
    setFailedUrls(new Set());
    scrollTrackTo(trackRef.current, 0, 'auto');
  }, [photosKey, clearProgrammaticLock]);

  const syncIndexFromScroll = useCallback(() => {
    const el = trackRef.current;
    if (!el || total <= 1) return;
    const width = el.clientWidth;
    if (width <= 0) return;

    if (programmaticTargetRef.current !== null) {
      const targetLeft = programmaticTargetRef.current * width;
      if (Math.abs(el.scrollLeft - targetLeft) <= 2) {
        clearProgrammaticLock();
      } else {
        return;
      }
    }

    const nextIdx = clampSlideIndex(Math.round(el.scrollLeft / width), total);
    setActiveIndex((prev) => {
      if (prev === nextIdx) return prev;
      setHasNavigated(true);
      return nextIdx;
    });
  }, [total, clearProgrammaticLock]);

  useEffect(() => {
    const el = trackRef.current;
    if (!el || total <= 1 || typeof window === 'undefined') return undefined;

    const handleScroll = () => {
      if (rafRef.current !== null) return;
      rafRef.current = window.requestAnimationFrame(() => {
        rafRef.current = null;
        syncIndexFromScroll();
      });
    };

    const handleScrollEnd = () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      clearProgrammaticLock();
      syncIndexFromScroll();
    };

    el.addEventListener('scroll', handleScroll, { passive: true });
    el.addEventListener('scrollend', handleScrollEnd, { passive: true });

    return () => {
      el.removeEventListener('scroll', handleScroll);
      el.removeEventListener('scrollend', handleScrollEnd);
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      clearProgrammaticLock();
    };
  }, [total, syncIndexFromScroll, clearProgrammaticLock]);

  const goToSlide = useCallback(
    (targetIndex) => {
      if (total <= 0) return;
      const clamped = clampSlideIndex(targetIndex, total);
      setActiveIndex(clamped);
      setHasNavigated(true);

      const el = trackRef.current;
      if (!el) return;

      if (!reduced && typeof window !== 'undefined') {
        clearProgrammaticLock();
        programmaticTargetRef.current = clamped;
        programmaticTimerRef.current = window.setTimeout(() => {
          programmaticTargetRef.current = null;
          programmaticTimerRef.current = null;
        }, PROGRAMMATIC_SCROLL_TIMEOUT_MS);
      } else {
        clearProgrammaticLock();
      }

      scrollTrackTo(el, clamped * el.clientWidth, reduced ? 'auto' : 'smooth');
    },
    [total, reduced, clearProgrammaticLock]
  );

  const handlePrev = useCallback(() => {
    goToSlide(prevSlideIndex(activeIndex, total, { wrap: true }));
  }, [activeIndex, total, goToSlide]);

  const handleNext = useCallback(() => {
    goToSlide(nextSlideIndex(activeIndex, total, { wrap: true }));
  }, [activeIndex, total, goToSlide]);

  const handleKeyDown = useCallback(
    (event) => {
      const action = resolveGalleryKeyAction(event, activeIndex, total);
      if (!action) return;
      event.preventDefault();
      goToSlide(action.index);
    },
    [activeIndex, total, goToSlide]
  );

  const markImageFailed = useCallback((url) => {
    if (!url) return;
    setFailedUrls((prev) => {
      if (prev.has(url)) return prev;
      const next = new Set(prev);
      next.add(url);
      return next;
    });
  }, []);

  if (total === 0) return null;

  const safeIndex = clampSlideIndex(activeIndex, total);
  const currentPhoto = photos[safeIndex] ?? photos[0];
  const currentFailed = Boolean(currentPhoto && failedUrls.has(currentPhoto.url));
  const currentMeta = buildSlideMeta({ index: safeIndex, total, placeName, t });
  const creditText =
    currentPhoto && currentPhoto.credit !== false ? photoCreditText(currentPhoto, lang) : '';
  const creditUrl = currentPhoto?.sourceUrl || fallbackSourceUrl || null;
  const showCreditBar = Boolean(creditText && (!currentFailed || creditUrl));
  const regionLabel = t('place.gallery.regionLabel', {
    name: placeName || t('place.gallery.defaultName')
  });

  return (
    <section
      role="region"
      aria-roledescription="carousel"
      aria-label={regionLabel}
      tabIndex={0}
      onKeyDown={handleKeyDown}
      className="relative w-full shrink-0 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500"
    >
      <div className="relative aspect-[16/9] w-full overflow-hidden bg-slate-100">
        {/* Horizontal scroll-snap track */}
        <div
          ref={trackRef}
          data-lenis-prevent
          className="flex h-full w-full snap-x snap-mandatory overflow-x-auto overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {photos.map((photo, idx) => {
            const meta = buildSlideMeta({ index: idx, total, placeName, t });
            const hasFailed = failedUrls.has(photo.url);

            return (
              <div
                key={`${photo.url}-${idx}`}
                role="group"
                aria-roledescription="slide"
                aria-label={meta.slideLabel}
                className="relative h-full w-full shrink-0 snap-start snap-always overflow-hidden bg-slate-100"
              >
                {hasFailed ? (
                  <div className="flex h-full w-full flex-col items-center justify-center gap-2 bg-slate-100 px-4 text-center">
                    <CategoryTile category={categoryKey || 'sightseeing'} size="lg" />
                    <span className="text-xs font-medium text-slate-600">{t('place.noPhoto')}</span>
                  </div>
                ) : (
                  <img
                    src={photo.url}
                    alt={meta.alt}
                    loading="lazy"
                    decoding="async"
                    draggable={false}
                    onError={() => markImageFailed(photo.url)}
                    className="h-full w-full select-none object-cover"
                  />
                )}
              </div>
            );
          })}
        </div>

        {/* Bottom contrast scrim over photography for dots + counter readability */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 h-14 bg-gradient-to-t from-slate-950/75 via-slate-950/30 to-transparent"
        />

        {/* Prev / Next controls positioned vertically centered so they never overlap Drawer top controls */}
        {total > 1 ? (
          <>
            <button
              type="button"
              onClick={handlePrev}
              aria-label={t('place.gallery.prev')}
              className="absolute left-2.5 top-1/2 z-10 grid h-10 w-10 -translate-y-1/2 place-items-center rounded-full bg-slate-900/80 text-white transition-[transform,background-color] duration-150 ease-out-strong hover:bg-slate-900 active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900"
            >
              <ChevronLeft className="h-5 w-5" aria-hidden="true" />
            </button>

            <button
              type="button"
              onClick={handleNext}
              aria-label={t('place.gallery.next')}
              className="absolute right-2.5 top-1/2 z-10 grid h-10 w-10 -translate-y-1/2 place-items-center rounded-full bg-slate-900/80 text-white transition-[transform,background-color] duration-150 ease-out-strong hover:bg-slate-900 active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900"
            >
              <ChevronRight className="h-5 w-5" aria-hidden="true" />
            </button>

            {/* Bottom dots + counter bar */}
            <div className="pointer-events-none absolute inset-x-0 bottom-1.5 z-10 grid grid-cols-[1fr_auto_1fr] items-center gap-2 px-3">
              <span aria-hidden="true" />

              <div
                role="group"
                aria-label={t('place.gallery.choosePhoto')}
                className="pointer-events-auto flex items-center justify-center"
              >
                {photos.map((photo, idx) => {
                  const isActive = idx === safeIndex;
                  return (
                    <button
                      key={`${photo.url}-${idx}`}
                      type="button"
                      onClick={() => goToSlide(idx)}
                      aria-label={t('place.gallery.goToPhoto', { current: idx + 1, total })}
                      aria-current={isActive ? 'true' : undefined}
                      className="grid h-7 w-7 place-items-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
                    >
                      <span
                        aria-hidden="true"
                        className={cn(
                          'h-1.5 rounded-full transition-colors duration-150 ease-out-strong motion-reduce:transition-none',
                          isActive ? 'w-4 bg-white' : 'w-1.5 bg-white/65 hover:bg-white/90'
                        )}
                      />
                    </button>
                  );
                })}
              </div>

              <span
                aria-hidden="true"
                className="justify-self-end rounded-full bg-slate-900/80 px-2.5 py-0.5 text-[11px] font-semibold text-white tabular-nums"
              >
                {currentMeta.counter}
              </span>
            </div>
          </>
        ) : null}

        {/* Polite announcement for screen readers after user navigates slides */}
        <span className="sr-only" aria-live="polite" aria-atomic="true">
          {hasNavigated ? currentMeta.slideLabel : ''}
        </span>
      </div>

      {showCreditBar ? (
        <div className="flex justify-end border-b border-slate-100 bg-slate-50/70 px-4 py-1.5 sm:px-5">
          {creditUrl ? (
            <a
              href={creditUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-600 transition-colors hover:text-brand-700 hover:underline"
            >
              <span>{creditText}</span>
              <ExternalLink className="h-3 w-3 opacity-75" aria-hidden="true" />
            </a>
          ) : (
            <span className="text-[11px] font-medium text-slate-600">{creditText}</span>
          )}
        </div>
      ) : null}
    </section>
  );
}
