import { ArrowRight, Check, Crown, Lock, LogIn } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';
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
  const { user, openAuth } = useAuth();
  const { paywall, closePaywall } = useEntitlements();
  const navigate = useNavigate();

  const plusPlan = DEFAULT_PLANS.find((item) => item.code === 'plus') || DEFAULT_PLANS[1];
  const isIpScope = paywall?.scope === 'ip';
  const showUpgradeCard = paywall?.upgrade_to === 'plus';
  const showSignInAction = isIpScope && !user;

  const upgradeName = getPlanDisplayName('plus', lang);
  const currentPlanName = getPlanDisplayName(paywall?.plan || 'free', lang);
  const summaryText = paywall ? getPlanLimitMessage(paywall, t, lang) : '';

  const hasUsageRatio =
    paywall &&
    paywall.metric !== 'max_days' &&
    paywall.used !== null &&
    paywall.limit !== null;

  const monthlyPrice = formatPlanPriceVnd(plusPlan.prices.monthly.amount_vnd, lang);
  const monthlyShort = t('billing.cycle.monthlyShort');

  const perks = [
    t('billing.perk.aiTrips', { count: plusPlan.limits.ai_trips_per_month }),
    t('billing.perk.maxDays', { count: plusPlan.limits.max_days }),
    t('billing.perk.groupMembers', { count: plusPlan.max_members }),
    t('billing.perk.unlimitedSavesSwaps')
  ];

  const handleViewPlans = () => {
    closePaywall();
    navigate('/pricing');
  };

  const handleSignIn = () => {
    closePaywall();
    openAuth('login');
  };

  const paperBtnClass =
    'inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-full border border-vn-rule bg-vn-paper-hi px-4 py-2 text-xs font-bold text-vn-ink transition-colors hover:border-vn-ink-2 hover:bg-vn-paper active:scale-[0.98]';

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
            className={
              showUpgradeCard || showSignInAction
                ? paperBtnClass
                : 'btn-lacquer !min-h-[44px] !px-5 !py-2 !text-xs'
            }
          >
            {t('billing.paywall.maybeLater')}
          </button>

          {showSignInAction ? (
            <>
              <button type="button" onClick={handleViewPlans} className={paperBtnClass}>
                <span>{t('billing.paywall.viewPlans')}</span>
                <ArrowRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={handleSignIn}
                className="btn-lacquer !min-h-[44px] !px-5 !py-2 !text-xs"
              >
                <LogIn className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{t('billing.paywall.signIn')}</span>
              </button>
            </>
          ) : showUpgradeCard ? (
            <button
              type="button"
              onClick={handleViewPlans}
              className="btn-lacquer !min-h-[44px] !px-5 !py-2 !text-xs"
            >
              <span>{t('billing.paywall.viewPlans')}</span>
              <ArrowRight className="btn-lacquer-arrow h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            </button>
          ) : null}
        </>
      }
    >
      {paywall ? (
        <div className="space-y-4">
          <div className="rounded-2xl border border-vn-saffron bg-vn-saffron-soft/30 p-4">
            <div className="flex items-start gap-3">
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-vn-saffron/60 bg-vn-paper-hi text-vn-ink">
                <Lock className="h-5 w-5" aria-hidden="true" />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded-full border border-vn-rule bg-vn-paper-hi px-2.5 py-0.5 text-[11px] font-bold text-vn-ink">
                    {currentPlanName}
                  </span>
                  {hasUsageRatio ? (
                    <span className="rounded-full bg-vn-ink px-2.5 py-0.5 text-xs font-extrabold tabular-nums text-vn-paper-hi">
                      {paywall.used}/{paywall.limit}
                    </span>
                  ) : null}
                </div>
                <p className="mt-2 break-words text-sm font-bold leading-snug text-vn-ink">
                  {summaryText}
                </p>
                <p className="mt-1.5 text-xs leading-relaxed text-vn-ink-2">
                  {t('billing.paywall.keepDraftHint')}
                </p>
              </div>
            </div>
          </div>

          {showUpgradeCard ? (
            <div className="rounded-2xl border border-vn-lacquer-soft bg-vn-paper p-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Crown className="h-4 w-4 shrink-0 text-vn-lacquer-deep" aria-hidden="true" />
                  <p className="font-serif text-base font-bold text-vn-ink">
                    {t('billing.paywall.recommended', { plan: upgradeName })}
                  </p>
                </div>
                <p className="text-sm font-extrabold tabular-nums text-vn-lacquer-deep">
                  {monthlyPrice}
                  <span className="ml-1 text-xs font-semibold text-vn-ink-2">
                    / {monthlyShort}
                  </span>
                </p>
              </div>
              <ul className="mt-3 grid gap-2 text-xs text-vn-ink">
                {perks.map((perk) => (
                  <li key={perk} className="flex items-start gap-2">
                    <Check
                      className="mt-0.5 h-3.5 w-3.5 shrink-0 text-vn-jade-ink"
                      aria-hidden="true"
                    />
                    <span className="min-w-0 break-words">{perk}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      ) : null}
    </Modal>
  );
}
