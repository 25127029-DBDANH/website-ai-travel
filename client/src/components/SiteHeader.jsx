import {
  ArrowRight,
  Briefcase,
  Crown,
  LogIn,
  LogOut,
  Menu,
  MessageSquareText,
  Settings,
  ShieldCheck,
  UserRound,
  X
} from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';
import { useEntitlements } from '../context/EntitlementsContext.jsx';
import { useI18n } from '../i18n/I18nContext.jsx';
import { getPlanBadgeLabel, hasActivePaidSubscription, normalizePlanCode } from '../lib/billing.js';
import { cn } from '../lib/cn.js';
import { openFeedback } from '../lib/feedbackEntry.js';
import LanguageSelect from './LanguageSelect.jsx';
import NotificationBell from './NotificationBell.jsx';
import QuickSettingsMenu from './QuickSettingsMenu.jsx';

export default function SiteHeader({ variant = 'app', onJumpPlan }) {
  const { t, lang } = useI18n();
  const { user, loading, openAuth, logout } = useAuth();
  const { plan, subscription, checkoutEnabled } = useEntitlements();
  const location = useLocation();

  const isLanding = variant === 'landing';
  const isPlan = location.pathname === '/plan';
  const isMyTrips = location.pathname === '/trips';
  const isPricing = location.pathname === '/pricing';
  const isSettings = location.pathname === '/settings';
  const isAdmin = location.pathname === '/admin' || location.pathname.startsWith('/admin/');
  const planBadge = getPlanBadgeLabel(plan, lang);
  const showPlanIdentity = checkoutEnabled || hasActivePaidSubscription({ plan, subscription });

  const [scrolled, setScrolled] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const mobileMenuId = useId();
  const mobileMenuTitleId = useId();
  const mobileDialogRef = useRef(null);
  const mobileSheetRef = useRef(null);
  const menuBtnRef = useRef(null);
  const quickSettingsRef = useRef(null);
  const skipRestoreFocusRef = useRef(false);
  const suppressDrawerCancelRef = useRef(0);

  useEffect(() => {
    if (!isLanding || typeof window === 'undefined') return undefined;
    const onScroll = () => setScrolled(window.scrollY > 8);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, [isLanding]);

  const closeMobileMenu = useCallback(({ restoreFocus = true } = {}) => {
    skipRestoreFocusRef.current = !restoreFocus;
    const dialog = mobileDialogRef.current;
    if (dialog?.open) {
      dialog.close();
    } else {
      setMobileMenuOpen(false);
    }
  }, []);

  const openMobileMenu = useCallback(() => {
    const dialog = mobileDialogRef.current;
    if (!dialog) return;
    skipRestoreFocusRef.current = false;
    if (!dialog.open) {
      dialog.showModal();
    }
    setMobileMenuOpen(true);
  }, []);

  const toggleMobileMenu = useCallback(() => {
    if (mobileDialogRef.current?.open) {
      closeMobileMenu();
    } else {
      openMobileMenu();
    }
  }, [closeMobileMenu, openMobileMenu]);

  const handleMobileDialogClose = useCallback(() => {
    setMobileMenuOpen(false);
    const shouldRestore = !skipRestoreFocusRef.current;
    skipRestoreFocusRef.current = false;
    if (shouldRestore) {
      menuBtnRef.current?.focus();
    }
  }, []);

  useEffect(() => {
    if (mobileDialogRef.current?.open) {
      closeMobileMenu({ restoreFocus: false });
    }
  }, [location.pathname, closeMobileMenu]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const mq = window.matchMedia('(min-width: 40.0625em)');
    const onChange = (event) => {
      if (event.matches && mobileDialogRef.current?.open) {
        closeMobileMenu({ restoreFocus: false });
      }
    };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [closeMobileMenu]);

  const handleMobileQuickSettings = () => {
    closeMobileMenu({ restoreFocus: false });
    quickSettingsRef.current?.open(menuBtnRef.current);
  };

  const handleMobileFeedback = () => {
    closeMobileMenu({ restoreFocus: false });
    openFeedback(menuBtnRef.current);
  };

  const handleMobileLogin = () => {
    closeMobileMenu({ restoreFocus: false });
    openAuth('login');
  };

  const handleMobileLogout = () => {
    logout();
    closeMobileMenu();
  };

  const pillClass =
    'inline-flex min-h-[44px] min-w-[44px] touch-manipulation select-none items-center justify-center gap-1.5 rounded-full border border-vn-rule bg-vn-paper-hi px-3 text-xs font-semibold text-vn-ink transition-colors duration-150 [@media(hover:hover)_and_(pointer:fine)]:hover:border-vn-ink-2 active:scale-[0.98] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-vn-lacquer';

  const activePillClass = 'border-vn-lacquer-soft bg-vn-lacquer/10 text-vn-lacquer-deep';

  const navLinkClass =
    'relative inline-flex min-h-[44px] items-center whitespace-nowrap rounded-full px-2 text-sm font-medium text-vn-ink-2 transition-colors duration-150 md:px-2.5 lg:px-3.5 lg:text-base [@media(hover:hover)_and_(pointer:fine)]:hover:bg-vn-paper-2/70 [@media(hover:hover)_and_(pointer:fine)]:hover:text-vn-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-vn-lacquer';

  const navLinkActiveClass =
    "bg-vn-lacquer/10 font-bold text-vn-lacquer-deep after:pointer-events-none after:absolute after:inset-x-3 after:bottom-1.5 after:h-[2px] after:rounded-full after:bg-vn-lacquer after:content-['']";

  const drawerItemClass =
    'flex min-h-[44px] touch-manipulation select-none items-center gap-3 rounded-xl px-3.5 py-2.5 text-sm font-semibold text-vn-ink transition-colors duration-150 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-vn-paper-2/70 active:scale-[0.99] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-vn-lacquer';

  const drawerActiveItemClass =
    'border border-vn-lacquer-soft bg-vn-lacquer/10 font-bold text-vn-lacquer-deep';

  const isPlusPlan = normalizePlanCode(plan) === 'plus';
  const planBadgeClass = cn(
    'shrink-0 rounded-full px-1.5 py-0.5 text-xs font-semibold leading-none',
    isPlusPlan ? 'bg-vn-lacquer text-white' : 'bg-vn-paper-2 text-vn-ink'
  );

  const logoImg = (
    <img
      src="/brand/option-1.svg"
      alt={t('brand.name')}
      width="320"
      height="82"
      className="h-auto w-[96px] max-[19em]:max-w-full min-[24.375em]:w-[112px] min-[40.0625em]:w-[96px] lg:w-[152px]"
    />
  );

  const logoLinkClass =
    'inline-flex min-h-[44px] min-w-[44px] shrink-0 max-[19em]:shrink touch-manipulation select-none items-center rounded-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-vn-lacquer';

  const ctaClass =
    'btn-lacquer !min-h-[44px] whitespace-nowrap !px-3 !py-2 !text-sm max-[19em]:!px-2 max-[12em]:!px-1.5 max-[12em]:!text-xs min-[24.375em]:!px-3.5 min-[40.0625em]:!px-3 md:!px-4 md:!text-sm lg:!px-5';

  const ctaContent = (
    <>
      <span className="lg:hidden">{t('nav.planMobile')}</span>
      <span className="hidden lg:inline">{t('nav.plan')}</span>
      <ArrowRight className="hidden h-3.5 w-3.5 btn-lacquer-arrow lg:inline-block" aria-hidden="true" />
    </>
  );

  return (
    <header
      id={isLanding ? 'top' : undefined}
      className={cn(
        'sticky top-0 z-40 border-b bg-vn-paper/95 backdrop-blur-md transition-colors duration-200',
        isLanding && !scrolled ? 'border-vn-rule/50' : 'border-vn-rule'
      )}
    >
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-3 focus:z-50 focus:inline-flex focus:min-h-[44px] focus:items-center focus:rounded-full focus:bg-vn-ink focus:px-4 focus:text-sm focus:font-semibold focus:text-vn-paper-hi focus:outline focus:outline-2 focus:outline-offset-2 focus:outline-vn-lacquer"
      >
        {t('landing.nav.skip')}
      </a>

      <div className="quick-header mx-auto flex min-h-[60px] max-w-[1240px] items-center justify-between gap-2 px-3 max-[19em]:gap-1 max-[19em]:px-2 min-[40.0625em]:min-h-[68px] min-[40.0625em]:gap-2.5 min-[40.0625em]:px-3 md:gap-4 md:px-6 lg:px-10">
        <div className="flex min-w-0 items-center gap-2 md:gap-4 lg:gap-7">
          {isLanding ? (
            <a href="#top" aria-label={t('brand.name')} className={logoLinkClass}>
              {logoImg}
            </a>
          ) : (
            <Link to="/" aria-label={t('brand.name')} className={logoLinkClass}>
              {logoImg}
            </Link>
          )}

          <nav
            aria-label={t('landing.nav.main')}
            className="hidden items-center gap-0.5 min-[40.0625em]:flex md:gap-1.5 lg:gap-2"
          >
            <Link
              to="/trips"
              aria-current={isMyTrips ? 'page' : undefined}
              className={cn(navLinkClass, isMyTrips && navLinkActiveClass)}
            >
              {t('nav.myTrips')}
            </Link>
            {checkoutEnabled ? (
              <Link
                to="/pricing"
                aria-current={isPricing ? 'page' : undefined}
                className={cn(navLinkClass, isPricing && navLinkActiveClass)}
              >
                {t('nav.pricing')}
              </Link>
            ) : null}
            {!loading && user?.is_admin ? (
              <Link
                to="/admin"
                aria-current={isAdmin ? 'page' : undefined}
                className={cn(navLinkClass, 'hidden xl:inline-flex', isAdmin && navLinkActiveClass)}
              >
                {t('nav.admin')}
              </Link>
            ) : null}
          </nav>
        </div>

        <div className="flex shrink-0 items-center gap-1.5 max-[12em]:gap-1 md:gap-2">
          <Link
            to="/plan"
            aria-current={isPlan ? 'page' : undefined}
            className={ctaClass}
          >
            {ctaContent}
          </Link>

          <span aria-hidden="true" className="hidden h-5 w-px bg-vn-rule/80 md:block" />

          <div className="flex items-center gap-1.5 max-[12em]:gap-1">
            <LanguageSelect variant="header" className={cn('hidden', !user?.is_admin && 'xl:inline-block')} />
            <NotificationBell />
            <QuickSettingsMenu ref={quickSettingsRef} triggerClassName="quick-trigger--desktop" />
          </div>

          {!loading && user ? (
            <div className="hidden items-center gap-1.5 min-[40.0625em]:flex">
              <Link
                to="/settings"
                title={t('auth.settings')}
                aria-current={isSettings ? 'page' : undefined}
                className={cn(
                  pillClass,
                  'max-w-[126px] gap-1.5 px-2.5 md:max-w-[180px] md:px-3 lg:max-w-[168px]',
                  isSettings && activePillClass
                )}
              >
                <UserRound className="h-4 w-4 shrink-0 text-vn-lacquer-deep" aria-hidden="true" />
                <span className="sr-only xl:not-sr-only xl:truncate">{user.display_name || user.username}</span>
                {showPlanIdentity ? <span className={cn(planBadgeClass, 'hidden md:inline')}>{planBadge}</span> : null}
              </Link>
              <button
                type="button"
                onClick={logout}
                aria-label={t('auth.signOut')}
                title={t('auth.signOut')}
                className={cn(pillClass, 'w-[44px] px-0')}
              >
                <LogOut className="h-4 w-4 shrink-0" aria-hidden="true" />
              </button>
            </div>
          ) : !loading ? (
            <button
              type="button"
              onClick={() => openAuth('login')}
              className={cn(pillClass, 'hidden whitespace-nowrap px-3.5 min-[40.0625em]:inline-flex')}
            >
              <LogIn className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{t('auth.signIn')}</span>
            </button>
          ) : null}

          <button
            ref={menuBtnRef}
            type="button"
            onClick={toggleMobileMenu}
            aria-expanded={mobileMenuOpen}
            aria-controls={mobileMenuId}
            aria-label={mobileMenuOpen ? t('nav.menuClose') : t('nav.menuOpen')}
            className={cn(
              pillClass,
              'w-[44px] px-0 min-[40.0625em]:hidden',
              mobileMenuOpen && 'border-vn-lacquer text-vn-lacquer-deep'
            )}
          >
            {mobileMenuOpen ? (
              <X className="h-5 w-5 shrink-0" aria-hidden="true" />
            ) : (
              <Menu className="h-5 w-5 shrink-0" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>

      <dialog
        ref={mobileDialogRef}
        id={mobileMenuId}
        aria-labelledby={mobileMenuTitleId}
        data-lenis-prevent
        className="header-mobile-drawer"
        onCancel={(event) => {
          if (performance.now() - suppressDrawerCancelRef.current < 120) {
            event.preventDefault();
            suppressDrawerCancelRef.current = 0;
          }
        }}
        onClose={handleMobileDialogClose}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            if (performance.now() - suppressDrawerCancelRef.current < 120) {
              suppressDrawerCancelRef.current = 0;
              return;
            }
            closeMobileMenu();
          }
        }}
        onClick={(event) => {
          if (!mobileSheetRef.current?.contains(event.target)) {
            closeMobileMenu();
          }
        }}
      >
        <div
          ref={mobileSheetRef}
          data-lenis-prevent
          className="header-mobile-sheet ml-auto flex h-full w-[min(20.5rem,86vw)] flex-col border-l border-vn-rule bg-vn-paper-hi text-vn-ink shadow-2xl"
        >
          <div className="flex min-h-[60px] shrink-0 items-center justify-between border-b border-vn-rule px-4">
            <h2 id={mobileMenuTitleId} className="font-display text-base font-bold text-vn-ink">
              {t('nav.menuTitle')}
            </h2>
            <button
              type="button"
              onClick={() => closeMobileMenu()}
              aria-label={t('nav.menuClose')}
              className={cn(pillClass, 'w-[44px] px-0')}
            >
              <X className="h-5 w-5" aria-hidden="true" />
            </button>
          </div>

          <div data-lenis-prevent className="scrollbar-thin flex-1 overflow-y-auto overscroll-contain px-4 py-4">
            <ul className="m-0 list-none space-y-1.5 p-0">
              <li>
                <Link
                  to="/trips"
                  aria-current={isMyTrips ? 'page' : undefined}
                  onClick={() => closeMobileMenu({ restoreFocus: false })}
                  className={cn(drawerItemClass, isMyTrips && drawerActiveItemClass)}
                >
                  <Briefcase className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{t('nav.myTrips')}</span>
                </Link>
              </li>
              {checkoutEnabled ? (
                <li>
                  <Link
                    to="/pricing"
                    aria-current={isPricing ? 'page' : undefined}
                    onClick={() => closeMobileMenu({ restoreFocus: false })}
                    className={cn(drawerItemClass, isPricing && drawerActiveItemClass)}
                  >
                    <Crown className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>{t('nav.pricing')}</span>
                  </Link>
                </li>
              ) : null}
              {!loading && user?.is_admin ? (
                <li>
                  <Link
                    to="/admin"
                    aria-current={isAdmin ? 'page' : undefined}
                    onClick={() => closeMobileMenu({ restoreFocus: false })}
                    className={cn(drawerItemClass, isAdmin && drawerActiveItemClass)}
                  >
                    <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>{t('nav.admin')}</span>
                  </Link>
                </li>
              ) : null}
            </ul>

            <div className="my-4 space-y-2 border-t border-vn-rule/80 pt-4">
              <LanguageSelect
                variant="field"
                onEscapeClose={() => {
                  suppressDrawerCancelRef.current = performance.now();
                }}
              />
              <button
                type="button"
                onClick={handleMobileQuickSettings}
                className={cn(drawerItemClass, 'w-full justify-start')}
              >
                <Settings className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{t('quick.title')}</span>
              </button>
              <button
                type="button"
                aria-haspopup="dialog"
                onClick={handleMobileFeedback}
                className={cn(drawerItemClass, 'w-full justify-start')}
              >
                <MessageSquareText className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{t('feedback.open')}</span>
              </button>
            </div>

            <div className="border-t border-vn-rule/80 pt-4">
              {!loading && user ? (
                <div className="space-y-2">
                  <Link
                    to="/settings"
                    aria-current={isSettings ? 'page' : undefined}
                    onClick={() => closeMobileMenu({ restoreFocus: false })}
                    className={cn(drawerItemClass, 'justify-between', isSettings && drawerActiveItemClass)}
                  >
                    <span className="inline-flex min-w-0 items-center gap-3">
                      <UserRound className="h-4 w-4 shrink-0 text-vn-lacquer-deep" aria-hidden="true" />
                      <span className="truncate">{user.display_name || user.username}</span>
                    </span>
                    {showPlanIdentity ? <span className={planBadgeClass}>{planBadge}</span> : null}
                  </Link>
                  <button
                    type="button"
                    onClick={handleMobileLogout}
                    className={cn(drawerItemClass, 'w-full text-vn-ink-2')}
                  >
                    <LogOut className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>{t('auth.signOut')}</span>
                  </button>
                </div>
              ) : !loading ? (
                <button
                  type="button"
                  onClick={handleMobileLogin}
                  className={cn(drawerItemClass, 'w-full border border-vn-rule bg-vn-paper')}
                >
                  <LogIn className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{t('auth.signIn')}</span>
                </button>
              ) : null}
            </div>
          </div>
        </div>
      </dialog>
    </header>
  );
}
