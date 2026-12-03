import { Calendar, Clock, Lock, X } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useEntitlements } from '../../context/EntitlementsContext.jsx';
import { isDayLocked } from '../../lib/billing.js';
import { cn } from '../../lib/cn.js';
import { daysPatch, LONG_TRIP_DAYS } from '../../lib/tripFormLogic.js';
import { addDateDays, DAY_PRESETS, hcmcDate } from '../../lib/tripOptions.js';
import { FieldError, HIGHLIGHT_RING, StepHeader, Stepper } from './controls.jsx';
import StartAddressField from './StartAddressField.jsx';

const CARD_BASE =
  'flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border px-3 py-2.5 text-sm font-bold transition-colors';
const CARD_ON = 'border-vn-lacquer bg-vn-lacquer/10 text-vn-ink';
const CARD_OFF = 'border-vn-rule bg-vn-paper-hi text-vn-ink hover:border-vn-lacquer-soft';

export default function StepWhenWhere({ form, onPatch, errors, t, lang = 'vi', highlighted, headingRef }) {
  const { limits } = useEntitlements();
  const maxDays = limits?.max_days ?? null;
  const hl = (key) => (highlighted?.has(key) ? HIGHLIGHT_RING : '');
  const errorText = (field) => (errors?.[field] ? t(`form.validation.${errors[field]}`) : '');

  const [customDays, setCustomDays] = useState(() => !DAY_PRESETS.includes(form.days));
  const showStepper = customDays || !DAY_PRESETS.includes(form.days) || Boolean(errors?.days);
  const currentDaysLocked = isDayLocked(form.days, maxDays);
  const anyPresetLocked = DAY_PRESETS.some((days) => isDayLocked(days, maxDays));
  const showDayPlanHint = !errors?.days && (currentDaysLocked || anyPresetLocked);
  const dayPlanHintKey = 'billing.form.daysLockedPlus';
  const dayHoursError = errorText('day_start') || errorText('day_end');

  const today = hcmcDate();
  const minDate = addDateDays(today, -1);
  const maxDate = addDateDays(today, 365);

  return (
    <div className="space-y-6">
      <StepHeader
        headingRef={headingRef}
        title={t('form.step.when_where.title')}
        hint={t('form.step.when_where.hint')}
      />

      <div className={cn('min-w-0', hl('days'))}>
        <span id="trip-days-presets-label" className="label">
          {t('form.days.presetsLabel')} <span aria-hidden="true" className="text-rose-600">*</span>
        </span>
        <div role="group" aria-labelledby="trip-days-presets-label" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {DAY_PRESETS.map((days) => {
            const selected = !showStepper && form.days === days;
            const locked = isDayLocked(days, maxDays);
            return (
              <button
                key={days}
                type="button"
                aria-pressed={selected}
                onClick={() => {
                  setCustomDays(false);
                  onPatch(daysPatch(form, days));
                }}
                className={cn(
                  CARD_BASE,
                  selected
                    ? CARD_ON
                    : locked
                      ? 'border-vn-saffron bg-vn-saffron-soft/35 text-vn-ink hover:border-vn-lacquer-soft'
                      : CARD_OFF
                )}
              >
                {locked ? (
                  <Lock className="h-3.5 w-3.5 shrink-0 text-vn-ink-2" aria-hidden="true" />
                ) : null}
                <span>{t(`form.days.preset${days}`)}</span>
              </button>
            );
          })}
          <button
            type="button"
            aria-pressed={showStepper}
            onClick={() => setCustomDays(true)}
            className={cn(CARD_BASE, showStepper ? CARD_ON : CARD_OFF)}
          >
            {t('form.days.custom')}
          </button>
        </div>
        {showStepper && (
          <div className="mt-2.5 max-w-xs">
            <span id="trip-days-label" className="sr-only">
              {t('form.daysLabel')}
            </span>
            <Stepper
              id="trip-days"
              labelledBy="trip-days-label"
              value={form.days}
              min={1}
              max={14}
              label={
                currentDaysLocked ? (
                  <span className="inline-flex items-center gap-1.5">
                    <Lock className="h-3.5 w-3.5 text-vn-ink-2" aria-hidden="true" />
                    <span>{t('common.days', { count: form.days })}</span>
                  </span>
                ) : (
                  t('common.days', { count: form.days })
                )
              }
              decreaseLabel={t('form.daysDecrease')}
              increaseLabel={t('form.daysIncrease')}
              invalid={Boolean(errors?.days)}
              describedBy={
                errors?.days
                  ? 'trip-days-error'
                  : showDayPlanHint
                    ? 'trip-days-plan-hint'
                    : form.days > LONG_TRIP_DAYS
                      ? 'trip-days-hint'
                      : undefined
              }
              onChange={(nextDays) => onPatch(daysPatch(form, nextDays))}
            />
          </div>
        )}
        <FieldError id="trip-days-error" message={errorText('days')} />
        {showDayPlanHint && (
          <p
            id="trip-days-plan-hint"
            className="mt-2 flex flex-wrap items-center gap-1.5 rounded-xl border border-vn-saffron bg-vn-saffron-soft/35 px-3 py-2 text-xs font-semibold text-vn-ink"
          >
            <Lock className="h-3.5 w-3.5 shrink-0 text-vn-ink-2" aria-hidden="true" />
            <span>{t(dayPlanHintKey)}</span>
            <Link
              to="/pricing"
              className="ml-auto font-bold text-vn-lacquer-deep underline underline-offset-2 hover:text-vn-lacquer"
            >
              {t('billing.paywall.viewPlans')}
            </Link>
          </p>
        )}
        {!errors?.days && form.days > LONG_TRIP_DAYS && (
          <p id="trip-days-hint" className="mt-1.5 text-xs text-amber-700">
            {t('form.daysLongHint')}
          </p>
        )}
      </div>

      <div className="grid gap-5 sm:grid-cols-2">
        <div className={cn('min-w-0', hl('travel_date'))}>
          <div className="flex items-baseline justify-between gap-2">
            <label className="label" htmlFor="trip-travel-date">
              {t('form.travelDateLabel')} <span className="font-normal text-vn-muted">({t('common.optional')})</span>
            </label>
            {form.travel_date && (
              <button
                type="button"
                onClick={() => onPatch({ travel_date: '' })}
                className="inline-flex min-h-8 items-center gap-0.5 text-xs font-semibold text-vn-ink-2 hover:text-vn-ink"
              >
                <X className="h-3 w-3" aria-hidden="true" />
                {t('form.travelDateClear')}
              </button>
            )}
          </div>
          <div className="relative">
            <Calendar
              className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-vn-muted"
              aria-hidden="true"
            />
            <input
              id="trip-travel-date"
              type="date"
              min={minDate}
              max={maxDate}
              value={form.travel_date}
              onChange={(event) => onPatch({ travel_date: event.target.value })}
              aria-invalid={Boolean(errors?.travel_date) || undefined}
              aria-describedby={errors?.travel_date ? 'trip-travel-date-error' : 'trip-travel-date-hint'}
              className={cn('input pl-10', errors?.travel_date && 'border-rose-400 focus:border-rose-500 focus:ring-rose-100')}
            />
          </div>
          <FieldError id="trip-travel-date-error" message={errorText('travel_date')} />
          {!errors?.travel_date && (
            <p id="trip-travel-date-hint" className="mt-1.5 text-xs text-vn-ink-2">
              {t('form.travelDateHint')}
            </p>
          )}
        </div>

        <fieldset className={cn('min-w-0', (highlighted?.has('day_start') || highlighted?.has('day_end')) && HIGHLIGHT_RING)}>
          <div className="flex items-baseline justify-between gap-2">
            <legend className="label flex items-center gap-1.5">
              <Clock className="h-3.5 w-3.5 text-vn-muted" aria-hidden="true" />
              <span>
                {t('form.dayHoursLabel')} <span className="font-normal text-vn-muted">({t('common.optional')})</span>
              </span>
            </legend>
            {(form.day_start || form.day_end) && (
              <button
                type="button"
                onClick={() => onPatch({ day_start: '', day_end: '' })}
                className="inline-flex min-h-8 items-center gap-0.5 text-xs font-semibold text-vn-ink-2 hover:text-vn-ink"
              >
                <X className="h-3 w-3" aria-hidden="true" />
                {t('form.dayHoursClear')}
              </button>
            )}
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <div className="min-w-0">
              <label htmlFor="trip-day-start" className="sr-only">
                {t('form.dayStartLabel')}
              </label>
              <input
                id="trip-day-start"
                type="time"
                value={form.day_start}
                onChange={(event) => onPatch({ day_start: event.target.value })}
                aria-label={t('form.dayStartLabel')}
                aria-invalid={Boolean(errors?.day_start) || undefined}
                aria-describedby={dayHoursError ? 'trip-day-hours-error' : 'trip-day-hours-hint'}
                className={cn('input px-3', errors?.day_start && 'border-rose-400 focus:border-rose-500 focus:ring-rose-100')}
              />
            </div>
            <div className="min-w-0">
              <label htmlFor="trip-day-end" className="sr-only">
                {t('form.dayEndLabel')}
              </label>
              <input
                id="trip-day-end"
                type="time"
                value={form.day_end}
                onChange={(event) => onPatch({ day_end: event.target.value })}
                aria-label={t('form.dayEndLabel')}
                aria-invalid={Boolean(errors?.day_end) || undefined}
                aria-describedby={dayHoursError ? 'trip-day-hours-error' : 'trip-day-hours-hint'}
                className={cn('input px-3', errors?.day_end && 'border-rose-400 focus:border-rose-500 focus:ring-rose-100')}
              />
            </div>
          </div>
          <FieldError id="trip-day-hours-error" message={dayHoursError} />
          {!dayHoursError && (
            <p id="trip-day-hours-hint" className="mt-1.5 text-xs text-vn-ink-2">
              {t('form.dayHoursHint')}
            </p>
          )}
        </fieldset>
      </div>

      <div className="border-t border-vn-rule pt-5">
        <StartAddressField
          value={form.start_location}
          lat={form.start_lat}
          lng={form.start_lng}
          lang={lang}
          error={errorText('start_location')}
          highlighted={Boolean(highlighted?.has('start_location'))}
          onChange={onPatch}
          t={t}
        />
      </div>
    </div>
  );
}
