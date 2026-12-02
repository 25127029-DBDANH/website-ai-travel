import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Check,
  Crown,
  FlaskConical,
  Loader2,
  ShieldCheck,
  Sparkles,
  Users
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import SiteHeader from '../components/SiteHeader.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { useEntitlements } from '../context/EntitlementsContext.jsx';
import { useI18n } from '../i18n/I18nContext.jsx';
import { api } from '../lib/api.js';
import {
  clonePlansResponse,
  formatPlanPriceVnd,
  generateIdempotencyKey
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

export default function PricingPage() {
  const { lang, t } = useI18n();
  const { user, openAuth } = useAuth();
  const { plan: currentPlan, loading: entitlementsLoading } = useEntitlements();
  const navigate = useNavigate();

  const [catalog, setCatalog] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [proCycle, setProCycle] = useState('monthly');
  const [submittingCode, setSubmittingCode] = useState(null);
  const [checkoutError, setCheckoutError] = useState('');
  const [authPrompted, setAuthPrompted] = useState(false);

  const idemRef = useRef({ target: '', key: '' });

  const loadPlans = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const data = await api.getBillingPlans();
      setCatalog(data?.plans?.length ? data : clonePlansResponse());
    } catch (error) {
      setLoadError(translateApiError(t, error));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    loadPlans();
  }, [loadPlans]);

  const handleUpgrade = async (planCode, billingCycle) => {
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
      setCheckoutError(translateApiError(t, error));
      setSubmittingCode(null);
    }
  };

  const plans = catalog?.plans || [];
  const isMock = catalog ? Boolean(catalog.is_mock) : true;

  return (
    <div className="min-h-screen bg-slate-50">
      <SiteHeader />
      <main className="mx-auto w-full max-w-6xl px-4 pb-16 pt-6 sm:px-6 lg:px-8">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <Link
            to="/"
            className="inline-flex min-h-10 items-center gap-1.5 rounded-xl px-2 text-xs font-bold text-slate-600 transition-colors hover:text-brand-700"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            {t('nav.backHome')}
          </Link>
          {user ? (
            <Link
              to="/settings"
              className="control-pill !px-3.5 !py-2 text-xs"
            >
              {t('billing.pricing.manageInSettings')}
            </Link>
          ) : null}
        </div>

        <section className="page-hero">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <div className="min-w-0">
              <p className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-1 text-[11px] font-bold text-white">
                <Crown className="h-3.5 w-3.5" aria-hidden="true" />
                {t('billing.pricing.eyebrow')}
              </p>
              <h1 className="mt-3 font-display text-2xl font-extrabold tracking-tight text-white sm:text-3xl">
                {t('billing.pricing.title')}
              </h1>
              <p className="mt-1.5 max-w-2xl text-sm font-medium text-brand-100">
                {t('billing.pricing.subtitle')}
              </p>
            </div>
          </div>
        </section>

        {isMock ? (
          <div
            role="status"
            className="mt-4 flex items-start gap-2.5 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs font-semibold text-amber-950"
          >
            <FlaskConical className="mt-0.5 h-4 w-4 shrink-0 text-amber-800" aria-hidden="true" />
            <div className="min-w-0">
              <p className="font-bold">{t('billing.mockBanner.title')}</p>
              <p className="mt-0.5 font-medium text-amber-900">{t('billing.mockBanner.body')}</p>
            </div>
          </div>
        ) : null}

        {authPrompted && !user ? (
          <div
            role="status"
            aria-live="polite"
            className="mt-4 rounded-2xl border border-brand-200 bg-brand-50 px-4 py-3 text-xs font-semibold text-brand-900"
          >
            {t('billing.pricing.signUpHint')}
          </div>
        ) : null}

        {checkoutError ? (
          <div
            role="alert"
            className="mt-4 flex items-start gap-2 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-semibold text-rose-800"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{checkoutError}</span>
          </div>
        ) : null}

        {loading ? (
          <div className="mt-6 grid gap-5 lg:grid-cols-3">
            {[0, 1, 2].map((index) => (
              <div
                key={index}
                className="h-96 animate-pulse rounded-3xl border border-slate-200 bg-white p-6"
              />
            ))}
          </div>
        ) : loadError ? (
          <div className="mt-6 rounded-3xl border border-rose-200 bg-white p-8 text-center">
            <p className="text-sm font-semibold text-rose-700">{loadError}</p>
            <button type="button" onClick={loadPlans} className="btn-primary mt-4 text-xs">
              {t('common.retry')}
            </button>
          </div>
        ) : (
          <div className="mt-6 grid gap-5 lg:grid-cols-3 lg:items-stretch">
            {plans.map((plan) => {
              const isPlus = plan.code === 'plus';
              const isPro = plan.code === 'pro';
              const isFree = plan.code === 'free';
              const isCurrent = !entitlementsLoading && currentPlan === plan.code;
              const name = lang === 'vi' ? plan.name_vi : plan.name_en;
              const tagline = lang === 'vi' ? plan.tagline_vi : plan.tagline_en;
              const featureList = buildPlanFeatures(plan, t);

              const activeBilling = isPro ? proCycle : isPlus ? 'trip_pass' : null;
              const priceSpec = activeBilling ? plan.prices?.[activeBilling] : null;
              const amountLabel = isFree
                ? formatPlanPriceVnd(0, lang)
                : formatPlanPriceVnd(priceSpec?.amount_vnd ?? 0, lang);

              const periodLabel = isFree
                ? t('billing.cycle.forever')
                : isPlus
                  ? t('billing.cycle.tripPassDays', { days: priceSpec?.duration_days || 30 })
                  : proCycle === 'yearly'
                    ? t('billing.cycle.yearlyDays', { days: priceSpec?.duration_days || 365 })
                    : t('billing.cycle.monthlyDays', { days: priceSpec?.duration_days || 30 });

              const isBusy = submittingCode === plan.code;

              return (
                <article
                  key={plan.code}
                  aria-label={name}
                  className={cn(
                    'flex min-w-0 flex-col rounded-3xl border bg-white p-6 shadow-card',
                    isPlus
                      ? 'border-brand-600 ring-2 ring-brand-100'
                      : 'border-slate-200'
                  )}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <h2 className="font-display text-xl font-extrabold text-slate-900">
                        {name}
                      </h2>
                      {isPlus ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-brand-600 px-2.5 py-0.5 text-[11px] font-bold text-white">
                          <Sparkles className="h-3 w-3" aria-hidden="true" />
                          {t('billing.pricing.popular')}
                        </span>
                      ) : null}
                      {isPro ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-bold text-slate-700">
                          <Users className="h-3 w-3" aria-hidden="true" />
                          {t('billing.pricing.maxMembersBadge', { count: plan.max_members })}
                        </span>
                      ) : null}
                    </div>
                    {isCurrent ? (
                      <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-bold text-emerald-800">
                        {t('billing.pricing.currentPlan')}
                      </span>
                    ) : null}
                  </div>

                  <p className="mt-2 min-h-[2.5rem] break-words text-xs leading-relaxed text-slate-600">
                    {tagline}
                  </p>

                  {isPro && plan.prices?.monthly && plan.prices?.yearly ? (
                    <div
                      role="group"
                      aria-label={t('billing.pricing.cycleLabel')}
                      className="mt-4 inline-grid grid-cols-2 rounded-xl border border-slate-200 bg-slate-100 p-1"
                    >
                      <button
                        type="button"
                        aria-pressed={proCycle === 'monthly'}
                        onClick={() => setProCycle('monthly')}
                        className={cn(
                          'min-h-9 rounded-lg px-3 py-1.5 text-xs font-bold transition-colors',
                          proCycle === 'monthly'
                            ? 'bg-white text-slate-900 shadow-sm'
                            : 'text-slate-600 hover:text-slate-900'
                        )}
                      >
                        {t('billing.cycle.monthly')}
                      </button>
                      <button
                        type="button"
                        aria-pressed={proCycle === 'yearly'}
                        onClick={() => setProCycle('yearly')}
                        className={cn(
                          'min-h-9 rounded-lg px-3 py-1.5 text-xs font-bold transition-colors',
                          proCycle === 'yearly'
                            ? 'bg-white text-slate-900 shadow-sm'
                            : 'text-slate-600 hover:text-slate-900'
                        )}
                      >
                        {t('billing.cycle.yearly')}
                      </button>
                    </div>
                  ) : null}

                  <div className="mt-5 border-b border-slate-100 pb-5">
                    <p className="break-words font-display text-3xl font-extrabold tracking-tight tabular-nums text-slate-900">
                      {amountLabel}
                    </p>
                    <p className="mt-1 text-xs font-semibold text-slate-600">{periodLabel}</p>
                  </div>

                  <ul className="mt-5 flex-1 space-y-2.5 text-sm text-slate-700">
                    {featureList.map((item) => (
                      <li key={item} className="flex items-start gap-2.5">
                        <Check
                          className={cn(
                            'mt-0.5 h-4 w-4 shrink-0',
                            isPlus ? 'text-brand-600' : 'text-emerald-700'
                          )}
                          aria-hidden="true"
                        />
                        <span className="break-words text-xs font-medium leading-relaxed text-slate-700 sm:text-sm">
                          {item}
                        </span>
                      </li>
                    ))}
                  </ul>

                  <div className="mt-6 pt-2">
                    {isFree ? (
                      isCurrent ? (
                        <button
                          type="button"
                          disabled
                          className="btn-secondary min-h-11 w-full text-xs font-bold"
                        >
                          {t('billing.pricing.currentPlan')}
                        </button>
                      ) : (
                        <Link to="/#plan" className="btn-secondary min-h-11 w-full text-xs font-bold">
                          {t('billing.pricing.planTrip')}
                        </Link>
                      )
                    ) : isCurrent ? (
                      <div className="space-y-2">
                        <button
                          type="button"
                          disabled
                          className="btn-secondary min-h-11 w-full border-emerald-200 bg-emerald-50 text-xs font-bold text-emerald-800 disabled:opacity-100"
                        >
                          <Check className="h-4 w-4" aria-hidden="true" />
                          {t('billing.pricing.currentPlan')}
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        disabled={Boolean(submittingCode)}
                        onClick={() => handleUpgrade(plan.code, activeBilling)}
                        className={cn(
                          'min-h-11 w-full text-xs font-bold',
                          isPlus ? 'btn-primary' : 'btn-secondary border-slate-300 text-slate-900 hover:border-brand-400 hover:bg-brand-50 hover:text-brand-800'
                        )}
                      >
                        {isBusy ? (
                          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                        ) : null}
                        <span>
                          {isBusy
                            ? t('billing.pricing.creatingCheckout')
                            : t('billing.pricing.upgradeCta', { plan: name })}
                        </span>
                        {!isBusy ? <ArrowRight className="h-4 w-4" aria-hidden="true" /> : null}
                      </button>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}

        <section className="mt-8 rounded-2xl border border-slate-200 bg-white p-5">
          <div className="flex items-start gap-3">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-700">
              <ShieldCheck className="h-5 w-5" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <h2 className="font-display text-sm font-extrabold text-slate-900">
                {t('billing.pricing.trustTitle')}
              </h2>
              <p className="mt-1 text-xs leading-relaxed text-slate-600">
                {t('billing.pricing.trustBody')}
              </p>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
