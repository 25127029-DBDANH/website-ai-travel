import { useReducedMotion } from 'motion/react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router-dom';
import TripForm from '../components/TripForm.jsx';
import DayRouteStory from '../components/landing/DayRouteStory.jsx';
import HeroSignboard from '../components/landing/HeroSignboard.jsx';
import LandingFooter from '../components/landing/LandingFooter.jsx';
import LandingHeader from '../components/landing/LandingHeader.jsx';
import ZonesSection from '../components/landing/ZonesSection.jsx';
import { useI18n } from '../i18n/I18nContext.jsx';
import { PLACES } from '../lib/api.js';
import { cn } from '../lib/cn.js';
import { fetchLandingCatalog, summarizeCatalogStats } from '../lib/landingData.js';

const FAQ_NUMBERS = [1, 2, 3, 4, 5];
const HOW_STEPS = [1, 2, 3];

export default function LandingPage() {
  const { t } = useI18n();
  const location = useLocation();
  const reduced = useReducedMotion();

  const [catalogState, setCatalogState] = useState(() => ({
    places: PLACES,
    total: null
  }));
  const [heroPrefill, setHeroPrefill] = useState(null);
  const [focusTrigger, setFocusTrigger] = useState(0);
  const [openFaqs, setOpenFaqs] = useState(() => ({ 0: true }));
  const [showMobileBar, setShowMobileBar] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetchLandingCatalog().then((res) => {
      if (cancelled || !res) return;
      setCatalogState({
        places: res.places,
        total: res.total
      });
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const catalogSummary = useMemo(
    () => summarizeCatalogStats(catalogState.places, catalogState.total),
    [catalogState.places, catalogState.total]
  );

  // Chỉ cuộn và focus khi URL thực sự có hash (vd /#plan); mở / giữ nguyên đầu trang.
  useEffect(() => {
    if (!location.hash) return undefined;
    const targetId = location.hash.slice(1);
    const target = document.getElementById(targetId);
    if (!target) return undefined;
    const rafId = requestAnimationFrame(() => {
      target.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
      if (targetId === 'plan') {
        setFocusTrigger((n) => n + 1);
      }
    });
    return () => cancelAnimationFrame(rafId);
  }, [location.hash, reduced]);

  // Thanh nút nổi dưới màn hình điện thoại: chỉ hiện khi đã qua hero và chưa tới #plan.
  useEffect(() => {
    let ticking = false;
    const updateBar = () => {
      ticking = false;
      const heroEl = document.getElementById('hero-heading')?.closest('section');
      const planEl = document.getElementById('plan');
      if (!heroEl || !planEl) {
        setShowMobileBar(false);
        return;
      }
      const pastHero = window.scrollY > heroEl.offsetHeight * 0.78;
      const beforePlan = planEl.getBoundingClientRect().top > window.innerHeight * 0.45;
      const next = pastHero && beforePlan;
      setShowMobileBar((prev) => (prev === next ? prev : next));
    };
    const onScroll = () => {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(updateBar);
    };
    updateBar();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
    };
  }, []);

  const scrollToPlan = useCallback(() => {
    document.getElementById('plan')?.scrollIntoView({
      behavior: reduced ? 'auto' : 'smooth',
      block: 'start'
    });
  }, [reduced]);

  const handleJumpPlan = useCallback(
    (event) => {
      event?.preventDefault();
      scrollToPlan();
      setFocusTrigger((n) => n + 1);
    },
    [scrollToPlan]
  );

  const handleHeroQuickSubmit = useCallback(({ days, budgetPerPersonPerDay }) => {
    setHeroPrefill({
      nonce: Date.now(),
      days,
      budgetPerPersonPerDay
    });
  }, []);

  const faqRatioLead =
    catalogSummary.cheapFoodCount / Math.max(1, catalogSummary.foodCafeCount) >= 0.85
      ? t('landing.faq.q1.lead90')
      : t('landing.faq.q1.lead66');

  return (
    <div className="min-h-screen bg-vn-paper text-vn-ink selection:bg-vn-lacquer selection:text-white">
      <LandingHeader onJumpPlan={handleJumpPlan} />

      <main id="main-content" tabIndex={-1} className="outline-none">
        <HeroSignboard catalogSummary={catalogSummary} onQuickSubmit={handleHeroQuickSubmit} />

        <DayRouteStory
          catalogPlaces={catalogState.places}
          totalPlaces={catalogSummary.totalPlaces}
        />

        <ZonesSection hasQ10={catalogSummary.hasQ10} />

        <section
          id="hoi-dap"
          aria-labelledby="faq-heading"
          className="relative isolate scroll-mt-[68px] border-b border-vn-rule bg-vn-ink py-14 sm:py-20 lg:py-28"
        >
          <div aria-hidden="true" className="landing-backdrop landing-backdrop--faq" />
          <div className="mx-auto grid max-w-[1240px] items-start gap-8 px-4 sm:px-6 lg:grid-cols-[minmax(0,4fr)_minmax(0,8fr)] lg:gap-14 lg:px-10">
            <div className="lg:sticky lg:top-24">
              <div className="inline-block rounded-2xl border-2 border-vn-lacquer/80 bg-vn-paper-hi/[0.95] px-5 py-3.5 shadow-[0_18px_38px_-18px_rgba(29,25,21,0.55)] sm:px-7 sm:py-4">
                <h2
                  id="faq-heading"
                  className="editorial-h2 text-[clamp(32px,4.4vw,52px)] text-vn-ink"
                >
                  {t('landing.faq.title')}
                </h2>
              </div>
            </div>

            <div className="rounded-2xl border border-vn-rule/90 bg-vn-paper-hi/[0.95] px-5 py-2 shadow-[0_22px_48px_-24px_rgba(29,25,21,0.55)] sm:px-8 sm:py-3">
              {FAQ_NUMBERS.map((qNum, idx) => {
                const answer =
                  qNum === 1
                    ? t('landing.faq.q1.a', {
                        ratioLead: faqRatioLead,
                        cheap: catalogSummary.cheapFoodCount,
                        total: catalogSummary.foodCafeCount
                      })
                    : t(`landing.faq.q${qNum}.a`);

                return (
                  <details
                    key={qNum}
                    open={Boolean(openFaqs[idx])}
                    onToggle={(event) => {
                      const isOpen = event.currentTarget.open;
                      setOpenFaqs((cur) =>
                        Boolean(cur[idx]) === isOpen ? cur : { ...cur, [idx]: isOpen }
                      );
                    }}
                    className="border-b border-vn-rule last:border-b-0"
                  >
                    <summary className="faq-summary flex min-h-[64px] cursor-pointer list-none items-center justify-between gap-5 py-5 font-serif text-[21px] font-normal leading-[1.25] text-vn-ink touch-manipulation select-none sm:text-[24px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-vn-lacquer">
                      <span>{t(`landing.faq.q${qNum}.q`)}</span>
                      <span aria-hidden="true" className="faq-pm" />
                    </summary>
                    <p className="m-0 max-w-[60ch] pb-6 text-[16.5px] leading-[1.65] text-vn-ink-2 tabular-nums">
                      {answer}
                    </p>
                  </details>
                );
              })}
            </div>
          </div>
        </section>

        <section
          id="cach-dung"
          aria-labelledby="how-heading"
          className="relative isolate scroll-mt-[68px] border-b border-vn-rule bg-vn-ink pb-14 pt-16 sm:pb-20 sm:pt-24 lg:pb-24 lg:pt-24"
        >
          <div aria-hidden="true" className="landing-backdrop landing-backdrop--how" />
          <div className="mx-auto max-w-[1240px] px-4 sm:px-6 lg:px-10">
            <div className="mb-10 sm:mb-20 lg:mb-36">
              <div className="inline-block rounded-2xl border-2 border-vn-lacquer/80 bg-vn-paper-hi/[0.95] px-5 py-3.5 shadow-[0_18px_38px_-18px_rgba(29,25,21,0.55)] sm:px-6 sm:py-4">
                <h2
                  id="how-heading"
                  className="editorial-h2 text-[clamp(32px,4.4vw,52px)] text-vn-ink"
                >
                  {t('how.title')}
                </h2>
              </div>
            </div>

            <ol className="m-0 grid list-none gap-5 p-0 md:grid-cols-3 md:gap-6">
              {HOW_STEPS.map((step) => (
                <li
                  key={step}
                  className="grid grid-cols-[40px_minmax(0,1fr)] items-start gap-x-3 rounded-2xl border border-vn-rule/90 bg-vn-paper-hi/[0.95] p-5 shadow-[0_20px_44px_-22px_rgba(29,25,21,0.55)] sm:p-6"
                >
                  <span
                    aria-hidden="true"
                    className="font-serif text-[42px] font-normal leading-[0.88] text-vn-lacquer-deep tabular-nums sm:text-[48px]"
                  >
                    {step}
                  </span>
                  <div>
                    <h3 className="m-0 text-[19px] font-bold leading-snug text-vn-ink">
                      {t(`how.step${step}.title`)}
                    </h3>
                    <p className="mt-2 text-[15.5px] leading-[1.6] text-vn-ink-2">
                      {t(`how.step${step}.desc`)}
                    </p>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section
          id="plan"
          aria-labelledby="plan-heading"
          className="relative isolate scroll-mt-[68px] bg-vn-ink py-14 sm:py-20 lg:py-24"
        >
          <div aria-hidden="true" className="landing-backdrop landing-backdrop--plan" />
          <div className="mx-auto max-w-[1240px] px-4 sm:px-6 lg:px-10">
            <div className="mb-8 inline-block max-w-[54ch] rounded-2xl border border-vn-paper/15 bg-vn-ink/[0.78] px-5 py-4 shadow-[0_20px_44px_-22px_rgba(0,0,0,0.7)] sm:mb-10 sm:px-7 sm:py-5">
              <h2
                id="plan-heading"
                className="editorial-h2 text-[clamp(34px,5vw,60px)] text-vn-paper-hi"
              >
                {t('form.title')}
              </h2>
              <p className="mt-3 text-[17.5px] leading-[1.6] text-vn-paper">
                {t('form.subtitle')}
              </p>
            </div>

            <TripForm heroPrefill={heroPrefill} focusTrigger={focusTrigger} />
          </div>
        </section>
      </main>

      <LandingFooter catalogSummary={catalogSummary} onJumpPlan={handleJumpPlan} />

      <div
        aria-hidden={!showMobileBar}
        className={cn(
          'fixed inset-x-0 bottom-0 z-30 border-t border-vn-rule bg-vn-paper-hi/95 px-4 pt-2.5 pb-[max(10px,env(safe-area-inset-bottom))] backdrop-blur-md transition-[transform,visibility] duration-200 sm:hidden',
          showMobileBar ? 'visible translate-y-0' : 'invisible pointer-events-none translate-y-full'
        )}
      >
        <a
          href="#plan"
          tabIndex={showMobileBar ? 0 : -1}
          onClick={handleJumpPlan}
          className="btn-lacquer w-full"
        >
          {t('landing.nav.planShort')}
          <span aria-hidden="true" className="btn-lacquer-arrow">
            →
          </span>
        </a>
      </div>
    </div>
  );
}
