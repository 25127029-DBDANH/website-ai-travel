import { Wallet } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { cn } from '../../lib/cn.js';
import { formatVnd } from '../../lib/format.js';
import {
  convertFromVnd,
  convertToVnd,
  CURRENCY_META,
  FALLBACK_FX_RATES,
  formatCurrencyAmount,
  formatFxDate,
  parseCurrencyInput,
  SUPPORTED_CURRENCIES
} from '../../lib/geoApi.js';
import { compactVnd } from '../../lib/tripFormLogic.js';
import { resolveBudgetDraftState } from '../../lib/tripWizardLogic.js';
import OptionSelect from '../form/OptionSelect.jsx';
import { FieldError, HIGHLIGHT_RING, StepHeader } from './controls.jsx';

const QUICK_BUDGET_VND = [1_000_000, 2_000_000, 3_000_000, 5_000_000, 10_000_000];

export default function StepVibe({
  form,
  onPatch,
  errors,
  t,
  lang,
  highlighted,
  headingRef,
  budgetDraft,
  onBudgetDraftChange,
  currency = 'VND',
  onCurrencyChange,
  fxData
}) {
  const hl = (key) => (highlighted?.has(key) ? HIGHLIGHT_RING : '');

  const rates = fxData?.rates || FALLBACK_FX_RATES;
  const currencyMeta = CURRENCY_META[currency] || CURRENCY_META.VND;

  const [focused, setFocused] = useState(false);
  const [rawInput, setRawInput] = useState(() =>
    formatCurrencyAmount(convertFromVnd(form.budget, currency, rates), currency, lang)
  );
  const lastBudgetRef = useRef(form.budget);
  const lastCurrencyRef = useRef(currency);
  const lastLangRef = useRef(lang);

  // Sync display string when currency/lang switches or form.budget changes externally (e.g. reset / quick-fill).
  useEffect(() => {
    const currencyChanged = lastCurrencyRef.current !== currency;
    const langChanged = lastLangRef.current !== lang;
    const budgetChangedExternally = !focused && lastBudgetRef.current !== form.budget;
    if (currencyChanged || langChanged || budgetChangedExternally) {
      lastCurrencyRef.current = currency;
      lastLangRef.current = lang;
      lastBudgetRef.current = form.budget;
      setRawInput(formatCurrencyAmount(convertFromVnd(form.budget, currency, rates), currency, lang));
    }
  }, [currency, form.budget, rates, focused, lang]);

  const currencyOptions = useMemo(
    () =>
      SUPPORTED_CURRENCIES.map((code) => ({
        value: code,
        label: code,
        triggerLabel: code,
        symbol: CURRENCY_META[code].symbol,
        description: t(`form.currency.${code}`)
      })),
    [t]
  );

  const parsedCurrent = parseCurrencyInput(rawInput, currency);
  const hasValidInput = parsedCurrent !== null && Number.isFinite(parsedCurrent) && parsedCurrent > 0;
  const { effectiveVnd, inlineErrorKey } = resolveBudgetDraftState({
    formBudget: form.budget,
    budgetDraft,
    focused
  });
  const resolvedBudgetErrorKey = inlineErrorKey || errors?.budget || '';
  const inlineBudgetError = resolvedBudgetErrorKey ? t(`form.validation.${resolvedBudgetErrorKey}`) : '';
  const perPersonPerDay = Math.round(
    effectiveVnd / Math.max(1, (form.group_size || 1) * (form.days || 1))
  );

  const handleBudgetInputChange = (event) => {
    const nextText = event.target.value;
    setRawInput(nextText);
    const parsed = parseCurrencyInput(nextText, currency);
    if (parsed === null) {
      onBudgetDraftChange('');
      return;
    }
    if (!Number.isFinite(parsed) || parsed <= 0) {
      onBudgetDraftChange('-1');
      return;
    }
    const vnd = convertToVnd(parsed, currency, rates);
    lastBudgetRef.current = vnd;
    onBudgetDraftChange(String(vnd));
    onPatch({ budget: vnd });
  };

  const handleBudgetBlur = () => {
    setFocused(false);
    const parsed = parseCurrencyInput(rawInput, currency);
    if (parsed !== null && Number.isFinite(parsed) && parsed > 0) {
      setRawInput(formatCurrencyAmount(parsed, currency, lang));
      const vnd = convertToVnd(parsed, currency, rates);
      if (vnd <= 1_000_000_000) {
        lastBudgetRef.current = vnd;
        onBudgetDraftChange(null);
      }
    }
  };

  const handleBudgetFocus = () => {
    setFocused(true);
  };

  const handleCurrencySelect = (nextCode) => {
    if (nextCode === currency) return;
    const baseVnd = hasValidInput ? convertToVnd(parsedCurrent, currency, rates) : form.budget;
    const converted = convertFromVnd(baseVnd, nextCode, rates);
    lastCurrencyRef.current = nextCode;
    lastBudgetRef.current = baseVnd;
    setRawInput(formatCurrencyAmount(converted, nextCode, lang));
    onBudgetDraftChange(null);
    onCurrencyChange?.(nextCode);
  };

  const handleSelectPresetBudget = (presetVnd) => {
    lastBudgetRef.current = presetVnd;
    setRawInput(formatCurrencyAmount(convertFromVnd(presetVnd, currency, rates), currency, lang));
    onBudgetDraftChange(null);
    onPatch({ budget: presetVnd });
  };

  const formattedFxDate = fxData?.source === 'live' ? formatFxDate(fxData.updated_at, lang) : '';

  return (
    <div className="space-y-6">
      <StepHeader
        headingRef={headingRef}
        title={t('form.step.budget.title')}
        hint={t('form.step.budget.hint')}
      />

      <div className={cn('min-w-0 max-w-md space-y-2', hl('budget'))}>
        <label className="label" htmlFor="trip-budget">
          {t('form.budget.label')} <span aria-hidden="true" className="text-rose-600">*</span>
        </label>
        <div className="flex items-stretch gap-2">
          <div className="relative min-w-0 flex-1">
            <Wallet
              className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-vn-lacquer-deep"
              aria-hidden="true"
            />
            <input
              id="trip-budget"
              type="text"
              inputMode={currencyMeta.decimals === 0 ? 'numeric' : 'decimal'}
              enterKeyHint="done"
              value={rawInput}
              onFocus={handleBudgetFocus}
              onChange={handleBudgetInputChange}
              onBlur={handleBudgetBlur}
              placeholder={currency === 'VND' ? '3.000.000' : '100'}
              aria-required="true"
              aria-invalid={Boolean(inlineBudgetError) || undefined}
              aria-describedby={
                inlineBudgetError
                  ? 'trip-budget-error'
                  : currency !== 'VND'
                    ? 'trip-budget-approx trip-budget-summary'
                    : 'trip-budget-summary'
              }
              className={cn(
                'input h-full pl-10 pr-3 font-semibold tabular-nums',
                inlineBudgetError && 'border-rose-400 focus:border-rose-500 focus:ring-rose-100'
              )}
            />
          </div>

          <div className="w-32 shrink-0 sm:w-36">
            <span id="trip-currency-label" className="sr-only">
              {t('form.budget.currencyLabel')}
            </span>
            <OptionSelect
              id="trip-currency"
              labelId="trip-currency-label"
              options={currencyOptions}
              value={currency}
              onChange={handleCurrencySelect}
              align="right"
              menuClassName="w-56"
              triggerClassName="h-full"
              dataSelect="currency"
            />
          </div>
        </div>

        <FieldError id="trip-budget-error" message={inlineBudgetError} />

        {currency !== 'VND' && hasValidInput ? (
          <p
            id="trip-budget-approx"
            role="status"
            aria-live="polite"
            className="text-xs font-semibold tabular-nums text-vn-lacquer-deep"
          >
            {fxData?.source === 'live' && formattedFxDate
              ? t('form.budget.approxLive', { vnd: formatVnd(effectiveVnd, lang), date: formattedFxDate })
              : t('form.budget.approxFallback', { vnd: formatVnd(effectiveVnd, lang) })}
          </p>
        ) : null}

        <p id="trip-budget-summary" className="text-xs font-medium tabular-nums text-vn-ink-2">
          {t('form.budgetBreakdown', {
            perPerson: compactVnd(perPersonPerDay, lang),
            total: formatVnd(effectiveVnd, lang),
            count: form.group_size,
            days: form.days
          })}
        </p>

        <div className="pt-1">
          <p className="mb-1.5 text-xs font-semibold text-vn-ink-2">
            {t('form.budget.quickPickLabel')}
          </p>
          <div className="flex flex-wrap gap-1.5">
            {QUICK_BUDGET_VND.map((presetVnd) => {
              const selected = Number(effectiveVnd) === presetVnd;
              return (
                <button
                  key={presetVnd}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => handleSelectPresetBudget(presetVnd)}
                  className={cn(
                    'min-h-9 rounded-full border px-3 py-1 text-xs font-semibold tabular-nums transition-colors',
                    selected
                      ? 'border-vn-lacquer bg-vn-lacquer text-white'
                      : 'border-vn-rule bg-vn-paper-hi text-vn-ink-2 hover:border-vn-lacquer-soft hover:text-vn-ink'
                  )}
                >
                  {formatVnd(presetVnd, lang)}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
