import { Check, Plus, RotateCcw, Sparkles, X } from 'lucide-react';
import { useState } from 'react';
import {
  ACTIVITY_KINDS,
  availabilityCount,
  clearDayOverride,
  effectiveSlotsForDay,
  emptyActivityDays,
  formActivitySlots,
  hasDayOverride,
  isKindAllowedInSession,
  isKindAvailable,
  MAX_SLOTS_PER_SESSION,
  overrideDays,
  SESSION_MEAL,
  sessionCoverage,
  sessionKinds,
  sessionsForDay,
  SESSIONS,
  setSessionKinds,
  tripDays
} from '../../lib/activityKinds.js';
import { cn } from '../../lib/cn.js';
import { applicableMealDays } from '../../lib/mealPlanning.js';
import { dayLoad, selectedDistricts } from '../../lib/tripFormLogic.js';
import { FieldError, HIGHLIGHT_RING, StepHeader } from './controls.jsx';
import { MealCard, mealSummaryText } from './StepMeals.jsx';

function ScopePicker({ days, scope, overridden, onChange, t }) {
  const options = [null, ...Array.from({ length: days }, (_, index) => index + 1)];
  return (
    <div className="min-w-0">
      <p id="trip-day-plan-scope-label" className="label mb-1.5">{t('form.dayPlan.scopeLabel')}</p>
      <div role="group" aria-labelledby="trip-day-plan-scope-label" className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1">
        {options.map((value) => {
          const selected = value === scope;
          const edited = value !== null && overridden.includes(value);
          const label = value === null ? t('form.dayPlan.allDays') : t('form.dayPlan.day', { day: value });
          return (
            <button
              key={value ?? 'all'}
              type="button"
              aria-pressed={selected}
              onClick={(event) => {
                onChange(value);
                // Hàng ngày dài (tới 14 ngày) cuộn ngang: đưa nút vừa chọn vào tầm nhìn, không cuộn trang.
                event.currentTarget.scrollIntoView?.({ block: 'nearest', inline: 'nearest', container: 'nearest' });
              }}
              className={cn(
                'inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-xl border px-3 text-xs font-bold transition-colors',
                selected
                  ? 'border-vn-lacquer bg-vn-lacquer/10 text-vn-lacquer-deep'
                  : 'border-vn-rule bg-vn-paper-hi text-vn-ink-2 hover:border-vn-lacquer-soft hover:text-vn-ink'
              )}
            >
              {selected && <Check className="h-3.5 w-3.5 shrink-0" strokeWidth={3} aria-hidden="true" />}
              {label}
              {edited && (
                <>
                  <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-vn-lacquer" />
                  <span className="sr-only">({t('form.dayPlan.edited')})</span>
                </>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function KindChips({ name, legend, session, kind, availability, onSelect, describedBy, t }) {
  const kinds = ACTIVITY_KINDS.filter((value) => isKindAllowedInSession(value, session));
  return (
    <fieldset className="min-w-0" aria-describedby={describedBy}>
      <legend className="mb-1.5 text-xs font-bold text-vn-ink-2">{legend}</legend>
      <div className="flex flex-wrap gap-1.5">
        {kinds.map((value) => {
          const selected = value === kind;
          const available = isKindAvailable(availability, value, session);
          const count = availabilityCount(availability, value, session);
          return (
            <label key={value} className="relative inline-flex">
              <input
                type="radio"
                name={name}
                value={value}
                checked={selected}
                disabled={!available && !selected}
                data-skip-enter="true"
                onChange={() => onSelect(value)}
                className="peer sr-only"
              />
              <span
                className={cn(
                  'inline-flex min-h-11 cursor-pointer items-center gap-1 rounded-xl border px-3 py-2 text-xs font-semibold transition-colors',
                  'peer-focus-visible:ring-2 peer-focus-visible:ring-vn-lacquer peer-focus-visible:ring-offset-1',
                  'peer-disabled:cursor-not-allowed peer-disabled:border-vn-rule peer-disabled:bg-vn-paper peer-disabled:text-vn-muted',
                  selected
                    ? 'border-vn-lacquer bg-vn-lacquer/10 text-vn-lacquer-deep'
                    : 'border-vn-rule bg-vn-paper-hi text-vn-ink-2 hover:border-vn-lacquer-soft hover:text-vn-ink'
                )}
              >
                {selected && <Check className="h-3.5 w-3.5 shrink-0" strokeWidth={3} aria-hidden="true" />}
                {t(`form.activity.${value}`)}
                {count !== null && (
                  <>
                    <span aria-hidden="true" className="font-medium tabular-nums text-vn-ink-2">· {count}</span>
                    <span className="sr-only">, {t('form.dayPlan.countSr', { count })}</span>
                  </>
                )}
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

function SessionActivities({ session, scope, slots, availability, onChange, canRemoveLast, t }) {
  const kinds = sessionKinds(slots, scope, session);
  const sessionLabel = t(`form.dayPlan.session.${session}`);
  const scopeKey = scope ?? 'all';
  const unavailable = ACTIVITY_KINDS.filter(
    (kind) => isKindAllowedInSession(kind, session) && !isKindAvailable(availability, kind, session)
  );
  const unavailableId = `trip-day-plan-${scopeKey}-${session}-unavailable`;
  const removeKind = (index) => onChange(kinds.filter((_, i) => i !== index));

  return (
    <div className="space-y-3">
      {kinds.length === 0 && <p className="text-xs text-vn-ink-2">{t('form.dayPlan.noActivities')}</p>}
      {kinds.map((kind, index) => {
        const isLast = kinds.length === 1 && !canRemoveLast;
        const fallback = kind !== 'any' && !isKindAvailable(availability, kind, session);
        return (
          <div key={`${scopeKey}-${session}-${index}`} className="rounded-xl border border-vn-rule bg-vn-paper-hi p-2.5 sm:p-3">
            <KindChips
              name={`trip-slot-${scopeKey}-${session}-${index}`}
              legend={t('form.dayPlan.activity', { n: index + 1 })}
              session={session}
              kind={kind}
              availability={availability}
              describedBy={unavailable.length ? unavailableId : undefined}
              onSelect={(value) => onChange(kinds.map((item, i) => (i === index ? value : item)))}
              t={t}
            />
            {fallback && (
              <p role="status" className="mt-1.5 text-xs font-semibold text-amber-700">
                {t('form.dayPlan.slotUnavailable', { kind: t(`form.activity.${kind}`) })}
              </p>
            )}
            {!isLast && (
              <button
                type="button"
                onClick={() => removeKind(index)}
                className="mt-1.5 inline-flex min-h-11 items-center gap-1 rounded-lg px-2 text-xs font-semibold text-vn-ink-2 transition-colors hover:bg-vn-paper-2 hover:text-vn-ink"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
                {t('form.dayPlan.removeActivity')}{' '}
                <span className="sr-only">{t('form.dayPlan.removeActivitySr', { n: index + 1, session: sessionLabel })}</span>
              </button>
            )}
          </div>
        );
      })}
      {kinds.length < MAX_SLOTS_PER_SESSION && (
        <button
          type="button"
          onClick={() => onChange([...kinds, 'any'])}
          className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-dashed border-vn-lacquer-soft px-3 text-xs font-bold text-vn-lacquer-deep transition-colors hover:bg-vn-lacquer/10"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          {t('form.dayPlan.addActivity')}{' '}
          <span className="sr-only">{t('form.dayPlan.addActivitySr', { session: sessionLabel })}</span>
        </button>
      )}
      {unavailable.length > 0 && (
        <p id={unavailableId} className="text-xs text-vn-ink-2">
          {t('form.dayPlan.unavailable', { kinds: unavailable.map((kind) => t(`form.activity.${kind}`)).join(', ') })}
        </p>
      )}
    </div>
  );
}

export default function StepDayPlan({ form, onPatch, errors, districtRows, t, lang, headingRef, availability, highlighted }) {
  const [rawScope, setScope] = useState(null);
  const days = tripDays(form);
  const scope = rawScope !== null && rawScope <= days ? rawScope : null;
  const slots = formActivitySlots(form);
  const overridden = overrideDays(slots);
  const coverage = sessionCoverage(form);
  const daySessions = scope === null ? null : sessionsForDay(form, scope);
  const mealDays = applicableMealDays(form);
  const districts = selectedDistricts(form);
  const mealDistricts = districts.filter(
    (d) => (districtRows || []).some((row) => row.district === d) && !form.avoid_districts?.includes(d)
  );
  const isOverride = scope !== null && hasDayOverride(slots, scope);
  const { total } = dayLoad(form);

  const sessionOpen = (session) => (scope === null ? coverage[session].days.length > 0 : daySessions[session]);
  const mealOpen = (session) => {
    const list = mealDays[SESSION_MEAL[session]];
    return scope === null ? list.length > 0 : list.includes(scope);
  };
  const hiddenSessions = SESSIONS.filter((session) => !sessionOpen(session) && !mealOpen(session));

  const patchSession = (session, kinds) =>
    onPatch({ activity_slots: setSessionKinds(slots, scope, session, kinds), activity_slots_custom: true });
  // Ngày đang sửa riêng phải còn ≥ 1 hoạt động, nếu không sẽ tự quay về mẫu chung.
  const canRemoveLast = scope === null || effectiveSlotsForDay(slots, scope).length > 1;

  const errorCode = errors?.activity_slots;
  const errorMessage = errorCode
    ? errorCode === 'activity_empty_day'
      ? t('form.dayPlan.emptyDay', { days: emptyActivityDays(form, slots).join(', ') })
      : t(`form.dayPlan.error.${errorCode}`)
    : errors?.meals
      ? t(`form.meals.${errors.meals}`)
      : '';

  return (
    <section
      id="trip-day-plan"
      tabIndex={-1}
      aria-describedby={errorMessage ? 'trip-day-plan-error' : undefined}
      className={cn('space-y-4 outline-none', highlighted?.has('activity_slots') && HIGHLIGHT_RING)}
    >
      <StepHeader headingRef={headingRef} title={t('form.step.day_plan.title')} hint={t('form.step.day_plan.hint')} />

      {!form.activity_slots_custom && (
        <p className="flex items-start gap-1.5 text-xs font-semibold text-vn-ink-2">
          <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-vn-lacquer-deep" aria-hidden="true" />
          {t('form.dayPlan.suggested')}
        </p>
      )}

      {days > 1 && (
        <ScopePicker days={days} scope={scope} overridden={overridden} onChange={setScope} t={t} />
      )}

      {scope !== null && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-vn-rule bg-vn-paper px-3 py-2">
          <p className="min-w-0 flex-1 text-xs text-vn-ink-2">
            {isOverride
              ? t('form.dayPlan.customDay', { day: scope })
              : t('form.dayPlan.usingTemplate', { day: scope })}
          </p>
          {isOverride && (
            <button
              type="button"
              onClick={() => onPatch({ activity_slots: clearDayOverride(slots, scope), activity_slots_custom: true })}
              className="inline-flex min-h-11 items-center gap-1 rounded-lg px-2 text-xs font-bold text-vn-lacquer-deep transition-colors hover:bg-vn-lacquer/10"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              {t('form.dayPlan.resetDay')}
            </button>
          )}
        </div>
      )}

      {hiddenSessions.length > 0 && (
        <p className="text-xs text-vn-ink-2">
          {t('form.dayPlan.sessionHidden', {
            sessions: hiddenSessions.map((session) => t(`form.dayPlan.session.${session}`)).join(', ')
          })}
        </p>
      )}

      <div className="space-y-3">
        {SESSIONS.filter((session) => !hiddenSessions.includes(session)).map((session) => {
          const meal = SESSION_MEAL[session];
          const title = t(`form.dayPlan.session.${session}`);
          const missing = coverage[session].missing;
          return (
            <section
              key={session}
              aria-labelledby={`trip-day-plan-${session}-title`}
              className="min-w-0 space-y-3 rounded-2xl border border-vn-rule p-3 sm:p-4"
            >
              <h4 id={`trip-day-plan-${session}-title`} className="font-display text-base font-extrabold text-vn-ink">
                {title}
              </h4>

              {mealOpen(session) && (scope === null ? (
                <MealCard
                  meal={meal}
                  form={form}
                  onPatch={onPatch}
                  districts={districts}
                  mealDistricts={mealDistricts}
                  mealDays={mealDays[meal]}
                  t={t}
                  lang={lang}
                />
              ) : (
                <p className="rounded-xl bg-vn-paper px-3 py-2 text-xs text-vn-ink-2">
                  <span className="font-semibold text-vn-ink">{mealSummaryText(form, meal, districts, t, lang)}</span>
                  <span className="block">{t('form.dayPlan.mealsGlobal')}</span>
                </p>
              ))}

              {sessionOpen(session) ? (
                <SessionActivities
                  session={session}
                  scope={scope}
                  slots={slots}
                  availability={availability}
                  onChange={(kinds) => patchSession(session, kinds)}
                  canRemoveLast={canRemoveLast}
                  t={t}
                />
              ) : (
                <p className="text-xs text-vn-ink-2">{t('form.dayPlan.noActivityTime', { session: title })}</p>
              )}

              {scope === null && missing.length > 0 && coverage[session].days.length > 0 && (
                <p className="text-xs text-vn-ink-2">
                  {t('form.dayPlan.sessionMissingDays', { session: title, days: missing.join(', ') })}
                </p>
              )}
            </section>
          );
        })}
      </div>

      <p className="text-xs font-semibold tabular-nums text-vn-ink-2">{t('form.dayPlan.load', { count: total })}</p>

      <FieldError id="trip-day-plan-error" message={errorMessage} />
    </section>
  );
}
