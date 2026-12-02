import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Crown,
  FlaskConical,
  Loader2,
  XCircle
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import SiteHeader from '../components/SiteHeader.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { useEntitlements } from '../context/EntitlementsContext.jsx';
import { useNotifications } from '../context/NotificationContext.jsx';
import { useI18n } from '../i18n/I18nContext.jsx';
import { api } from '../lib/api.js';
import {
  formatBillingDate,
  formatPlanPriceVnd,
  getPlanDisplayName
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
  const { refreshEntitlements } = useEntitlements();
  const { refresh: refreshNotifications } = useNotifications();

  const [payment, setPayment] = useState(null);
  const [subscription, setSubscription] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [submitting, setSubmitting] = useState(null);
  const [actionError, setActionError] = useState('');

  const loadPayment = useCallback(async () => {
    if (!user || !paymentId) return;
    setLoading(true);
    setLoadError('');
    try {
      const detail = await api.getBillingPayment(paymentId);
      setPayment(detail);
    } catch (error) {
      setLoadError(translateApiError(t, error));
    } finally {
      setLoading(false);
    }
  }, [paymentId, t, user]);

  useEffect(() => {
    if (authLoading) return;
    if (!user) {
      setLoading(false);
      return;
    }
    loadPayment();
  }, [authLoading, user, loadPayment]);

  const handleComplete = async (result) => {
    if (!payment || submitting) return;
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
      setActionError(translateApiError(t, error));
    } finally {
      setSubmitting(null);
    }
  };

  const planName = payment
    ? getPlanDisplayName(payment.plan_code, lang, payment)
    : '';

  return (
    <div className="min-h-screen bg-slate-50">
      <SiteHeader />
      <main className="mx-auto w-full max-w-xl px-4 pb-16 pt-6 sm:px-6">
        <div className="mb-4">
          <Link
            to="/pricing"
            className="inline-flex min-h-10 items-center gap-1.5 rounded-xl px-2 text-xs font-bold text-slate-600 transition-colors hover:text-brand-700"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            {t('billing.checkout.backToPricing')}
          </Link>
        </div>

        <div
          role="status"
          className="mb-5 flex items-start gap-2.5 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs font-semibold text-amber-950"
        >
          <FlaskConical className="mt-0.5 h-4 w-4 shrink-0 text-amber-800" aria-hidden="true" />
          <div className="min-w-0">
            <p className="font-bold">{t('billing.mockBanner.title')}</p>
            <p className="mt-0.5 font-medium text-amber-900">{t('billing.mockBanner.body')}</p>
          </div>
        </div>

        {authLoading || (user && loading) ? (
          <div className="flex flex-col items-center justify-center gap-2 rounded-3xl border border-slate-200 bg-white p-10 text-sm font-semibold text-slate-600 shadow-card">
            <Loader2 className="h-6 w-6 animate-spin text-brand-600" aria-hidden="true" />
            <span>{t('common.loading')}</span>
          </div>
        ) : !user ? (
          <section className="flex flex-col items-center rounded-3xl border border-slate-200 bg-white p-8 text-center shadow-card">
            <span className="grid h-14 w-14 place-items-center rounded-2xl bg-brand-50 text-brand-700">
              <Crown className="h-7 w-7" aria-hidden="true" />
            </span>
            <h1 className="mt-5 font-display text-xl font-extrabold text-slate-900">
              {t('billing.checkout.signInTitle')}
            </h1>
            <p className="mt-2 text-sm leading-relaxed text-slate-600">
              {t('billing.checkout.signInBody')}
            </p>
            <button
              type="button"
              onClick={() => openAuth('login')}
              className="btn-primary mt-6 min-h-11 text-xs font-bold"
            >
              {t('auth.signIn')}
            </button>
          </section>
        ) : loadError || !payment ? (
          <section className="flex flex-col items-center rounded-3xl border border-rose-200 bg-white p-8 text-center shadow-card">
            <span className="grid h-14 w-14 place-items-center rounded-2xl bg-rose-50 text-rose-700">
              <AlertCircle className="h-7 w-7" aria-hidden="true" />
            </span>
            <h1 className="mt-4 font-display text-xl font-extrabold text-slate-900">
              {t('billing.checkout.loadErrorTitle')}
            </h1>
            <p className="mt-2 text-sm text-slate-600">{loadError || t('error.default')}</p>
            <div className="mt-6 flex flex-wrap justify-center gap-2">
              <button type="button" onClick={loadPayment} className="btn-secondary min-h-11 text-xs">
                {t('common.retry')}
              </button>
              <Link to="/pricing" className="btn-primary min-h-11 text-xs">
                {t('billing.checkout.backToPricing')}
              </Link>
            </div>
          </section>
        ) : (
          <section className="rounded-3xl border border-slate-200 bg-white p-6 shadow-card sm:p-7">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-[11px] font-bold uppercase tracking-wider text-brand-700">
                  {t('billing.checkout.eyebrow')}
                </p>
                <h1 className="mt-1 font-display text-2xl font-extrabold tracking-tight text-slate-900">
                  {t('billing.checkout.title')}
                </h1>
              </div>
              <span
                className={cn(
                  'shrink-0 rounded-full px-3 py-1 text-xs font-bold',
                  payment.status === 'paid'
                    ? 'bg-emerald-100 text-emerald-800'
                    : payment.status === 'failed'
                      ? 'bg-rose-100 text-rose-800'
                      : 'bg-amber-100 text-amber-900'
                )}
              >
                {t(`billing.status.${payment.status}`)}
              </span>
            </div>

            <dl className="mt-5 divide-y divide-slate-100 rounded-2xl border border-slate-200 bg-slate-50/70 px-4">
              <div className="flex items-center justify-between gap-3 py-3 text-sm">
                <dt className="font-semibold text-slate-600">{t('billing.checkout.planLabel')}</dt>
                <dd className="font-display font-extrabold text-slate-900">{planName}</dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-3 text-sm">
                <dt className="font-semibold text-slate-600">{t('billing.checkout.cycleLabel')}</dt>
                <dd className="font-semibold text-slate-900">
                  {cycleLabel(payment.billing, payment.duration_days, t)}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-3 text-sm">
                <dt className="font-semibold text-slate-600">{t('billing.checkout.amountLabel')}</dt>
                <dd className="font-display text-lg font-extrabold tabular-nums text-slate-900">
                  {formatPlanPriceVnd(payment.amount_vnd, lang)}
                </dd>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 py-3 text-xs">
                <dt className="font-semibold text-slate-600">{t('billing.checkout.orderId')}</dt>
                <dd className="break-all font-mono font-semibold text-slate-700">{payment.id}</dd>
              </div>
            </dl>

            {actionError ? (
              <p
                role="alert"
                className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-semibold text-rose-800"
              >
                {actionError}
              </p>
            ) : null}

            {payment.status === 'pending' ? (
              <div className="mt-6 space-y-3">
                <p className="text-xs leading-relaxed text-slate-600">
                  {t('billing.checkout.mockInstructions')}
                </p>
                <div className="grid gap-2.5 sm:grid-cols-2">
                  <button
                    type="button"
                    disabled={Boolean(submitting)}
                    onClick={() => handleComplete('success')}
                    className="btn-primary min-h-12 w-full text-xs font-bold"
                  >
                    {submitting === 'success' ? (
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    ) : (
                      <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                    )}
                    <span>{t('billing.checkout.simulateSuccess')}</span>
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(submitting)}
                    onClick={() => handleComplete('fail')}
                    className="btn-secondary min-h-12 w-full border-rose-200 text-xs font-bold text-rose-700 hover:border-rose-300 hover:bg-rose-50 hover:text-rose-800"
                  >
                    {submitting === 'fail' ? (
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    ) : (
                      <XCircle className="h-4 w-4" aria-hidden="true" />
                    )}
                    <span>{t('billing.checkout.simulateFail')}</span>
                  </button>
                </div>
              </div>
            ) : payment.status === 'paid' ? (
              <div
                role="status"
                aria-live="polite"
                className="mt-6 rounded-2xl border border-emerald-200 bg-emerald-50 p-5"
              >
                <div className="flex items-start gap-3">
                  <CheckCircle2 className="mt-0.5 h-6 w-6 shrink-0 text-emerald-700" aria-hidden="true" />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="font-display text-base font-extrabold text-emerald-950">
                        {t('billing.checkout.successTitle')}
                      </h2>
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-700 px-2.5 py-0.5 text-[11px] font-bold text-white">
                        <Crown className="h-3 w-3" aria-hidden="true" />
                        {planName}
                      </span>
                    </div>
                    <p className="mt-1.5 text-xs leading-relaxed text-emerald-900">
                      {t('billing.checkout.successBody', { plan: planName })}
                    </p>
                    {subscription?.expires_at ? (
                      <p className="mt-1 text-xs font-semibold tabular-nums text-emerald-800">
                        {t('billing.settings.expiresAt', {
                          date: formatBillingDate(subscription.expires_at, lang)
                        })}
                      </p>
                    ) : null}
                  </div>
                </div>
                <div className="mt-4 flex flex-wrap gap-2">
                  <Link to="/#plan" className="btn-primary min-h-11 text-xs font-bold">
                    <span>{t('billing.checkout.planNow')}</span>
                    <ArrowRight className="h-4 w-4" aria-hidden="true" />
                  </Link>
                  <Link to="/settings" className="btn-secondary min-h-11 text-xs font-bold">
                    {t('billing.checkout.viewYourPlan')}
                  </Link>
                </div>
              </div>
            ) : (
              <div
                role="status"
                aria-live="polite"
                className="mt-6 rounded-2xl border border-rose-200 bg-rose-50 p-5"
              >
                <div className="flex items-start gap-3">
                  <XCircle className="mt-0.5 h-6 w-6 shrink-0 text-rose-700" aria-hidden="true" />
                  <div className="min-w-0 flex-1">
                    <h2 className="font-display text-base font-extrabold text-rose-950">
                      {t('billing.checkout.failTitle')}
                    </h2>
                    <p className="mt-1 text-xs leading-relaxed text-rose-900">
                      {t('billing.checkout.failBody')}
                    </p>
                  </div>
                </div>
                <div className="mt-4">
                  <Link to="/pricing" className="btn-primary min-h-11 text-xs font-bold">
                    {t('billing.checkout.backToPricing')}
                  </Link>
                </div>
              </div>
            )}
          </section>
        )}
      </main>
    </div>
  );
}
