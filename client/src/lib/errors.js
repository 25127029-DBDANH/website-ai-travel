import { getCheckoutEnabledFlag } from './billing.js';

export function translateApiError(t, error, options = {}) {
  const code = error?.code || 'default';
  if (code === 'AUTH_ACCOUNT_BANNED' && error.banReason) {
    return t('error.AUTH_ACCOUNT_BANNED_REASON', { reason: error.banReason });
  }
  const checkoutEnabled =
    typeof options.checkoutEnabled === 'boolean'
      ? options.checkoutEnabled
      : getCheckoutEnabledFlag();
  if (code === 'PLAN_LIMIT_REACHED' && !checkoutEnabled) {
    const freeKey = 'error.PLAN_LIMIT_REACHED_FREE';
    const freeTranslated = t(freeKey);
    if (freeTranslated !== freeKey) return freeTranslated;
  }
  const key = `error.${code}`;
  const translated = t(key);
  if (translated !== key) return translated;
  if (code === 'NETWORK_ERROR') return t('error.network');
  return t('error.default');
}

export function formatSwapError(t, error, fallbackKey = 'itinerary.swap.loadError', options = {}) {
  const status = Number(error?.status);
  const code = error?.code || '';
  if (status === 503) return t('itinerary.swap.unavailable');
  if (status === 429 || code === 'AI_RATE_LIMITED') return t('error.AI_RATE_LIMITED');
  if (status === 408 || status === 504 || code === 'AI_SERVICE_TIMEOUT') return t('error.AI_SERVICE_TIMEOUT');
  if (status === 502 || code === 'AI_UNAVAILABLE') return t('error.AI_UNAVAILABLE');
  if (code) {
    const checkoutEnabled =
      typeof options.checkoutEnabled === 'boolean'
        ? options.checkoutEnabled
        : getCheckoutEnabledFlag();
    if (code === 'PLAN_LIMIT_REACHED' && !checkoutEnabled) {
      const freeKey = 'error.PLAN_LIMIT_REACHED_FREE';
      const freeTranslated = t(freeKey);
      if (freeTranslated !== freeKey) return freeTranslated;
    }
    const key = `error.${code}`;
    const translated = t(key);
    if (translated !== key) return translated;
    if (code === 'NETWORK_ERROR') return t('error.network');
  }
  return t(fallbackKey);
}
