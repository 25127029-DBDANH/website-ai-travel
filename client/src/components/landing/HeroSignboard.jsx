import { motion, useScroll, useTransform } from 'motion/react';
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { usePreferences } from '../../context/PreferencesContext.jsx';
import { localeTag, useI18n } from '../../i18n/I18nContext.jsx';
import { badgeKeys, deckKeys, copyFrame } from '../../i18n/translations.js';
import { cn } from '../../lib/cn.js';
import { formatDistrictLabel } from '../../lib/landingData.js';
import Landmark81Tower from './Landmark81Tower.jsx';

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
          'relative inline-block max-w-full overflow-hidden align-middle leading-5',
          !reduced && 'motion-safe:transition-[width] motion-safe:duration-300 motion-safe:ease-out-strong'
        )}
      >
        <span className="invisible block h-5 select-none">{'\u00A0'}</span>
        {keys.map((key, index) => (
          <span
            key={key}
            ref={(el) => {
              itemRefs.current[index] = el;
            }}
            className={cn(
              'whitespace-nowrap leading-5',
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

const HERO_PHOTOS = [
  {
    key: 'p1',
    src: '/images/form/interest-local_classics.webp',
    width: 800,
    height: 600,
    altKey: 'hero.photo1Alt',
    highPriority: true,
    lazy: false,
    rotate: '-2.4deg',
    desktopPos: 'sm:left-[3%] sm:top-0 sm:w-[58%]',
    aspect: 'aspect-square sm:aspect-[4/3]'
  },
  {
    key: 'p2',
    src: '/images/form/interest-coffee_retro.webp',
    width: 600,
    height: 800,
    altKey: 'hero.photo2Alt',
    highPriority: false,
    lazy: false,
    rotate: '2deg',
    desktopPos: 'sm:right-0 sm:top-[16%] sm:z-[2] sm:w-[43%]',
    aspect: 'aspect-square sm:aspect-[3/4]'
  },
  {
    key: 'p3',
    src: '/images/form/template-food_tour.webp',
    width: 800,
    height: 800,
    altKey: 'hero.photo3Alt',
    highPriority: false,
    lazy: true,
    rotate: '1.2deg',
    desktopPos: 'hidden sm:bottom-[6%] sm:left-0 sm:z-[3] sm:block sm:w-[50%]',
    aspect: 'aspect-square sm:aspect-[5/4]'
  },
  {
    key: 'p4',
    src: '/images/form/interest-seafood_nhau.webp',
    width: 800,
    height: 600,
    altKey: 'hero.photo4Alt',
    highPriority: false,
    lazy: false,
    rotate: '-1.6deg',
    desktopPos: 'sm:bottom-0 sm:right-[4%] sm:z-[4] sm:w-[45%]',
    aspect: 'aspect-square sm:aspect-[4/3]'
  }
];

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
        className="absolute left-0 top-full z-10 m-0 mt-1 w-44 list-none rounded-md border border-vn-rule bg-vn-paper-hi p-3 text-sm font-normal normal-case tracking-normal text-vn-ink shadow-lg before:absolute before:-top-2 before:inset-x-0 before:h-2 before:content-['']"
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
          <div className="mb-3 inline-flex max-w-full items-center rounded-full border border-vn-rule/90 bg-vn-paper-hi/[0.95] px-3.5 py-1.5 shadow-[0_8px_20px_-12px_rgba(29,25,21,0.45)]">
            <p className="m-0 max-w-full text-[13.5px] font-semibold leading-5 text-vn-ink sm:text-[14px]">
              <RotatingBadgeCopy keys={badgeKeys} step={step} reduced={autoRotateOff} />
            </p>
          </div>
          <h1 id="hero-heading" className="m-0 font-normal">
            <span
              onPointerEnter={replaySheen}
              className={cn(
                'saigon-sign block max-w-full px-4 pb-2.5 pt-3.5 sm:inline-block sm:px-7 sm:pb-3.5 sm:pt-5',
                lit && !reduced && 'is-lit'
              )}
            >
              <span className="saigon-sign-word relative block pb-1 text-[clamp(54px,17.5vw,92px)] sm:text-[clamp(72px,8.5vw,122px)]">
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 translate-x-[0.035em] translate-y-[0.04em] text-vn-ink select-none"
                >
                  {signWord}
                </span>
                <span className="relative text-vn-lacquer">{signWord}</span>
              </span>
            </span>
          </h1>
          <div className="relative z-10 mt-2 flex w-fit max-w-full items-center gap-4 rounded-md bg-vn-paper-hi px-3 text-sm font-semibold uppercase text-vn-lacquer-deep tabular-nums">
            <DistrictPopover summary={catalogSummary} />
            <span>{t('hero.placesCount', { count: formattedTotal })}</span>
          </div>

          <div className="mt-4 max-w-[540px] rounded-2xl border border-vn-rule/90 bg-vn-paper-hi/[0.94] p-5 shadow-[0_20px_44px_-22px_rgba(29,25,21,0.5)] sm:mt-5 sm:p-6">
            <p className="editorial-deck m-0 text-[clamp(23px,4vw,30px)] text-vn-ink">
              <RotatingCopy keys={deckKeys} step={step} reduced={autoRotateOff} />
            </p>

            <p className="mt-3 max-w-[46ch] text-[16px] leading-[1.6] text-vn-ink-2 sm:text-[17px]">
              {t('hero.subtitle')}
            </p>

            <div className="mt-4 flex flex-col items-center gap-3 border-t border-vn-rule/80 pt-3.5 sm:mt-5 sm:flex-row sm:items-center sm:justify-between sm:gap-5 sm:pt-4">
              <div className="inline-flex w-full flex-col items-center gap-2 sm:w-fit sm:shrink-0">
                <a href="#plan" onClick={onJumpPlan} className="btn-lacquer w-full sm:w-auto sm:whitespace-nowrap">
                  {t('hero.cta')}
                  <span aria-hidden="true" className="btn-lacquer-arrow">
                    →
                  </span>
                </a>
                <span className="w-full text-center text-[14.5px] font-medium text-vn-ink">
                  {t('hero.noAccount')}
                </span>
              </div>
              <Landmark81Tower
                reduced={reduced || systemReduced}
                autoRotate={!autoRotateOff}
              />
            </div>
          </div>
        </div>

        <div
          role="group"
          aria-label={t('hero.photosLabel')}
          className="grid grid-cols-3 gap-2.5 pt-0.5 sm:relative sm:block sm:h-[460px] sm:max-w-[560px] lg:h-[500px] lg:max-w-none"
        >
          {HERO_PHOTOS.map((photo, index) => (
            <motion.figure
              key={photo.key}
              style={{ y: drifts[index] }}
              className={cn('m-0 sm:absolute', photo.desktopPos)}
            >
              <div
                style={{ '--r': photo.rotate }}
                className="pasted-photo p-1 sm:p-2"
              >
                <img
                  src={photo.src}
                  alt={t(photo.altKey)}
                  width={photo.width}
                  height={photo.height}
                  loading={photo.lazy ? 'lazy' : undefined}
                  fetchpriority={photo.highPriority ? 'high' : undefined}
                  decoding={photo.highPriority ? 'sync' : 'async'}
                  className={cn('quick-hero-photo block w-full rounded-[2px] object-cover', photo.aspect)}
                />
              </div>
            </motion.figure>
          ))}
        </div>
      </div>
    </section>
  );
}
