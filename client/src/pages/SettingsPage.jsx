import {
  ArrowRight,
  BarChart3,
  Crown,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Lock,
  Receipt,
  RefreshCw,
  Settings as SettingsIcon,
  ShieldCheck,
  Trash2
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import GoogleSignInButton from '../components/GoogleSignInButton.jsx';
import Modal from '../components/Modal.jsx';
import RecoveryCodePanel from '../components/RecoveryCodePanel.jsx';
import RecoveryEmailSection from '../components/settings/RecoveryEmailSection.jsx';
import SiteHeader from '../components/SiteHeader.jsx';
import Toast from '../components/Toast.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { useEntitlements } from '../context/EntitlementsContext.jsx';
import { useAiModelName } from '../context/NotificationContext.jsx';
import { useI18n } from '../i18n/I18nContext.jsx';
import { DEMO, Black } from '../demo.jsx';
import { api } from '../lib/api.js';
import {
  calcUsagePercent,
  formatBillingDate,
  formatPlanPriceVnd,
  formatUsageText,
  getPlanDisplayName,
  hasActivePaidSubscription,
  normalizePlanCode
} from '../lib/billing.js';
import { cn } from '../lib/cn.js';
import { translateApiError } from '../lib/errors.js';
import { checkPassword } from '../lib/passwordPolicy.js';
import { blockImeEnter } from '../lib/recoveryCode.js';

function SignInCard() {
  const { t } = useI18n();
  const { openAuth } = useAuth();

  return (
    <div className="mx-auto mt-10 flex max-w-md flex-col items-center rounded-2xl border border-vn-rule bg-vn-paper-hi p-8 text-center sm:mt-16">
      <span className="grid h-14 w-14 place-items-center rounded-2xl bg-vn-lacquer/10 text-vn-lacquer-deep">
        <SettingsIcon className="h-7 w-7" />
      </span>
      <h1 className="mt-5 text-xl font-bold text-vn-ink">
        {t('settings.signIn.title')}
      </h1>
      <p className="mt-2 text-sm leading-relaxed text-vn-muted">{t('settings.signIn.body')}</p>
      <button type="button" onClick={() => openAuth('register')} className="btn-primary mt-6 text-xs">
        {t('settings.signIn.cta')}
      </button>
    </div>
  );
}

export default function SettingsPage() {
  const { lang, t } = useI18n();
  const aiModel = useAiModelName();
  const { user, loading: authLoading, deleteAccount, updateUser } = useAuth();
  const {
    plan,
    plan_name_vi,
    plan_name_en,
    subscription,
    limits,
    usage,
    checkoutEnabled,
    loading: billingLoading,
    refreshEntitlements
  } = useEntitlements();
  const hasActivePaidPlan = hasActivePaidSubscription({ plan, subscription });
  const showPlanIdentity = checkoutEnabled || hasActivePaidPlan;
  const billingSubline = billingLoading
    ? t('common.loading')
    : showPlanIdentity && subscription?.expires_at
      ? t('billing.settings.expiresAt', {
          date: formatBillingDate(subscription.expires_at, lang)
        })
      : checkoutEnabled
        ? t('billing.settings.noExpiry')
        : '';

  const [settings, setSettings] = useState(null);
  const [payments, setPayments] = useState([]);
  const [paymentsLoading, setPaymentsLoading] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState(null);
  const [emailRecoveryEnabled, setEmailRecoveryEnabled] = useState(false);

  const [passwords, setPasswords] = useState({ current: '', next: '', confirm: '' });
  const [showPasswords, setShowPasswords] = useState({
    current: false,
    next: false,
    confirm: false
  });
  const [passwordSaving, setPasswordSaving] = useState(false);
  const [passwordError, setPasswordError] = useState('');

  // Security: recovery code state
  const [showRegenForm, setShowRegenForm] = useState(false);
  const [regenPassword, setRegenPassword] = useState('');
  const [showRegenPassword, setShowRegenPassword] = useState(false);
  const [regenSubmitting, setRegenSubmitting] = useState(false);
  const [regenError, setRegenError] = useState('');
  const [generatedRecoveryCode, setGeneratedRecoveryCode] = useState('');
  const regenTriggerRef = useRef(null);
  const regenPasswordRef = useRef(null);

  const [deleteConfirm, setDeleteConfirm] = useState('');
  const [deletePassword, setDeletePassword] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');

  useEffect(() => {
    let active = true;
    api
      .getAuthConfig()
      .then((config) => {
        if (active) setEmailRecoveryEnabled(Boolean(config?.email_recovery_enabled));
      })
      .catch(() => {
        if (active) setEmailRecoveryEnabled(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!showRegenForm) return undefined;
    const rafId = requestAnimationFrame(() => regenPasswordRef.current?.focus());
    return () => cancelAnimationFrame(rafId);
  }, [showRegenForm]);

  useEffect(() => {
    if (authLoading) return undefined;
    if (!user) {
      setSettings(null);
      setPayments([]);
      setPaymentsLoading(false);
      setLoading(false);
      return undefined;
    }

    let active = true;
    setLoading(true);
    setPaymentsLoading(true);

    const settingsPromise = api
      .getSettings()
      .then((data) => {
        if (active) setSettings(data.settings);
      })
      .catch((error) => {
        if (active) setToast({ message: translateApiError(t, error), tone: 'error' });
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    const paymentsPromise = api
      .getBillingPayments()
      .then((data) => {
        if (active) setPayments(Array.isArray(data?.payments) ? data.payments : []);
      })
      .catch(() => {
        if (active) setPayments([]);
      })
      .finally(() => {
        if (active) setPaymentsLoading(false);
      });

    refreshEntitlements();
    Promise.allSettled([settingsPromise, paymentsPromise]);

    return () => {
      active = false;
    };
  }, [user, authLoading, t, refreshEntitlements]);

  const update = (patch) => setSettings((current) => ({ ...current, ...patch }));

  const handleSave = async (event) => {
    event.preventDefault();
    if (!settings || saving) return;

    setSaving(true);
    try {
      const data = await api.updateSettings({
        tone: settings.tone,
        ai_interaction: settings.ai_interaction
      });
      setSettings(data.settings);
      setToast({ message: t('settings.saved'), tone: 'success' });
    } catch (error) {
      setToast({ message: translateApiError(t, error), tone: 'error' });
    } finally {
      setSaving(false);
    }
  };

  const passwordCheck = checkPassword(passwords.next, user?.username || '');
  const visiblePasswordRules = user?.username
    ? passwordCheck.rules
    : passwordCheck.rules.filter((rule) => rule.id !== 'noUsername');

  const togglePasswordVisibility = (field) => {
    setShowPasswords((current) => ({ ...current, [field]: !current[field] }));
  };

  const handleChangePassword = async (event) => {
    event.preventDefault();
    if (passwordSaving) return;
    if (!passwordCheck.valid) {
      setPasswordError(t(`error.${passwordCheck.code}`));
      return;
    }
    if (passwords.next !== passwords.confirm) {
      setPasswordError(t('settings.password.mismatch'));
      return;
    }

    setPasswordSaving(true);
    setPasswordError('');
    try {
      await api.changePassword({
        current_password: passwords.current,
        new_password: passwords.next
      });
      setPasswords({ current: '', next: '', confirm: '' });
      setShowPasswords({ current: false, next: false, confirm: false });
      setToast({ message: t('settings.password.saved'), tone: 'success' });
    } catch (error) {
      setPasswordError(translateApiError(t, error));
    } finally {
      setPasswordSaving(false);
    }
  };

  const handleRegenerateRecoveryCode = async (event) => {
    event.preventDefault();
    if (regenSubmitting) return;
    if (!regenPassword) {
      setRegenError(t('error.AUTH_PASSWORD_REQUIRED'));
      requestAnimationFrame(() => regenPasswordRef.current?.focus());
      return;
    }

    setRegenSubmitting(true);
    setRegenError('');
    try {
      const data = await api.regenerateRecoveryCode({ current_password: regenPassword });
      setRegenPassword('');
      setShowRegenPassword(false);
      setShowRegenForm(false);
      updateUser({ has_recovery_code: true });
      if (data?.recovery_code) {
        setGeneratedRecoveryCode(data.recovery_code);
      } else {
        setToast({ message: t('settings.security.recovery.savedToast'), tone: 'success' });
      }
    } catch (error) {
      setRegenError(translateApiError(t, error));
      requestAnimationFrame(() => regenPasswordRef.current?.focus());
    } finally {
      setRegenSubmitting(false);
    }
  };

  const performDelete = async (payload) => {
    if (deleting) return;
    setDeleting(true);
    setDeleteError('');
    try {
      await deleteAccount(payload);
      setToast({ message: t('settings.danger.deleted'), tone: 'success' });
    } catch (error) {
      setDeleteError(translateApiError(t, error));
    } finally {
      setDeleting(false);
    }
  };

  const handleDelete = (event) => {
    event.preventDefault();
    if (deleteConfirm.trim() !== 'DELETE' || !deletePassword) return;
    performDelete({ password: deletePassword });
  };

  if (DEMO) {
    return (
      <div className="min-h-screen bg-vn-paper">
        <SiteHeader />
        <main className="mx-auto w-full max-w-2xl px-4 pb-16 pt-6 sm:px-6 lg:px-8">
          <div className="page-hero !p-5">
            <div>
              <h1 className="font-display text-2xl font-bold tracking-tight text-white">
                {t('settings.title')}
              </h1>
              <p className="mt-1 text-sm font-medium text-[#D8CFC0]">{t('settings.subtitle', { model: aiModel })}</p>
            </div>
          </div>

          <div className="mt-4 grid gap-4">
            <section className="rounded-2xl border border-vn-rule bg-vn-paper-hi p-5">
              <h2 className="font-display text-sm font-semibold text-vn-ink">
                {t('settings.account.title')}
              </h2>
              <div className="mt-3 grid gap-2.5">
                <Black className="h-10 w-full rounded-xl" />
                <Black className="h-10 w-4/5 rounded-xl" />
              </div>
            </section>

            <section className="rounded-2xl border border-vn-rule bg-vn-paper-hi p-5">
              <div className="grid gap-4 sm:grid-cols-2">
                <label className="grid gap-1.5">
                  <span className="label !mb-0">{t('settings.tone')}</span>
                  <select disabled className="input opacity-100">
                    <option>{t('settings.tone.friendly')}</option>
                  </select>
                </label>
                <label className="grid gap-1.5">
                  <span className="label !mb-0">{t('settings.interaction')}</span>
                  <select disabled className="input opacity-100">
                    <option>{t('settings.interaction.guided')}</option>
                  </select>
                </label>
              </div>
              <button type="button" disabled className="btn-primary mt-4 !px-4 !py-2 text-xs">
                {t('settings.save')}
              </button>
            </section>

            <section className="rounded-2xl border border-vn-rule bg-vn-paper-hi p-5">
              <h2 className="font-display text-sm font-semibold text-vn-ink">
                {t('settings.password.title')}
              </h2>
              <p className="mt-1 text-sm text-vn-muted">{t('settings.password.body')}</p>
              <div className="mt-3 grid gap-3">
                {[
                  t('settings.password.current'),
                  t('settings.password.new'),
                  t('settings.password.confirm')
                ].map((label) => (
                  <label key={label} className="grid gap-1.5">
                    <span className="label !mb-0">{label}</span>
                    <input type="password" disabled className="input" placeholder="••••••••" />
                  </label>
                ))}
              </div>
              <button type="button" disabled className="btn-primary mt-4 !px-4 !py-2 text-xs">
                {t('settings.password.submit')}
              </button>
            </section>

            <section className="rounded-2xl border border-rose-200 bg-vn-paper-hi p-5">
              <h2 className="font-display text-sm font-semibold text-rose-700">
                {t('settings.danger.title')}
              </h2>
              <p className="mt-1 text-sm leading-relaxed text-vn-muted">
                {t('settings.danger.body')}
              </p>
              <input disabled className="input mt-3" placeholder={t('settings.danger.confirmLabel')} />
            </section>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-vn-paper">
      <SiteHeader />
      {/* Under 19em (a phone with text enlarged to 150-200%) long button labels wrap instead of
          pushing the page sideways. 320px at the default text size is 20em, so it never applies there.
          Under 12em (200%) the rem padding of the nested cards would leave no room for a word: trim it. */}
      <main className="mx-auto w-full max-w-2xl px-4 pb-16 pt-6 sm:px-6 lg:px-8 max-[19em]:[&_:is(a,button)]:whitespace-normal max-[12em]:px-2 max-[12em]:[&>:is(section,form)]:px-2">
        {authLoading || (user && loading) ? (
          <div className="mt-16 flex items-center justify-center gap-2 text-sm font-medium text-vn-muted">
            <Loader2 className="h-5 w-5 animate-spin text-vn-lacquer-deep" />
            {t('common.loading')}
          </div>
        ) : !user ? (
          <SignInCard />
        ) : settings ? (
          <>
            <div className="page-hero !p-5">
              <div>
                <h1 className="text-2xl font-bold tracking-tight text-vn-paper-hi">
                  {t('settings.title')}
                </h1>
                <p className="mt-1 text-sm font-medium text-[#D8CFC0]">{t('settings.subtitle', { model: aiModel })}</p>
              </div>
            </div>

            <div className="mt-4 flex items-center gap-3 rounded-2xl border border-vn-rule bg-vn-paper-hi px-4 py-3">
              <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-vn-lacquer font-display text-base font-bold text-white">
                {(user.display_name || user.username).charAt(0).toUpperCase()}
              </span>
              <div className="min-w-0">
                <p className="text-xs font-semibold text-vn-muted">
                  {t('settings.account.title')}
                </p>
                <p className="truncate text-sm font-semibold text-vn-ink">
                  {user.display_name || user.username}
                </p>
                <p className="truncate text-xs font-medium text-vn-muted">
                  {user.email ? `${user.email} · ` : ''}
                  {user.has_password
                    ? t('settings.account.password')
                    : t('settings.account.google')}
                </p>
              </div>
            </div>

            <section
              aria-labelledby="settings-billing-heading"
              className="mt-5 rounded-2xl border border-vn-rule bg-vn-paper-hi p-5 sm:p-6"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex min-w-0 items-center gap-2.5">
                  <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-vn-lacquer/10 text-vn-lacquer-deep">
                    {showPlanIdentity ? (
                      <Crown className="h-4 w-4" aria-hidden="true" />
                    ) : (
                      <BarChart3 className="h-4 w-4" aria-hidden="true" />
                    )}
                  </span>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2
                        id="settings-billing-heading"
                        className="text-xl font-bold text-vn-ink"
                      >
                        {showPlanIdentity
                          ? t('billing.settings.title')
                          : t('billing.settings.usageTitle')}
                      </h2>
                      {showPlanIdentity ? (
                        <span
                          className={cn(
                            'rounded-full px-2.5 py-0.5 text-xs font-semibold',
                            normalizePlanCode(plan) === 'plus'
                              ? 'bg-vn-lacquer text-white'
                              : 'bg-vn-paper-2 text-vn-ink'
                          )}
                        >
                          {getPlanDisplayName(plan, lang, { plan_name_vi, plan_name_en })}
                        </span>
                      ) : null}
                    </div>
                    {billingSubline ? (
                      <p className="mt-0.5 text-xs text-vn-ink-2">{billingSubline}</p>
                    ) : null}
                  </div>
                </div>
                {checkoutEnabled ? (
                  <Link
                    to="/pricing"
                    className="btn-lacquer !min-h-[44px] !px-4 !py-2 text-center !text-xs"
                  >
                    <span>{t('billing.settings.viewPlansCta')}</span>
                    <ArrowRight className="btn-lacquer-arrow h-3.5 w-3.5" aria-hidden="true" />
                  </Link>
                ) : null}
              </div>

              <div className="mt-4 grid gap-3 sm:grid-cols-2">
                {[
                  {
                    key: 'ai_trips',
                    label: t('billing.settings.usageAiTrips'),
                    used: usage?.ai_trips_per_month ?? 0,
                    limit: limits?.ai_trips_per_month
                  },
                  {
                    key: 'saved_trips',
                    label: t('billing.settings.usageSavedTrips'),
                    used: usage?.saved_trips ?? 0,
                    limit: limits?.saved_trips
                  }
                ].map((meter) => {
                  const unlimited = meter.limit === null || meter.limit === undefined;
                  const percent = calcUsagePercent(meter.used, meter.limit);
                  const ratioText = formatUsageText(
                    meter.used,
                    meter.limit,
                    t('billing.unlimited')
                  );
                  return (
                    <div
                      key={meter.key}
                      className="rounded-xl border border-vn-rule bg-vn-paper p-3.5"
                    >
                      <div className="flex flex-wrap items-baseline justify-between gap-x-2">
                        <span className="text-xs font-semibold text-vn-ink-2">{meter.label}</span>
                        <span className="text-xs font-semibold tabular-nums text-vn-ink">
                          {ratioText}
                        </span>
                      </div>
                      <div
                        className="mt-2 h-2 w-full overflow-hidden rounded-full bg-vn-paper-2"
                        role="progressbar"
                        aria-label={meter.label}
                        aria-valuenow={unlimited ? 0 : meter.used}
                        aria-valuemin={0}
                        aria-valuemax={unlimited ? undefined : meter.limit}
                        aria-valuetext={ratioText}
                      >
                        <div
                          className={cn(
                            'h-full w-full origin-left rounded-full',
                            unlimited
                              ? 'bg-vn-jade'
                              : percent >= 100
                                ? 'bg-vn-lacquer'
                                : percent >= 80
                                  ? 'bg-vn-saffron'
                                  : 'bg-vn-ink'
                          )}
                          style={{
                            transform: `scaleX(${unlimited ? 0.18 : Math.max(0, percent) / 100})`
                          }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>

              {checkoutEnabled || payments.length > 0 ? (
                <div className="mt-5 border-t border-vn-rule pt-4">
                  <div className="flex items-center gap-2">
                    <Receipt className="h-4 w-4 text-vn-muted" aria-hidden="true" />
                    <h3 className="text-sm font-semibold text-vn-ink">
                      {t('billing.settings.historyTitle')}
                    </h3>
                  </div>
                  {paymentsLoading ? (
                    <p className="mt-2 text-xs text-vn-muted">{t('common.loading')}</p>
                  ) : payments.length === 0 ? (
                    <p className="mt-2 text-xs text-vn-muted">
                      {t('billing.settings.historyEmpty')}
                    </p>
                  ) : (
                    <ul className="mt-3 divide-y divide-vn-rule/80 rounded-xl border border-vn-rule bg-vn-paper">
                      {payments.map((item) => {
                        const cycleText =
                          item.billing === 'yearly'
                            ? t('billing.cycle.yearly')
                            : item.billing === 'monthly'
                              ? t('billing.cycle.monthly')
                              : item.billing === 'trip_pass'
                                ? t('billing.cycle.tripPassDays', {
                                    days: item.duration_days || 30
                                  })
                                : null;
                        return (
                          <li
                            key={item.id}
                            className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-xs"
                          >
                            <div className="min-w-0">
                              <p className="font-semibold text-vn-ink">
                                {getPlanDisplayName(item.plan_code, lang)}
                                {cycleText ? (
                                  <span className="ml-1.5 font-medium text-vn-ink-2">
                                    · {cycleText}
                                  </span>
                                ) : null}
                                <span className="ml-1.5 font-medium text-vn-muted">
                                  · {formatBillingDate(item.created_at, lang)}
                                </span>
                              </p>
                            </div>
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-semibold tabular-nums text-vn-ink">
                                {formatPlanPriceVnd(item.amount_vnd, lang)}
                              </span>
                              <span
                                className={cn(
                                  'rounded-full border px-2 py-0.5 text-xs font-semibold',
                                  item.status === 'paid'
                                    ? 'border-vn-jade/40 bg-vn-jade-soft/50 text-vn-jade-ink'
                                    : item.status === 'failed'
                                      ? 'border-vn-lacquer-soft bg-vn-lacquer/10 text-vn-lacquer-deep'
                                      : 'border-vn-saffron bg-vn-saffron-soft/45 text-vn-ink'
                                )}
                              >
                                {t(`billing.status.${item.status}`)}
                              </span>
                              {checkoutEnabled && item.status === 'pending' ? (
                                <Link
                                  to={`/billing/checkout/${item.id}`}
                                  className="font-semibold text-vn-lacquer-deep underline underline-offset-2 hover:text-vn-lacquer"
                                >
                                  {t('billing.settings.continuePayment')}
                                </Link>
                              ) : null}
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              ) : null}
            </section>

            <form
              onSubmit={handleSave}
              className="mt-5 grid gap-5 rounded-2xl border border-vn-rule bg-vn-paper-hi p-5 sm:p-6"
            >
              <label className="grid gap-1.5">
                <span className="label !mb-0">{t('settings.tone')}</span>
                <select
                  className="input"
                  value={settings.tone}
                  onChange={(event) => update({ tone: event.target.value })}
                >
                  <option value="friendly">{t('settings.tone.friendly')}</option>
                  <option value="concise">{t('settings.tone.concise')}</option>
                  <option value="playful">{t('settings.tone.playful')}</option>
                </select>
              </label>

              <label className="grid gap-1.5">
                <span className="label !mb-0">{t('settings.interaction')}</span>
                <select
                  className="input"
                  value={settings.ai_interaction}
                  onChange={(event) => update({ ai_interaction: event.target.value })}
                >
                  <option value="guided">{t('settings.interaction.guided')}</option>
                  <option value="minimal">{t('settings.interaction.minimal')}</option>
                </select>
              </label>

              <div className="flex justify-end">
                <button type="submit" disabled={saving} className="btn-primary text-xs">
                  {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                  {saving ? t('settings.saving') : t('settings.save')}
                </button>
              </div>
            </form>

            <section className="mt-5 rounded-2xl border border-vn-rule bg-vn-paper-hi p-5 sm:p-6">
              <div className="flex items-center gap-2.5">
                <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-vn-lacquer/10 text-vn-lacquer-deep">
                  <ShieldCheck className="h-4 w-4" />
                </span>
                <h2 className="font-display text-base font-bold text-vn-ink">
                  {t('settings.privacy.title')}
                </h2>
              </div>
              <p className="mt-2 text-sm leading-relaxed text-vn-ink-2">
                {t('settings.privacy.body')}
              </p>
              <p className="mt-2 text-sm leading-relaxed text-vn-ink-2">
                {t('settings.privacy.cookies')}
              </p>
            </section>

            <section className="mt-5 rounded-2xl border border-vn-rule bg-vn-paper-hi p-5 sm:p-6">
              <div className="flex items-center gap-2.5">
                <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-vn-lacquer/10 text-vn-lacquer-deep">
                  <KeyRound className="h-4 w-4" />
                </span>
                <h2 className="font-display text-base font-bold text-vn-ink">
                  {t('settings.password.title')}
                </h2>
              </div>
              {user.has_password ? (
                <form onSubmit={handleChangePassword} onKeyDown={blockImeEnter} className="mt-3 grid gap-3">
                  <div className="grid gap-1.5">
                    <label htmlFor="settings-password-current" className="label !mb-0">
                      {t('settings.password.current')}
                    </label>
                    <div className="relative">
                      <input
                        id="settings-password-current"
                        type={showPasswords.current ? 'text' : 'password'}
                        className="input pr-11"
                        value={passwords.current}
                        onChange={(event) => {
                          setPasswords((current) => ({ ...current, current: event.target.value }));
                          if (passwordError) setPasswordError('');
                        }}
                        autoComplete="current-password"
                        maxLength={72}
                        required
                      />
                      <button
                        type="button"
                        onClick={() => togglePasswordVisibility('current')}
                        aria-label={
                          showPasswords.current ? t('auth.hidePassword') : t('auth.showPassword')
                        }
                        aria-pressed={showPasswords.current}
                        className="touch-target absolute right-1.5 top-1/2 grid h-8 w-8 -translate-y-1/2 place-items-center rounded-lg text-vn-muted transition-colors hover:bg-vn-paper-2 hover:text-vn-ink-2"
                      >
                        {showPasswords.current ? (
                          <EyeOff className="h-4 w-4" aria-hidden="true" />
                        ) : (
                          <Eye className="h-4 w-4" aria-hidden="true" />
                        )}
                      </button>
                    </div>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="grid gap-1.5">
                      <label htmlFor="settings-password-next" className="label !mb-0">
                        {t('settings.password.new')}
                      </label>
                      <div className="relative">
                        <input
                          id="settings-password-next"
                          type={showPasswords.next ? 'text' : 'password'}
                          className="input pr-11"
                          value={passwords.next}
                          onChange={(event) => {
                            setPasswords((current) => ({ ...current, next: event.target.value }));
                            if (passwordError) setPasswordError('');
                          }}
                          aria-describedby="settings-password-rules"
                          autoComplete="new-password"
                          minLength={8}
                          maxLength={64}
                          required
                        />
                        <button
                          type="button"
                          onClick={() => togglePasswordVisibility('next')}
                          aria-label={
                            showPasswords.next ? t('auth.hidePassword') : t('auth.showPassword')
                          }
                          aria-pressed={showPasswords.next}
                          className="touch-target absolute right-1.5 top-1/2 grid h-8 w-8 -translate-y-1/2 place-items-center rounded-lg text-vn-muted transition-colors hover:bg-vn-paper-2 hover:text-vn-ink-2"
                        >
                          {showPasswords.next ? (
                            <EyeOff className="h-4 w-4" aria-hidden="true" />
                          ) : (
                            <Eye className="h-4 w-4" aria-hidden="true" />
                          )}
                        </button>
                      </div>
                    </div>
                    <div className="grid gap-1.5">
                      <label htmlFor="settings-password-confirm" className="label !mb-0">
                        {t('settings.password.confirm')}
                      </label>
                      <div className="relative">
                        <input
                          id="settings-password-confirm"
                          type={showPasswords.confirm ? 'text' : 'password'}
                          className="input pr-11"
                          value={passwords.confirm}
                          onChange={(event) => {
                            setPasswords((current) => ({ ...current, confirm: event.target.value }));
                            if (passwordError) setPasswordError('');
                          }}
                          autoComplete="new-password"
                          minLength={8}
                          maxLength={64}
                          required
                        />
                        <button
                          type="button"
                          onClick={() => togglePasswordVisibility('confirm')}
                          aria-label={
                            showPasswords.confirm ? t('auth.hidePassword') : t('auth.showPassword')
                          }
                          aria-pressed={showPasswords.confirm}
                          className="touch-target absolute right-1.5 top-1/2 grid h-8 w-8 -translate-y-1/2 place-items-center rounded-lg text-vn-muted transition-colors hover:bg-vn-paper-2 hover:text-vn-ink-2"
                        >
                          {showPasswords.confirm ? (
                            <EyeOff className="h-4 w-4" aria-hidden="true" />
                          ) : (
                            <Eye className="h-4 w-4" aria-hidden="true" />
                          )}
                        </button>
                      </div>
                    </div>
                  </div>
                  <ul
                    id="settings-password-rules"
                    className="grid gap-1 text-sm"
                  >
                    {visiblePasswordRules.map((rule) => (
                      <li
                        key={rule.id}
                        className={cn(
                          'flex items-start gap-1.5 leading-snug transition-colors',
                          rule.ok ? 'font-medium text-vn-lacquer-deep' : 'text-vn-ink-2'
                        )}
                      >
                        <span aria-hidden="true" className="w-3.5 shrink-0 text-center font-semibold">
                          {rule.ok ? '✓' : '○'}
                        </span>
                        <span>{t(`auth.rule.${rule.id}`)}</span>
                      </li>
                    ))}
                  </ul>
                  {passwordError ? (
                    <p
                      role="alert"
                      className="rounded-xl bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-700"
                    >
                      {passwordError}
                    </p>
                  ) : null}
                  <div className="flex justify-end">
                    <button type="submit" disabled={passwordSaving} className="btn-primary text-xs">
                      {passwordSaving ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : null}
                      {passwordSaving
                        ? t('settings.password.saving')
                        : t('settings.password.submit')}
                    </button>
                  </div>
                </form>
              ) : (
                <p className="mt-2 text-sm leading-relaxed text-vn-ink-2">
                  {t('settings.password.google')}
                </p>
              )}
            </section>

            <section className="mt-5 rounded-2xl border border-vn-rule bg-vn-paper-hi p-5 sm:p-6">
              <div className="flex items-center gap-2.5">
                <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-vn-lacquer/10 text-vn-lacquer-deep">
                  <Lock className="h-4 w-4" aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <h2 className="font-display text-base font-bold text-vn-ink">
                    {t('settings.security.title')}
                  </h2>
                  <p className="text-sm text-vn-ink-2">{t('settings.security.subtitle')}</p>
                </div>
              </div>

              <div className="mt-4 grid gap-5">
                {/* Recovery code */}
                <div className="rounded-xl border border-vn-rule bg-vn-paper p-4 max-[12em]:px-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <h3
                        id="settings-recovery-heading"
                        className="text-sm font-semibold text-vn-ink"
                      >
                        {t('settings.security.recovery.title')}
                      </h3>
                      {user.has_password && typeof user.has_recovery_code === 'boolean' ? (
                        <span
                          className={cn(
                            'rounded-xl px-2.5 py-0.5 text-xs font-semibold',
                            user.has_recovery_code
                              ? 'bg-vn-lacquer/15 text-vn-ink-2'
                              : 'bg-amber-100 text-amber-800'
                          )}
                        >
                          {user.has_recovery_code
                            ? t('settings.security.recovery.active')
                            : t('settings.security.recovery.none')}
                        </span>
                      ) : null}
                    </div>
                    {user.has_password && !showRegenForm ? (
                      <button
                        ref={regenTriggerRef}
                        type="button"
                        onClick={() => {
                          setShowRegenForm(true);
                          setRegenError('');
                          setRegenPassword('');
                        }}
                        className="control-pill inline-flex shrink-0 items-center max-[19em]:shrink gap-1.5 !px-3.5 !py-1.5 text-xs font-semibold"
                      >
                        <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                        {t('settings.security.recovery.regenerate')}
                      </button>
                    ) : null}
                  </div>

                  {user.has_password ? (
                    <>
                      <p className="mt-1.5 text-sm leading-relaxed text-vn-ink-2">
                        {typeof user.has_recovery_code === 'boolean'
                          ? t('settings.security.recovery.hint')
                          : t('settings.security.recovery.unknown')}
                      </p>

                      {showRegenForm ? (
                        <form
                          aria-labelledby="settings-recovery-heading"
                          onSubmit={handleRegenerateRecoveryCode}
                          onKeyDown={blockImeEnter}
                          className="mt-3 grid gap-3 rounded-xl border border-vn-rule bg-vn-paper-hi p-3.5 max-[12em]:px-2"
                        >
                          <p className="text-sm text-vn-ink-2">
                            {t('settings.security.recovery.passwordPrompt')}
                          </p>
                          <div className="grid gap-1.5">
                            <label htmlFor="settings-regen-password" className="label !mb-0">
                              {t('settings.password.current')}
                            </label>
                            <div className="relative">
                              <input
                                id="settings-regen-password"
                                name="current_password"
                                ref={regenPasswordRef}
                                type={showRegenPassword ? 'text' : 'password'}
                                className="input pr-11"
                                value={regenPassword}
                                onChange={(event) => {
                                  setRegenPassword(event.target.value);
                                  if (regenError) setRegenError('');
                                }}
                                aria-invalid={Boolean(regenError) || undefined}
                                aria-describedby={regenError ? 'settings-regen-error' : undefined}
                                autoComplete="current-password"
                                enterKeyHint="done"
                                maxLength={72}
                                required
                              />
                              <button
                                type="button"
                                onClick={() => setShowRegenPassword((prev) => !prev)}
                                aria-label={
                                  showRegenPassword
                                    ? t('auth.hidePassword')
                                    : t('auth.showPassword')
                                }
                                aria-pressed={showRegenPassword}
                                className="touch-target absolute right-1.5 top-1/2 grid h-8 w-8 -translate-y-1/2 place-items-center rounded-lg text-vn-muted transition-colors hover:bg-vn-paper-2 hover:text-vn-ink-2"
                              >
                                {showRegenPassword ? (
                                  <EyeOff className="h-4 w-4" aria-hidden="true" />
                                ) : (
                                  <Eye className="h-4 w-4" aria-hidden="true" />
                                )}
                              </button>
                            </div>
                          </div>

                          {regenError ? (
                            <p
                              id="settings-regen-error"
                              role="alert"
                              className="rounded-xl bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-700"
                            >
                              {regenError}
                            </p>
                          ) : null}

                          <div className="flex flex-wrap justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setShowRegenForm(false);
                                setRegenPassword('');
                                setRegenError('');
                                requestAnimationFrame(() => regenTriggerRef.current?.focus());
                              }}
                              disabled={regenSubmitting}
                              className="control-pill !px-3.5 !py-1.5 text-xs"
                            >
                              {t('common.cancel')}
                            </button>
                            <button
                              type="submit"
                              disabled={regenSubmitting}
                              className="btn-primary !px-4 !py-1.5 text-xs"
                            >
                              {regenSubmitting ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                              ) : null}
                              {regenSubmitting
                                ? t('settings.security.recovery.generating')
                                : t('settings.security.recovery.confirm')}
                            </button>
                          </div>
                        </form>
                      ) : null}
                    </>
                  ) : (
                    <p className="mt-1.5 text-sm leading-relaxed text-vn-ink-2">
                      {t('settings.security.recovery.google')}
                    </p>
                  )}
                </div>

                {/* Recovery email (only when email_recovery_enabled) */}
                {emailRecoveryEnabled ? (
                  <RecoveryEmailSection
                    user={user}
                    updateUser={updateUser}
                    onVerified={() =>
                      setToast({ message: t('settings.security.email.verifiedToast'), tone: 'success' })
                    }
                  />
                ) : null}
              </div>
            </section>

            <section className="mt-5 rounded-2xl border border-rose-200 bg-vn-paper-hi p-5 sm:p-6">
              <div className="flex items-center gap-2.5">
                <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-rose-50 text-rose-600">
                  <Trash2 className="h-4 w-4" />
                </span>
                <h2 className="font-display text-base font-bold text-rose-700">
                  {t('settings.danger.title')}
                </h2>
              </div>
              <p className="mt-2 text-sm leading-relaxed text-vn-muted">
                {t('settings.danger.body')}
              </p>
              <label className="mt-4 grid gap-1.5">
                <span className="label !mb-0">{t('settings.danger.confirmLabel')}</span>
                <input
                  className="input"
                  value={deleteConfirm}
                  onChange={(event) => setDeleteConfirm(event.target.value)}
                  placeholder="DELETE"
                  autoComplete="off"
                />
              </label>

              {deleteConfirm.trim() === 'DELETE' ? (
                user.has_password ? (
                  <form onSubmit={handleDelete} className="mt-3 grid gap-3">
                    <label className="grid gap-1.5">
                      <span className="label !mb-0">{t('settings.danger.password')}</span>
                      <input
                        type="password"
                        className="input"
                        value={deletePassword}
                        onChange={(event) => setDeletePassword(event.target.value)}
                        autoComplete="current-password"
                        maxLength={72}
                        required
                      />
                    </label>
                    {deleteError ? (
                      <p
                        role="alert"
                        className="rounded-xl bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-700"
                      >
                        {deleteError}
                      </p>
                    ) : null}
                    <div className="flex justify-end">
                      <button
                        type="submit"
                        disabled={deleting || !deletePassword}
                        className="inline-flex items-center justify-center gap-2 rounded-full bg-rose-600 px-4 py-2 text-xs font-semibold text-white transition-[transform,background-color] duration-200 ease-out-strong hover:bg-rose-700 active:scale-[0.97] disabled:opacity-60"
                      >
                        {deleting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                        {deleting
                          ? t('settings.danger.deleting')
                          : t('settings.danger.submit')}
                      </button>
                    </div>
                  </form>
                ) : (
                  <div className="mt-3 grid gap-2">
                    <p className="text-sm text-rose-700">
                      {t('settings.danger.google')}
                    </p>
                    <GoogleSignInButton
                      text="signin_with"
                      disabled={deleting}
                      onCredential={(credential) => performDelete({ id_token: credential })}
                    />
                    {deleteError ? (
                      <p
                        role="alert"
                        className="rounded-xl bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-700"
                      >
                        {deleteError}
                      </p>
                    ) : null}
                  </div>
                )
              ) : null}
            </section>
          </>
        ) : null}
      </main>
      <Modal
        open={Boolean(generatedRecoveryCode)}
        onClose={() => null}
        title={t('settings.security.recovery.modalTitle')}
      >
        {generatedRecoveryCode ? (
          <RecoveryCodePanel
            code={generatedRecoveryCode}
            username={user?.username || ''}
            onConfirm={() => {
              setGeneratedRecoveryCode('');
              setToast({ message: t('settings.security.recovery.savedToast'), tone: 'success' });
            }}
          />
        ) : null}
      </Modal>
      <Toast
        message={toast?.message}
        tone={toast?.tone || 'error'}
        onClose={() => setToast(null)}
      />
    </div>
  );
}
