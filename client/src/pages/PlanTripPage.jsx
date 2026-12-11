import SiteFooter from '../components/SiteFooter.jsx';
import SiteHeader from '../components/SiteHeader.jsx';
import TripForm from '../components/TripForm.jsx';
import { useI18n } from '../i18n/I18nContext.jsx';

export default function PlanTripPage() {
  const { t } = useI18n();

  return (
    <div className="flex min-h-screen flex-col bg-vn-paper text-vn-ink selection:bg-vn-lacquer selection:text-white">
      <SiteHeader />

      <main id="main-content" tabIndex={-1} className="relative isolate flex-1 bg-vn-ink outline-none">
        <section
          id="plan"
          aria-labelledby="plan-heading"
          className="relative isolate py-8 sm:py-12 lg:py-14"
        >
          <div aria-hidden="true" className="landing-backdrop landing-backdrop--plan" />
          <div className="mx-auto max-w-[1240px] px-4 sm:px-6 lg:px-10">
            <div className="mb-6 inline-block max-w-[54ch] rounded-2xl border border-vn-paper/15 bg-vn-ink/[0.82] px-5 py-4 shadow-[0_20px_44px_-22px_rgba(0,0,0,0.7)] sm:mb-8 sm:px-7 sm:py-5">
              <h1
                id="plan-heading"
                className="editorial-h2 text-[clamp(26px,4vw,42px)] text-vn-paper-hi"
              >
                {t('form.title')}
              </h1>
              <p className="mt-2 text-sm leading-relaxed text-vn-paper sm:text-base">
                {t('form.subtitle')}
              </p>
            </div>

            <TripForm />
          </div>
        </section>
      </main>

      <SiteFooter />
    </div>
  );
}
