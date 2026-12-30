// T-102f: 2-plan billing helpers, dynamic yearly savings, 402 scope/fair-use, API mock, and UI invariants.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { translations } from '../src/i18n/translations.js';
import { translateApiError } from '../src/lib/errors.js';
import {
  DEFAULT_PLANS,
  PLAN_LIMIT_EVENT,
  calcUsagePercent,
  calcYearlySavings,
  clonePlansResponse,
  createEntitlementsStore,
  defaultFreeEntitlements,
  formatBillingDate,
  formatPlanPriceVnd,
  formatUsageText,
  getPlanBadgeLabel,
  getPlanDisplayName,
  getPlanLimitMessage,
  getPricingBannerMode,
  getPricingPlanActionState,
  hasActivePaidSubscription,
  isCheckoutEnabled,
  isDayLocked,
  isMockPaymentDisabledError,
  isPlanLimitError,
  normalizeEntitlements,
  normalizePlanCode,
  normalizePlanLimitError,
  suggestedPlanForDays
} from '../src/lib/billing.js';
import {
  canUseLocalItineraryFallback,
  createGenerationSession,
  defaultTripForm,
  executeApproveConcept,
  executeConceptRequest
} from '../src/lib/tripFormLogic.js';

const readSrc = (rel) => readFileSync(new URL(`../src/${rel}`, import.meta.url), 'utf8');

function makeT(lang = 'vi') {
  const dict = translations[lang];
  return (key, vars = {}) => {
    let text = dict[key] ?? key;
    for (const [k, v] of Object.entries(vars)) {
      text = text.replaceAll(`{${k}}`, String(v));
    }
    return text;
  };
}

function createMemoryStorage() {
  const store = new Map();
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear()
  };
}

function createFakeEventTarget() {
  const map = new Map();
  return {
    addEventListener(type, fn) {
      if (!map.has(type)) map.set(type, new Set());
      map.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      map.get(type)?.delete(fn);
    },
    dispatchEvent(event) {
      for (const fn of map.get(event.type) || []) fn(event);
      return true;
    }
  };
}

globalThis.localStorage = createMemoryStorage();
const { api, ApiError, setUseBackend } = await import('../src/lib/api.js');

test('DEFAULT_PLANS defines exactly 2 plans (free, plus) synced with backend plans.json', () => {
  assert.deepEqual(
    DEFAULT_PLANS.map((p) => p.code),
    ['free', 'plus']
  );

  const [free, plus] = DEFAULT_PLANS;
  assert.deepEqual(free.limits, {
    ai_trips_per_month: 30,
    max_days: 14,
    swaps_per_trip: null,
    saved_trips: null,
    guest_ip_ai_trips_per_month: 90
  });
  assert.equal(free.features.pdf_export, true);
  assert.equal(free.features.offline, true);

  assert.deepEqual(plus.prices, {
    monthly: { amount_vnd: 99000, duration_days: 30 },
    yearly: { amount_vnd: 799000, duration_days: 365 }
  });
  assert.deepEqual(plus.limits, {
    ai_trips_per_month: 100,
    max_days: 14,
    swaps_per_trip: null,
    saved_trips: null
  });
});

test('calcYearlySavings derives savings dynamically from plan prices', () => {
  const plus = DEFAULT_PLANS[1];
  const savings = calcYearlySavings(plus.prices);
  assert.equal(savings.savedVnd, 389000);
  assert.equal(savings.percent, 33);
  assert.equal(savings.monthlyEquivalentVnd, 66583);

  const custom = calcYearlySavings({
    monthly: { amount_vnd: 100000 },
    yearly: { amount_vnd: 900000 }
  });
  assert.equal(custom.savedVnd, 300000);
  assert.equal(custom.percent, 25);
  assert.equal(custom.monthlyEquivalentVnd, 75000);

  assert.deepEqual(calcYearlySavings({}), {
    savedVnd: 0,
    percent: 0,
    monthlyEquivalentVnd: 0
  });
});

test('normalizePlanCode and normalizeEntitlements handle legacy pro and guest IP quota safely', () => {
  assert.equal(normalizePlanCode('free'), 'free');
  assert.equal(normalizePlanCode('plus'), 'plus');
  assert.equal(normalizePlanCode('pro'), 'plus');
  assert.equal(normalizePlanCode('PRO'), 'plus');
  assert.equal(normalizePlanCode(null), 'free');

  const legacyPro = normalizeEntitlements({
    plan: 'pro',
    plan_name_vi: 'Pro Nhóm',
    plan_name_en: 'Pro Group',
    subscription: { id: 'sub-old', plan_code: 'pro', status: 'active' }
  });
  assert.equal(legacyPro.plan, 'plus');
  assert.equal(legacyPro.plan_name_vi, 'Chất lượng cao');
  assert.equal(legacyPro.plan_name_en, 'High Quality');
  assert.equal(legacyPro.subscription.plan_code, 'plus');
  assert.equal(legacyPro.limits.max_days, 14);

  const guestMe = normalizeEntitlements({
    plan: 'free',
    limits: {
      ai_trips_per_month: 30,
      max_days: 7,
      swaps_per_trip: null,
      saved_trips: null,
      guest_ip_ai_trips_per_month: 90
    },
    usage: {
      ai_trips_per_month: 4,
      ai_trips_per_month_ip: 12,
      saved_trips: 1,
      period: '2026-12'
    }
  });
  assert.equal(guestMe.limits.guest_ip_ai_trips_per_month, 90);
  assert.equal(guestMe.usage.ai_trips_per_month_ip, 12);
});

test('normalizePlanLimitError preserves scope and allows upgrade_to: null for fair-use', () => {
  const ipLimit = normalizePlanLimitError({
    code: 'PLAN_LIMIT_REACHED',
    metric: 'ai_trips_per_month',
    scope: 'ip',
    limit: 30,
    used: 30,
    plan: 'free',
    upgrade_to: 'plus'
  });
  assert.deepEqual(ipLimit, {
    code: 'PLAN_LIMIT_REACHED',
    metric: 'ai_trips_per_month',
    scope: 'ip',
    limit: 30,
    used: 30,
    plan: 'free',
    upgrade_to: 'plus'
  });

  const plusFairUse = normalizePlanLimitError({
    detail: {
      code: 'PLAN_LIMIT_REACHED',
      metric: 'ai_trips_per_month',
      scope: 'user',
      limit: 100,
      used: 100,
      plan: 'plus',
      upgrade_to: null
    }
  });
  assert.equal(plusFairUse.scope, 'user');
  assert.equal(plusFairUse.plan, 'plus');
  assert.equal(plusFairUse.upgrade_to, null);

  assert.equal(normalizePlanLimitError({ code: 'OTHER' }), null);
  assert.equal(normalizePlanLimitError(null), null);
});

test('getPlanLimitMessage renders scope=ip, Plus fair-use, and standard metrics in vi and en', () => {
  const tVi = makeT('vi');
  const tEn = makeT('en');

  assert.equal(
    getPlanLimitMessage(
      {
        code: 'PLAN_LIMIT_REACHED',
        metric: 'ai_trips_per_month',
        scope: 'ip',
        used: 30,
        limit: 30,
        plan: 'free',
        upgrade_to: 'plus'
      },
      tVi,
      'vi'
    ),
    'Mạng này đã dùng hết lượt tạo lịch miễn phí tháng này. Đăng nhập để dùng lượt của riêng bạn.'
  );

  assert.equal(
    getPlanLimitMessage(
      {
        code: 'PLAN_LIMIT_REACHED',
        metric: 'ai_trips_per_month',
        scope: 'ip',
        used: 30,
        limit: 30,
        plan: 'free',
        upgrade_to: 'plus'
      },
      tEn,
      'en'
    ),
    'This network has used all free itinerary generations this month. Sign in to use your own personal quota.'
  );

  const fairUseVi = getPlanLimitMessage(
    {
      code: 'PLAN_LIMIT_REACHED',
      metric: 'ai_trips_per_month',
      scope: 'user',
      used: 100,
      limit: 100,
      plan: 'plus',
      upgrade_to: null
    },
    tVi,
    'vi'
  );
  assert.match(fairUseVi, /100\/100/);
  assert.match(fairUseVi, /Chất lượng cao/);

  const fairUseEn = getPlanLimitMessage(
    {
      code: 'PLAN_LIMIT_REACHED',
      metric: 'ai_trips_per_month',
      scope: 'user',
      used: 100,
      limit: 100,
      plan: 'plus',
      upgrade_to: null
    },
    tEn,
    'en'
  );
  assert.match(fairUseEn, /100\/100/);
  assert.match(fairUseEn, /fair-use/i);

  assert.match(
    getPlanLimitMessage(
      {
        code: 'PLAN_LIMIT_REACHED',
        metric: 'max_days',
        used: 10,
        limit: 7,
        plan: 'free',
        upgrade_to: 'plus'
      },
      tVi,
      'vi'
    ),
    /7 ngày.*10 ngày/
  );
});

test('isDayLocked, suggestedPlanForDays, price & usage formatters behave accurately', () => {
  assert.equal(isDayLocked(7, 7), false);
  assert.equal(isDayLocked(8, 7), true);
  assert.equal(isDayLocked(14, 14), false);
  assert.equal(isDayLocked(14, null), false);

  assert.equal(suggestedPlanForDays(8), 'plus');
  assert.equal(suggestedPlanForDays(14), 'plus');

  assert.equal(formatPlanPriceVnd(99000, 'vi'), '99.000đ');
  assert.equal(formatPlanPriceVnd(799000, 'vi'), '799.000đ');
  assert.equal(formatPlanPriceVnd(99000, 'en'), '₫99,000');

  assert.equal(calcUsagePercent(0, 10), 0);
  assert.equal(calcUsagePercent(5, 10), 50);
  assert.equal(calcUsagePercent(12, 10), 100);
  assert.equal(calcUsagePercent(5, null), 0);

  assert.equal(formatUsageText(10, 10, 'Không giới hạn'), '10/10');
  assert.equal(formatUsageText(4, null, 'Không giới hạn'), '4 · Không giới hạn');

  assert.equal(getPlanDisplayName('free', 'vi'), 'Đại Trà');
  assert.equal(getPlanDisplayName('plus', 'en'), 'High Quality');
  assert.equal(getPlanDisplayName('pro', 'vi'), 'Chất lượng cao');
  assert.equal(getPlanDisplayName('pro', 'en'), 'High Quality');
  assert.equal(getPlanBadgeLabel('free'), 'Đại Trà');
  assert.equal(getPlanBadgeLabel('plus'), 'Chất lượng cao');
  assert.equal(getPlanBadgeLabel('pro'), 'Chất lượng cao');
  assert.equal(getPlanBadgeLabel('free', 'en'), 'Standard');
  assert.equal(getPlanBadgeLabel('plus', 'en'), 'High Quality');

  assert.equal(formatBillingDate('2026-12-01T17:30:00', 'vi'), '02/12/2026');
  assert.equal(formatBillingDate('invalid', 'vi'), '—');
});

test('canUseLocalItineraryFallback returns false for HTTP 402 PLAN_LIMIT_REACHED', () => {
  const err = new ApiError('Plan limit reached', 'PLAN_LIMIT_REACHED', 402);
  err.planLimit = {
    code: 'PLAN_LIMIT_REACHED',
    metric: 'ai_trips_per_month',
    scope: 'session',
    limit: 10,
    used: 10,
    plan: 'free',
    upgrade_to: 'plus'
  };
  assert.equal(isPlanLimitError(err), true);
  assert.equal(canUseLocalItineraryFallback(err), false);
  assert.equal(canUseLocalItineraryFallback(new ApiError('down', 'AI_UNAVAILABLE', 503)), true);
});

test('billing API works cleanly in mock mode and rejects legacy trip_pass checkout', async () => {
  globalThis.localStorage.clear();
  setUseBackend(false);
  try {
    const plansRes = await api.getBillingPlans();
    assert.equal(plansRes.is_mock, true);
    assert.equal(plansRes.checkout_enabled, true);
    assert.equal(plansRes.plans.length, 2);
    assert.deepEqual(
      plansRes.plans.map((p) => p.code),
      ['free', 'plus']
    );

    const me = await api.getBillingMe();
    assert.equal(me.plan, 'free');
    assert.equal(me.checkout_enabled, false);
    assert.deepEqual(me.limits, {
      ai_trips_per_month: 30,
      max_days: 14,
      swaps_per_trip: null,
      saved_trips: null,
      guest_ip_ai_trips_per_month: 90
    });
    assert.equal(me.usage.ai_trips_per_month, 0);
    assert.equal(me.usage.ai_trips_per_month_ip, 0);

    await assert.rejects(
      () => api.createBillingCheckout({ plan_code: 'plus', billing: 'trip_pass' }),
      (err) => err instanceof ApiError && err.status === 422 && err.code === 'BILLING_INVALID_PLAN'
    );

    await assert.rejects(
      () => api.createBillingCheckout({ plan_code: 'pro', billing: 'monthly' }),
      (err) => err instanceof ApiError && err.status === 422 && err.code === 'BILLING_INVALID_PLAN'
    );

    const checkout = await api.createBillingCheckout({ plan_code: 'plus', billing: 'yearly' });
    assert.equal(checkout.amount_vnd, 799000);
    assert.equal(checkout.status, 'pending');
    assert.ok(checkout.checkout_url.startsWith('/billing/checkout/'));

    const detail = await api.getBillingPayment(checkout.payment_id);
    assert.equal(detail.plan_name_vi, 'Chất lượng cao');
    assert.equal(detail.duration_days, 365);

    const completed = await api.completeMockPayment(checkout.payment_id, 'success');
    assert.equal(completed.plan, 'plus');
    assert.equal(completed.payment.status, 'paid');

    const history = await api.getBillingPayments();
    assert.equal(history.total, 1);
    assert.equal(history.payments[0].status, 'paid');
  } finally {
    setUseBackend(null);
  }
});

test('HTTP 402 PLAN_LIMIT_REACHED from AI and Trips APIs throws ApiError and dispatches hcmc-plan-limit', async () => {
  globalThis.localStorage.clear();
  setUseBackend(true);

  const originalFetch = globalThis.fetch;
  const originalWindow = globalThis.window;
  const events = [];
  const fakeWindow = createFakeEventTarget();
  fakeWindow.localStorage = globalThis.localStorage;
  fakeWindow.addEventListener(PLAN_LIMIT_EVENT, (ev) => events.push(ev.detail));
  globalThis.window = fakeWindow;

  const capturedHeaders = [];
  globalThis.fetch = async (url, options = {}) => {
    capturedHeaders.push({ url: String(url), headers: options.headers || {} });
    if (String(url).includes('/api/v1/billing/checkout')) {
      return {
        ok: true,
        status: 201,
        json: async () => ({
          payment_id: 'pay-1',
          checkout_url: '/billing/checkout/pay-1',
          status: 'pending',
          plan_code: 'plus',
          billing: 'monthly',
          amount_vnd: 99000,
          provider: 'mock'
        })
      };
    }
    return {
      ok: false,
      status: 402,
      json: async () => ({
        code: 'PLAN_LIMIT_REACHED',
        metric: String(url).includes('/ai/') ? 'ai_trips_per_month' : 'saved_trips',
        scope: 'ip',
        limit: 30,
        used: 30,
        plan: 'free',
        upgrade_to: 'plus'
      })
    };
  };

  try {
    await assert.rejects(
      () => api.suggestTripConcept({ days: 2 }),
      (err) =>
        err instanceof ApiError &&
        err.status === 402 &&
        err.code === 'PLAN_LIMIT_REACHED' &&
        err.planLimit.metric === 'ai_trips_per_month' &&
        err.planLimit.scope === 'ip'
    );

    await assert.rejects(
      () => api.createTrip({ days: 2 }),
      (err) =>
        err instanceof ApiError &&
        err.status === 402 &&
        err.code === 'PLAN_LIMIT_REACHED' &&
        err.planLimit.metric === 'saved_trips'
    );

    assert.equal(events.length, 2);
    assert.deepEqual(
      events.map((e) => e.metric),
      ['ai_trips_per_month', 'saved_trips']
    );

    await api.createBillingCheckout({
      plan_code: 'plus',
      billing: 'monthly',
      idempotencyKey: 'idem-fixed-123'
    });
    const checkoutCall = capturedHeaders.at(-1);
    assert.equal(checkoutCall.headers['Idempotency-Key'], 'idem-fixed-123');
    assert.ok(checkoutCall.headers['x-session-id']);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
    setUseBackend(null);
  }
});

test('createEntitlementsStore: Free fallback in mock mode, opens paywall on event, refreshes after upgrade', async () => {
  let mockCalls = 0;
  const offlineStore = createEntitlementsStore(
    {
      getBillingMe: async () => {
        mockCalls += 1;
        return defaultFreeEntitlements();
      }
    },
    { enabled: false }
  );
  await offlineStore.refresh();
  assert.equal(mockCalls, 0);
  assert.equal(offlineStore.getState().plan, 'free');
  assert.equal(offlineStore.getState().limits.max_days, 14);
  assert.equal(offlineStore.getState().checkout_enabled, false);
  offlineStore.close();

  const target = createFakeEventTarget();
  let current = defaultFreeEntitlements();
  const store = createEntitlementsStore(
    {
      getBillingMe: async () => current
    },
    { enabled: true, eventTarget: target }
  );

  await store.refresh();
  assert.equal(store.getState().plan, 'free');
  assert.equal(store.getState().paywall, null);

  target.dispatchEvent(
    new CustomEvent(PLAN_LIMIT_EVENT, {
      detail: {
        code: 'PLAN_LIMIT_REACHED',
        metric: 'ai_trips_per_month',
        scope: 'ip',
        limit: 30,
        used: 30,
        plan: 'free',
        upgrade_to: 'plus'
      }
    })
  );
  assert.equal(store.getState().paywall?.scope, 'ip');
  assert.equal(store.getState().paywall?.used, 30);

  store.closePaywall();
  assert.equal(store.getState().paywall, null);

  current = normalizeEntitlements({
    plan: 'plus',
    plan_name_vi: 'Chất lượng cao',
    plan_name_en: 'High Quality',
    subscription: {
      id: 'sub-1',
      plan_code: 'plus',
      status: 'active',
      started_at: '2026-12-01T00:00:00',
      expires_at: '2026-12-31T00:00:00',
      payment_id: 'pay-1'
    },
    limits: { ai_trips_per_month: 100, max_days: 14, swaps_per_trip: null, saved_trips: null },
    usage: { ai_trips_per_month: 1, saved_trips: 2, period: '2026-12' }
  });
  await store.refresh();
  assert.equal(store.getState().plan, 'plus');
  assert.equal(store.getState().limits.max_days, 14);
  assert.equal(store.getState().limits.saved_trips, null);
  store.close();
});

test('billing UI wiring keeps editorial tokens (zero slate-/brand-, zero trip_pass) and a11y invariants', () => {
  const noLegacyStyleFiles = [
    'pages/PricingPage.jsx',
    'pages/BillingCheckoutPage.jsx',
    'components/PaywallModal.jsx'
  ];
  for (const rel of noLegacyStyleFiles) {
    const src = readSrc(rel);
    assert.equal(/\b(?:slate|brand)-/.test(src), false, `legacy slate-/brand- found in ${rel}`);
    assert.equal(src.includes('transition-all'), false, `transition-all found in ${rel}`);
    assert.equal(src.includes('transition-[width]'), false, `transition-[width] found in ${rel}`);
  }

  const noTripPassFiles = ['pages/PricingPage.jsx', 'components/PaywallModal.jsx', 'lib/billing.js'];
  for (const rel of noTripPassFiles) {
    const src = readSrc(rel);
    assert.equal(src.includes('trip_pass'), false, `trip_pass found in ${rel}`);
  }

  const extraCheckedFiles = ['pages/SettingsPage.jsx', 'components/SiteHeader.jsx'];
  for (const rel of extraCheckedFiles) {
    const src = readSrc(rel);
    assert.equal(src.includes('transition-all'), false, `transition-all found in ${rel}`);
    assert.equal(src.includes('transition-[width]'), false, `transition-[width] found in ${rel}`);
  }

  const app = readSrc('App.jsx');
  assert.ok(app.includes('<EntitlementsProvider>'));
  assert.ok(app.includes('<PaywallModal />'));
  assert.ok(app.includes('<WelcomeAuthPrompt />'));
  assert.ok(app.includes('path="/pricing"'));
  assert.ok(app.includes('path="/billing/checkout/:paymentId"'));
});

test('merge regression: 402 PLAN_LIMIT_REACHED skips fallback and abort in executeConceptRequest / executeApproveConcept', async () => {
  const err402 = new ApiError('Plan limit reached', 'PLAN_LIMIT_REACHED', 402);
  err402.planLimit = {
    code: 'PLAN_LIMIT_REACHED',
    metric: 'ai_trips_per_month',
    scope: 'ip',
    limit: 30,
    used: 30,
    plan: 'free',
    upgrade_to: 'plus'
  };
  const abortErr = Object.assign(new Error('Aborted'), { name: 'AbortError', code: 'REQUEST_ABORTED' });

  assert.equal(canUseLocalItineraryFallback(err402), false);
  assert.equal(canUseLocalItineraryFallback(abortErr), false);

  const session = createGenerationSession();
  let fallbackCalls = 0;
  let conceptError = null;
  let conceptFinally = 0;
  const conceptResult = await executeConceptRequest({
    session,
    tripRequest: { days: 2 },
    suggestTripConcept: async () => {
      throw err402;
    },
    onFallbackConcept: () => {
      fallbackCalls += 1;
      return { source: 'fallback' };
    },
    onError: (e) => {
      conceptError = e;
    },
    onFinally: () => {
      conceptFinally += 1;
    }
  });
  assert.equal(conceptResult.cancelled, false);
  assert.equal(fallbackCalls, 0);
  assert.equal(conceptError, err402);
  assert.equal(conceptFinally, 1);

  let createTripCalls = 0;
  let approveError = null;
  let approveFinally = 0;
  const approveResult = await executeApproveConcept({
    session,
    pendingTrip: { ...defaultTripForm(), districts: ['Quận 1'], preferences: ['food'] },
    concept: { summary: 'Test', source: 'gemini' },
    generateAiItinerary: async () => {
      throw err402;
    },
    createTrip: async () => {
      createTripCalls += 1;
      return { id: 'should-not-create' };
    },
    onError: (e) => {
      approveError = e;
    },
    onFinally: () => {
      approveFinally += 1;
    }
  });
  assert.equal(approveResult.cancelled, false);
  assert.equal(createTripCalls, 0);
  assert.equal(approveError, err402);
  assert.equal(approveFinally, 1);
});

test('T-150: checkout_enabled=false disables paid upgrade without checkout call; missing field defaults to enabled', () => {
  const defaultCatalog = clonePlansResponse();
  assert.equal(defaultCatalog.checkout_enabled, true);
  assert.equal(isCheckoutEnabled(defaultCatalog), true);

  // Legacy API missing checkout_enabled field -> treated as enabled (true).
  const legacyCatalog = { plans: DEFAULT_PLANS, is_mock: true };
  assert.equal(isCheckoutEnabled(legacyCatalog), true);
  assert.equal(isCheckoutEnabled(null), true);
  assert.equal(getPricingBannerMode(legacyCatalog), 'mock');
  assert.equal(getPricingBannerMode(legacyCatalog, { loading: true }), 'none');

  // checkout_enabled: false -> neutral banner, paid upgrade disabled, free & current unchanged.
  const disabledCatalog = { plans: DEFAULT_PLANS, is_mock: true, checkout_enabled: false };
  assert.equal(isCheckoutEnabled(disabledCatalog), false);
  assert.equal(getPricingBannerMode(disabledCatalog), 'checkout_disabled');
  assert.equal(
    getPricingBannerMode({ plans: DEFAULT_PLANS, is_mock: false, checkout_enabled: false }),
    'checkout_disabled'
  );
  assert.equal(
    getPricingBannerMode({ plans: DEFAULT_PLANS, is_mock: false, checkout_enabled: true }),
    'none'
  );

  assert.deepEqual(
    getPricingPlanActionState({ planCode: 'plus', isCurrent: false, checkoutEnabled: false }),
    { kind: 'checkout_disabled', disabled: true, canCheckout: false }
  );
  assert.deepEqual(
    getPricingPlanActionState({ planCode: 'plus', isCurrent: true, checkoutEnabled: false }),
    { kind: 'paid_current', disabled: true, canCheckout: false }
  );
  assert.deepEqual(
    getPricingPlanActionState({ planCode: 'free', isCurrent: false, checkoutEnabled: false }),
    { kind: 'free_plan_trip', disabled: false, canCheckout: false }
  );
  assert.deepEqual(
    getPricingPlanActionState({ planCode: 'free', isCurrent: true, checkoutEnabled: false }),
    { kind: 'free_current', disabled: true, canCheckout: false }
  );

  // Enabled (or missing checkout_enabled) keeps normal upgrade flow.
  assert.deepEqual(
    getPricingPlanActionState({
      planCode: 'plus',
      isCurrent: false,
      checkoutEnabled: isCheckoutEnabled(legacyCatalog)
    }),
    { kind: 'upgrade', disabled: false, isBusy: false, canCheckout: true }
  );
});

test('T-150: HTTP 403 MOCK_PAYMENT_DISABLED parses cleanly, translates in all 5 locales, and wires Pricing/Checkout UI', async () => {
  globalThis.localStorage.clear();
  setUseBackend(true);
  const originalFetch = globalThis.fetch;

  globalThis.fetch = async () => ({
    ok: false,
    status: 403,
    json: async () => ({ detail: 'MOCK_PAYMENT_DISABLED' })
  });

  try {
    let checkoutErr = null;
    await assert.rejects(
      () => api.createBillingCheckout({ plan_code: 'plus', billing: 'monthly' }),
      (err) => {
        checkoutErr = err;
        return err instanceof ApiError && err.status === 403 && err.code === 'MOCK_PAYMENT_DISABLED';
      }
    );
    assert.equal(isMockPaymentDisabledError(checkoutErr), true);

    let completeErr = null;
    await assert.rejects(
      () => api.completeMockPayment('pay-disabled-1', 'success'),
      (err) => {
        completeErr = err;
        return err instanceof ApiError && err.status === 403 && err.code === 'MOCK_PAYMENT_DISABLED';
      }
    );
    assert.equal(isMockPaymentDisabledError(completeErr), true);
    assert.equal(isMockPaymentDisabledError(new ApiError('Other', 'OTHER', 403)), false);

    // Check translations in all 5 locales (vi, en, zh, ko, ja) + zero mock/simulated jargon in user banner/CTA.
    const dicts = {
      vi: translations.vi,
      en: translations.en,
      zh: (await import('../src/i18n/locales/zh.js')).default,
      ko: (await import('../src/i18n/locales/ko.js')).default,
      ja: (await import('../src/i18n/locales/ja.js')).default
    };
    const mockJargonRe = /mock|giả lập|simulated|模拟|모의|模擬/i;
    for (const [code, dict] of Object.entries(dicts)) {
      const t = (key) => dict[key] ?? key;
      const errText = translateApiError(t, completeErr);
      assert.notEqual(errText, 'error.MOCK_PAYMENT_DISABLED', `missing error.MOCK_PAYMENT_DISABLED in ${code}`);
      assert.notEqual(errText, dict['error.default'], `fell back to default error in ${code}`);

      for (const key of [
        'billing.pricing.checkoutDisabledCta',
        'billing.pricing.checkoutDisabledTitle',
        'billing.pricing.checkoutDisabledBody'
      ]) {
        assert.ok(dict[key] && dict[key].trim().length > 0, `missing ${key} in ${code}`);
        assert.equal(
          mockJargonRe.test(dict[key]),
          false,
          `${code}["${key}"] must not expose mock/simulated wording to end users: ${dict[key]}`
        );
      }
    }
    assert.equal(translations.vi['billing.pricing.checkoutDisabledCta'], 'Thanh toán chưa mở');
  } finally {
    globalThis.fetch = originalFetch;
    setUseBackend(null);
  }

  // PricingPage.jsx & BillingCheckoutPage.jsx a11y + guard invariants.
  const pricingSrc = readSrc('pages/PricingPage.jsx');
  assert.ok(pricingSrc.includes('catalog?.checkout_enabled !== false'));
  assert.ok(pricingSrc.includes('if (!checkoutEnabled) return;'));
  assert.ok(pricingSrc.includes('aria-disabled="true"'));
  assert.ok(pricingSrc.includes('aria-describedby={checkoutDisabledNoticeId}'));
  assert.ok(pricingSrc.includes('id={checkoutDisabledNoticeId}'));
  assert.ok(pricingSrc.includes('role="status"'));
  assert.ok(pricingSrc.includes("t('billing.pricing.checkoutDisabledCta')"));

  const checkoutSrc = readSrc('pages/BillingCheckoutPage.jsx');
  assert.ok(checkoutSrc.includes('isMockPaymentDisabledError(error)'));
  assert.ok(checkoutSrc.includes('setCheckoutDisabled(true)'));
  assert.ok(checkoutSrc.includes("t('error.MOCK_PAYMENT_DISABLED')"));
  assert.ok(checkoutSrc.includes('to="/pricing"'));
  assert.ok(checkoutSrc.includes('setLoading(false)'));
  assert.ok(checkoutSrc.includes('setSubmitting(null)'));
});

test('plan data and billing copy advertise no group planning in all five locales', async () => {
  const groupClaim = /group|members?|nhóm|thành viên|团队|团体|グループ|団体|공동|단체|그룹/i;
  const catalog = JSON.parse(readFileSync(
    new URL('../../server/app/core/data/plans.json', import.meta.url), 'utf8'
  ));
  for (const plans of [catalog.plans, DEFAULT_PLANS]) {
    assert.doesNotMatch(JSON.stringify(plans), groupClaim);
  }
  for (const locale of ['vi', 'en', 'zh', 'ja', 'ko']) {
    const dict = translations[locale] ?? (await import(`../src/i18n/locales/${locale}.js`)).default;
    assert.ok(dict['billing.plan.plus.tagline'], locale);
    for (const [key, value] of Object.entries(dict)) {
      if (key.startsWith('billing.')) assert.doesNotMatch(value, groupClaim, `${locale} ${key}`);
    }
  }
});

test('paid pricing card omits the popularity claim in all five languages', async () => {
  for (const locale of ['vi', 'en', 'zh', 'ja', 'ko']) {
    const dict = translations[locale] ?? (await import(`../src/i18n/locales/${locale}.js`)).default;
    assert.equal(Object.hasOwn(dict, 'billing.pricing.popular'), false, locale);
  }
  assert.doesNotMatch(readSrc('pages/PricingPage.jsx'), /billing\.pricing\.popular/);
});

test('T-274: checkout_enabled defaults to false when missing or errored, and free-mode copy omits upgrade prompts across all 5 locales', async () => {
  // Missing / non-boolean checkout_enabled -> hidden (false).
  assert.equal(defaultFreeEntitlements().checkout_enabled, false);
  assert.equal(normalizeEntitlements({ plan: 'free' }).checkout_enabled, false);
  assert.equal(normalizeEntitlements({ plan: 'free', checkout_enabled: 'true' }).checkout_enabled, false);
  assert.equal(normalizeEntitlements({ plan: 'free', checkout_enabled: false }).checkout_enabled, false);
  assert.equal(normalizeEntitlements({ plan: 'free', checkout_enabled: true }).checkout_enabled, true);

  // Active paid subscription helper.
  assert.equal(hasActivePaidSubscription({ plan: 'free', subscription: null }), false);
  assert.equal(hasActivePaidSubscription({ plan: 'plus', subscription: null }), false);
  assert.equal(
    hasActivePaidSubscription({
      plan: 'plus',
      subscription: { id: 'sub-1', plan_code: 'plus', status: 'active', expires_at: '2027-01-30T00:00:00Z' }
    }),
    true
  );

  // Store starts hidden while loading and stays hidden when /billing/me fails (500).
  let shouldFail = true;
  let serverCheckoutEnabled = true;
  const store = createEntitlementsStore(
    {
      getBillingMe: async () => {
        if (shouldFail) throw new Error('HTTP 500');
        return { ...defaultFreeEntitlements(), checkout_enabled: serverCheckoutEnabled };
      }
    },
    { enabled: true }
  );
  assert.equal(store.getState().loading, true);
  assert.equal(store.getState().checkout_enabled, false);

  await store.refresh();
  assert.equal(store.getState().loading, false);
  assert.equal(store.getState().checkout_enabled, false);
  assert.ok(store.getState().error);

  shouldFail = false;
  await store.refresh();
  assert.equal(store.getState().checkout_enabled, true);

  // A later network blip must not hide the checkout someone is in the middle of.
  shouldFail = true;
  await store.refresh();
  assert.ok(store.getState().error);
  assert.equal(store.getState().checkout_enabled, true);

  shouldFail = false;
  serverCheckoutEnabled = false;
  await store.refresh();
  assert.equal(store.getState().checkout_enabled, false);
  store.close();

  // Free-mode copy across all 5 locales must never mention upgrade, plan, or pricing.
  const upgradeOrPlanRe =
    /nâng cấp|bảng giá|gói|upgrade|pricing|\bplan\b|升级|套餐|アップグレード|プラン|업그레이드|요금제/i;
  const sevenDayRe = /\b7\s*(?:ngày|days?|天|日間|일)/i;

  const catalog = JSON.parse(
    readFileSync(new URL('../../server/app/core/data/plans.json', import.meta.url), 'utf8')
  );
  assert.equal(catalog.plans[0].limits.max_days, 14);
  assert.doesNotMatch(JSON.stringify(catalog.plans), sevenDayRe);
  assert.doesNotMatch(JSON.stringify(DEFAULT_PLANS), sevenDayRe);

  const freeModeKeys = [
    'quick.group.account',
    'quick.group.accountDesc',
    'quick.guestHintFree',
    'form.validation.days_locked_free',
    'error.PLAN_LIMIT_REACHED_FREE',
    'billing.settings.usageTitle',
    'billing.paywall.freeTitle',
    'billing.paywall.free.defaultBody',
    'billing.paywall.free.aiTrips',
    'billing.paywall.free.maxDays',
    'billing.paywall.free.resetHint',
    'billing.paywall.scope.ip'
  ];

  for (const locale of ['vi', 'en', 'zh', 'ja', 'ko']) {
    const dict = translations[locale] ?? (await import(`../src/i18n/locales/${locale}.js`)).default;
    const tLoc = (key, vars = {}) => {
      let text = dict[key] ?? key;
      for (const [k, v] of Object.entries(vars)) text = text.replaceAll(`{${k}}`, String(v));
      return text;
    };

    for (const key of freeModeKeys) {
      assert.ok(dict[key] && dict[key].trim().length > 0, `${locale} missing ${key}`);
      assert.doesNotMatch(dict[key], upgradeOrPlanRe, `${locale}["${key}"] leaked upgrade/plan wording: ${dict[key]}`);
    }

    for (const key of ['billing.plan.free.tagline', 'billing.pricing.subtitle', 'billing.pricing.trustBody']) {
      assert.doesNotMatch(dict[key], sevenDayRe, `${locale}["${key}"] still mentions 7 days: ${dict[key]}`);
    }

    const freePaywallMsg = getPlanLimitMessage(
      {
        code: 'PLAN_LIMIT_REACHED',
        metric: 'ai_trips_per_month',
        scope: 'user',
        used: 30,
        limit: 30,
        plan: 'free',
        upgrade_to: 'plus'
      },
      tLoc,
      locale,
      { checkoutEnabled: false }
    );
    assert.match(freePaywallMsg, /30\/30/);
    assert.doesNotMatch(freePaywallMsg, upgradeOrPlanRe);

    const freeApiErr = translateApiError(
      tLoc,
      new ApiError('Plan limit reached', 'PLAN_LIMIT_REACHED', 402),
      { checkoutEnabled: false }
    );
    assert.equal(freeApiErr, dict['error.PLAN_LIMIT_REACHED_FREE']);
    assert.doesNotMatch(freeApiErr, upgradeOrPlanRe);
  }
});
