import { ArrowLeft, ArrowRight, Briefcase, Crown, LogIn, LogOut, Plus, UserRound } from 'lucide-react';
import { Link, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';
import { useEntitlements } from '../context/EntitlementsContext.jsx';
import { useI18n } from '../i18n/I18nContext.jsx';
import { getPlanBadgeLabel } from '../lib/billing.js';
import { cn } from '../lib/cn.js';
import QuickSettingsMenu from './QuickSettingsMenu.jsx';
import NotificationBell from './NotificationBell.jsx';

export default function SiteHeader() {
  const { lang, t, toggleLanguage } = useI18n();
  const { user, loading, openAuth, logout } = useAuth();
  const { plan } = useEntitlements();
  const location = useLocation();
  const isTrip = location.pathname.startsWith('/trip/');
  const isMyTrips = location.pathname === '/trips';
  const isPricing = location.pathname === '/pricing';
  const isSettings = location.pathname === '/settings';
  const isLanding = location.pathname === '/';
  const planBadge = getPlanBadgeLabel(plan);

  const pillClass =
    'inline-flex min-h-[44px] min-w-[44px] touch-manipulation select-none items-center justify-center gap-1.5 rounded-full border border-vn-rule bg-vn-paper-hi px-3 text-xs font-semibold text-vn-ink transition-colors duration-150 [@media(hover:hover)_and_(pointer:fine)]:hover:border-vn-ink-2 active:scale-[0.98] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-vn-lacquer';

  const activePillClass = 'border-vn-lacquer-soft bg-vn-lacquer/10 text-vn-lacquer-deep';

  return (
    <header className="sticky top-0 z-40 border-b border-vn-rule bg-vn-paper/95 backdrop-blur-md">
      <div className="quick-header mx-auto flex min-h-[60px] max-w-[1240px] items-center justify-between gap-2 px-3 sm:min-h-[68px] sm:gap-4 sm:px-6 lg:px-10">
        <div className="flex min-w-0 items-center gap-2 sm:gap-3">
          <Link
            to="/"
            className="inline-flex min-h-[44px] shrink-0 touch-manipulation select-none items-center rounded-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-vn-lacquer"
          >
            <img
              src="/brand/option-1.svg"
              alt={t('brand.name')}
              width="320"
              height="82"
              className="h-auto w-[88px] min-[380px]:w-28 sm:w-40"
            />
          </Link>
          {isTrip && (
            <Link to="/" className={cn(pillClass, 'hidden md:inline-flex')}>
              <ArrowLeft className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{t('nav.backHome')}</span>
            </Link>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1 min-[380px]:gap-1.5 sm:gap-2">
          <NotificationBell />
          <QuickSettingsMenu />
          <Link
            to="/pricing"
            title={t('nav.pricing')}
            aria-current={isPricing ? 'page' : undefined}
            className={cn(pillClass, 'px-2.5 sm:px-3', isPricing && activePillClass)}
          >
            <Crown className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="sr-only sm:not-sr-only">{t('nav.pricing')}</span>
            <span
              className={cn(
                'rounded-full px-1.5 py-0.5 text-[10px] font-extrabold leading-none',
                plan === 'pro'
                  ? 'bg-vn-ink text-vn-paper-hi'
                  : plan === 'plus'
                    ? 'bg-vn-lacquer text-vn-paper-hi'
                    : 'bg-vn-paper-2 text-vn-ink-2'
              )}
            >
              {planBadge}
            </span>
          </Link>
          {!loading && user ? (
            <div className="flex items-center gap-1 min-[380px]:gap-1.5">
              <Link
                to="/settings"
                title={t('auth.settings')}
                aria-current={isSettings ? 'page' : undefined}
                className={cn(
                  pillClass,
                  'px-2.5 min-[440px]:max-w-[124px] min-[440px]:px-3 sm:max-w-[140px]',
                  isSettings && activePillClass
                )}
              >
                <UserRound className="h-4 w-4 shrink-0 text-vn-lacquer-deep" aria-hidden="true" />
                <span className="sr-only truncate min-[440px]:not-sr-only">
                  {user.display_name || user.username}
                </span>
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
              title={t('auth.signIn')}
              className={pillClass}
            >
              <LogIn className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span className="sr-only sm:not-sr-only">{t('auth.signIn')}</span>
            </button>
          ) : null}

          <Link
            to="/trips"
            title={t('nav.myTrips')}
            aria-current={isMyTrips ? 'page' : undefined}
            className={cn(pillClass, isMyTrips && activePillClass)}
          >
            <Briefcase className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="sr-only sm:not-sr-only">{t('nav.myTrips')}</span>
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

          <Link
            to={isLanding ? '#plan' : '/#plan'}
            className="btn-lacquer hidden !min-h-[44px] !px-5 !py-2.5 !text-[14px] sm:inline-flex"
          >
            {isTrip || isMyTrips ? <Plus className="h-4 w-4" aria-hidden="true" /> : null}
            <span>{isTrip || isMyTrips ? t('nav.newTrip') : t('nav.plan')}</span>
            <ArrowRight className="h-3.5 w-3.5 btn-lacquer-arrow" aria-hidden="true" />
          </Link>
        </div>
      </div>
    </header>
  );
}
