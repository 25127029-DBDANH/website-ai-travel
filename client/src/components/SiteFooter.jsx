import { Mail, Phone } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useI18n } from '../i18n/I18nContext.jsx';

export default function SiteFooter() {
  const { lang, t, toggleLanguage } = useI18n();

  const linkClass =
    'editorial-link inline-flex min-h-[44px] min-w-[44px] touch-manipulation select-none items-center gap-1.5 text-[15px] font-medium text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#F08A7C]';

  return (
    <footer className="border-t border-vn-paper/15 bg-vn-ink pb-14 pt-12 text-[#E9E1D3] sm:pb-16 sm:pt-14">
      <div className="mx-auto grid max-w-[1240px] gap-8 px-4 sm:px-6 lg:grid-cols-[2fr_1fr_1fr] lg:items-start lg:gap-12 lg:px-10">
        <div>
          <Link
            to="/"
            className="inline-flex min-h-[44px] items-center rounded-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#F08A7C]"
          >
            <img
              src="/brand/option-1.svg"
              alt={t('brand.name')}
              width="320"
              height="82"
              className="h-auto w-36 sm:w-40"
            />
          </Link>
          <p className="mt-3 max-w-[52ch] text-[15px] leading-[1.65] text-[#CFC5B5]">
            {t('footer.note')}
          </p>
        </div>

        <nav aria-label={`${t('brand.name')} — Footer`}>
          <ul className="m-0 list-none p-0">
            <li>
              <Link to="/#plan" className={linkClass}>
                {t('landing.nav.planShort')}
              </Link>
            </li>
            <li>
              <Link to="/#mot-ngay" className={linkClass}>
                {t('landing.nav.day')}
              </Link>
            </li>
            <li>
              <Link to="/#khu" className={linkClass}>
                {t('landing.nav.zones')}
              </Link>
            </li>
            <li>
              <Link to="/trips" className={linkClass}>
                {t('nav.myTrips')}
              </Link>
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
        </nav>

        <div>
          <h2 className="text-[15px] font-semibold text-white">{t('footer.contact')}</h2>
          <div className="mt-2.5 flex flex-col items-start gap-1">
            <a href="mailto:phamgiah602@gmail.com" className={linkClass}>
              <Mail className="h-4 w-4 shrink-0 text-[#F08A7C]" aria-hidden="true" />
              <span>group7@gmail.com</span>
            </a>
            <a href="tel:+840348940290" className={linkClass}>
              <Phone className="h-4 w-4 shrink-0 text-[#F08A7C]" aria-hidden="true" />
              <span>(+84) 034xxxxxxx</span>
            </a>
          </div>
        </div>

        <p className="border-t border-vn-paper/20 pt-5 text-sm text-[#CFC5B5] lg:col-span-3">
          © {new Date().getFullYear()} {t('brand.name')} · {t('footer.rights')}
        </p>
      </div>
    </footer>
  );
}
