import { Link } from 'react-router-dom';
import { useI18n } from '../i18n/I18nContext.jsx';

export default function FooterLayout({ landing = false, description, contact, onJumpPlan, children }) {
  const { t } = useI18n();
  const sections = [
    ['/plan', t('landing.nav.planShort')],
    ['#mot-ngay', t('landing.nav.day')],
    ['#khu', t('landing.nav.zones')],
    landing ? ['#hoi-dap', t('landing.nav.faq')] : ['trips', t('nav.myTrips')]
  ];
  const logo = (
    <img src="/brand/option-1.svg" alt={t('brand.name')} width="320" height="82" className="h-auto w-36 rounded-md ring-1 ring-vn-paper/35 drop-shadow-[0_1px_6px_rgba(250,246,238,0.18)] sm:w-40" />
  );
  const logoClass = 'inline-flex min-h-11 items-center rounded-sm';
  const linkClass = 'editorial-link flex min-h-11 min-w-11 items-center border-b border-vn-paper/20 py-1 text-[15px] font-medium text-white lg:inline-flex lg:border-0';

  return (
    <footer className={`guide-footer border-t border-vn-paper/15 bg-vn-ink pt-8 text-vn-paper sm:py-16 ${landing ? 'pb-24' : 'pb-8'}`}>
      <div className="mx-auto grid max-w-[1240px] gap-6 px-4 sm:px-6 lg:grid-cols-[2fr_1fr_1fr] lg:items-start lg:gap-12 lg:px-10">
        <div className="min-w-0">
          {landing ? <a href="#top" aria-label={t('brand.name')} className={logoClass}>{logo}</a> : <Link to="/" aria-label={t('brand.name')} className={logoClass}>{logo}</Link>}
          <p className="mt-2 max-w-[56ch] text-[15px] leading-relaxed text-vn-rule">{description}</p>
        </div>

        <nav aria-label={`${t('brand.name')} — ${t('landing.nav.main')}`}>
          <h2 className="mb-2 text-[15px] font-semibold text-white lg:sr-only">{t('landing.nav.main')}</h2>
          <ul className="grid grid-cols-2 gap-x-4 lg:grid-cols-1">
            {sections.map(([target, label]) => (
              <li key={target} className="min-w-0">
                {target.startsWith('/') ? (
                  <Link to={target} className={linkClass}>{label}</Link>
                ) : landing ? (
                  <a href={target} onClick={target === '#plan' ? onJumpPlan : undefined} className={linkClass}>{label}</a>
                ) : (
                  <Link to={`/${target}`} className={linkClass}>{label}</Link>
                )}
              </li>
            ))}
          </ul>
        </nav>

        {contact}
        <p className="flex flex-wrap items-center gap-x-2 border-t border-vn-paper/20 pt-3 text-sm text-vn-rule lg:col-span-3 lg:pt-5">
          <span>© {new Date().getFullYear()} {t('brand.name')}</span>
          {children}
        </p>
      </div>
    </footer>
  );
}
