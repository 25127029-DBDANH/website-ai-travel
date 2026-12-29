import { motion, useScroll, useTransform } from 'motion/react';
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Link } from 'react-router-dom';
import { usePlaceDrawer } from '../../context/PlaceDrawerContext.jsx';
import { drawHeroPhotos } from '../../lib/heroPhotoRotation.js';
import { usePreferences } from '../../context/PreferencesContext.jsx';
import { localeTag, useI18n } from '../../i18n/I18nContext.jsx';
import { badgeKeys, deckKeys, copyFrame } from '../../i18n/translations.js';
import { cn } from '../../lib/cn.js';
import { sizedPhotoUrl, thumbnailSrcSet } from '../../lib/itineraryPhoto.js';
import { formatDistrictLabel } from '../../lib/landingData.js';

const Landmark81Tower = lazy(() => import('./Landmark81Tower.jsx').catch(() => ({ default: LandmarkPlaceholder })));

function LandmarkPlaceholder() {
  return <div aria-hidden="true" className="h-[144px] w-[134px] shrink-0 sm:h-[172px] sm:w-[152px]" />;
}

const heroPoolReady = import('../../data/heroPhotoPool.js').then(
  module => module.heroPhotoPool,
  () => []
);

const motionQuery = '(prefers-reduced-motion: reduce)';
function subscribeMotion(listener) {
  const query = window.matchMedia(motionQuery);
  query.addEventListener('change', listener);
  return () => query.removeEventListener('change', listener);
}
const prefersReduced = () => window.matchMedia(motionQuery).matches;

function RotatingBadgeCopy({ keys, step, reduced }) {
  const { lang, t } = useI18n();
  const frame = copyFrame(step, keys.length, reduced);
  const itemRefs = useRef([]);
  const [width, setWidth] = useState(null);

  useLayoutEffect(() => {
    const measure = () => {
      const node = itemRefs.current[frame];
      if (!node) return;
      const next = Math.ceil(node.getBoundingClientRect().width);
      if (next > 0) setWidth(next);
    };
    measure();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    const activeNode = itemRefs.current[frame];
    if (ro && activeNode) ro.observe(activeNode);
    let active = true;
    document.fonts?.ready?.then(() => {
      if (active) measure();
    });
    return () => {
      active = false;
      ro?.disconnect();
    };
  }, [frame, lang, keys]);

  return (
    <>
      <span className="sr-only">{t(keys[0])}</span>
      <span
        aria-hidden="true"
        style={width != null ? { width: `${width}px` } : undefined}
        className={cn(
          'relative inline-block max-w-full overflow-hidden align-middle leading-normal max-[19em]:!w-full',
          !reduced && 'motion-safe:transition-[width] motion-safe:duration-300 motion-safe:ease-out-strong'
        )}
      >
        <span className="invisible block h-5 select-none max-[19em]:h-[3em]">{'\u00A0'}</span>
        {keys.map((key, index) => (
          <span
            key={key}
            ref={(el) => {
              itemRefs.current[index] = el;
            }}
            className={cn(
              'whitespace-nowrap leading-normal max-[19em]:whitespace-normal',
              width != null || index !== frame ? 'absolute left-0 top-0' : 'relative inline-block',
              !reduced && 'motion-safe:transition-opacity motion-safe:duration-200',
              index === frame ? 'opacity-100' : 'pointer-events-none select-none opacity-0'
            )}
          >
            {t(key)}
          </span>
        ))}
      </span>
    </>
  );
}

function RotatingCopy({ keys, step, reduced }) {
  const { t } = useI18n();
  const frame = copyFrame(step, keys.length, reduced);
  return <>
    <span className="sr-only">{t(keys[0])}</span>
    <span aria-hidden="true" className="grid">
      {keys.map((key, index) => (
        <span key={key} className={cn(
          'col-start-1 row-start-1 motion-safe:transition-opacity motion-safe:duration-200',
          index === frame ? 'opacity-100' : 'pointer-events-none select-none opacity-0'
        )}>{t(key)}</span>
      ))}
    </span>
  </>;
}

const PHOTO_FRAMES = [
  {
    key: 'p1',
    fallback: '/images/form/interest-local_classics.webp',
    width: 800,
    height: 600,
    altKey: 'hero.photo1Alt',
    rotate: '-2.4deg',
    desktopPos: 'sm:left-[3%] sm:top-0 sm:w-[58%]',
    aspect: 'aspect-square sm:aspect-[4/3]'
  },
  {
    key: 'p2',
    fallback: '/images/form/interest-coffee_retro.webp',
    width: 600,
    height: 800,
    altKey: 'hero.photo2Alt',
    rotate: '2deg',
    desktopPos: 'sm:right-0 sm:top-[16%] sm:z-[2] sm:w-[43%]',
    aspect: 'aspect-square sm:aspect-[3/4]'
  },
  {
    key: 'p3',
    fallback: '/images/form/template-food_tour.webp',
    width: 800,
    height: 800,
    altKey: 'hero.photo3Alt',
    rotate: '1.2deg',
    desktopPos: 'sm:bottom-[6%] sm:left-0 sm:z-[3] sm:block sm:w-[50%]',
    aspect: 'aspect-square sm:aspect-[5/4]'
  },
  {
    key: 'p4',
    fallback: '/images/form/interest-seafood_nhau.webp',
    width: 800,
    height: 600,
    altKey: 'hero.photo4Alt',
    rotate: '-1.6deg',
    desktopPos: 'sm:bottom-0 sm:right-[4%] sm:z-[4] sm:w-[45%]',
    aspect: 'aspect-square sm:aspect-[4/3]'
  }
];

// Frames render at most ~280 CSS px wide; the catalog stores 800x600 originals (up to
// 677 KB). Google's lh3 CDN resizes for free, srcSet covers 2x screens (T-214 #5).
const HERO_SIZES = '(min-width: 640px) 280px, 50vw';
function heroImage(url) {
  return { src: sizedPhotoUrl(url, 480, 360) || url, srcSet: thumbnailSrcSet(url) || undefined };
}

async function preloadHeroPhoto(photo, priority) {
  const image = new Image();
  image.fetchPriority = priority;
  let timeout;
  try {
    // Same srcset/sizes as the <img>, so the decoded file is the one the frame shows.
    const { src, srcSet } = heroImage(photo.photo_url);
    if (srcSet) {
      image.sizes = HERO_SIZES;
      image.srcset = srcSet;
    }
    image.src = src;
    return await Promise.race([
      image.decode().then(() => true),
      new Promise(resolve => { timeout = setTimeout(() => resolve(false), 8000); })
    ]);
  } catch {
    return false;
  } finally {
    clearTimeout(timeout);
  }
}

async function prepareHeroPhotos(active, rotation, mounted) {
  const heroPhotoPool = await heroPoolReady;
  const ready = [];
  while (mounted.current && ready.length < 4) {
    const draw = drawHeroPhotos(heroPhotoPool, { ...rotation, active, ready });
    if (!draw.photos.length) break;
    rotation.seen = draw.seen;
    const loaded = await Promise.all(draw.photos.map((photo, index) =>
      preloadHeroPhoto(photo, !active.length && !ready.length && index === 0 ? 'high' : 'low')
    ));
    draw.photos.forEach((photo, index) => {
      if (loaded[index]) ready.push(photo);
      else rotation.failed.add(photo.no);
    });
  }
  // With fewer than eight working URLs keep any frames we cannot replace.
  return ready.length ? [...ready, ...active.slice(ready.length)] : active;
}

function HeroPhotos({ autoRotateOff, hidden, drifts }) {
  const { lang, t } = useI18n();
  const { openPlace, isOpen } = usePlaceDrawer();
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const paused = autoRotateOff || hidden || hovered || focused || isOpen;
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const [frame, setFrame] = useState({ current: [], previous: [] });
  const [failedNos, setFailedNos] = useState(() => new Set());
  const rotation = useRef({ seen: new Set(), failed: new Set() });
  const pending = useRef(null);

  const handleRuntimeError = (no) => {
    if (!no) return;
    rotation.current.failed.add(no);
    setFailedNos((prev) => {
      if (prev.has(no)) return prev;
      const next = new Set(prev);
      next.add(no);
      return next;
    });
  };

  useEffect(() => {
    const current = frame.current;
    if (current.length && paused) return;
    // Keep the same reserved batch if focus/hover interrupts its timer.
    if (!pending.current) pending.current = prepareHeroPhotos(current, rotation.current, mounted);
    let cancelled = false;
    const advance = async () => {
      const next = await pending.current;
      if (cancelled || next === current) return;
      pending.current = null;
      setFrame({ current: next, previous: current });
    };
    const timer = current.length ? setTimeout(advance, 10000) : undefined;
    if (!current.length) advance();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [frame, paused]);

  return (
    <div role="group" aria-label={t('hero.photosLabel')}
      onPointerEnter={event => { if (event.pointerType !== 'touch') setHovered(true); }}
      onPointerLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false); }}
      className="grid grid-cols-2 gap-2.5 pt-0.5 sm:relative sm:block sm:h-[460px] sm:max-w-[560px] lg:h-[500px] lg:max-w-none"
    >
      {PHOTO_FRAMES.map((slot, index) => {
        const rawPhoto = frame.current[index];
        const photo = rawPhoto && !failedNos.has(rawPhoto.no) ? rawPhoto : null;
        const rawPrevious = frame.previous[index];
        const previous = rawPrevious && !failedNos.has(rawPrevious.no) ? rawPrevious : null;
        const name = lang === 'vi' ? photo?.name_vi : photo?.name_en;
        return (
          <motion.figure key={slot.key} style={{ y: drifts[index] }}
            className={cn('hero-photo-frame m-0 min-w-0 sm:absolute', slot.desktopPos)}
          >
            <button type="button" disabled={!photo} style={{ '--r': slot.rotate }}
              className="pasted-photo hero-photo-button block w-full p-1 sm:p-2"
              aria-label={photo ? t('hero.viewPlace', { name }) : t(slot.altKey)}
              onClick={() => openPlace({ seed: { ...photo, name: photo.name_en } })}
            >
              <span className={cn('relative block overflow-hidden rounded-[2px]', slot.aspect)}>
                <span className="quick-hero-photo absolute inset-0">
                  <img {...heroImage(previous?.photo_url || slot.fallback)} sizes={HERO_SIZES} alt="" width={slot.width} height={slot.height}
                    fetchpriority={!photo && index === 0 ? 'high' : undefined}
                    onError={previous ? () => handleRuntimeError(previous.no) : undefined}
                    className="absolute inset-0 h-full w-full object-cover" />
                  {photo && (
                    <img key={photo.no} {...heroImage(photo.photo_url)} sizes={HERO_SIZES} alt="" width={slot.width} height={slot.height}
                      fetchpriority={index === 0 ? 'high' : undefined}
                      onError={() => handleRuntimeError(photo.no)}
                      className="hero-photo-current absolute inset-0 h-full w-full object-cover" />
                  )}
                </span>
                {name && <span className="hero-photo-caption">{name}</span>}
              </span>
            </button>
          </motion.figure>
        );
      })}
    </div>
  );
}

function DistrictPopover({ summary }) {
  const { t, lang } = useI18n();
  const [open, setOpen] = useState(false);
  const root = useRef(null);
  const openBeforePress = useRef(false);
  const pointerPress = useRef(false);

  useEffect(() => {
    if (!open) return;
    const dismissOutside = (event) => {
      if (!root.current?.contains(event.target)) setOpen(false);
    };
    const dismissEscape = (event) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', dismissOutside);
    document.addEventListener('keydown', dismissEscape);
    return () => {
      document.removeEventListener('pointerdown', dismissOutside);
      document.removeEventListener('keydown', dismissEscape);
    };
  }, [open]);

  return (
    <div ref={root} className="relative"
      onPointerEnter={(event) => { if (event.pointerType === 'mouse') setOpen(true); }}
      onPointerLeave={(event) => {
        if (event.pointerType === 'mouse' && !root.current?.querySelector(':focus-visible')) setOpen(false);
      }}
      onBlur={(event) => {
        if (!pointerPress.current && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
    >
      <button type="button" aria-expanded={open} aria-controls="hero-districts"
        className="min-h-11 rounded-sm px-1 uppercase underline underline-offset-4 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-vn-lacquer"
        onFocus={() => { if (!pointerPress.current) setOpen(true); }}
        onPointerDown={() => { pointerPress.current = true; openBeforePress.current = open; }}
        onClick={() => {
          const next = pointerPress.current ? !openBeforePress.current : !open;
          pointerPress.current = false;
          setOpen(next);
        }}
      >
        {t('hero.districtCount', { count: summary.districts.length })}
        <span aria-hidden="true"> ▾</span>
      </button>
      <ul id="hero-districts" hidden={!open}
        onPointerDown={() => { pointerPress.current = true; }}
        onPointerUp={() => { pointerPress.current = false; }}
        className="absolute left-0 top-full z-10 m-0 mt-1 min-w-48 w-max max-w-[calc(100vw-2rem)] list-none rounded-md border border-vn-rule bg-vn-paper-hi p-3 text-sm font-normal normal-case tracking-normal text-vn-ink shadow-lg before:absolute before:-top-2 before:inset-x-0 before:h-2 before:content-['']"
      >
        {summary.districts.map((district) => (
          <li key={district} className="flex justify-between gap-3 py-1">
            <span>{formatDistrictLabel(district, lang)}</span>
            <span className="font-semibold text-vn-lacquer-deep tabular-nums">{summary.districtCounts[district]}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function HeroSignboard({ catalogSummary, onJumpPlan }) {
  const { lang, t } = useI18n();
  const prefCtx = usePreferences();
  const prefs = prefCtx?.prefs;
  const systemReduced = useSyncExternalStore(subscribeMotion, prefersReduced, () => true);
  const reduced = systemReduced;
  const autoRotateOff = reduced || prefs?.landingHeroAutoRotate === false;
  const heroRef = useRef(null);
  const sheenRafRef = useRef(0);
  const [step, setStep] = useState(0);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [hidden, setHidden] = useState(() => document.hidden);
  useEffect(() => {
    const sync = () => setHidden(document.hidden);
    document.addEventListener('visibilitychange', sync);
    sync();
    return () => document.removeEventListener('visibilitychange', sync);
  }, []);
  useEffect(() => {
    if (autoRotateOff || hovered || focused || hidden || step >= badgeKeys.length) return;
    const timer = setTimeout(() => setStep(current => current + 1), 5000);
    return () => clearTimeout(timer);
  }, [autoRotateOff, hovered, focused, hidden, step]);

  const [lit, setLit] = useState(false);

  useEffect(() => {
    if (reduced) return undefined;
    const timer = setTimeout(() => setLit(true), 420);
    return () => {
      clearTimeout(timer);
      cancelAnimationFrame(sheenRafRef.current);
    };
  }, [reduced]);

  const { scrollYProgress } = useScroll({
    target: heroRef,
    offset: ['start start', 'end start']
  });

  const drift1 = useTransform(scrollYProgress, [0, 1], [0, reduced ? 0 : -24]);
  const drift2 = useTransform(scrollYProgress, [0, 1], [0, reduced ? 0 : 20]);
  const drift3 = useTransform(scrollYProgress, [0, 1], [0, reduced ? 0 : -12]);
  const drift4 = useTransform(scrollYProgress, [0, 1], [0, reduced ? 0 : 26]);
  const drifts = [drift1, drift2, drift3, drift4];

  const signWord = t('hero.signWord');
  const formattedTotal = new Intl.NumberFormat(localeTag(lang)).format(
    catalogSummary.totalPlaces
  );

  const replaySheen = () => {
    if (reduced) return;
    cancelAnimationFrame(sheenRafRef.current);
    setLit(false);
    sheenRafRef.current = requestAnimationFrame(() => {
      sheenRafRef.current = requestAnimationFrame(() => setLit(true));
    });
  };

  return (
    <section
      ref={heroRef}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
      }}
      aria-labelledby="hero-heading"
      className="relative isolate overflow-x-clip border-b border-vn-rule bg-vn-ink py-6 sm:py-10 lg:py-16"
    >
      <div aria-hidden="true" className="landing-backdrop landing-backdrop--hero" />
      <div className="mx-auto grid max-w-[1240px] items-center gap-6 px-4 sm:gap-8 sm:px-6 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)] lg:gap-14 lg:px-10">
        <div className="min-w-0">
          <div className="mb-3 inline-flex max-w-full items-center rounded-full border max-[19em]:flex max-[19em]:rounded-2xl border-vn-rule/90 bg-vn-paper-hi/[0.95] px-3.5 py-1.5 shadow-[0_8px_20px_-12px_rgba(29,25,21,0.45)]">
            <p className="m-0 max-w-full text-sm font-semibold leading-normal max-[19em]:w-full text-vn-ink">
              <RotatingBadgeCopy keys={badgeKeys} step={step} reduced={autoRotateOff} />
            </p>
          </div>
          <h1 id="hero-heading" className="m-0 font-normal">
            <span
              onPointerEnter={replaySheen}
              className={cn(
                'saigon-sign block max-w-full px-4 max-[19em]:px-2 pb-2.5 pt-3.5 sm:inline-block sm:px-7 sm:pb-3.5 sm:pt-5',
                lit && !reduced && 'is-lit'
              )}
            >
              <span className="saigon-sign-word relative block pb-1 pt-[0.16em]">
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 pt-[0.16em] translate-x-[0.035em] translate-y-[0.04em] text-vn-ink select-none"
                >
                  {signWord}
                </span>
                <span className="relative text-vn-lacquer">{signWord}</span>
              </span>
            </span>
          </h1>
          <div className="relative z-10 mt-2 flex w-fit max-w-full items-center gap-4 rounded-md bg-vn-paper-hi px-3 text-sm font-semibold uppercase text-vn-lacquer-deep">
            <DistrictPopover summary={catalogSummary} />
            <span>{t('hero.placesCount', { count: formattedTotal })}</span>
          </div>

          <div className="mt-4 max-w-[540px] rounded-2xl border border-vn-rule/90 bg-vn-paper-hi/[0.94] p-5 shadow-[0_20px_44px_-22px_rgba(29,25,21,0.5)] sm:mt-5 sm:p-6">
            <p className="editorial-deck m-0 text-headline text-vn-ink">
              <RotatingCopy keys={deckKeys} step={step} reduced={autoRotateOff} />
            </p>

            <p className="mt-3 max-w-[46ch] text-base leading-relaxed text-vn-ink-2">
              {t('hero.subtitle')}
            </p>

            <div className="mt-4 flex flex-col items-center gap-3 border-t border-vn-rule/80 pt-3.5 sm:mt-5 sm:flex-row sm:items-center sm:justify-between sm:gap-5 sm:pt-4">
              <div className="inline-flex w-full flex-col items-center gap-2 sm:w-fit sm:shrink-0">
                <Link to="/plan" className="btn-lacquer w-full sm:w-auto sm:whitespace-nowrap">
                  {t('hero.cta')}
                  <span aria-hidden="true" className="btn-lacquer-arrow">
                    →
                  </span>
                </Link>
                <span className="w-full text-center text-sm font-medium text-vn-ink">
                  {t('hero.noAccount')}
                </span>
              </div>
              <Suspense fallback={<LandmarkPlaceholder />}>
                <Landmark81Tower reduced={reduced || systemReduced} autoRotate={!autoRotateOff} />
              </Suspense>
            </div>
          </div>
        </div>

        <HeroPhotos autoRotateOff={autoRotateOff} hidden={hidden} drifts={drifts} />
      </div>
    </section>
  );
}
