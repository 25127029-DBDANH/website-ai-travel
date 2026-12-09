import { Check, Wallet } from 'lucide-react';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
import { compactVnd, toggleListValue } from '../../lib/tripFormLogic.js';
import { INTEREST_KEYS, interestImage, MAX_INTERESTS } from '../../lib/tripOptions.js';
import OptionSelect from '../form/OptionSelect.jsx';
import { FieldError, HIGHLIGHT_RING, StepHeader } from './controls.jsx';
import StepFinetune from './StepFinetune.jsx';

const InterestGrid = memo(function InterestGrid({ interests, errorMessage, highlighted, t, onToggle }) {
  const selectedSet = new Set(interests);
  const atMax = interests.length >= MAX_INTERESTS;

  return (
    <div className={cn('min-w-0', highlighted && HIGHLIGHT_RING)}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <span id="trip-interests-label" className="label mb-0">
          {t('form.interests.label')} <span aria-hidden="true" className="text-rose-600">*</span>
        </span>
        <span
          role="status"
          aria-live="polite"
          className={cn('text-xs font-bold tabular-nums', atMax ? 'text-amber-700' : 'text-vn-ink-2')}
        >
          {t('form.interests.count', { count: interests.length })}
        </span>
      </div>
      <p id="trip-interests-hint" className="mb-2.5 mt-0.5 text-xs text-vn-ink-2">
        {atMax ? t('form.interests.max') : t('form.interests.hint')}
      </p>
      <div
        id="trip-interests"
        tabIndex={-1}
        role="group"
        aria-labelledby="trip-interests-label"
        aria-describedby={errorMessage ? 'trip-interests-error' : 'trip-interests-hint'}
        aria-invalid={Boolean(errorMessage) || undefined}
        className="grid grid-cols-2 gap-2.5 outline-none sm:grid-cols-4 lg:grid-cols-6"
      >
        {INTEREST_KEYS.map((key) => {
          const selected = selectedSet.has(key);
          const blocked = !selected && atMax;
          const label = t(`form.interest.${key}`);
          return (
            <button
              key={key}
              type="button"
              aria-pressed={selected}
              aria-disabled={blocked || undefined}
              onClick={() => {
                if (blocked) return;
                onToggle(key);
              }}
              className={cn(
                'group flex min-w-0 flex-col overflow-hidden rounded-xl border p-1 text-left transition-[border-color,background-color,opacity,transform] duration-150 active:scale-[0.98]',
                selected
                  ? 'border-vn-lacquer bg-vn-lacquer/10'
                  : 'border-vn-rule bg-vn-paper-hi hover:border-vn-lacquer-soft',
                blocked && 'cursor-not-allowed opacity-50 hover:border-vn-rule active:scale-100'
              )}
            >
              <span className="relative block overflow-hidden rounded-lg bg-vn-paper-2">
                <img
                  src={interestImage(key)}
                  alt={label}
                  loading="lazy"
                  decoding="async"
                  width="240"
                  height="180"
                  className="aspect-[4/3] w-full object-cover"
                />
                <span
                  aria-hidden="true"
                  className={cn(
                    'absolute right-1 top-1 grid h-5 w-5 place-items-center rounded-full border transition-colors',
                    selected
                      ? 'border-vn-lacquer bg-vn-lacquer text-white'
                      : 'border-white bg-white/90 text-transparent'
                  )}
                >
                  <Check className="h-3 w-3" strokeWidth={3} />
                </span>
              </span>
              {/* Tên truy cập lấy từ alt của ảnh, nhãn chữ chỉ để nhìn (tránh đọc lặp 2 lần). */}
              <span
                aria-hidden="true"
                className={cn(
                  'block px-1 pb-0.5 pt-1.5 text-xs font-bold leading-snug',
                  selected ? 'text-vn-ink-2' : 'text-vn-ink'
                )}
              >
                {label}
              </span>
            </button>
          );
        })}
      </div>
      <FieldError id="trip-interests-error" message={errorMessage} />
    </div>
  );
});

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
  fxData,
  districtRows,
  onSearchPlaces
}) {
  const hl = (key) => (highlighted?.has(key) ? HIGHLIGHT_RING : '');
  const errorText = (field) => (errors?.[field] ? t(`form.validation.${errors[field]}`) : '');

  const interests = Array.isArray(form.interests) ? form.interests : [];
  const onPatchRef = useRef(onPatch);
  onPatchRef.current = onPatch;
  const interestsRef = useRef(interests);
  interestsRef.current = interests;
  const handleToggleInterest = useCallback((key) => {
    onPatchRef.current({ interests: toggleListValue(interestsRef.current, key) });
  }, []);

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
  const trimmedDraft = budgetDraft !== null && budgetDraft !== undefined ? String(budgetDraft).trim() : null;
  const draftNumber = trimmedDraft !== null && trimmedDraft !== '' ? Number(trimmedDraft) : NaN;
  const hasBudgetDraftInvalid =
    trimmedDraft !== null &&
    (trimmedDraft === '' || !Number.isFinite(draftNumber) || draftNumber <= 0 || draftNumber > 1_000_000_000);
  const inlineBudgetError = errorText('budget') || (hasBudgetDraftInvalid ? t('form.validation.budget') : '');
  const effectiveVnd =
    trimmedDraft === null
      ? form.budget
      : hasBudgetDraftInvalid
        ? 0
        : Math.round(draftNumber);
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

  const formattedFxDate = fxData?.source === 'live' ? formatFxDate(fxData.updated_at, lang) : '';

  return (
    <div className="space-y-6">
      <StepHeader
        headingRef={headingRef}
        title={t('form.step.vibe.title')}
        hint={t('form.step.vibe.hint')}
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
      </div>

      <div className="border-t border-vn-rule pt-6">
        <InterestGrid
          interests={interests}
          errorMessage={errorText('interests')}
          highlighted={Boolean(highlighted?.has('interests'))}
          t={t}
          onToggle={handleToggleInterest}
        />
      </div>

      <StepFinetune
        form={form}
        onPatch={onPatch}
        errors={errors}
        t={t}
        lang={lang}
        highlighted={highlighted}
        districtRows={districtRows}
        onSearchPlaces={onSearchPlaces}
      />
    </div>
  );
}
