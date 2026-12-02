// Pure billing helpers, mock plan definitions (synced with server/app/core/data/plans.json),
// 402 PLAN_LIMIT_REACHED normalization, and Entitlements external store.

export const PLAN_LIMIT_EVENT = 'hcmc-plan-limit';

export const DEFAULT_PLANS = [
  {
    code: 'free',
    name_vi: 'Miễn phí',
    name_en: 'Free',
    tagline_vi: 'Trải nghiệm lập lịch AI cơ bản cho chuyến đi ngắn ngày',
    tagline_en: 'Essential AI itinerary planning for short city trips',
    prices: {},
    max_members: 1,
    limits: {
      ai_trips_per_month: 2,
      max_days: 2,
      swaps_per_trip: 3,
      saved_trips: 2
    },
    features: {
      adaptive_rain_budget: false,
      pdf_export: false,
      offline: false,
      group_trips: false,
      ai_chat_quota: 0,
      no_ads: false,
      share_without_badge: false
    }
  },
  {
    code: 'plus',
    name_vi: 'Plus',
    name_en: 'Plus',
    tagline_vi: 'Vé chuyến 30 ngày cho lịch trình trọn vẹn đến 7 ngày',
    tagline_en: '30-day trip pass for full itineraries up to 7 days',
    prices: {
      trip_pass: {
        amount_vnd: 49000,
        duration_days: 30
      }
    },
    max_members: 1,
    limits: {
      ai_trips_per_month: 10,
      max_days: 7,
      swaps_per_trip: null,
      saved_trips: null
    },
    features: {
      adaptive_rain_budget: true,
      pdf_export: true,
      offline: true,
      group_trips: false,
      ai_chat_quota: 20,
      no_ads: true,
      share_without_badge: true
    }
  },
  {
    code: 'pro',
    name_vi: 'Pro Nhóm',
    name_en: 'Pro Group',
    tagline_vi: 'Lập lịch nhóm tối đa 6 người, không giới hạn lưu và đổi điểm',
    tagline_en: 'Group planning up to 6 members with unlimited saves and swaps',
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
    max_members: 6,
    limits: {
      ai_trips_per_month: 100,
      max_days: 14,
      swaps_per_trip: null,
      saved_trips: null
    },
    features: {
      adaptive_rain_budget: true,
      pdf_export: true,
      offline: true,
      group_trips: true,
      ai_chat_quota: null,
      no_ads: true,
      share_without_badge: true
    }
  }
];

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
    is_mock: true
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
      saved_trips: 0,
      period: now.toISOString().slice(0, 7)
    }
  };
}

export function normalizeEntitlements(raw) {
  const fallback = defaultFreeEntitlements();
  if (!raw || typeof raw !== 'object') return fallback;
  const plan = typeof raw.plan === 'string' && raw.plan.trim() ? raw.plan.trim().toLowerCase() : 'free';
  const def = DEFAULT_PLANS.find((item) => item.code === plan) || DEFAULT_PLANS[0];
  return {
    plan,
    plan_name_vi: raw.plan_name_vi || def.name_vi,
    plan_name_en: raw.plan_name_en || def.name_en,
    subscription: raw.subscription && typeof raw.subscription === 'object' ? { ...raw.subscription } : null,
    limits: {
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
    },
    features: {
      ...def.features,
      ...(raw.features && typeof raw.features === 'object' ? raw.features : {})
    },
    usage: {
      ai_trips_per_month: Math.max(0, Number(raw.usage?.ai_trips_per_month) || 0),
      saved_trips: Math.max(0, Number(raw.usage?.saved_trips) || 0),
      period: String(raw.usage?.period || fallback.usage.period)
    }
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
  return {
    code: 'PLAN_LIMIT_REACHED',
    metric: typeof candidate.metric === 'string' && candidate.metric ? candidate.metric : 'ai_trips_per_month',
    limit: Number.isFinite(limitNum) ? limitNum : null,
    used: Number.isFinite(usedNum) ? usedNum : null,
    plan: typeof candidate.plan === 'string' && candidate.plan ? candidate.plan.toLowerCase() : 'free',
    upgrade_to: candidate.upgrade_to === 'pro' ? 'pro' : 'plus'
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

export function suggestedPlanForDays(days) {
  return Number(days) > 7 ? 'pro' : 'plus';
}

export function formatPlanPriceVnd(amountVnd, lang = 'vi') {
  const amount = Math.max(0, Math.round(Number(amountVnd) || 0));
  const formatted = new Intl.NumberFormat(lang === 'vi' ? 'vi-VN' : 'en-US').format(amount);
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
  if (fallback) {
    if (lang === 'vi' && fallback.plan_name_vi) return fallback.plan_name_vi;
    if (lang !== 'vi' && fallback.plan_name_en) return fallback.plan_name_en;
  }
  const normalized = String(planCode || 'free').toLowerCase();
  const found = DEFAULT_PLANS.find((item) => item.code === normalized) || DEFAULT_PLANS[0];
  return lang === 'vi' ? found.name_vi : found.name_en;
}

export function getPlanBadgeLabel(planCode) {
  const normalized = String(planCode || 'free').toLowerCase();
  if (normalized === 'pro') return 'Pro';
  if (normalized === 'plus') return 'Plus';
  return 'Free';
}

export function getPlanLimitMessage(planLimit, t, lang = 'vi') {
  const info = normalizePlanLimitError(planLimit);
  if (!info) return t('billing.paywall.defaultBody');
  const planName = getPlanDisplayName(info.plan, lang);
  const upgradePlan = getPlanDisplayName(info.upgrade_to, lang);
  const used = info.used ?? 0;
  const limit = info.limit ?? 0;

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
  return new Intl.DateTimeFormat(lang === 'vi' ? 'vi-VN' : 'en-US', {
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
        ...state,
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
