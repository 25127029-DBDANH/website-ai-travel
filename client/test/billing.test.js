// T-101b: G1 billing helpers, 402 PLAN_LIMIT_REACHED handling, API client, and EntitlementsStore.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { translations } from '../src/i18n/translations.js';
import {
  DEFAULT_PLANS,
  PLAN_LIMIT_EVENT,
  calcUsagePercent,
  createEntitlementsStore,
  defaultFreeEntitlements,
  formatBillingDate,
  formatPlanPriceVnd,
  formatUsageText,
  getPlanBadgeLabel,
  getPlanDisplayName,
  getPlanLimitMessage,
  isDayLocked,
  isPlanLimitError,
  normalizeEntitlements,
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

test('normalizePlanLimitError parses top-level and nested detail payloads', () => {
  const top = normalizePlanLimitError({
    code: 'PLAN_LIMIT_REACHED',
    metric: 'ai_trips_per_month',
    limit: 2,
    used: 2,
    plan: 'free',
    upgrade_to: 'plus'
  });
  assert.deepEqual(top, {
    code: 'PLAN_LIMIT_REACHED',
    metric: 'ai_trips_per_month',
    limit: 2,
    used: 2,
    plan: 'free',
    upgrade_to: 'plus'
  });

  const nested = normalizePlanLimitError({
    detail: {
      code: 'PLAN_LIMIT_REACHED',
      metric: 'max_days',
      limit: 7,
      used: 10,
      plan: 'plus',
      upgrade_to: 'pro'
    }
  });
  assert.equal(nested.metric, 'max_days');
  assert.equal(nested.upgrade_to, 'pro');
  assert.equal(nested.used, 10);

  assert.equal(normalizePlanLimitError({ code: 'OTHER' }), null);
  assert.equal(normalizePlanLimitError(null), null);
});

test('getPlanLimitMessage renders all 4 metrics clearly in vi and en', () => {
  const tVi = makeT('vi');
  const tEn = makeT('en');

  assert.match(
    getPlanLimitMessage(
      { code: 'PLAN_LIMIT_REACHED', metric: 'ai_trips_per_month', used: 2, limit: 2, plan: 'free', upgrade_to: 'plus' },
      tVi,
      'vi'
    ),
    /2\/2.*AI/
  );
  assert.match(
    getPlanLimitMessage(
      { code: 'PLAN_LIMIT_REACHED', metric: 'max_days', used: 5, limit: 2, plan: 'free', upgrade_to: 'plus' },
      tVi,
      'vi'
    ),
    /2 ngày.*5 ngày/
  );
  assert.match(
    getPlanLimitMessage(
      { code: 'PLAN_LIMIT_REACHED', metric: 'swaps_per_trip', used: 3, limit: 3, plan: 'free', upgrade_to: 'plus' },
      tEn,
      'en'
    ),
    /3\/3.*swaps/i
  );
  assert.match(
    getPlanLimitMessage(
      { code: 'PLAN_LIMIT_REACHED', metric: 'saved_trips', used: 2, limit: 2, plan: 'free', upgrade_to: 'plus' },
      tEn,
      'en'
    ),
    /2\/2.*trips/i
  );
});

test('isDayLocked, suggestedPlanForDays, price & usage formatters behave accurately', () => {
  assert.equal(isDayLocked(2, 2), false);
  assert.equal(isDayLocked(3, 2), true);
  assert.equal(isDayLocked(5, 7), false);
  assert.equal(isDayLocked(8, 7), true);
  assert.equal(isDayLocked(14, null), false);

  assert.equal(suggestedPlanForDays(3), 'plus');
  assert.equal(suggestedPlanForDays(7), 'plus');
  assert.equal(suggestedPlanForDays(8), 'pro');

  assert.equal(formatPlanPriceVnd(49000, 'vi'), '49.000đ');
  assert.equal(formatPlanPriceVnd(799000, 'vi'), '799.000đ');
  assert.equal(formatPlanPriceVnd(99000, 'en'), '₫99,000');

  assert.equal(calcUsagePercent(0, 2), 0);
  assert.equal(calcUsagePercent(1, 2), 50);
  assert.equal(calcUsagePercent(3, 2), 100);
  assert.equal(calcUsagePercent(5, null), 0);

  assert.equal(formatUsageText(2, 2, 'Không giới hạn'), '2/2');
  assert.equal(formatUsageText(4, null, 'Không giới hạn'), '4 · Không giới hạn');

  assert.equal(getPlanDisplayName('free', 'vi'), 'Miễn phí');
  assert.equal(getPlanDisplayName('pro', 'en'), 'Pro Group');
  assert.equal(getPlanBadgeLabel('free'), 'Free');
  assert.equal(getPlanBadgeLabel('plus'), 'Plus');
  assert.equal(getPlanBadgeLabel('pro'), 'Pro');

  assert.equal(formatBillingDate('2026-12-01T17:30:00', 'vi'), '02/12/2026');
  assert.equal(formatBillingDate('invalid', 'vi'), '—');
});

test('canUseLocalItineraryFallback returns false for HTTP 402 PLAN_LIMIT_REACHED', () => {
  const err = new ApiError('Plan limit reached', 'PLAN_LIMIT_REACHED', 402);
  err.planLimit = { code: 'PLAN_LIMIT_REACHED', metric: 'ai_trips_per_month', limit: 2, used: 2, plan: 'free', upgrade_to: 'plus' };
  assert.equal(isPlanLimitError(err), true);
  assert.equal(canUseLocalItineraryFallback(err), false);
  assert.equal(canUseLocalItineraryFallback(new ApiError('down', 'AI_UNAVAILABLE', 503)), true);
});

test('billing API works cleanly in mock mode (VITE_USE_BACKEND=false)', async () => {
  globalThis.localStorage.clear();
  setUseBackend(false);
  try {
    const plansRes = await api.getBillingPlans();
    assert.equal(plansRes.is_mock, true);
    assert.equal(plansRes.plans.length, 3);
    assert.deepEqual(
      plansRes.plans.map((p) => p.code),
      DEFAULT_PLANS.map((p) => p.code)
    );

    const me = await api.getBillingMe();
    assert.equal(me.plan, 'free');
    assert.deepEqual(me.limits, {
      ai_trips_per_month: 2,
      max_days: 2,
      swaps_per_trip: 3,
      saved_trips: 2
    });
    assert.equal(me.usage.ai_trips_per_month, 0);
    assert.equal(me.usage.saved_trips, 0);

    const checkout = await api.createBillingCheckout({ plan_code: 'plus', billing: 'trip_pass' });
    assert.equal(checkout.amount_vnd, 49000);
    assert.equal(checkout.status, 'pending');
    assert.ok(checkout.checkout_url.startsWith('/billing/checkout/'));

    const detail = await api.getBillingPayment(checkout.payment_id);
    assert.equal(detail.plan_name_vi, 'Plus');
    assert.equal(detail.duration_days, 30);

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
          billing: 'trip_pass',
          amount_vnd: 49000,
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
        limit: 2,
        used: 2,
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
        err.planLimit.metric === 'ai_trips_per_month'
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
      billing: 'trip_pass',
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
  // 1. Mock mode -> Free without calling API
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
  assert.equal(offlineStore.getState().limits.max_days, 2);
  offlineStore.close();

  // 2. Real mode -> listens to hcmc-plan-limit and refreshes to Plus after payment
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
        metric: 'max_days',
        limit: 2,
        used: 5,
        plan: 'free',
        upgrade_to: 'plus'
      }
    })
  );
  assert.equal(store.getState().paywall?.metric, 'max_days');
  assert.equal(store.getState().paywall?.used, 5);

  store.closePaywall();
  assert.equal(store.getState().paywall, null);

  current = normalizeEntitlements({
    plan: 'plus',
    plan_name_vi: 'Plus',
    plan_name_en: 'Plus',
    subscription: {
      id: 'sub-1',
      plan_code: 'plus',
      status: 'active',
      started_at: '2026-12-01T00:00:00',
      expires_at: '2026-12-31T00:00:00',
      payment_id: 'pay-1'
    },
    limits: { ai_trips_per_month: 10, max_days: 7, swaps_per_trip: null, saved_trips: null },
    usage: { ai_trips_per_month: 1, saved_trips: 2, period: '2026-12' }
  });
  await store.refresh();
  assert.equal(store.getState().plan, 'plus');
  assert.equal(store.getState().limits.max_days, 7);
  assert.equal(store.getState().limits.saved_trips, null);
  store.close();
});

test('billing UI wiring keeps FE review gate invariants (Modal a11y, no transition-all/width, routes)', () => {
  const files = [
    'components/PaywallModal.jsx',
    'pages/PricingPage.jsx',
    'pages/BillingCheckoutPage.jsx',
    'pages/SettingsPage.jsx',
    'components/SiteHeader.jsx'
  ];
  for (const rel of files) {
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
    limit: 2,
    used: 2,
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
