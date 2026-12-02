import { useI18n } from '../../i18n/I18nContext.jsx';
import { formatDistrictLabel } from '../../lib/landingData.js';

export default function ZonesSection({ catalogSummary }) {
  const { lang, t } = useI18n();
  return (
    <section id="khu" aria-labelledby="zones-heading" className="relative isolate scroll-mt-[68px] border-b border-vn-rule bg-vn-ink py-16 sm:py-24">
      <div aria-hidden="true" className="landing-backdrop landing-backdrop--zones" />
      <div className="mx-auto max-w-[1240px] px-4 sm:px-6 lg:px-10">
        <div className="rounded-2xl border border-vn-rule/90 bg-vn-paper-hi/95 p-6 text-vn-ink shadow-[0_22px_48px_-24px_rgba(29,25,21,0.55)] sm:p-10">
          <h2 id="zones-heading" className="editorial-h2 text-[clamp(34px,5vw,64px)]">
            {t('landing.zones.title')}
          </h2>
          <dl className="mt-8 grid gap-x-5 sm:grid-cols-3 lg:grid-cols-5">
            {catalogSummary.districts.map(district => (
              <div key={district} className="flex items-baseline justify-between gap-2 border-t border-vn-rule py-4 sm:block">
                <dt className="font-serif text-2xl">{formatDistrictLabel(district, lang)}</dt>
                <dd className="font-semibold text-vn-lacquer-deep tabular-nums sm:mt-1">{t('landing.zones.count', { count: catalogSummary.districtCounts[district] })}</dd>
              </div>
            ))}
          </dl>
        </div>
      </div>
    </section>
  );
}
