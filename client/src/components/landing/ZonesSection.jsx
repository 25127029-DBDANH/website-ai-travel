import { useI18n } from '../../i18n/I18nContext.jsx';
import { cn } from '../../lib/cn.js';

const ZONE_DEFS = [
  {
    no: '01',
    prefix: 'landing.zones.z1',
    altPrefix: 'landing.zones.z1',
    bigSrc: '/images/form/interest-french_architecture.webp',
    bigW: 800,
    bigH: 601,
    smallSrc: '/images/form/interest-rooftop_night.webp',
    smallW: 800,
    smallH: 600
  },
  {
    no: '02',
    prefix: 'landing.zones.z2',
    altPrefix: 'landing.zones.z2',
    bigSrc: '/images/form/interest-chinatown.webp',
    bigW: 800,
    bigH: 600,
    smallSrc: '/images/form/interest-temples_churches.webp',
    smallW: 800,
    smallH: 450
  },
  {
    no: '03',
    prefix: 'landing.zones.z3',
    altPrefix: 'landing.zones.z3',
    bigSrc: '/images/form/interest-cafe_hopping.webp',
    bigW: 800,
    bigH: 533,
    smallSrc: '/images/coffee.jpg',
    smallW: 1000,
    smallH: 1500
  },
  {
    no: '04',
    prefixA: 'landing.zones.z4a',
    prefixB: 'landing.zones.z4b',
    altPrefix: 'landing.zones.z4',
    bigSrc: '/images/form/interest-markets.webp',
    bigW: 800,
    bigH: 600,
    smallSrc: '/images/form/interest-riverside.webp',
    smallW: 800,
    smallH: 600
  }
];

export default function ZonesSection({ hasQ10 = false }) {
  const { t } = useI18n();

  return (
    <section
      id="khu"
      aria-labelledby="zones-heading"
      className="relative isolate scroll-mt-[68px] border-b border-vn-paper/15 bg-[#221B15] py-14 sm:py-20 lg:py-28"
    >
      <div aria-hidden="true" className="landing-backdrop landing-backdrop--zones" />
      <div className="mx-auto max-w-[1240px] px-4 sm:px-6 lg:px-10">
        <div className="mb-10 grid items-end gap-5 lg:mb-16 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)] lg:gap-14">
          <div>
            <div className="inline-block rounded-2xl border-2 border-vn-lacquer/80 bg-vn-paper-hi/[0.95] px-5 py-3.5 shadow-[0_18px_38px_-18px_rgba(0,0,0,0.65)] sm:px-7 sm:py-4">
              <h2
                id="zones-heading"
                className="editorial-h2 text-[clamp(34px,5.4vw,64px)] text-vn-ink"
              >
                {t('landing.zones.title')}
              </h2>
            </div>
          </div>
          <div className="max-w-[44ch] rounded-2xl border border-vn-rule/90 bg-vn-paper-hi/[0.94] px-5 py-4 shadow-[0_18px_38px_-18px_rgba(0,0,0,0.6)]">
            <p className="m-0 text-[17px] leading-[1.6] text-vn-ink-2">
              {t('landing.zones.lead')}
            </p>
          </div>
        </div>

        <div className="space-y-8 sm:space-y-12">
          {ZONE_DEFS.map((zone, idx) => {
            const even = idx % 2 === 1;
            const prefix = zone.prefix || (hasQ10 ? zone.prefixB : zone.prefixA);
            return (
              <article
                key={zone.no}
                className="grid items-start gap-y-11 border-t border-vn-paper/15 pt-10 sm:pt-14 lg:grid-cols-12 lg:gap-x-6 lg:gap-y-0"
              >
                <div
                  className={cn(
                    'relative',
                    even ? 'lg:col-span-7 lg:col-start-6 lg:row-start-1' : 'lg:col-span-7 lg:col-start-1'
                  )}
                >
                  <img
                    src={zone.bigSrc}
                    alt={t(`${zone.altPrefix}.bigAlt`)}
                    width={zone.bigW}
                    height={zone.bigH}
                    loading="lazy"
                    decoding="async"
                    className="aspect-[4/3] w-full max-w-[680px] rounded-[4px] border-[4px] border-vn-paper-hi/90 object-cover shadow-[0_22px_48px_-24px_rgba(0,0,0,0.72)]"
                  />
                  <img
                    src={zone.smallSrc}
                    alt={t(`${zone.altPrefix}.smallAlt`)}
                    width={zone.smallW}
                    height={zone.smallH}
                    loading="lazy"
                    decoding="async"
                    className={cn(
                      'absolute -bottom-[10%] aspect-square w-[40%] max-w-[260px] rounded-[4px] border-[6px] border-vn-paper-hi object-cover shadow-[0_18px_36px_-18px_rgba(0,0,0,0.75)] sm:border-8',
                      even ? 'left-0 lg:-left-[4%]' : 'right-0 lg:-right-[4%]'
                    )}
                  />
                </div>

                <div
                  className={cn(
                    'rounded-2xl border border-vn-rule/90 bg-vn-paper-hi/[0.95] p-5 shadow-[0_22px_48px_-24px_rgba(0,0,0,0.68)] sm:p-6',
                    even ? 'lg:col-span-4 lg:col-start-1 lg:row-start-1' : 'lg:col-span-4 lg:col-start-9'
                  )}
                >
                  <p className="m-0 font-serif text-[21px] italic leading-none text-vn-lacquer-deep">
                    {zone.no}
                  </p>
                  <h3 className="editorial-h3 mt-2.5 text-[clamp(28px,3.2vw,40px)] text-vn-ink">
                    {t(`${prefix}.title`)}
                  </h3>
                  <p className="mt-3 text-[16px] font-semibold text-vn-ink">
                    {t(`${prefix}.fact`)}
                  </p>

                  <ul className="mt-5 list-none border-t border-vn-rule p-0">
                    {[1, 2, 3].map((pIdx) => (
                      <li key={pIdx} className="border-b border-vn-rule py-3">
                        <strong className="block text-[16px] font-semibold text-vn-ink">
                          {t(`${prefix}.p${pIdx}Name`)}
                        </strong>
                        <span className="mt-0.5 block text-[14.5px] text-vn-muted tabular-nums">
                          {t(`${prefix}.p${pIdx}Meta`)}
                        </span>
                      </li>
                    ))}
                  </ul>

                  <div className="mt-5">
                    <p className="m-0 text-[12px] font-bold uppercase tracking-[0.14em] text-vn-lacquer-deep">
                      {t('landing.zones.tipLabel')}
                    </p>
                    <p className="mt-1.5 text-[16px] font-medium leading-[1.55] text-vn-ink">
                      {t(`${prefix}.tip`)}
                    </p>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      </div>
    </section>
  );
}
