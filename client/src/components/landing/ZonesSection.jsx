import { useReducedMotion } from 'motion/react';
import { useEffect, useRef, useState } from 'react';
import { flapSequence, formatCatalogHeading } from './catalogBoard.js';
import { useI18n } from '../../i18n/I18nContext.jsx';
import { formatDistrictLabel } from '../../lib/landingData.js';

export default function ZonesSection({ catalogSummary }) {
  const { lang, t } = useI18n();
  const headingRef = useRef(null);
  const [visible, setVisible] = useState(false);
  const reduced = Boolean(useReducedMotion());
  const heading = formatCatalogHeading(t, catalogSummary);
  useEffect(() => {
    if (reduced || visible || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        setVisible(true);
        observer.disconnect();
      }
    });
    observer.observe(headingRef.current);
    return () => observer.disconnect();
  }, [reduced, visible]);
  return (
    <section id="khu" aria-labelledby="zones-heading" className="relative isolate scroll-mt-[68px] border-b border-vn-rule bg-vn-ink py-16 sm:py-24">
      <div aria-hidden="true" className="landing-backdrop landing-backdrop--zones" />
      <div className="mx-auto max-w-[1240px] px-4 sm:px-6 lg:px-10">
        <div className="rounded-2xl border border-vn-rule/90 bg-vn-paper-hi/95 p-6 text-vn-ink shadow-[0_22px_48px_-24px_rgba(29,25,21,0.55)] sm:p-10">
          <h2 ref={headingRef} id="zones-heading" className="saigon-sign editorial-h2 p-5 text-[clamp(26px,4vw,52px)] leading-tight text-vn-ink sm:p-8">
            <span className="sr-only">{heading}</span>
            <span aria-hidden="true" className={visible && !reduced ? 'catalog-board-flipping' : undefined}>
              {heading.split(/(\d+)/).map((part, index) => {
                if (index % 2 === 0) return part;
                const [previous, final] = flapSequence(part);
                return (
                  <span key={index} className="catalog-flap bg-vn-ink text-vn-paper-hi tabular-nums" style={{ width: `${final.length}ch` }}>
                    <span className="catalog-flap-face">{final}</span>
                    <span className="catalog-flap-previous">{previous}</span>
                  </span>
                );
              })}
            </span>
          </h2>
          <dl className={`mt-8 grid gap-x-5 sm:grid-cols-3 ${catalogSummary.districts.length > 5 ? 'lg:grid-cols-4' : 'lg:grid-cols-5'}`}>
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
