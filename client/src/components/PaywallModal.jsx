import { ArrowRight, Check, Crown, Lock } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useEntitlements } from '../context/EntitlementsContext.jsx';
import { useI18n } from '../i18n/I18nContext.jsx';
import {
  DEFAULT_PLANS,
  formatPlanPriceVnd,
  getPlanDisplayName,
  getPlanLimitMessage
} from '../lib/billing.js';
import Modal from './Modal.jsx';

export default function PaywallModal() {
  const { lang, t } = useI18n();
  const { paywall, closePaywall } = useEntitlements();
  const navigate = useNavigate();

  const upgradeCode = paywall?.upgrade_to === 'pro' ? 'pro' : 'plus';
  const upgradePlan = DEFAULT_PLANS.find((item) => item.code === upgradeCode) || DEFAULT_PLANS[1];
  const upgradeName = getPlanDisplayName(upgradeCode, lang);
  const currentPlanName = getPlanDisplayName(paywall?.plan || 'free', lang);
  const summaryText = paywall ? getPlanLimitMessage(paywall, t, lang) : '';

  const hasUsageRatio =
    paywall &&
    paywall.metric !== 'max_days' &&
    paywall.used !== null &&
    paywall.limit !== null;

  const upgradePrice =
    upgradeCode === 'pro'
      ? formatPlanPriceVnd(upgradePlan.prices.monthly.amount_vnd, lang)
      : formatPlanPriceVnd(upgradePlan.prices.trip_pass.amount_vnd, lang);

  const upgradeCycleLabel =
    upgradeCode === 'pro'
      ? t('billing.cycle.monthlyShort')
      : t('billing.cycle.tripPassShort');

  const perks =
    upgradeCode === 'pro'
      ? [
          t('billing.perk.aiTrips', { count: upgradePlan.limits.ai_trips_per_month }),
          t('billing.perk.maxDays', { count: upgradePlan.limits.max_days }),
          t('billing.perk.groupMembers', { count: upgradePlan.max_members }),
          t('billing.perk.unlimitedSavesSwaps')
        ]
      : [
          t('billing.perk.aiTrips', { count: upgradePlan.limits.ai_trips_per_month }),
          t('billing.perk.maxDays', { count: upgradePlan.limits.max_days }),
          t('billing.perk.unlimitedSavesSwaps'),
          t('billing.perk.offlinePdf')
        ];

  const handleViewPlans = () => {
    closePaywall();
    navigate('/pricing');
  };

  return (
    <Modal
      open={Boolean(paywall)}
      onClose={closePaywall}
      title={t('billing.paywall.title')}
      className="max-w-lg"
      footer={
        <>
          <button
            type="button"
            onClick={closePaywall}
            className="btn-secondary min-h-11 px-4 py-2 text-xs font-bold"
          >
            {t('billing.paywall.maybeLater')}
          </button>
          <button
            type="button"
            onClick={handleViewPlans}
            className="btn-primary min-h-11 px-4 py-2 text-xs font-bold"
          >
            <span>{t('billing.paywall.viewPlans')}</span>
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </>
      }
    >
      {paywall ? (
        <div className="space-y-4">
          <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4">
            <div className="flex items-start gap-3">
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-amber-100 text-amber-800">
                <Lock className="h-5 w-5" aria-hidden="true" />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded-full bg-white px-2.5 py-0.5 text-[11px] font-bold text-slate-700">
                    {currentPlanName}
                  </span>
                  {hasUsageRatio ? (
                    <span className="rounded-full bg-amber-200/80 px-2.5 py-0.5 text-xs font-extrabold tabular-nums text-amber-950">
                      {paywall.used}/{paywall.limit}
                    </span>
                  ) : null}
                </div>
                <p className="mt-2 break-words text-sm font-bold leading-snug text-slate-900">
                  {summaryText}
                </p>
                <p className="mt-1 text-xs leading-relaxed text-slate-700">
                  {t('billing.paywall.keepDraftHint')}
                </p>
              </div>
            </div>
          </div>

          <div className="rounded-2xl border border-brand-200 bg-brand-50/50 p-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div className="flex items-center gap-2">
                <Crown className="h-4 w-4 shrink-0 text-brand-700" aria-hidden="true" />
                <p className="font-display text-sm font-extrabold text-slate-900">
                  {t('billing.paywall.recommended', { plan: upgradeName })}
                </p>
              </div>
              <p className="text-sm font-extrabold tabular-nums text-brand-700">
                {upgradePrice}
                <span className="ml-1 text-xs font-semibold text-slate-600">
                  / {upgradeCycleLabel}
                </span>
              </p>
            </div>
            <ul className="mt-3 grid gap-1.5 text-xs text-slate-700">
              {perks.map((perk) => (
                <li key={perk} className="flex items-start gap-2">
                  <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-brand-700" aria-hidden="true" />
                  <span className="break-words">{perk}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      ) : null}
    </Modal>
  );
}
