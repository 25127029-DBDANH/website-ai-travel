import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Crown,
  FlaskConical,
  Info,
  Loader2,
  XCircle
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import SiteFooter from '../components/SiteFooter.jsx';
import SiteHeader from '../components/SiteHeader.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { useEntitlements } from '../context/EntitlementsContext.jsx';
import { useNotifications } from '../context/NotificationContext.jsx';
import { useI18n } from '../i18n/I18nContext.jsx';
import { api } from '../lib/api.js';
import {
  formatBillingDate,
  formatPlanPriceVnd,
  getPlanDisplayName,
  isMockPaymentDisabledError
} from '../lib/billing.js';
import { cn } from '../lib/cn.js';
import { translateApiError } from '../lib/errors.js';

function cycleLabel(billing, durationDays, t) {
  if (billing === 'trip_pass') return t('billing.cycle.tripPassDays', { days: durationDays || 30 });
  if (billing === 'yearly') return t('billing.cycle.yearlyDays', { days: durationDays || 365 });
  if (billing === 'monthly') return t('billing.cycle.monthlyDays', { days: durationDays || 30 });
  return billing || '—';
}

export default function BillingCheckoutPage() {
  const { paymentId } = useParams();
  const { lang, t } = useI18n();
  const { user, loading: authLoading, openAuth } = useAuth();
  const {
    refreshEntitlements,
    loading: entitlementsLoading,
    checkoutEnabled: entitlementsCheckoutEnabled
  } = useEntitlements();
  const { refresh: refreshNotifications } = useNotifications();

  const [payment, setPayment] = useState(null);
  const [subscription, setSubscription] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [submitting, setSubmitting] = useState(null);
  const [actionError, setActionError] = useState('');
  const [checkoutDisabled, setCheckoutDisabled] = useState(false);

  const loadPayment = useCallback(async () => {
    if (!user) return;
    if (!paymentId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setLoadError('');
    setCheckoutDisabled(false);
    try {
      const detail = await api.getBillingPayment(paymentId);
      setPayment(detail);
    } catch (error) {
      if (isMockPaymentDisabledError(error)) {
        setCheckoutDisabled(true);
      }
      setLoadError(translateApiError(t, error));
    } finally {
      setLoading(false);
    }
  }, [paymentId, t, user]);

  useEffect(() => {
    if (authLoading || !entitlementsCheckoutEnabled) return;
    if (!user) {
      setLoading(false);
      return;
    }
    loadPayment();
  }, [authLoading, entitlementsCheckoutEnabled, user, loadPayment]);

  const handleComplete = async (result) => {
    if (!payment || submitting || checkoutDisabled) return;
    setSubmitting(result);
    setActionError('');
    try {
      const res = await api.completeMockPayment(payment.id, result);
      setPayment((current) => ({
        ...current,
        ...(res.payment || {}),
        status: res.payment?.status || (result === 'success' ? 'paid' : 'failed')
      }));
      if (res.subscription) setSubscription(res.subscription);
      await refreshEntitlements();
      refreshNotifications();
    } catch (error) {
      if (isMockPaymentDisabledError(error)) {
        setCheckoutDisabled(true);
      }
      setActionError(translateApiError(t, error));
    } finally {
      setSubmitting(null);
    }
  };

  const planName = payment ? getPlanDisplayName(payment.plan_code, lang, payment) : '';

  const paperBtnClass =
    'inline-flex min-h-[48px] items-center justify-center gap-2 rounded-full border border-vn-rule bg-vn-paper-hi px-5 py-3 text-sm font-semibold text-vn-ink transition-[transform,color,border-color,background-color] duration-150 ease-out-strong hover:border-vn-ink-2 hover:bg-vn-paper active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-60';

  if (!entitlementsLoading && !entitlementsCheckoutEnabled) {
    return <Navigate to="/" replace />;
  }

  if (!entitlementsCheckoutEnabled) {
    return (
      <div className="flex min-h-screen flex-col bg-vn-paper text-vn-ink selection:bg-vn-lacquer selection:text-white">
        <SiteHeader />
        <main
          id="main-content"
          tabIndex={-1}
          role="status"
          aria-live="polite"
          aria-busy="true"
          className="grid flex-1 place-items-center px-4 py-16 outline-none"
        >
          <div className="flex flex-col items-center gap-3 text-sm font-medium text-vn-ink-2">
            <Loader2 className="h-6 w-6 animate-spin text-vn-lacquer" aria-hidden="true" />
            <span>{t('common.loading')}</span>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen flex-col bg-vn-paper text-vn-ink selection:bg-vn-lacquer selection:text-white">
      <SiteHeader />

      <main
        id="main-content"
        tabIndex={-1}
        className="mx-auto w-full max-w-2xl flex-1 px-4 pb-20 pt-6 outline-none sm:px-6 lg:pt-10"
      >
        <div className="mb-5">
          <Link
            to="/pricing"
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full px-2.5 text-sm font-semibold text-vn-ink-2 transition-colors hover:text-vn-lacquer-deep"
          >
            <ArrowLeft className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{t('billing.checkout.backToPricing')}</span>
          </Link>
        </div>

        {!checkoutDisabled ? (
          <div
            role="status"
            className="mb-6 flex items-start gap-3 rounded-2xl border border-vn-saffron bg-vn-saffron-soft/35 px-4 py-3.5 text-sm text-vn-ink"
          >
            <FlaskConical className="mt-0.5 h-4 w-4 shrink-0 text-vn-ink" aria-hidden="true" />
            <div className="min-w-0">
              <p className="font-semibold text-vn-ink">{t('billing.mockBanner.title')}</p>
              <p className="mt-0.5 text-sm leading-relaxed text-vn-ink-2">
                {t('billing.mockBanner.body')}
              </p>
            </div>
          </div>
        ) : null}

        {authLoading || (user && loading) ? (
          <div className="flex flex-col items-center justify-center gap-2.5 rounded-2xl border border-vn-rule bg-vn-paper-hi p-10 text-sm font-medium text-vn-ink-2">
            <Loader2 className="h-6 w-6 animate-spin text-vn-lacquer" aria-hidden="true" />
            <span>{t('common.loading')}</span>
          </div>
        ) : !user ? (
          <section className="flex flex-col items-center rounded-2xl border border-vn-rule bg-vn-paper-hi p-8 text-center">
            <span className="grid h-14 w-14 place-items-center rounded-2xl bg-vn-lacquer/10 text-vn-lacquer-deep">
              <Crown className="h-7 w-7" aria-hidden="true" />
            </span>
            <h1 className="editorial-h3 mt-5 text-2xl font-bold text-vn-ink">
              {t('billing.checkout.signInTitle')}
            </h1>
            <p className="mt-2 max-w-[40ch] text-sm leading-relaxed text-vn-ink-2">
              {t('billing.checkout.signInBody')}
            </p>
            <button
              type="button"
              onClick={() => openAuth('login')}
              className="btn-lacquer mt-6 !text-sm"
            >
              {t('auth.signIn')}
            </button>
          </section>
        ) : checkoutDisabled && !payment ? (
          <section
            role="alert"
            className="flex flex-col items-center rounded-2xl border border-vn-rule bg-vn-paper-hi p-8 text-center"
          >
            <span className="grid h-14 w-14 place-items-center rounded-2xl bg-vn-paper-2 text-vn-ink-2">
              <Info className="h-7 w-7" aria-hidden="true" />
            </span>
            <h1 className="editorial-h3 mt-4 text-2xl font-bold text-vn-ink">
              {t('billing.pricing.checkoutDisabledTitle')}
            </h1>
            <p className="mt-2 max-w-[42ch] text-sm leading-relaxed text-vn-ink-2">
              {loadError || t('error.MOCK_PAYMENT_DISABLED')}
            </p>
            <div className="mt-6 flex flex-wrap justify-center gap-3">
              <Link to="/pricing" className="btn-lacquer !text-sm">
                {t('billing.checkout.backToPricing')}
              </Link>
            </div>
          </section>
        ) : loadError || !payment ? (
          <section className="flex flex-col items-center rounded-2xl border border-vn-lacquer-soft bg-vn-paper-hi p-8 text-center">
            <span className="grid h-14 w-14 place-items-center rounded-2xl bg-vn-lacquer/10 text-vn-lacquer-deep">
              <AlertCircle className="h-7 w-7" aria-hidden="true" />
            </span>
            <h1 className="editorial-h3 mt-4 text-2xl font-bold text-vn-ink">
              {t('billing.checkout.loadErrorTitle')}
            </h1>
            <p className="mt-2 max-w-[42ch] text-sm text-vn-ink-2">
              {loadError || t('error.default')}
            </p>
            <div className="mt-6 flex flex-wrap justify-center gap-3">
              <button type="button" onClick={loadPayment} className={paperBtnClass}>
                {t('common.retry')}
              </button>
              <Link to="/pricing" className="btn-lacquer !text-sm">
                {t('billing.checkout.backToPricing')}
              </Link>
            </div>
          </section>
        ) : (
          <section className="rounded-2xl border border-vn-rule bg-vn-paper-hi p-6 sm:p-8">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <h1 className="editorial-h2 min-w-0 text-headline text-vn-ink">
                {t('billing.checkout.title')}
              </h1>
              <span
                className={cn(
                  'shrink-0 rounded-full border px-3 py-1 text-xs font-semibold',
                  payment.status === 'paid'
                    ? 'border-vn-jade/40 bg-vn-jade-soft/50 text-vn-jade-ink'
                    : payment.status === 'failed'
                      ? 'border-vn-lacquer-soft bg-vn-lacquer/10 text-vn-lacquer-deep'
                      : 'border-vn-saffron bg-vn-saffron-soft/45 text-vn-ink'
                )}
              >
                {t(`billing.status.${payment.status}`)}
              </span>
            </div>

            <dl className="mt-6 divide-y divide-vn-rule rounded-xl border border-vn-rule bg-vn-paper px-4">
              <div className="flex items-center justify-between gap-3 py-3.5 text-sm">
                <dt className="font-medium text-vn-ink-2">{t('billing.checkout.planLabel')}</dt>
                <dd className="font-display font-semibold text-vn-ink">{planName}</dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-3.5 text-sm">
                <dt className="font-medium text-vn-ink-2">{t('billing.checkout.cycleLabel')}</dt>
                <dd className="text-right font-medium text-vn-ink">
                  {cycleLabel(payment.billing, payment.duration_days, t)}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-3.5 text-sm">
                <dt className="font-medium text-vn-ink-2">{t('billing.checkout.amountLabel')}</dt>
                <dd className="font-display text-xl font-bold tabular-nums text-vn-ink">
                  {formatPlanPriceVnd(payment.amount_vnd, lang)}
                </dd>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 py-3.5 text-xs">
                <dt className="font-medium text-vn-ink-2">{t('billing.checkout.orderId')}</dt>
                <dd className="break-all font-medium tabular-nums text-vn-ink-2">{payment.id}</dd>
              </div>
            </dl>

            {actionError && !checkoutDisabled ? (
              <p
                role="alert"
                className="mt-4 rounded-xl border border-vn-lacquer-soft bg-vn-lacquer/10 px-3.5 py-2.5 text-sm font-semibold text-vn-lacquer-deep"
              >
                {actionError}
              </p>
            ) : null}

            {payment.status === 'pending' ? (
              checkoutDisabled ? (
                <div
                  role="alert"
                  className="mt-6 rounded-xl border border-vn-rule bg-vn-paper p-5"
                >
                  <div className="flex items-start gap-3">
                    <Info
                      className="mt-0.5 h-5 w-5 shrink-0 text-vn-ink-2"
                      aria-hidden="true"
                    />
                    <div className="min-w-0 flex-1">
                      <h2 className="text-xl font-bold text-vn-ink">
                        {t('billing.pricing.checkoutDisabledTitle')}
                      </h2>
                      <p className="mt-1 text-sm leading-relaxed text-vn-ink-2">
                        {actionError || t('error.MOCK_PAYMENT_DISABLED')}
                      </p>
                    </div>
                  </div>
                  <div className="mt-5">
                    <Link to="/pricing" className="btn-lacquer !text-sm">
                      {t('billing.checkout.backToPricing')}
                    </Link>
                  </div>
                </div>
              ) : (
                <div className="mt-6 space-y-4">
                  <p className="text-sm leading-relaxed text-vn-ink-2">
                    {t('billing.checkout.mockInstructions')}
                  </p>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <button
                      type="button"
                      disabled={Boolean(submitting)}
                      onClick={() => handleComplete('success')}
                      className="btn-lacquer w-full !px-4 !text-sm !leading-snug"
                    >
                      {submitting === 'success' ? (
                        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                      ) : (
                        <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                      )}
                      <span>{t('billing.checkout.simulateSuccess')}</span>
                    </button>
                    <button
                      type="button"
                      disabled={Boolean(submitting)}
                      onClick={() => handleComplete('fail')}
                      className={cn(
                        paperBtnClass,
                        'w-full hover:border-vn-lacquer hover:bg-vn-lacquer/5 hover:text-vn-lacquer-deep'
                      )}
                    >
                      {submitting === 'fail' ? (
                        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                      ) : (
                        <XCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                      )}
                      <span>{t('billing.checkout.simulateFail')}</span>
                    </button>
                  </div>
                </div>
              )
            ) : payment.status === 'paid' ? (
              <div
                role="status"
                aria-live="polite"
                className="mt-6 rounded-xl border border-vn-jade/40 bg-vn-jade-soft/30 p-5"
              >
                <div className="flex items-start gap-3">
                  <CheckCircle2
                    className="mt-0.5 h-6 w-6 shrink-0 text-vn-jade-ink"
                    aria-hidden="true"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-xl font-bold text-vn-ink">
                        {t('billing.checkout.successTitle')}
                      </h2>
                      <span className="inline-flex items-center gap-1 rounded-full bg-vn-lacquer px-2.5 py-0.5 text-xs font-semibold text-white">
                        <Crown className="h-3 w-3" aria-hidden="true" />
                        <span>{planName}</span>
                      </span>
                    </div>
                    <p className="mt-1.5 text-sm leading-relaxed text-vn-ink-2">
                      {t('billing.checkout.successBody', { plan: planName })}
                    </p>
                    {subscription?.expires_at ? (
                      <p className="mt-1.5 text-xs font-semibold tabular-nums text-vn-jade-ink">
                        {t('billing.settings.expiresAt', {
                          date: formatBillingDate(subscription.expires_at, lang)
                        })}
                      </p>
                    ) : null}
                  </div>
                </div>
                <div className="mt-5 flex flex-wrap gap-3">
                  <Link to="/plan" className="btn-lacquer !text-sm">
                    <span>{t('billing.checkout.planNow')}</span>
                    <ArrowRight
                      className="btn-lacquer-arrow h-4 w-4 shrink-0"
                      aria-hidden="true"
                    />
                  </Link>
                  <Link to="/settings" className={paperBtnClass}>
                    {t('billing.checkout.viewYourPlan')}
                  </Link>
                </div>
              </div>
            ) : (
              <div
                role="status"
                aria-live="polite"
                className="mt-6 rounded-xl border border-vn-lacquer-soft bg-vn-lacquer/10 p-5"
              >
                <div className="flex items-start gap-3">
                  <XCircle
                    className="mt-0.5 h-6 w-6 shrink-0 text-vn-lacquer-deep"
                    aria-hidden="true"
                  />
                  <div className="min-w-0 flex-1">
                    <h2 className="text-xl font-bold text-vn-ink">
                      {t('billing.checkout.failTitle')}
                    </h2>
                    <p className="mt-1 text-sm leading-relaxed text-vn-ink-2">
                      {t('billing.checkout.failBody')}
                    </p>
                  </div>
                </div>
                <div className="mt-5">
                  <Link to="/pricing" className="btn-lacquer !text-sm">
                    {t('billing.checkout.backToPricing')}
                  </Link>
                </div>
              </div>
            )}
          </section>
        )}
      </main>

      <SiteFooter />
    </div>
  );
}
