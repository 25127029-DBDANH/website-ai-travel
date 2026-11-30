import { Briefcase, LogIn, LogOut, UserRound } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext.jsx';
import { useI18n } from '../../i18n/I18nContext.jsx';
import { cn } from '../../lib/cn.js';

export default function LandingHeader({ onJumpPlan }) {
  const { lang, t, toggleLanguage } = useI18n();
  const { user, loading, openAuth, logout } = useAuth();
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 8);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  const pillClass =
    'inline-flex min-h-[44px] min-w-[44px] touch-manipulation select-none items-center justify-center gap-1.5 rounded-full border border-vn-rule bg-vn-paper-hi px-3 text-xs font-semibold text-vn-ink transition-colors duration-150 [@media(hover:hover)_and_(pointer:fine)]:hover:border-vn-ink-2 active:scale-[0.98] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-vn-lacquer';

  return (
    <header
      id="top"
      className={cn(
        'sticky top-0 z-30 border-b bg-vn-paper/95 backdrop-blur-md transition-colors duration-200',
        scrolled ? 'border-vn-rule' : 'border-transparent'
      )}
    >
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-3 focus:z-50 focus:inline-flex focus:min-h-[44px] focus:items-center focus:rounded-full focus:bg-vn-ink focus:px-4 focus:text-sm focus:font-semibold focus:text-vn-paper-hi focus:outline focus:outline-2 focus:outline-offset-2 focus:outline-vn-lacquer"
      >
        {t('landing.nav.skip')}
      </a>
      <div className="mx-auto flex min-h-[60px] max-w-[1240px] items-center justify-between gap-2 px-4 sm:min-h-[68px] sm:gap-4 sm:px-6 lg:px-10">
        <a
          href="#top"
          aria-label={t('brand.name')}
          className="inline-flex min-h-[44px] shrink-0 touch-manipulation select-none items-center font-serif text-[20px] font-bold tracking-tight text-vn-ink sm:text-[23px]"
        >
          Sài Gòn <b className="ml-1 font-black text-vn-lacquer">Guide</b>
        </a>

        <nav aria-label={t('landing.nav.main')} className="hidden items-center gap-7 text-[15px] font-medium text-vn-ink lg:flex">
          <a href="#mot-ngay" className="editorial-link inline-flex min-h-[44px] items-center">
            {t('landing.nav.day')}
          </a>
          <a href="#khu" className="editorial-link inline-flex min-h-[44px] items-center">
            {t('landing.nav.zones')}
          </a>
          <a href="#hoi-dap" className="editorial-link inline-flex min-h-[44px] items-center">
            {t('landing.nav.faq')}
          </a>
          <a href="#cach-dung" className="editorial-link inline-flex min-h-[44px] items-center">
            {t('landing.nav.how')}
          </a>
        </nav>

        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
          {!loading && user ? (
            <div className="flex items-center gap-1.5">
              <Link to="/settings" title={t('auth.settings')} className={cn(pillClass, 'max-w-[116px] sm:max-w-[140px]')}>
                <UserRound className="h-3.5 w-3.5 shrink-0 text-vn-lacquer-deep" aria-hidden="true" />
                <span className="truncate">{user.display_name || user.username}</span>
              </Link>
              <button
                type="button"
                onClick={logout}
                aria-label={t('auth.signOut')}
                title={t('auth.signOut')}
                className={cn(pillClass, 'px-2.5')}
              >
                <LogOut className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          ) : !loading ? (
            <button
              type="button"
              onClick={() => openAuth('login')}
              aria-label={t('auth.signIn')}
              title={t('auth.signIn')}
              className={pillClass}
            >
              <LogIn className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span className="hidden sm:inline">{t('auth.signIn')}</span>
            </button>
          ) : null}

          <Link
            to="/trips"
            aria-label={t('nav.myTrips')}
            title={t('nav.myTrips')}
            className={pillClass}
          >
            <Briefcase className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="hidden sm:inline">{t('nav.myTrips')}</span>
          </Link>

          <button
            type="button"
            onClick={toggleLanguage}
            aria-label={lang === 'vi' ? 'EN — English' : 'VI — Tiếng Việt'}
            title={t('landing.footer.switchLang')}
            className={cn(pillClass, 'px-2.5 font-bold uppercase tracking-wider')}
          >
            {lang === 'vi' ? 'EN' : 'VI'}
          </button>

          <a
            href="#plan"
            onClick={onJumpPlan}
            className="btn-lacquer hidden !min-h-[44px] !px-5 !py-2.5 !text-[15px] sm:inline-flex"
          >
            {t('landing.nav.planShort')}
          </a>
        </div>
      </div>
    </header>
  );
}
