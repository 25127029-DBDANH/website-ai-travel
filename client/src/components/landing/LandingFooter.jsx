import { useI18n } from '../../i18n/I18nContext.jsx';

export default function LandingFooter({ catalogSummary, onJumpPlan }) {
  const { lang, t, toggleLanguage } = useI18n();
  const formattedCount = new Intl.NumberFormat(lang === 'vi' ? 'vi-VN' : 'en-US').format(
    catalogSummary.totalPlaces
  );
  const districts = lang === 'vi' ? catalogSummary.footerDistrictsVi : catalogSummary.footerDistrictsEn;

  const linkClass =
    'editorial-link inline-flex min-h-[44px] min-w-[44px] touch-manipulation select-none items-center text-[15px] font-medium text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#F08A7C]';

  return (
    <footer className="border-t border-vn-paper/15 bg-vn-ink pb-24 pt-14 text-[#E9E1D3] sm:pb-16 sm:pt-16">
      <div className="mx-auto grid max-w-[1240px] gap-8 px-4 sm:px-6 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)] lg:items-start lg:gap-12 lg:px-10">
        <div>
          <a
            href="#top"
            className="inline-flex min-h-[44px] items-center font-serif text-[26px] font-bold tracking-tight text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#F08A7C]"
          >
            Sài Gòn <b className="ml-1.5 font-black text-[#F08A7C]">Guide</b>
          </a>
          <p className="mt-2.5 max-w-[56ch] text-[15px] leading-[1.65] text-[#CFC5B5]">
            {t('landing.footer.body', { count: formattedCount, districts })}
          </p>
        </div>

        <ul className="m-0 flex list-none flex-wrap gap-x-7 gap-y-1 p-0 lg:justify-end">
          <li>
            <a href="#plan" onClick={onJumpPlan} className={linkClass}>
              {t('landing.nav.planShort')}
            </a>
          </li>
          <li>
            <a href="#mot-ngay" className={linkClass}>
              {t('landing.nav.day')}
            </a>
          </li>
          <li>
            <a href="#khu" className={linkClass}>
              {t('landing.nav.zones')}
            </a>
          </li>
          <li>
            <a href="#hoi-dap" className={linkClass}>
              {t('landing.nav.faq')}
            </a>
          </li>
          <li>
            <button
              type="button"
              onClick={toggleLanguage}
              lang={lang === 'vi' ? 'en' : 'vi'}
              className={linkClass}
            >
              {t('landing.footer.switchLang')}
            </button>
          </li>
        </ul>
      </div>
    </footer>
  );
}
