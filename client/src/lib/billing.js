// Pure billing helpers, mock plan definitions (synced with server/app/core/data/plans.json),
// 402 PLAN_LIMIT_REACHED normalization, and Entitlements external store.
import { hasLoadedLocale, localeTag, translateKey } from '../i18n/localeTag.js';

export const PLAN_LIMIT_EVENT = 'hcmc-plan-limit';

export const DEFAULT_PLANS = [
  {
    code: 'free',
    name_vi: 'Đại Trà',
    name_en: 'Standard',
    tagline_vi: 'Lập lịch cá nhân đến 14 ngày, 30 chuyến AI/tháng, có PDF và chế độ ngoại tuyến',
    tagline_en: 'Plan personal trips up to 14 days, 30 AI trips/month, with PDF export and offline access',
    prices: {},
    limits: {
      ai_trips_per_month: 30,
      max_days: 14,
      swaps_per_trip: null,
      saved_trips: null,
      guest_ip_ai_trips_per_month: 90
    },
    features: {
      adaptive_rain_budget: true,
      pdf_export: true,
      offline: true
    }
  },
  {
    code: 'plus',
    name_vi: 'Chất lượng cao',
    name_en: 'High Quality',
    tagline_vi: 'Tối đa 100 lịch trình AI/tháng, chuyến đến 14 ngày, đổi điểm và lưu không giới hạn',
    tagline_en: 'Up to 100 AI trips/month, 14-day routes, unlimited swaps and saved trips',
    prices: {
      monthly: {
        amount_vnd: 99000,
        duration_days: 30
      },
      yearly: {
        amount_vnd: 799000,
        duration_days: 365
      }
    },
    limits: {
      ai_trips_per_month: 100,
      max_days: 14,
      swaps_per_trip: null,
      saved_trips: null
    },
    features: {
      adaptive_rain_budget: true,
      pdf_export: true,
      offline: true
    }
  }
];

export function normalizePlanCode(planCode) {
  const code = typeof planCode === 'string' ? planCode.trim().toLowerCase() : '';
  if (code === 'plus' || code === 'pro') return 'plus';
  return 'free';
}

export function clonePlansResponse() {
  return {
    plans: DEFAULT_PLANS.map((plan) => ({
      ...plan,
      prices: Object.fromEntries(
        Object.entries(plan.prices).map(([cycle, price]) => [cycle, { ...price }])
      ),
      limits: { ...plan.limits },
      features: { ...plan.features }
    })),
    payment_provider: 'mock',
    is_mock: true,
    checkout_enabled: true
  };
}

export function isCheckoutEnabled(catalog) {
  return catalog?.checkout_enabled !== false;
}

let activeCheckoutEnabled = false;

export function getCheckoutEnabledFlag() {
  return activeCheckoutEnabled;
}

export function setCheckoutEnabledFlag(enabled) {
  activeCheckoutEnabled = enabled === true;
}

export function hasActivePaidSubscription(entitlements) {
  return normalizePlanCode(entitlements?.plan) === 'plus' && Boolean(entitlements?.subscription);
}

export function isMockPaymentDisabledError(error) {
  if (!error || typeof error !== 'object') return false;
  if (error.code === 'MOCK_PAYMENT_DISABLED') return true;
  return error.status === 403 && String(error.message || '').includes('MOCK_PAYMENT_DISABLED');
}

export function getPricingBannerMode(catalog, { loading = false, loadError = '' } = {}) {
  if (loading || loadError || !catalog) return 'none';
  if (!isCheckoutEnabled(catalog)) return 'checkout_disabled';
  return catalog.is_mock ? 'mock' : 'none';
}

export function getPricingPlanActionState({
  planCode,
  isCurrent = false,
  checkoutEnabled = true,
  submittingCode = null
} = {}) {
  const normalized = normalizePlanCode(planCode);
  if (normalized === 'free') {
    return isCurrent
      ? { kind: 'free_current', disabled: true, canCheckout: false }
      : { kind: 'free_plan_trip', disabled: false, canCheckout: false };
  }
  if (isCurrent) {
    return { kind: 'paid_current', disabled: true, canCheckout: false };
  }
  if (!checkoutEnabled) {
    return { kind: 'checkout_disabled', disabled: true, canCheckout: false };
  }
  const isBusy = submittingCode === normalized;
  return {
    kind: 'upgrade',
    disabled: Boolean(submittingCode),
    isBusy,
    canCheckout: !submittingCode
  };
}

export function defaultFreeEntitlements(now = new Date()) {
  const free = DEFAULT_PLANS[0];
  return {
    plan: 'free',
    plan_name_vi: free.name_vi,
    plan_name_en: free.name_en,
    subscription: null,
    limits: { ...free.limits },
    features: { ...free.features },
    usage: {
      ai_trips_per_month: 0,
      ai_trips_per_month_ip: 0,
      saved_trips: 0,
      period: now.toISOString().slice(0, 7)
    },
    checkout_enabled: false
  };
}

export function normalizeEntitlements(raw) {
  const fallback = defaultFreeEntitlements();
  if (!raw || typeof raw !== 'object') return fallback;
  const rawPlan = typeof raw.plan === 'string' ? raw.plan.trim().toLowerCase() : '';
  const plan = normalizePlanCode(rawPlan);
  const def = DEFAULT_PLANS.find((item) => item.code === plan) || DEFAULT_PLANS[0];
  const isLegacyPro = rawPlan === 'pro';

  const limits = {
    ai_trips_per_month:
      raw.limits && 'ai_trips_per_month' in raw.limits
        ? raw.limits.ai_trips_per_month
        : def.limits.ai_trips_per_month,
    max_days: raw.limits && 'max_days' in raw.limits ? raw.limits.max_days : def.limits.max_days,
    swaps_per_trip:
      raw.limits && 'swaps_per_trip' in raw.limits
        ? raw.limits.swaps_per_trip
        : def.limits.swaps_per_trip,
    saved_trips:
      raw.limits && 'saved_trips' in raw.limits ? raw.limits.saved_trips : def.limits.saved_trips
  };

  if (raw.limits && 'guest_ip_ai_trips_per_month' in raw.limits) {
    limits.guest_ip_ai_trips_per_month = raw.limits.guest_ip_ai_trips_per_month;
  } else if ('guest_ip_ai_trips_per_month' in def.limits) {
    limits.guest_ip_ai_trips_per_month = def.limits.guest_ip_ai_trips_per_month;
  }

  const rawIpUsage = raw.usage?.ai_trips_per_month_ip;
  const usage = {
    ai_trips_per_month: Math.max(0, Number(raw.usage?.ai_trips_per_month) || 0),
    ai_trips_per_month_ip:
      rawIpUsage !== undefined && rawIpUsage !== null ? Math.max(0, Number(rawIpUsage) || 0) : null,
    saved_trips: Math.max(0, Number(raw.usage?.saved_trips) || 0),
    period: String(raw.usage?.period || fallback.usage.period)
  };

  return {
    plan,
    plan_name_vi: isLegacyPro ? def.name_vi : raw.plan_name_vi || def.name_vi,
    plan_name_en: isLegacyPro ? def.name_en : raw.plan_name_en || def.name_en,
    subscription:
      raw.subscription && typeof raw.subscription === 'object'
        ? {
            ...raw.subscription,
            plan_code: normalizePlanCode(raw.subscription.plan_code || plan)
          }
        : null,
    limits,
    features: {
      ...def.features,
      ...(raw.features && typeof raw.features === 'object' ? raw.features : {})
    },
    usage,
    checkout_enabled: raw.checkout_enabled === true
  };
}

export function normalizePlanLimitError(payload) {
  if (!payload || typeof payload !== 'object') return null;
  const candidate =
    payload.code === 'PLAN_LIMIT_REACHED'
      ? payload
      : payload.detail && typeof payload.detail === 'object' && payload.detail.code === 'PLAN_LIMIT_REACHED'
        ? payload.detail
        : null;
  if (!candidate) return null;

  const limitNum = Number(candidate.limit);
  const usedNum = Number(candidate.used);
  const plan = normalizePlanCode(candidate.plan);
  const rawScope = typeof candidate.scope === 'string' ? candidate.scope.trim().toLowerCase() : '';
  const scope =
    rawScope === 'ip' || rawScope === 'session' || rawScope === 'user' ? rawScope : null;

  let upgradeTo;
  if (candidate.upgrade_to === null) {
    upgradeTo = null;
  } else if (typeof candidate.upgrade_to === 'string' && candidate.upgrade_to.trim()) {
    const normalizedUpgrade = candidate.upgrade_to.trim().toLowerCase();
    upgradeTo = normalizedUpgrade === 'plus' || normalizedUpgrade === 'pro' ? 'plus' : null;
  } else {
    upgradeTo = plan === 'plus' ? null : 'plus';
  }

  return {
    code: 'PLAN_LIMIT_REACHED',
    metric:
      typeof candidate.metric === 'string' && candidate.metric
        ? candidate.metric
        : 'ai_trips_per_month',
    scope,
    limit: Number.isFinite(limitNum) ? limitNum : null,
    used: Number.isFinite(usedNum) ? usedNum : null,
    plan,
    upgrade_to: upgradeTo
  };
}

export function isPlanLimitError(error) {
  return Boolean(
    error &&
      (error.code === 'PLAN_LIMIT_REACHED' || (error.status === 402 && Boolean(error.planLimit)))
  );
}

export function isDayLocked(days, maxDays) {
  if (maxDays === null || maxDays === undefined) return false;
  const dayNum = Number(days);
  const maxNum = Number(maxDays);
  if (!Number.isFinite(dayNum) || !Number.isFinite(maxNum)) return false;
  return dayNum > maxNum;
}

export function suggestedPlanForDays() {
  return 'plus';
}

export function calcYearlySavings(prices) {
  const monthly = Number(prices?.monthly?.amount_vnd);
  const yearly = Number(prices?.yearly?.amount_vnd);
  if (!Number.isFinite(monthly) || !Number.isFinite(yearly) || monthly <= 0 || yearly <= 0) {
    return { savedVnd: 0, percent: 0, monthlyEquivalentVnd: 0 };
  }
  const fullYear = monthly * 12;
  const savedVnd = Math.max(0, Math.round(fullYear - yearly));
  const percent = fullYear > 0 ? Math.round((savedVnd / fullYear) * 100) : 0;
  const monthlyEquivalentVnd = Math.round(yearly / 12);
  return { savedVnd, percent, monthlyEquivalentVnd };
}

export function formatPlanPriceVnd(amountVnd, lang = 'vi') {
  const amount = Math.max(0, Math.round(Number(amountVnd) || 0));
  const formatted = new Intl.NumberFormat(localeTag(lang)).format(amount);
  return lang === 'vi' ? `${formatted}đ` : `₫${formatted}`;
}

export function calcUsagePercent(used, limit) {
  if (limit === null || limit === undefined) return 0;
  const max = Number(limit);
  if (!Number.isFinite(max) || max <= 0) return 0;
  const current = Math.max(0, Number(used) || 0);
  return Math.min(100, Math.round((current / max) * 100));
}

export function formatUsageText(used, limit, unlimitedLabel) {
  const current = Math.max(0, Number(used) || 0);
  if (limit === null || limit === undefined) {
    return `${current} · ${unlimitedLabel}`;
  }
  return `${current}/${limit}`;
}

export function getPlanDisplayName(planCode, lang = 'vi', fallback = null) {
  const rawCode = typeof planCode === 'string' ? planCode.trim().toLowerCase() : '';
  const normalized = normalizePlanCode(rawCode);
  if (lang !== 'vi' && lang !== 'en' && hasLoadedLocale(lang)) {
    const key = `billing.plan.${normalized}.name`;
    const translated = translateKey(lang, key);
    if (translated && translated !== key) return translated;
  }
  if (fallback && rawCode !== 'pro') {
    if (lang === 'vi' && fallback.plan_name_vi) return fallback.plan_name_vi;
    if (lang !== 'vi' && fallback.plan_name_en) return fallback.plan_name_en;
  }
  const found = DEFAULT_PLANS.find((item) => item.code === normalized) || DEFAULT_PLANS[0];
  return lang === 'vi' ? found.name_vi : found.name_en;
}

export function getPlanBadgeLabel(planCode, lang = 'vi') {
  return getPlanDisplayName(planCode, lang);
}

export function getPlanLimitMessage(planLimit, t, lang = 'vi', { checkoutEnabled = true } = {}) {
  const info = normalizePlanLimitError(planLimit);
  if (!info) return t(checkoutEnabled ? 'billing.paywall.defaultBody' : 'billing.paywall.free.defaultBody');

  if (info.scope === 'ip') {
    return t('billing.paywall.scope.ip');
  }

  const used = info.used ?? 0;
  const limit = info.limit ?? 0;

  if (!checkoutEnabled) {
    if (info.metric === 'max_days') {
      return t('billing.paywall.free.maxDays', { used, limit });
    }
    if (info.metric === 'ai_trips_per_month' && info.used !== null && info.limit !== null) {
      return t('billing.paywall.free.aiTrips', { used, limit });
    }
    return t('billing.paywall.free.defaultBody');
  }

  const planName = getPlanDisplayName(info.plan, lang);
  const upgradePlan = info.upgrade_to ? getPlanDisplayName(info.upgrade_to, lang) : planName;

  if (info.plan === 'plus' && info.upgrade_to === null && info.metric !== 'max_days') {
    return t('billing.paywall.fairUse', { used, limit, planName });
  }

  switch (info.metric) {
    case 'ai_trips_per_month':
      return t('billing.paywall.metric.ai_trips_per_month', { used, limit, planName, upgradePlan });
    case 'max_days':
      return t('billing.paywall.metric.max_days', { used, limit, planName, upgradePlan });
    case 'swaps_per_trip':
      return t('billing.paywall.metric.swaps_per_trip', { used, limit, planName, upgradePlan });
    case 'saved_trips':
      return t('billing.paywall.metric.saved_trips', { used, limit, planName, upgradePlan });
    default:
      return t('billing.paywall.defaultBody');
  }
}

export function generateIdempotencyKey() {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `idem-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

// Parse naive backend UTC datetimes consistently with notifications.js and format in HCMC time.
export function parseBillingTimestamp(value) {
  if (!value) return Number.NaN;
  if (value instanceof Date) return value.getTime();
  const text = String(value).trim();
  if (!text) return Number.NaN;
  const hasZone = /(?:[zZ]|[+-]\d{2}:?\d{2})$/.test(text);
  const iso = hasZone ? text : `${text.replace(' ', 'T')}Z`;
  return Date.parse(iso);
}

export function formatBillingDate(value, lang = 'vi') {
  const ts = parseBillingTimestamp(value);
  if (Number.isNaN(ts)) return '—';
  return new Intl.DateTimeFormat(localeTag(lang), {
    timeZone: 'Asia/Ho_Chi_Minh',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric'
  }).format(new Date(ts));
}

export function createEntitlementsStore(client, { enabled = true, eventTarget = null } = {}) {
  const listeners = new Set();
  let closed = false;
  let seq = 0;

  let state = {
    ...defaultFreeEntitlements(),
    loading: Boolean(enabled),
    error: null,
    paywall: null
  };

  const emit = () => {
    for (const listener of listeners) listener();
  };

  const setState = (next) => {
    if (closed) return;
    state = next;
    emit();
  };

  const refresh = async () => {
    const requestSeq = ++seq;
    if (!enabled) {
      setState({
        ...defaultFreeEntitlements(),
        loading: false,
        error: null,
        paywall: state.paywall
      });
      return state;
    }

    setState({ ...state, loading: true, error: null });
    try {
      const raw = await client.getBillingMe();
      if (closed || requestSeq !== seq) return state;
      const normalized = normalizeEntitlements(raw);
      setState({
        ...normalized,
        loading: false,
        error: null,
        paywall: state.paywall
      });
      return state;
    } catch (err) {
      if (closed || requestSeq !== seq) return state;
      setState({
        ...state, // checkout_enabled keeps its last known value; it starts out false
        loading: false,
        error: err
      });
      return state;
    }
  };

  const openPaywall = (detail) => {
    const normalized = normalizePlanLimitError(detail);
    if (!normalized) return;
    setState({ ...state, paywall: normalized });
  };

  const closePaywall = () => {
    if (!state.paywall) return;
    setState({ ...state, paywall: null });
  };

  const onPlanLimitEvent = (event) => {
    openPaywall(event?.detail);
  };

  if (eventTarget && typeof eventTarget.addEventListener === 'function') {
    eventTarget.addEventListener(PLAN_LIMIT_EVENT, onPlanLimitEvent);
  }

  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    refresh,
    openPaywall,
    closePaywall,
    close: () => {
      closed = true;
      if (eventTarget && typeof eventTarget.removeEventListener === 'function') {
        eventTarget.removeEventListener(PLAN_LIMIT_EVENT, onPlanLimitEvent);
      }
      listeners.clear();
    }
  };
}
