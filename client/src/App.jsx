import { PreferencesProvider, usePreferences } from './context/PreferencesContext.jsx';
import Lenis from 'lenis';
import { MotionConfig, useReducedMotion } from 'motion/react';
import { useEffect, useRef } from 'react';
import { BrowserRouter, Route, Routes, useLocation } from 'react-router-dom';
import AuthModal from './components/AuthModal.jsx';
import PaywallModal from './components/PaywallModal.jsx';
import { AuthProvider, useAuth } from './context/AuthContext.jsx';
import { EntitlementsProvider } from './context/EntitlementsContext.jsx';
import { excludesWelcome, shouldWelcome } from './lib/welcomeAuth.js';
import { NotificationProvider } from './context/NotificationContext.jsx';
import { PlaceDrawerProvider } from './context/PlaceDrawerContext.jsx';
import { I18nProvider } from './i18n/I18nContext.jsx';
import BillingCheckoutPage from './pages/BillingCheckoutPage.jsx';
import ForgotPasswordPage from './pages/ForgotPasswordPage.jsx';
import LandingPage from './pages/LandingPage.jsx';
import MyTripsPage from './pages/MyTripsPage.jsx';
import NotFoundPage from './pages/NotFoundPage.jsx';
import PricingPage from './pages/PricingPage.jsx';
import ResetPasswordPage from './pages/ResetPasswordPage.jsx';
import SettingsPage from './pages/SettingsPage.jsx';
import SharedTripPage from './pages/SharedTripPage.jsx';
import TripPage from './pages/TripPage.jsx';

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
  const { prefs } = usePreferences();
  const systemReduced = useReducedMotion();
  const reduced = prefs.reducedMotion === 'system' ? systemReduced : prefs.reducedMotion === 'on';

  useEffect(() => {
    if (reduced) return undefined;
    const lenis = new Lenis({
      lerp: 0.12,
      wheelMultiplier: 1
    });
    let frameId;
    const raf = (time) => {
      lenis.raf(time);
      frameId = requestAnimationFrame(raf);
    };
    frameId = requestAnimationFrame(raf);
    return () => {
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
  const { prefs } = usePreferences();
  return (
    <I18nProvider>
      <AuthProvider>
        <NotificationProvider>
        <MotionConfig reducedMotion={prefs.reducedMotion === 'on' ? 'always' : prefs.reducedMotion === 'off' ? 'never' : 'user'}>
          <BrowserRouter>
            <EntitlementsProvider>
              <PlaceDrawerProvider>
                <RouteEffects />
                <SmoothScroll />
                <Routes>
                  <Route path="/" element={<LandingPage />} />
                  <Route path="/trips" element={<MyTripsPage />} />
                  <Route path="/trip/:id" element={<TripPage />} />
                  <Route path="/s/:token" element={<SharedTripPage />} />
                  <Route path="/pricing" element={<PricingPage />} />
                  <Route path="/billing/checkout/:paymentId" element={<BillingCheckoutPage />} />
                  <Route path="/settings" element={<SettingsPage />} />
                  <Route path="/forgot-password" element={<ForgotPasswordPage />} />
                  <Route path="/reset-password" element={<ResetPasswordPage />} />
                  <Route path="*" element={<NotFoundPage />} />
                </Routes>
                <WelcomeAuthPrompt />
                <AuthModal />
                <PaywallModal />
              </PlaceDrawerProvider>
            </EntitlementsProvider>
          </BrowserRouter>
        </MotionConfig>
        </NotificationProvider>
      </AuthProvider>
    </I18nProvider>
  );
}
