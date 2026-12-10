import { useReducedMotion } from 'motion/react';
import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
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

export default function LandingPage() {
  const { t } = useI18n();
  const location = useLocation();
  const navigate = useNavigate();
  const reduced = useReducedMotion();

  const [catalogState, setCatalogState] = useState(() => ({
    places: [],
    total: null
  }));
  const [openFaqs, setOpenFaqs] = useState(() => ({ 0: true }));
  const [showMobileBar, setShowMobileBar] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetchLandingCatalog().then((res) => {
      if (cancelled || !res) return;
      setCatalogState((prev) =>
        prev.places === res.places && prev.total === res.total
          ? prev
          : { places: res.places, total: res.total }
      );
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const catalogSummary = useMemo(
    () => summarizeCatalogStats(catalogState.places, catalogState.total),
    [catalogState.places, catalogState.total]
  );

  // Chuyển hướng đường dẫn cũ /#plan sang trang /plan riêng biệt; các hash khác cuộn bình thường.
  useEffect(() => {
    if (!location.hash) return undefined;
    if (location.hash === '#plan') {
      navigate('/plan', { replace: true });
      return undefined;
    }
    const targetId = location.hash.slice(1);
    const target = document.getElementById(targetId);
    if (!target) return undefined;
    const rafId = requestAnimationFrame(() => {
      target.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
    });
    return () => cancelAnimationFrame(rafId);
  }, [location.hash, navigate, reduced]);

  // Thanh nút nổi dưới màn hình điện thoại: hiện sau khi cuộn qua phần đầu hero.
  useEffect(() => {
    let ticking = false;
    const updateBar = () => {
      ticking = false;
      const heroEl = document.getElementById('hero-heading')?.closest('section');
      const planEl = document.getElementById('plan');
      if (!heroEl) {
        setShowMobileBar(false);
        return;
      }
      const pastHero = window.scrollY > heroEl.offsetHeight * 0.78;
      const beforePlan = !planEl || planEl.getBoundingClientRect().top > window.innerHeight * 0.55;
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

  return (
    <div className="min-h-screen bg-vn-paper text-vn-ink selection:bg-vn-lacquer selection:text-white">
      <LandingHeader />

      <main id="main-content" tabIndex={-1} className="outline-none">
        <HeroSignboard catalogSummary={catalogSummary} />

        <DayRouteStory
          catalogPlaces={catalogState.places.length ? catalogState.places : PLACES}
          totalPlaces={catalogSummary.totalPlaces}
        />

        <ZonesSection catalogSummary={catalogSummary} />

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
                        count: catalogSummary.foodCafeCount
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
                    <summary className="faq-summary flex min-h-[64px] cursor-pointer list-none items-center justify-between gap-5 rounded-lg py-5 font-serif text-[21px] font-normal leading-[1.25] text-vn-ink touch-manipulation select-none sm:text-[24px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-vn-lacquer">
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
          id="plan"
          aria-labelledby="plan-heading"
          className="relative isolate scroll-mt-[68px] bg-vn-ink py-14 sm:py-20 lg:py-24"
        >
          <div aria-hidden="true" className="landing-backdrop landing-backdrop--plan" />
          <div className="mx-auto max-w-[1240px] px-4 sm:px-6 lg:px-10">
            <div className="max-w-[54ch] rounded-2xl border border-vn-paper/15 bg-vn-ink/[0.84] px-6 py-6 shadow-[0_20px_44px_-22px_rgba(0,0,0,0.7)] sm:px-8 sm:py-7">
              <h2
                id="plan-heading"
                className="editorial-h2 text-[clamp(30px,4.5vw,52px)] text-vn-paper-hi"
              >
                {t('form.title')}
              </h2>
              <p className="mt-3 text-[16.5px] leading-[1.6] text-vn-paper">
                {t('form.subtitle')}
              </p>
              <div className="mt-5">
                <Link to="/plan" className="btn-lacquer w-full sm:w-auto sm:whitespace-nowrap">
                  {t('hero.cta')}
                  <span aria-hidden="true" className="btn-lacquer-arrow">
                    →
                  </span>
                </Link>
              </div>
            </div>
          </div>
        </section>
      </main>

      <LandingFooter catalogSummary={catalogSummary} />

      <div
        aria-hidden={!showMobileBar}
        className={cn(
          'fixed inset-x-0 bottom-0 z-30 border-t border-vn-rule bg-vn-paper-hi/95 px-4 pt-2.5 pb-[max(10px,env(safe-area-inset-bottom))] backdrop-blur-md transition-[transform,visibility] duration-200 sm:hidden',
          showMobileBar ? 'visible translate-y-0' : 'invisible pointer-events-none translate-y-full'
        )}
      >
        <Link
          to="/plan"
          tabIndex={showMobileBar ? 0 : -1}
          className="btn-lacquer w-full"
        >
          {t('landing.nav.planShort')}
          <span aria-hidden="true" className="btn-lacquer-arrow">
            →
          </span>
        </Link>
      </div>
    </div>
  );
}
