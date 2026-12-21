import { Clock, Lock, X } from 'lucide-react';
import { useCallback, useState } from 'react';
import { Link } from 'react-router-dom';
import { useEntitlements } from '../../context/EntitlementsContext.jsx';
import { isDayLocked } from '../../lib/billing.js';
import { cn } from '../../lib/cn.js';
import { formatTravelDate, joinDescribedBy } from '../../lib/dateTimeInput.js';
import { dayHoursSummaryText, daysPatch, getInvalidScheduleDays, isValidTravelDate, LONG_TRIP_DAYS } from '../../lib/tripFormLogic.js';
import { addDateDays, DAY_PRESETS, hcmcDate } from '../../lib/tripOptions.js';
import { FieldError, HIGHLIGHT_RING, StepHeader, Stepper } from './controls.jsx';
import DistrictPicker from './DistrictPicker.jsx';
import StartAddressField from './StartAddressField.jsx';
import TypedDateTimeInput from './TypedDateTimeInput.jsx';

const CARD_BASE =
  'flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border px-3 py-2.5 text-sm font-bold transition-colors';
const CARD_ON = 'border-vn-lacquer bg-vn-lacquer/10 text-vn-ink';
const CARD_OFF = 'border-vn-rule bg-vn-paper-hi text-vn-ink hover:border-vn-lacquer-soft';

export default function StepWhenWhere({ form, onPatch, errors, districtRows, t, lang = 'vi', highlighted, headingRef }) {
  const { limits } = useEntitlements();
  const maxDays = limits?.max_days ?? null;
  const hl = (key) => (highlighted?.has(key) ? HIGHLIGHT_RING : '');
  const errorText = (field) => {
    const code = errors?.[field];
    if (!code) return '';
    if (code === 'days_locked') {
      return t('form.validation.days_locked', { maxDays: maxDays ?? 7 });
    }
    return t(`form.validation.${code}`);
  };

  const [parseErrors, setParseErrors] = useState({});
  const [clearVersions, setClearVersions] = useState({ date: 0, hours: 0 });
  const setParseError = useCallback((key, next) => {
    setParseErrors((prev) => {
      const normalized = next || null;
      if ((prev[key] || null) === normalized) return prev;
      const copy = { ...prev };
      if (normalized) copy[key] = normalized;
      else delete copy[key];
      return copy;
    });
  }, []);
  const clearParseErrors = useCallback((...keys) => {
    setParseErrors((prev) => {
      if (!keys.some((key) => prev[key])) return prev;
      const copy = { ...prev };
      for (const key of keys) delete copy[key];
      return copy;
    });
  }, []);
  const applyDaysChange = (nextDays) => {
    setParseErrors((prev) => {
      const next = {};
      let removed = false;
      for (const [key, val] of Object.entries(prev)) {
        const match = /^day_(\d+)_(start|end)$/.exec(key);
        if (match && Number(match[1]) > nextDays) {
          removed = true;
          continue;
        }
        next[key] = val;
      }
      return removed ? next : prev;
    });
    onPatch(daysPatch(form, nextDays));
  };

  const [customDays, setCustomDays] = useState(() => !DAY_PRESETS.includes(form.days));
  const showStepper = customDays || !DAY_PRESETS.includes(form.days) || Boolean(errors?.days);
  const currentDaysLocked = isDayLocked(form.days, maxDays);
  const anyPresetLocked = DAY_PRESETS.some((days) => isDayLocked(days, maxDays));
  const showDayPlanHint =
    (!errors?.days || errors?.days === 'days_locked') && (currentDaysLocked || anyPresetLocked);
  const dayPlanHintKey = 'billing.form.daysLockedPlus';
  const dayHoursParseError = Boolean(parseErrors.day_start || parseErrors.day_end);
  const dayHoursError =
    (dayHoursParseError ? t('form.validation.time_invalid') : '') ||
    errorText('day_start') ||
    errorText('day_end');

  const activeHoursSummary = dayHoursSummaryText(form, t);

  const daySchedules = form.day_schedules || [];
  const invalidScheduleDays = getInvalidScheduleDays(daySchedules, form.days);
  const daySchedulesError = errorText('day_schedules');
  const [showSchedules, setShowSchedules] = useState(() => daySchedules.length > 0);
  const updateDayWindow = (dayNumber, field, value) => {
    const existing = daySchedules.find((entry) => entry.day_number === dayNumber) || {
      day_number: dayNumber,
      day_start: '',
      day_end: ''
    };
    const updatedEntry = { ...existing, [field]: value };
    const others = daySchedules.filter((entry) => entry.day_number !== dayNumber);
    if (!updatedEntry.day_start && !updatedEntry.day_end) {
      onPatch({ day_schedules: others });
    } else {
      onPatch({
        day_schedules: [...others, updatedEntry].sort((a, b) => a.day_number - b.day_number)
      });
    }
  };

  const clearDayWindow = (dayNumber) => {
    clearParseErrors(`day_${dayNumber}_start`, `day_${dayNumber}_end`);
    setClearVersions((prev) => ({
      ...prev,
      [`day_${dayNumber}`]: (prev[`day_${dayNumber}`] || 0) + 1
    }));
    onPatch({
      day_schedules: daySchedules.filter((entry) => entry.day_number !== dayNumber)
    });
  };

  const today = hcmcDate();
  const minDate = addDateDays(today, -1);
  const maxDate = addDateDays(today, 365);
  const travelDateParseError = parseErrors.travel_date || null;
  const travelDateError =
    (travelDateParseError === 'out_of_range'
      ? t('form.validation.travel_date')
      : travelDateParseError
        ? t('form.validation.date_invalid')
        : '') ||
    errorText('travel_date') ||
    (form.travel_date && !isValidTravelDate(form.travel_date) ? t('form.validation.travel_date') : '');
  const formattedTravelDate =
    !travelDateError && form.travel_date && isValidTravelDate(form.travel_date)
      ? formatTravelDate(form.travel_date, lang)
      : '';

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
                  applyDaysChange(days);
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
              onChange={(nextDays) => applyDaysChange(nextDays)}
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
        {activeHoursSummary && (
          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-950">
            <span className="flex min-w-0 items-center gap-1.5 font-medium">
              <Clock className="h-3.5 w-3.5 shrink-0 text-amber-700" aria-hidden="true" />
              <span>{t('form.dayHoursActiveNotice', { summary: activeHoursSummary })}</span>
            </span>
            <button
              type="button"
              onClick={() => {
                setParseErrors((prev) => (prev.travel_date ? { travel_date: prev.travel_date } : {}));
                setClearVersions((prev) => ({ ...prev, hours: prev.hours + 1 }));
                onPatch({ day_start: '', day_end: '', day_schedules: [] });
              }}
              className="inline-flex min-h-7 shrink-0 items-center gap-1 rounded-lg border border-amber-300 bg-white px-2.5 py-1 text-[11px] font-bold text-amber-900 transition-colors hover:bg-amber-100"
            >
              <X className="h-3 w-3" aria-hidden="true" />
              <span>{t('form.dayHoursClear')}</span>
            </button>
          </div>
        )}
      </div>

      <div className="grid gap-5 sm:grid-cols-2">
        <div className={cn('min-w-0', hl('travel_date'))}>
          <div className="flex items-baseline justify-between gap-2">
            <label className="label" htmlFor="trip-travel-date">
              {t('form.travelDateLabel')} <span className="font-normal text-vn-muted">({t('common.optional')})</span>
            </label>
            {(form.travel_date || parseErrors.travel_date) && (
              <button
                type="button"
                onClick={() => {
                  clearParseErrors('travel_date');
                  setClearVersions((prev) => ({ ...prev, date: prev.date + 1 }));
                  onPatch({ travel_date: '' });
                }}
                className="inline-flex min-h-8 items-center gap-0.5 text-xs font-semibold text-vn-ink-2 hover:text-vn-ink"
              >
                <X className="h-3 w-3" aria-hidden="true" />
                {t('form.travelDateClear')}
              </button>
            )}
          </div>
          <TypedDateTimeInput
            id="trip-travel-date"
            mode="date"
            today={today}
            min={minDate}
            max={maxDate}
            value={form.travel_date}
            clearVersion={clearVersions.date}
            onValueChange={(next) => onPatch({ travel_date: next })}
            onErrorChange={(err) => setParseError('travel_date', err)}
            placeholder={t('form.travelDatePlaceholder')}
            calendarLabel={t('form.travelDateOpenCalendar')}
            invalid={Boolean(travelDateError)}
            describedBy={travelDateError ? 'trip-travel-date-error' : 'trip-travel-date-hint'}
            className="input px-3"
          />
          <FieldError id="trip-travel-date-error" message={travelDateError} />
          {!travelDateError && (
            <p id="trip-travel-date-hint" className="mt-1.5 text-xs text-vn-ink-2">
              {formattedTravelDate ? (
                <>
                  <span className="font-semibold text-vn-ink">{formattedTravelDate}</span>
                  {' · '}
                  {t('form.travelDateHint')}
                </>
              ) : (
                t('form.travelDateHint')
              )}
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
            {(form.day_start || form.day_end || parseErrors.day_start || parseErrors.day_end) && (
              <button
                type="button"
                onClick={() => {
                  clearParseErrors('day_start', 'day_end');
                  setClearVersions((prev) => ({ ...prev, hours: prev.hours + 1 }));
                  onPatch({ day_start: '', day_end: '' });
                }}
                className="inline-flex min-h-8 items-center gap-0.5 text-xs font-semibold text-vn-ink-2 hover:text-vn-ink"
              >
                <X className="h-3 w-3" aria-hidden="true" />
                {t('form.dayHoursClear')}
              </button>
            )}
          </div>
          {form.days > 1 && <p className="mb-1 text-xs text-vn-ink-2">{t('form.dayHoursAllDaysTitle')}</p>}
          <div className="grid grid-cols-2 gap-2.5">
            <div className="min-w-0">
              <label htmlFor="trip-day-start" className="sr-only">
                {t('form.dayStartLabel')}
              </label>
              <TypedDateTimeInput
                id="trip-day-start"
                mode="time"
                value={form.day_start}
                clearVersion={clearVersions.hours}
                onValueChange={(next) => onPatch({ day_start: next })}
                onErrorChange={(err) => setParseError('day_start', err)}
                aria-label={t('form.dayStartLabel')}
                placeholder="HH:MM"
                invalid={Boolean(errors?.day_start || parseErrors.day_start)}
                describedBy={
                  dayHoursError
                    ? errors?.day_start || parseErrors.day_start
                      ? 'trip-day-hours-error'
                      : undefined
                    : 'trip-day-hours-hint'
                }
                className="input px-3"
              />
            </div>
            <div className="min-w-0">
              <label htmlFor="trip-day-end" className="sr-only">
                {t('form.dayEndLabel')}
              </label>
              <TypedDateTimeInput
                id="trip-day-end"
                mode="time"
                value={form.day_end}
                clearVersion={clearVersions.hours}
                onValueChange={(next) => onPatch({ day_end: next })}
                onErrorChange={(err) => setParseError('day_end', err)}
                aria-label={t('form.dayEndLabel')}
                placeholder="HH:MM"
                invalid={Boolean(errors?.day_end || parseErrors.day_end)}
                describedBy={
                  dayHoursError
                    ? errors?.day_end || parseErrors.day_end
                      ? 'trip-day-hours-error'
                      : undefined
                    : 'trip-day-hours-hint'
                }
                className="input px-3"
              />
            </div>
          </div>
          <FieldError id="trip-day-hours-error" message={dayHoursError} />
          {!dayHoursError && (
            <p id="trip-day-hours-hint" className="mt-1.5 text-xs text-vn-ink-2">
              {t('form.dayHoursHint')}
            </p>
          )}
          {(form.days > 1 || daySchedules.length > 0) && (
            <div className="mt-3 border-t border-vn-rule pt-2">
              <button type="button" aria-expanded={showSchedules || Boolean(daySchedulesError)}
                aria-controls="trip-day-schedules" className="min-h-11 text-sm font-semibold text-vn-ink"
                onClick={() => setShowSchedules(!showSchedules)}>
                {t('form.dayHoursByDayTitle')} <span aria-hidden="true">{showSchedules || daySchedulesError ? '▴' : '▾'}</span>
              </button>
              <div id="trip-day-schedules" hidden={!showSchedules && !daySchedulesError}>
                <p id="trip-day-schedules-hint" className="mb-2 text-xs text-vn-muted">{t('form.dayHoursByDayHint')}</p>
                <div className="space-y-2">
                  {Array.from({ length: form.days }, (_, idx) => idx + 1).map((dayNum) => {
                    const entry = daySchedules.find((item) => item.day_number === dayNum);
                    const dayErr = invalidScheduleDays[dayNum] || null;
                    const startInvalid = Boolean(dayErr?.day_start);
                    const endInvalid = Boolean(dayErr?.day_end);
                    const startErrKey = `day_${dayNum}_start`;
                    const endErrKey = `day_${dayNum}_end`;
                    const startParseError = Boolean(parseErrors[startErrKey]);
                    const endParseError = Boolean(parseErrors[endErrKey]);
                    const dayParseError = startParseError || endParseError;
                    const dayParseErrorId = `trip-day-${dayNum}-error`;
                    const dayClearVersion = clearVersions.hours + (clearVersions[`day_${dayNum}`] || 0);
                    return (
                      <div
                        key={dayNum}
                        className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200/80 bg-slate-50/70 px-3 py-2"
                      >
                        <span className="min-w-16 text-xs font-bold text-slate-800">
                          {t('form.dayHoursDayItem', { day: dayNum })}
                        </span>
                        <TypedDateTimeInput
                          id={`trip-day-${dayNum}-start`}
                          mode="time"
                          aria-label={`${t('form.dayHoursDayItem', { day: dayNum })} — ${t('form.dayStartLabel')}`}
                          placeholder="HH:MM"
                          clearVersion={dayClearVersion}
                          onErrorChange={(err) => setParseError(startErrKey, err)}
                          invalid={startInvalid || startParseError}
                          describedBy={joinDescribedBy(
                            startParseError ? dayParseErrorId : null,
                            startInvalid
                              ? 'trip-day-schedules-error'
                              : !startParseError
                                ? 'trip-day-schedules-hint'
                                : null
                          )}
                          value={entry?.day_start || ''}
                          onValueChange={(next) => updateDayWindow(dayNum, 'day_start', next)}
                          className="input !w-[6.5rem] sm:!w-24 !px-2.5 !py-1.5 text-base sm:text-xs"
                        />
                        <span className="text-xs text-slate-400">–</span>
                        <TypedDateTimeInput
                          id={`trip-day-${dayNum}-end`}
                          mode="time"
                          aria-label={`${t('form.dayHoursDayItem', { day: dayNum })} — ${t('form.dayEndLabel')}`}
                          placeholder="HH:MM"
                          clearVersion={dayClearVersion}
                          onErrorChange={(err) => setParseError(endErrKey, err)}
                          invalid={endInvalid || endParseError}
                          describedBy={joinDescribedBy(
                            endParseError ? dayParseErrorId : null,
                            endInvalid
                              ? 'trip-day-schedules-error'
                              : !endParseError
                                ? 'trip-day-schedules-hint'
                                : null
                          )}
                          value={entry?.day_end || ''}
                          onValueChange={(next) => updateDayWindow(dayNum, 'day_end', next)}
                          className="input !w-[6.5rem] sm:!w-24 !px-2.5 !py-1.5 text-base sm:text-xs"
                        />
                        {entry || dayParseError ? (
                          <button
                            type="button"
                            onClick={() => clearDayWindow(dayNum)}
                            className="inline-flex min-h-11 sm:min-h-8 items-center gap-0.5 rounded-lg px-2 text-[11px] font-semibold text-slate-600 hover:bg-slate-200/70 hover:text-slate-900"
                          >
                            <X className="h-3 w-3" aria-hidden="true" />
                            <span>{t('form.dayHoursFlexibleDay')}</span>
                          </button>
                        ) : (
                          <span className="text-[11px] font-medium text-slate-500">
                            {t('form.dayHoursFlexibleDay')}
                          </span>
                        )}
                        {dayParseError && (
                          <div className="basis-full">
                            <FieldError id={dayParseErrorId} message={t('form.validation.time_invalid')} />
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
                <FieldError id="trip-day-schedules-error" message={daySchedulesError} />
              </div>
            </div>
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
      <DistrictPicker rows={districtRows} highlighted={Boolean(highlighted?.has('districts'))} {...{ form, onPatch, errors, t, lang }} />
    </div>
  );
}
