import { motion, useReducedMotion, useScroll, useTransform } from 'motion/react';
import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../../i18n/I18nContext.jsx';
import { cn } from '../../lib/cn.js';
import { BUDGET_PER_PERSON_PER_DAY, HERO_DAY_OPTIONS } from '../../lib/tripFormLogic.js';

const BUDGET_LABEL_KEYS = {
  500_000: 'hero.quick.b500',
  1_000_000: 'hero.quick.b1000',
  2_000_000: 'hero.quick.b2000'
};

const HERO_PHOTOS = [
  {
    key: 'p1',
    src: '/images/form/interest-local_classics.webp',
    width: 800,
    height: 600,
    altKey: 'hero.photo1Alt',
    eager: true,
    rotate: '-2.4deg',
    desktopPos: 'sm:left-[3%] sm:top-0 sm:w-[60%]',
    aspect: 'aspect-square sm:aspect-[4/3]'
  },
  {
    key: 'p2',
    src: '/images/form/interest-coffee_retro.webp',
    width: 600,
    height: 800,
    altKey: 'hero.photo2Alt',
    eager: false,
    rotate: '2deg',
    desktopPos: 'sm:right-0 sm:top-[20%] sm:z-[2] sm:w-[44%]',
    aspect: 'aspect-square sm:aspect-[3/4]'
  },
  {
    key: 'p3',
    src: '/images/form/template-food_tour.webp',
    width: 800,
    height: 800,
    altKey: 'hero.photo3Alt',
    eager: false,
    rotate: '1.2deg',
    desktopPos: 'hidden sm:bottom-[10%] sm:left-0 sm:z-[3] sm:block sm:w-[52%]',
    aspect: 'aspect-square sm:aspect-[5/4]'
  },
  {
    key: 'p4',
    src: '/images/form/interest-seafood_nhau.webp',
    width: 800,
    height: 600,
    altKey: 'hero.photo4Alt',
    eager: false,
    rotate: '-1.6deg',
    desktopPos: 'sm:bottom-0 sm:right-[5%] sm:z-[4] sm:w-[46%]',
    aspect: 'aspect-square sm:aspect-[4/3]'
  }
];

export default function HeroSignboard({ catalogSummary, onQuickSubmit }) {
  const { lang, t } = useI18n();
  const reduced = useReducedMotion();
  const heroRef = useRef(null);
  const [days, setDays] = useState(3);
  const [budgetTier, setBudgetTier] = useState(1_000_000);
  const [lit, setLit] = useState(false);

  useEffect(() => {
    if (reduced) return undefined;
    const timer = setTimeout(() => setLit(true), 420);
    return () => clearTimeout(timer);
  }, [reduced]);

  const { scrollYProgress } = useScroll({
    target: heroRef,
    offset: ['start start', 'end start']
  });

  const drift1 = useTransform(scrollYProgress, [0, 1], [0, reduced ? 0 : -26]);
  const drift2 = useTransform(scrollYProgress, [0, 1], [0, reduced ? 0 : 22]);
  const drift3 = useTransform(scrollYProgress, [0, 1], [0, reduced ? 0 : -14]);
  const drift4 = useTransform(scrollYProgress, [0, 1], [0, reduced ? 0 : 30]);
  const drifts = [drift1, drift2, drift3, drift4];

  const signWord = t('hero.signWord');
  const districtsLine = lang === 'vi' ? catalogSummary.signDistrictsVi : catalogSummary.signDistrictsEn;
  const formattedTotal = new Intl.NumberFormat(lang === 'vi' ? 'vi-VN' : 'en-US').format(
    catalogSummary.totalPlaces
  );

  const replaySheen = () => {
    if (reduced) return;
    setLit(false);
    requestAnimationFrame(() => setLit(true));
  };

  const handleSubmit = (event) => {
    event.preventDefault();
    onQuickSubmit({ days, budgetPerPersonPerDay: budgetTier });
  };

  return (
    <section
      ref={heroRef}
      aria-labelledby="hero-heading"
      className="relative isolate overflow-x-clip border-b border-vn-rule bg-vn-ink py-6 sm:py-12 lg:pb-20 lg:pt-12"
    >
      <div aria-hidden="true" className="landing-backdrop landing-backdrop--hero" />
      <div className="mx-auto grid max-w-[1240px] items-center gap-8 px-4 sm:px-6 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)] lg:gap-14 lg:px-10">
        <div className="min-w-0">
          <div className="mb-3 inline-flex items-center rounded-full border border-vn-rule/90 bg-vn-paper-hi/[0.95] px-3.5 py-1 shadow-[0_8px_20px_-12px_rgba(29,25,21,0.45)]">
            <p className="m-0 text-[13.5px] font-semibold text-vn-ink sm:text-[14px]">
              {t('hero.badge')}
            </p>
          </div>
          <h1 id="hero-heading" className="m-0 font-normal">
            <span
              onPointerEnter={replaySheen}
              className={cn(
                'saigon-sign block px-4 pb-2.5 pt-3.5 sm:inline-block sm:px-7 sm:pb-3.5 sm:pt-5',
                lit && !reduced && 'is-lit'
              )}
            >
              <span className="saigon-sign-word relative block pb-1 text-[clamp(56px,18vw,92px)] sm:text-[clamp(72px,9.2vw,132px)]">
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 translate-x-[0.035em] translate-y-[0.04em] text-vn-ink select-none"
                >
                  {signWord}
                </span>
                <span className="relative text-vn-lacquer">{signWord}</span>
              </span>
              <span
                aria-hidden="true"
                className="mt-2 flex items-center justify-between gap-3 border-t border-vn-lacquer-soft pt-2 text-[11px] font-semibold uppercase tracking-[0.11em] text-vn-lacquer-deep tabular-nums sm:text-[13px] sm:tracking-[0.15em]"
              >
                <span className="truncate">{districtsLine}</span>
                <span className="shrink-0">{t('hero.placesCount', { count: formattedTotal })}</span>
              </span>
            </span>
          </h1>
          <p className="sr-only">
            {districtsLine} · {t('hero.placesCount', { count: formattedTotal })}
          </p>

          <div className="mt-5 max-w-[540px] rounded-2xl border border-vn-rule/90 bg-vn-paper-hi/[0.93] p-5 shadow-[0_20px_44px_-22px_rgba(29,25,21,0.5)] sm:mt-6 sm:p-6">
            <p className="editorial-deck m-0 max-w-[18ch] text-[clamp(26px,6.4vw,40px)] text-vn-ink">
              {t('hero.deck')}
            </p>

            <p className="mt-3 max-w-[46ch] text-[16px] leading-[1.6] text-vn-ink-2 sm:text-[17px]">
              {t('hero.subtitle')}
            </p>

            <form onSubmit={handleSubmit} className="mt-5 grid gap-4 sm:mt-6">
              <fieldset className="m-0 min-w-0 border-0 p-0">
                <legend className="mb-2 p-0 text-[15px] font-semibold leading-snug text-vn-ink">
                  {t('hero.quick.daysLegend')}
                </legend>
                <div className="flex flex-wrap gap-2">
                  {HERO_DAY_OPTIONS.map((option) => {
                    const label = option === 5 ? t('hero.quick.day5') : String(option);
                    const checked = days === option;
                    return (
                      <label
                        key={option}
                        className="relative inline-flex cursor-pointer touch-manipulation select-none"
                      >
                        <input
                          type="radio"
                          name="hero_days"
                          value={option}
                          checked={checked}
                          onChange={() => setDays(option)}
                          className="peer sr-only"
                        />
                        <span className="inline-flex min-h-[44px] min-w-[50px] items-center justify-center rounded-full border-[1.5px] border-vn-rule bg-white px-4 text-[15px] font-medium text-vn-ink tabular-nums transition-[transform,background-color,border-color,color] duration-150 active:scale-[0.97] peer-checked:border-vn-ink peer-checked:bg-vn-ink peer-checked:text-vn-paper-hi peer-focus-visible:outline peer-focus-visible:outline-[3px] peer-focus-visible:outline-offset-2 peer-focus-visible:outline-vn-lacquer [@media(hover:hover)_and_(pointer:fine)]:hover:border-vn-ink-2">
                          {label}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </fieldset>

              <fieldset className="m-0 min-w-0 border-0 p-0">
                <legend className="mb-2 p-0 text-[15px] font-semibold leading-snug text-vn-ink">
                  {t('hero.quick.budgetLegend')}
                </legend>
                <div className="flex flex-wrap gap-2">
                  {BUDGET_PER_PERSON_PER_DAY.map((tier) => {
                    const checked = budgetTier === tier;
                    return (
                      <label
                        key={tier}
                        className="relative inline-flex cursor-pointer touch-manipulation select-none"
                      >
                        <input
                          type="radio"
                          name="hero_budget"
                          value={tier}
                          checked={checked}
                          onChange={() => setBudgetTier(tier)}
                          className="peer sr-only"
                        />
                        <span className="inline-flex min-h-[44px] min-w-[56px] items-center justify-center rounded-full border-[1.5px] border-vn-rule bg-white px-4 text-[15px] font-medium text-vn-ink tabular-nums transition-[transform,background-color,border-color,color] duration-150 active:scale-[0.97] peer-checked:border-vn-ink peer-checked:bg-vn-ink peer-checked:text-vn-paper-hi peer-focus-visible:outline peer-focus-visible:outline-[3px] peer-focus-visible:outline-offset-2 peer-focus-visible:outline-vn-lacquer [@media(hover:hover)_and_(pointer:fine)]:hover:border-vn-ink-2">
                          {t(BUDGET_LABEL_KEYS[tier])}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </fieldset>

              <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-2.5">
                <button type="submit" className="btn-lacquer">
                  {t('hero.cta')}
                  <span aria-hidden="true" className="btn-lacquer-arrow">
                    →
                  </span>
                </button>
                <span className="text-[14.5px] font-medium text-vn-ink">{t('hero.noAccount')}</span>
              </div>
            </form>
          </div>
        </div>

        <div
          role="group"
          aria-label={t('hero.photosLabel')}
          className="grid grid-cols-3 gap-2.5 pt-1 sm:relative sm:block sm:h-[520px] sm:max-w-[580px] lg:h-[600px] lg:max-w-none"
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
                  loading={photo.eager ? undefined : 'lazy'}
                  fetchPriority={photo.eager ? 'high' : undefined}
                  decoding={photo.eager ? 'sync' : 'async'}
                  className={cn('block w-full rounded-[2px] object-cover', photo.aspect)}
                />
              </div>
            </motion.figure>
          ))}
        </div>
      </div>
    </section>
  );
}
