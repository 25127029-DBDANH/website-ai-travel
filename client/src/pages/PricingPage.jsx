import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Check,
  FlaskConical,
  Info,
  Loader2,
  Minus,
  ShieldCheck,
  Sparkles,
  Users
} from 'lucide-react';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import SiteFooter from '../components/SiteFooter.jsx';
import SiteHeader from '../components/SiteHeader.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { useEntitlements } from '../context/EntitlementsContext.jsx';
import { useI18n } from '../i18n/I18nContext.jsx';
import { api } from '../lib/api.js';
import {
  calcYearlySavings,
  clonePlansResponse,
  formatPlanPriceVnd,
  generateIdempotencyKey,
  getPlanDisplayName,
  getPricingBannerMode,
  getPricingPlanActionState,
  isMockPaymentDisabledError,
  normalizePlanCode
} from '../lib/billing.js';
import { cn } from '../lib/cn.js';
import { translateApiError } from '../lib/errors.js';

function buildPlanFeatures(plan, t) {
  const items = [];
  const limits = plan.limits || {};
  const features = plan.features || {};

  items.push(
    limits.ai_trips_per_month == null
      ? t('billing.feature.aiTripsUnlimited')
      : t('billing.feature.aiTrips', { count: limits.ai_trips_per_month })
  );
  items.push(
    limits.max_days == null
      ? t('billing.feature.maxDaysUnlimited')
      : t('billing.feature.maxDays', { count: limits.max_days })
  );
  items.push(
    limits.swaps_per_trip == null
      ? t('billing.feature.swapsUnlimited')
      : t('billing.feature.swaps', { count: limits.swaps_per_trip })
  );
  items.push(
    limits.saved_trips == null
      ? t('billing.feature.savedUnlimited')
      : t('billing.feature.saved', { count: limits.saved_trips })
  );

  if (plan.max_members > 1) {
    items.push(t('billing.feature.groupMembers', { count: plan.max_members }));
  }
  if (features.adaptive_rain_budget) {
    items.push(t('billing.feature.adaptive'));
  }
  if (features.pdf_export || features.offline) {
    items.push(t('billing.feature.pdfOffline'));
  }
  if (features.ai_chat_quota === null) {
    items.push(t('billing.feature.aiChatUnlimited'));
  } else if (Number(features.ai_chat_quota) > 0) {
    items.push(t('billing.feature.aiChatQuota', { count: features.ai_chat_quota }));
  }
  if (features.no_ads && features.share_without_badge) {
    items.push(t('billing.feature.cleanShare'));
  }
  return items;
}

function buildComparisonRows(plans, t) {
  const free = plans.find((item) => item.code === 'free');
  const plus = plans.find((item) => item.code === 'plus');
  if (!free || !plus) return [];

  const formatTrips = (plan) =>
    plan.limits?.ai_trips_per_month == null
      ? { type: 'text', text: t('billing.unlimited') }
      : {
          type: 'text',
          text: t('billing.pricing.compare.aiTripsValue', {
            count: plan.limits.ai_trips_per_month
          })
        };

  const formatDays = (plan) =>
    plan.limits?.max_days == null
      ? { type: 'text', text: t('billing.unlimited') }
      : {
          type: 'text',
          text: t('billing.pricing.compare.daysValue', { count: plan.limits.max_days })
        };

  const formatMembers = (plan) => {
    const count = Number(plan.max_members) || 1;
    return {
      type: 'text',
      text:
        count > 1
          ? t('billing.pricing.compare.membersUpTo', { count })
          : t('billing.pricing.compare.memberCount', { count })
    };
  };

  const formatSavesSwaps = (plan) => {
    const unlimited =
      plan.limits?.saved_trips == null && plan.limits?.swaps_per_trip == null;
    if (unlimited) return { type: 'text', text: t('billing.unlimited') };
    return {
      type: 'text',
      text: `${plan.limits?.saved_trips ?? t('billing.unlimited')} / ${
        plan.limits?.swaps_per_trip ?? t('billing.unlimited')
      }`
    };
  };

  const formatBool = (enabled) => ({
    type: 'bool',
    included: Boolean(enabled),
    text: enabled
      ? t('billing.pricing.compare.included')
      : t('billing.pricing.compare.notIncluded')
  });

  const formatChat = (plan) => {
    const quota = plan.features?.ai_chat_quota;
    if (quota === null) return { type: 'text', text: t('billing.unlimited') };
    if (Number(quota) > 0) {
      return { type: 'text', text: t('billing.pricing.compare.chatValue', { count: quota }) };
    }
    return formatBool(false);
  };

  return [
    {
      key: 'aiTrips',
      label: t('billing.pricing.compare.aiTrips'),
      free: formatTrips(free),
      plus: formatTrips(plus)
    },
    {
      key: 'maxDays',
      label: t('billing.pricing.compare.maxDays'),
      free: formatDays(free),
      plus: formatDays(plus)
    },
    {
      key: 'members',
      label: t('billing.pricing.compare.members'),
      free: formatMembers(free),
      plus: formatMembers(plus)
    },
    {
      key: 'savesSwaps',
      label: t('billing.pricing.compare.savesSwaps'),
      free: formatSavesSwaps(free),
      plus: formatSavesSwaps(plus)
    },
    {
      key: 'pdfOffline',
      label: t('billing.pricing.compare.pdfOffline'),
      free: formatBool(free.features?.pdf_export || free.features?.offline),
      plus: formatBool(plus.features?.pdf_export || plus.features?.offline)
    },
    {
      key: 'adaptive',
      label: t('billing.pricing.compare.adaptive'),
      free: formatBool(free.features?.adaptive_rain_budget),
      plus: formatBool(plus.features?.adaptive_rain_budget)
    },
    {
      key: 'aiChat',
      label: t('billing.pricing.compare.aiChat'),
      free: formatChat(free),
      plus: formatChat(plus)
    },
    {
      key: 'cleanShare',
      label: t('billing.pricing.compare.cleanShare'),
      free: formatBool(free.features?.no_ads && free.features?.share_without_badge),
      plus: formatBool(plus.features?.no_ads && plus.features?.share_without_badge)
    }
  ];
}

function CompareCell({ cell, highlight = false }) {
  if (cell.type === 'bool') {
    return (
      <span
        className={cn(
          'inline-flex items-center gap-1 text-xs font-semibold sm:gap-1.5 sm:text-sm',
          cell.included ? 'text-vn-jade-ink' : 'text-vn-muted'
        )}
      >
        {cell.included ? (
          <Check className="h-3.5 w-3.5 shrink-0 sm:h-4 sm:w-4" aria-hidden="true" />
        ) : (
          <Minus className="h-3.5 w-3.5 shrink-0 sm:h-4 sm:w-4" aria-hidden="true" />
        )}
        <span>{cell.text}</span>
      </span>
    );
  }
  return (
    <span
      className={cn(
        'text-xs tabular-nums sm:text-sm',
        highlight ? 'font-bold text-vn-ink' : 'font-medium text-vn-ink-2'
      )}
    >
      {cell.text}
    </span>
  );
}

export default function PricingPage() {
  const { lang, t } = useI18n();
  const { user, openAuth } = useAuth();
  const { plan: currentPlan, loading: entitlementsLoading } = useEntitlements();
  const navigate = useNavigate();

  const [catalog, setCatalog] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [plusCycle, setPlusCycle] = useState('monthly');
  const [submittingCode, setSubmittingCode] = useState(null);
  const [checkoutError, setCheckoutError] = useState('');
  const [authPrompted, setAuthPrompted] = useState(false);

  const checkoutDisabledNoticeId = useId();
  const idemRef = useRef({ target: '', key: '' });

  const loadPlans = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const data = await api.getBillingPlans();
      const rawPlans = Array.isArray(data?.plans) && data.plans.length ? data.plans : null;
      if (rawPlans) {
        const filtered = rawPlans.filter((item) => item.code === 'free' || item.code === 'plus');
        setCatalog({ ...data, plans: filtered.length ? filtered : clonePlansResponse().plans });
      } else {
        setCatalog(clonePlansResponse());
      }
    } catch (error) {
      setLoadError(translateApiError(t, error));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    loadPlans();
  }, [loadPlans]);

  const plans = catalog?.plans || [];
  const checkoutEnabled = catalog?.checkout_enabled !== false;
  const bannerMode = getPricingBannerMode(catalog, { loading, loadError });
  const normalizedCurrentPlan = normalizePlanCode(currentPlan);

  const handleUpgrade = async (planCode, billingCycle) => {
    if (!checkoutEnabled) return;
    setCheckoutError('');
    if (!user) {
      setAuthPrompted(true);
      openAuth('register');
      return;
    }
    if (submittingCode) return;

    const target = `${planCode}:${billingCycle}`;
    if (idemRef.current.target !== target || !idemRef.current.key) {
      idemRef.current = { target, key: generateIdempotencyKey() };
    }

    setSubmittingCode(planCode);
    try {
      const res = await api.createBillingCheckout({
        plan_code: planCode,
        billing: billingCycle,
        idempotencyKey: idemRef.current.key
      });
      idemRef.current = { target: '', key: '' };
      const nextUrl =
        typeof res?.checkout_url === 'string' && res.checkout_url.startsWith('/billing/checkout/')
          ? res.checkout_url
          : `/billing/checkout/${res.payment_id}`;
      navigate(nextUrl);
    } catch (error) {
      if (isMockPaymentDisabledError(error)) {
        setCatalog((prev) => (prev ? { ...prev, checkout_enabled: false } : prev));
      }
      setCheckoutError(translateApiError(t, error));
      setSubmittingCode(null);
    }
  };
  const plusPlan = plans.find((item) => item.code === 'plus');
  const hasPlusToggle = Boolean(plusPlan?.prices?.monthly && plusPlan?.prices?.yearly);
  const yearlySavings = useMemo(() => calcYearlySavings(plusPlan?.prices), [plusPlan?.prices]);
  const comparisonRows = useMemo(() => buildComparisonRows(plans, t), [plans, t]);

  return (
    <div className="flex min-h-screen flex-col bg-vn-paper text-vn-ink selection:bg-vn-lacquer selection:text-white">
      <SiteHeader />

      <main
        id="main-content"
        tabIndex={-1}
        className="mx-auto w-full max-w-[1120px] flex-1 px-4 pb-20 pt-6 outline-none sm:px-6 lg:px-10 lg:pt-10"
      >
        <div className="mb-6 flex flex-wrap items-center justify-between gap-2">
          <Link
            to="/"
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full px-2.5 text-sm font-semibold text-vn-ink-2 transition-colors hover:text-vn-lacquer-deep"
          >
            <ArrowLeft className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{t('nav.backHome')}</span>
          </Link>
          {user ? (
            <Link
              to="/settings"
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-vn-rule bg-vn-paper-hi px-4 text-xs font-bold text-vn-ink transition-colors hover:border-vn-ink-2"
            >
              {t('billing.pricing.manageInSettings')}
            </Link>
          ) : null}
        </div>

        <header className="border-b border-vn-rule pb-8">
          <h1 className="editorial-h2 max-w-[20ch] text-[clamp(32px,4.8vw,54px)] text-vn-ink">
            {t('billing.pricing.title')}
          </h1>
          <p className="editorial-deck mt-3 max-w-[54ch] text-[clamp(18px,2.2vw,23px)] text-vn-ink-2">
            {t('billing.pricing.subtitle')}
          </p>

          {bannerMode === 'checkout_disabled' ? (
            <div
              id={checkoutDisabledNoticeId}
              role="status"
              className="mt-6 flex items-start gap-3 rounded-2xl border border-vn-rule bg-vn-paper-2/70 px-4 py-3.5 text-sm text-vn-ink"
            >
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-vn-ink-2" aria-hidden="true" />
              <div className="min-w-0">
                <p className="font-bold text-vn-ink">
                  {t('billing.pricing.checkoutDisabledTitle')}
                </p>
                <p className="mt-0.5 text-xs leading-relaxed text-vn-ink-2">
                  {t('billing.pricing.checkoutDisabledBody')}
                </p>
              </div>
            </div>
          ) : bannerMode === 'mock' ? (
            <div
              role="status"
              className="mt-6 flex items-start gap-3 rounded-2xl border border-vn-saffron bg-vn-saffron-soft/35 px-4 py-3.5 text-sm text-vn-ink"
            >
              <FlaskConical className="mt-0.5 h-4 w-4 shrink-0 text-vn-ink" aria-hidden="true" />
              <div className="min-w-0">
                <p className="font-bold text-vn-ink">{t('billing.mockBanner.title')}</p>
                <p className="mt-0.5 text-xs leading-relaxed text-vn-ink-2">
                  {t('billing.mockBanner.body')}
                </p>
              </div>
            </div>
          ) : null}
        </header>

        {authPrompted && !user ? (
          <div
            role="status"
            aria-live="polite"
            className="mt-6 rounded-2xl border border-vn-lacquer-soft bg-vn-paper-hi px-4 py-3.5 text-sm font-semibold text-vn-ink"
          >
            {t('billing.pricing.signUpHint')}
          </div>
        ) : null}

        {checkoutError ? (
          <div
            role="alert"
            className="mt-6 flex items-start gap-2.5 rounded-2xl border border-vn-lacquer-soft bg-vn-lacquer/10 px-4 py-3.5 text-sm font-semibold text-vn-lacquer-deep"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="min-w-0 break-words">{checkoutError}</span>
          </div>
        ) : null}

        {!loading && !loadError && hasPlusToggle ? (
          <div className="mt-8 flex flex-wrap items-center justify-between gap-4">
            <div
              role="group"
              aria-label={t('billing.pricing.cycleLabel')}
              className="inline-flex max-w-full flex-wrap items-center gap-1 rounded-full border border-vn-rule bg-vn-paper-hi p-1"
            >
              <button
                type="button"
                aria-pressed={plusCycle === 'monthly'}
                onClick={() => setPlusCycle('monthly')}
                className={cn(
                  'min-h-[44px] touch-manipulation select-none rounded-full px-4 py-2 text-sm font-semibold transition-colors duration-150',
                  plusCycle === 'monthly'
                    ? 'bg-vn-ink text-vn-paper-hi'
                    : 'text-vn-ink-2 hover:text-vn-ink'
                )}
              >
                {t('billing.cycle.monthly')}
              </button>
              <button
                type="button"
                aria-pressed={plusCycle === 'yearly'}
                onClick={() => setPlusCycle('yearly')}
                className={cn(
                  'inline-flex min-h-[44px] touch-manipulation select-none items-center gap-2 rounded-full px-4 py-2 text-sm font-semibold transition-colors duration-150',
                  plusCycle === 'yearly'
                    ? 'bg-vn-ink text-vn-paper-hi'
                    : 'text-vn-ink-2 hover:text-vn-ink'
                )}
              >
                <span>{t('billing.cycle.yearly')}</span>
                {yearlySavings.percent > 0 ? (
                  <span
                    className={cn(
                      'rounded-full px-2 py-0.5 text-[11px] font-bold tabular-nums',
                      plusCycle === 'yearly'
                        ? 'bg-vn-lacquer text-white'
                        : 'bg-vn-lacquer/15 text-vn-lacquer-deep'
                    )}
                  >
                    -{yearlySavings.percent}%
                  </span>
                ) : null}
              </button>
            </div>

            {yearlySavings.savedVnd > 0 ? (
              <p className="text-xs font-semibold tabular-nums text-vn-ink-2">
                {plusCycle === 'yearly'
                  ? t('billing.cycle.yearlySavingsNote', {
                      amount: formatPlanPriceVnd(yearlySavings.savedVnd, lang),
                      percent: yearlySavings.percent,
                      monthly: formatPlanPriceVnd(yearlySavings.monthlyEquivalentVnd, lang)
                    })
                  : t('billing.cycle.yearlyTeaser', {
                      amount: formatPlanPriceVnd(yearlySavings.savedVnd, lang),
                      percent: yearlySavings.percent
                    })}
              </p>
            ) : null}
          </div>
        ) : null}

        {loading ? (
          <div className="mt-8 grid gap-6 md:grid-cols-2 lg:gap-8">
            {[0, 1].map((index) => (
              <div
                key={index}
                className="h-[420px] animate-pulse rounded-2xl border border-vn-rule bg-vn-paper-hi p-6 sm:p-8"
              />
            ))}
          </div>
        ) : loadError ? (
          <div className="mt-8 rounded-2xl border border-vn-lacquer-soft bg-vn-paper-hi p-8 text-center">
            <p className="text-sm font-semibold text-vn-lacquer-deep">{loadError}</p>
            <button type="button" onClick={loadPlans} className="btn-lacquer mt-5 !text-sm">
              {t('common.retry')}
            </button>
          </div>
        ) : plans.length === 0 ? (
          <div className="mt-8 rounded-2xl border border-vn-rule bg-vn-paper-hi p-8 text-center">
            <p className="text-sm font-semibold text-vn-ink-2">{t('billing.pricing.empty')}</p>
            <button type="button" onClick={loadPlans} className="btn-lacquer mt-5 !text-sm">
              {t('common.retry')}
            </button>
          </div>
        ) : (
          <div className="mt-6 grid gap-6 md:grid-cols-2 md:items-stretch lg:gap-8">
            {plans.map((plan) => {
              const isPlus = plan.code === 'plus';
              const isFree = plan.code === 'free';
              const isCurrent = !entitlementsLoading && normalizedCurrentPlan === plan.code;
              const name = getPlanDisplayName(plan.code, lang, {
                plan_name_vi: plan.name_vi,
                plan_name_en: plan.name_en
              });
              const tagline =
                lang === 'vi'
                  ? plan.tagline_vi
                  : lang === 'en'
                    ? plan.tagline_en
                    : t(`billing.plan.${plan.code}.tagline`);
              const featureList = buildPlanFeatures(plan, t);

              const activeBilling = isPlus ? plusCycle : null;
              const priceSpec = activeBilling ? plan.prices?.[activeBilling] : null;
              const amountLabel = isFree
                ? formatPlanPriceVnd(0, lang)
                : formatPlanPriceVnd(priceSpec?.amount_vnd ?? 0, lang);

              const periodLabel = isFree
                ? t('billing.cycle.forever')
                : plusCycle === 'yearly'
                  ? t('billing.cycle.yearlyDays', { days: priceSpec?.duration_days || 365 })
                  : t('billing.cycle.monthlyDays', { days: priceSpec?.duration_days || 30 });

              const actionState = getPricingPlanActionState({
                planCode: plan.code,
                isCurrent,
                checkoutEnabled,
                submittingCode
              });
              const isBusy = Boolean(actionState.isBusy);

              return (
                <article
                  key={plan.code}
                  aria-label={name}
                  className={cn(
                    'flex min-w-0 flex-col rounded-2xl bg-vn-paper-hi p-6 sm:p-8',
                    isPlus && checkoutEnabled
                      ? 'border-2 border-vn-lacquer shadow-lift'
                      : 'border border-vn-rule'
                  )}
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <h2 className="editorial-h3 text-[28px] font-bold text-vn-ink">{name}</h2>
                      {isPlus ? (
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-vn-lacquer px-2.5 py-1 text-[11px] font-bold text-white">
                          <Sparkles className="h-3 w-3" aria-hidden="true" />
                          <span>{t('billing.pricing.popular')}</span>
                        </span>
                      ) : null}
                      {plan.max_members > 1 ? (
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-vn-paper-2 px-2.5 py-1 text-[11px] font-bold text-vn-ink">
                          <Users className="h-3 w-3" aria-hidden="true" />
                          <span>
                            {t('billing.pricing.maxMembersBadge', { count: plan.max_members })}
                          </span>
                        </span>
                      ) : null}
                    </div>
                    {isCurrent ? (
                      <span className="shrink-0 rounded-full border border-vn-jade/50 bg-vn-jade-soft/50 px-2.5 py-1 text-[11px] font-bold text-vn-jade-ink">
                        {t('billing.pricing.currentPlan')}
                      </span>
                    ) : null}
                  </div>

                  <p className="mt-3 min-h-[2.75rem] break-words text-sm leading-relaxed text-vn-ink-2">
                    {tagline}
                  </p>

                  <div className="mt-5 border-y border-vn-rule py-5">
                    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                      <p className="break-words font-display text-3xl font-extrabold tracking-tight tabular-nums text-vn-ink sm:text-4xl">
                        {amountLabel}
                      </p>
                      <p className="text-sm font-medium text-vn-ink-2">/ {periodLabel}</p>
                    </div>

                    {isPlus && plusCycle === 'yearly' && yearlySavings.savedVnd > 0 ? (
                      <p className="mt-3 inline-flex max-w-full flex-wrap items-center gap-1.5 rounded-xl border border-vn-jade/40 bg-vn-jade-soft/35 px-3 py-1.5 text-xs font-bold tabular-nums text-vn-jade-ink">
                        {t('billing.cycle.yearlySavingsNote', {
                          amount: formatPlanPriceVnd(yearlySavings.savedVnd, lang),
                          percent: yearlySavings.percent,
                          monthly: formatPlanPriceVnd(yearlySavings.monthlyEquivalentVnd, lang)
                        })}
                      </p>
                    ) : null}
                  </div>

                  <ul className="mt-6 flex-1 space-y-3 text-sm text-vn-ink">
                    {featureList.map((item) => (
                      <li key={item} className="flex items-start gap-2.5">
                        <Check
                          className={cn(
                            'mt-0.5 h-4 w-4 shrink-0',
                            isPlus ? 'text-vn-lacquer' : 'text-vn-jade-ink'
                          )}
                          aria-hidden="true"
                        />
                        <span className="min-w-0 break-words leading-relaxed text-vn-ink">
                          {item}
                        </span>
                      </li>
                    ))}
                  </ul>

                  <div className="mt-8 pt-1">
                    {actionState.kind === 'free_current' ? (
                      <button
                        type="button"
                        disabled
                        className="inline-flex min-h-[48px] w-full items-center justify-center rounded-full border border-vn-rule bg-vn-paper px-5 py-3 text-sm font-semibold text-vn-muted disabled:cursor-not-allowed"
                      >
                        {t('billing.pricing.currentPlan')}
                      </button>
                    ) : actionState.kind === 'free_plan_trip' ? (
                      <Link
                        to="/#plan"
                        className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-full border border-vn-rule bg-vn-paper-hi px-5 py-3 text-sm font-semibold text-vn-ink transition-colors hover:border-vn-ink-2 hover:bg-vn-paper"
                      >
                        {t('billing.pricing.planTrip')}
                      </Link>
                    ) : actionState.kind === 'paid_current' ? (
                      <button
                        type="button"
                        disabled
                        className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-full border border-vn-jade/50 bg-vn-jade-soft/45 px-5 py-3 text-sm font-bold text-vn-jade-ink disabled:cursor-default"
                      >
                        <Check className="h-4 w-4 shrink-0" aria-hidden="true" />
                        <span>{t('billing.pricing.currentPlan')}</span>
                      </button>
                    ) : actionState.kind === 'checkout_disabled' ? (
                      <button
                        type="button"
                        aria-disabled="true"
                        aria-describedby={checkoutDisabledNoticeId}
                        onClick={(event) => event.preventDefault()}
                        className="inline-flex min-h-[48px] w-full cursor-not-allowed items-center justify-center rounded-full border border-vn-rule bg-vn-paper px-5 py-3 text-sm font-semibold text-vn-ink-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-vn-lacquer focus-visible:ring-offset-2 focus-visible:ring-offset-vn-paper-hi"
                      >
                        <span>{t('billing.pricing.checkoutDisabledCta')}</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={Boolean(submittingCode)}
                        onClick={() => handleUpgrade(plan.code, activeBilling)}
                        className="btn-lacquer w-full !text-sm"
                      >
                        {isBusy ? (
                          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                        ) : null}
                        <span>
                          {isBusy
                            ? t('billing.pricing.creatingCheckout')
                            : t('billing.pricing.upgradeCta', { plan: name })}
                        </span>
                        {!isBusy ? (
                          <ArrowRight
                            className="btn-lacquer-arrow h-4 w-4 shrink-0"
                            aria-hidden="true"
                          />
                        ) : null}
                      </button>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}

        {!loading && !loadError && comparisonRows.length > 0 ? (
          <section aria-labelledby="pricing-compare-heading" className="mt-14">
            <h2
              id="pricing-compare-heading"
              className="editorial-h3 text-[clamp(26px,3.2vw,36px)] text-vn-ink"
            >
              {t('billing.pricing.compareTitle')}
            </h2>

            <div
              tabIndex={0}
              role="region"
              aria-labelledby="pricing-compare-heading"
              className="mt-5 overflow-x-auto rounded-2xl border border-vn-rule bg-vn-paper-hi focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-vn-lacquer focus-visible:ring-offset-2 focus-visible:ring-offset-vn-paper"
            >
              <table className="w-full border-collapse text-left">
                <caption className="sr-only">{t('billing.pricing.compareTitle')}</caption>
                <thead>
                  <tr className="border-b border-vn-rule bg-vn-paper-2/60">
                    <th
                      scope="col"
                      className="w-[44%] px-3 py-3 text-[11px] font-bold uppercase tracking-wider text-vn-ink-2 sm:w-[46%] sm:px-6 sm:py-3.5 sm:text-xs"
                    >
                      {t('billing.pricing.compareFeatureCol')}
                    </th>
                    <th
                      scope="col"
                      className="w-[28%] px-2.5 py-3 text-xs font-bold text-vn-ink sm:w-[27%] sm:px-6 sm:py-3.5 sm:text-sm"
                    >
                      {getPlanDisplayName(plans[0]?.code || 'free', lang, {
                        plan_name_vi: plans[0]?.name_vi,
                        plan_name_en: plans[0]?.name_en
                      })}
                    </th>
                    <th
                      scope="col"
                      className="w-[28%] px-2.5 py-3 text-xs font-bold text-vn-lacquer-deep sm:w-[27%] sm:px-6 sm:py-3.5 sm:text-sm"
                    >
                      {getPlanDisplayName('plus', lang, {
                        plan_name_vi: plusPlan?.name_vi,
                        plan_name_en: plusPlan?.name_en
                      })}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-vn-rule/80">
                  {comparisonRows.map((row) => (
                    <tr key={row.key} className="transition-colors hover:bg-vn-paper/60">
                      <th
                        scope="row"
                        className="px-3 py-3 text-xs font-semibold leading-snug text-vn-ink sm:px-6 sm:py-3.5 sm:text-sm"
                      >
                        {row.label}
                      </th>
                      <td className="px-2.5 py-3 sm:px-6 sm:py-3.5">
                        <CompareCell cell={row.free} />
                      </td>
                      <td className="px-2.5 py-3 sm:px-6 sm:py-3.5">
                        <CompareCell cell={row.plus} highlight />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        ) : null}

        <section className="mt-10 rounded-2xl border border-vn-rule bg-vn-paper-hi p-6">
          <div className="flex items-start gap-3.5">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-vn-jade-soft/50 text-vn-jade-ink">
              <ShieldCheck className="h-5 w-5" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <h2 className="font-serif text-lg font-bold text-vn-ink">
                {t('billing.pricing.trustTitle')}
              </h2>
              <p className="mt-1 max-w-[65ch] text-sm leading-relaxed text-vn-ink-2">
                {t('billing.pricing.trustBody')}
              </p>
            </div>
          </div>
        </section>
      </main>

      <SiteFooter />
    </div>
  );
}
