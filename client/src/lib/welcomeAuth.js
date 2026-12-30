import { isSkipped, skipForNow } from './skip.js';

export const WELCOME_AUTH_SKIP_KEY = 'welcome_auth';

export function excludesWelcome(pathname) {
  const path = pathname.toLowerCase().replace(/\/+$/, '');
  return path === '/privacy' || path.startsWith('/s/') || path === '/forgot-password' || path === '/reset-password';
}

export function shouldWelcome({ pathname, user, loading, isAuthOpen }, options) {
  // Nobody can sign in without a network, and the prompt would cover the saved trip (T-269).
  return globalThis.navigator?.onLine !== false && !loading && !user && !isAuthOpen && !excludesWelcome(pathname)
    && !isSkipped(WELCOME_AUTH_SKIP_KEY, options);
}

export function dismissAuth(variant, close, options) {
  if (variant === 'welcome') skipForNow(WELCOME_AUTH_SKIP_KEY, 7, options);
  close();
}
