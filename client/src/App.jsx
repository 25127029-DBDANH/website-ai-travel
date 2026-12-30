import { PreferencesProvider } from './context/PreferencesContext.jsx';
import Lenis from 'lenis';
import { MotionConfig, useReducedMotion } from 'motion/react';
import { lazy, Suspense, useEffect, useRef } from 'react';
import { BrowserRouter, Route, Routes, useLocation } from 'react-router-dom';
import LocationPermissionToast from './components/LocationPermissionToast.jsx';
import AuthModal from './components/AuthModal.jsx';
import FeedbackHost from './components/feedback/FeedbackHost.jsx';
import PaywallModal from './components/PaywallModal.jsx';
import RouteErrorBoundary from './components/RouteErrorBoundary.jsx';
import { AuthProvider, useAuth } from './context/AuthContext.jsx';
import { EntitlementsProvider } from './context/EntitlementsContext.jsx';
import { excludesWelcome, shouldWelcome } from './lib/welcomeAuth.js';
import { NotificationProvider } from './context/NotificationContext.jsx';
import { PlaceDrawerProvider } from './context/PlaceDrawerContext.jsx';
import { I18nProvider, useI18n } from './i18n/I18nContext.jsx';
import LandingPage from './pages/LandingPage.jsx';

const AdminApp = lazy(() => import('./admin/AdminApp.jsx'));
const BillingCheckoutPage = lazy(() => import('./pages/BillingCheckoutPage.jsx'));
const ForgotPasswordPage = lazy(() => import('./pages/ForgotPasswordPage.jsx'));
const MyTripsPage = lazy(() => import('./pages/MyTripsPage.jsx'));
const NotFoundPage = lazy(() => import('./pages/NotFoundPage.jsx'));
const PlanTripPage = lazy(() => import('./pages/PlanTripPage.jsx'));
const PrivacyPage = lazy(() => import('./pages/PrivacyPage.jsx'));
const PricingPage = lazy(() => import('./pages/PricingPage.jsx'));
const ResetPasswordPage = lazy(() => import('./pages/ResetPasswordPage.jsx'));
const SettingsPage = lazy(() => import('./pages/SettingsPage.jsx'));
const SharedTripPage = lazy(() => import('./pages/SharedTripPage.jsx'));
const TripPage = lazy(() => import('./pages/TripPage.jsx'));

function RouteFallback() {
  const { t } = useI18n();
  return (
    <div
      className="grid min-h-screen place-items-center bg-vn-paper px-4"
      role="status"
      aria-live="polite"
      aria-busy="true"
    >
      <div className="flex flex-col items-center gap-3 text-sm font-medium text-vn-ink-2">
        <span
          className="h-6 w-6 rounded-full border-2 border-vn-rule border-t-vn-lacquer motion-safe:animate-spin"
          aria-hidden="true"
        />
        <span>{t('common.loading')}</span>
      </div>
    </div>
  );
}

function RouteEffects() {
  const location = useLocation();

  useEffect(() => {
    if (!location.hash) window.scrollTo(0, 0);
  }, [location.pathname, location.hash]);

  return null;
}

function WelcomeAuthPrompt() {
  const { pathname } = useLocation();
  const { user, loading, isAuthOpen, authVariant, openAuth, closeAuth } = useAuth();
  const handled = useRef(false);

  useEffect(() => {
    if (isAuthOpen) {
      handled.current = true;
      if (authVariant === 'welcome' && excludesWelcome(pathname)) closeAuth();
      return;
    }
    const state = { pathname, user, loading, isAuthOpen };
    if (handled.current || !shouldWelcome(state)) return;
    let timer;
    const frame = requestAnimationFrame(() => {
      timer = window.setTimeout(() => {
        if (shouldWelcome(state)) openAuth('login', { variant: 'welcome' });
      }, 1000);
    });
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, [pathname, user, loading, isAuthOpen, authVariant, openAuth, closeAuth]);

  return null;
}

function SmoothScroll() {
  const reduced = Boolean(useReducedMotion());

  useEffect(() => {
    if (reduced) return undefined;
    const lenis = new Lenis({
      lerp: 0.12,
      wheelMultiplier: 1
    });
    const onScrollLock = (event) => {
      if (event?.detail?.locked) lenis.stop();
      else lenis.start();
    };
    window.addEventListener('hcmc-scroll-lock', onScrollLock);
    let frameId;
    const raf = (time) => {
      lenis.raf(time);
      frameId = requestAnimationFrame(raf);
    };
    frameId = requestAnimationFrame(raf);
    return () => {
      window.removeEventListener('hcmc-scroll-lock', onScrollLock);
      cancelAnimationFrame(frameId);
      lenis.destroy();
    };
  }, [reduced]);

  return null;
}

export default function App() {
  return <PreferencesProvider><Application /></PreferencesProvider>;
}

function Application() {
  return (
    <I18nProvider>
      <AuthProvider>
        <NotificationProvider>
        <MotionConfig reducedMotion="user">
          <BrowserRouter>
            <EntitlementsProvider>
              <PlaceDrawerProvider>
                <RouteEffects />
                <SmoothScroll />
                <RouteErrorBoundary>
                  <Suspense fallback={<RouteFallback />}>
                    <Routes>
                      <Route path="/" element={<LandingPage />} />
                      <Route path="/plan" element={<PlanTripPage />} />
                      <Route path="/trips" element={<MyTripsPage />} />
                      <Route path="/trip/:id" element={<TripPage />} />
                      <Route path="/s/:token" element={<SharedTripPage />} />
                      <Route path="/privacy" element={<PrivacyPage />} />
                      <Route path="/pricing" element={<PricingPage />} />
                      <Route path="/billing/checkout/:paymentId" element={<BillingCheckoutPage />} />
                      <Route path="/settings" element={<SettingsPage />} />
                      <Route path="/forgot-password" element={<ForgotPasswordPage />} />
                      <Route path="/reset-password" element={<ResetPasswordPage />} />
                      <Route path="/admin/*" element={<AdminApp />} />
                      <Route path="*" element={<NotFoundPage />} />
                    </Routes>
                  </Suspense>
                </RouteErrorBoundary>
                <LocationPermissionToast />
                <WelcomeAuthPrompt />
                <AuthModal />
                <PaywallModal />
                <FeedbackHost />
              </PlaceDrawerProvider>
            </EntitlementsProvider>
          </BrowserRouter>
        </MotionConfig>
        </NotificationProvider>
      </AuthProvider>
    </I18nProvider>
  );
}
