import {
  CalendarDays,
  Check,
  ChevronDown,
  Clapperboard,
  Coffee,
  Gamepad2,
  IceCreamCone,
  Landmark,
  MapPin,
  Moon,
  Plus,
  RotateCcw,
  ShoppingBag,
  Sparkles,
  Trees,
  UtensilsCrossed,
  X
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  activityKindOptions,
  clearDayOverride,
  customizedDays,
  effectiveSlotsForDay,
  emptyActivityDays,
  formActivitySlots,
  isKindAvailable,
  MAX_SLOTS_PER_SESSION,
  SESSION_MEAL,
  sessionCoverage,
  sessionDistrict,
  sessionKinds,
  sessionsForDay,
  SESSIONS,
  setSessionDistrict,
  setSessionKinds,
  tripDays
} from '../../lib/activityKinds.js';
import { cn } from '../../lib/cn.js';
import { countedDistrictsLabel, formatDistrictLabel } from '../../lib/landingData.js';
import { applicableMealDays, isMealCustomized, mealPreference } from '../../lib/mealPlanning.js';
import { dayLoad, selectedDistricts, sessionDistrictOptions } from '../../lib/tripFormLogic.js';
import OptionSelect from '../form/OptionSelect.jsx';
import { FieldError, HIGHLIGHT_RING, StepHeader } from './controls.jsx';
import { MealDetails, MealSwitch, mealSummaryText } from './StepMeals.jsx';

// T-209: mỗi ô hoạt động là 1 nút mở danh sách (OptionSelect = listbox dùng chung của wizard).
const KIND_ICONS = {
  any: Sparkles,
  food: UtensilsCrossed,
  sightseeing: Landmark,
  cafe: Coffee,
  dessert: IceCreamCone,
  cinema: Clapperboard,
  shopping: ShoppingBag,
  park: Trees,
  fun: Gamepad2,
  night: Moon
};

// <summary> tự vẽ dấu mở; bỏ tam giác mặc định (Safari cần ::-webkit-details-marker).
const SUMMARY_CLASS =
  'w-fit cursor-pointer list-none rounded-lg [&::-webkit-details-marker]:hidden focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-vn-lacquer focus-visible:ring-offset-2';
const CHEVRON_CLASS =
  'h-4 w-4 shrink-0 transition-transform duration-150 group-open:rotate-180 motion-reduce:transition-none';

const NO_ACTIVITY = 'none';
const AUTO_DISTRICT = 'auto';

// Dòng cuối "Không có hoạt động" thay cho các nút "Bỏ …" riêng.
function kindOptions(session, current, availability, where, canRemove, t) {
  const kinds = activityKindOptions(session, current, availability).map(({ kind, available, count, disabled }) => ({
    value: kind,
    label: t(`form.activity.${kind}`),
    icon: KIND_ICONS[kind],
    disabled,
    description: !available ? t('form.dayPlan.noPlaces') : count !== null ? t('form.dayPlan.count', { count, where }) : undefined
  }));
  return canRemove ? [...kinds, { value: NO_ACTIVITY, label: t('form.dayPlan.noActivity'), icon: X }] : kinds;
}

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

function SessionRow({
  session, scope, form, onPatch, slots, availability, onChangeKinds, canRemoveLast, district, onChangeDistrict,
  showMeal, showActivities, districts, mealDistricts, mealDays, missingDays, t, lang
}) {
  const baseId = `trip-day-plan-${session}`;
  const title = t(`form.dayPlan.session.${session}`);
  const meal = SESSION_MEAL[session];
  const kinds = showActivities ? sessionKinds(slots, scope, session) : [];
  const pref = showMeal ? mealPreference(form, meal, districts) : null;
  const mealCustom = scope === null && isMealCustomized(pref);
  // Mặc định đóng; đã chọn món/khu vực khác mặc định thì tự mở khi quay lại bước.
  const [open, setOpen] = useState(mealCustom);
  // Ô bị bỏ và nút Thêm biến mất sau khi bấm: chuyển focus sang ô còn lại hoặc nút Thêm, không rơi về <body>.
  const pendingFocus = useRef(null);
  useEffect(() => {
    if (pendingFocus.current === null) return;
    document.getElementById(pendingFocus.current)?.focus({ preventScroll: true });
    pendingFocus.current = null;
  });

  const triggerId = (index) => `${baseId}-activity-${index}`;
  const addMainId = `${baseId}-add-main`;
  const addId = `${baseId}-add`;
  const canAdd = showActivities && kinds.length < MAX_SLOTS_PER_SESSION;
  const canRemove = !(kinds.length === 1 && !canRemoveLast);
  const showMealDetails = scope === null && Boolean(pref?.want);
  const hasMore = showMealDetails || (canAdd && kinds.length > 0);
  const countedDistricts = district ? [district] : districts;

  const addKind = (focusId) => {
    pendingFocus.current = focusId;
    onChangeKinds([...kinds, 'any']);
  };
  const removeKind = (index) => {
    pendingFocus.current = kinds.length - 1 === 0 ? addMainId : triggerId(0);
    onChangeKinds(kinds.filter((_, i) => i !== index));
  };
  const addButton = (id) => (
    <button
      id={id}
      type="button"
      onClick={() => addKind(triggerId(kinds.length))}
      className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-dashed border-vn-lacquer-soft px-3 text-xs font-bold text-vn-lacquer-deep transition-colors hover:bg-vn-lacquer/10"
    >
      <Plus className="h-4 w-4" aria-hidden="true" />
      {t('form.dayPlan.addActivity')}{' '}
      <span className="sr-only">{t('form.dayPlan.addActivitySr', { session: title })}</span>
    </button>
  );

  return (
    <section aria-labelledby={`${baseId}-title`} className="min-w-0 rounded-2xl border border-vn-rule p-3 sm:p-4">
      {/* Desktop: 3 cột cố định (buổi · bữa ăn · hoạt động) để nút hoạt động thẳng hàng giữa các buổi. */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 sm:grid sm:grid-cols-[7rem_8.5rem_minmax(0,1fr)]">
        <h4 id={`${baseId}-title`} className="mr-auto font-display text-base font-extrabold text-vn-ink sm:col-start-1 sm:mr-0">
          {title}
        </h4>
        {showMeal && scope === null && (
          <div className="sm:col-start-2">
            <MealSwitch meal={meal} form={form} onPatch={onPatch} districts={districts} t={t} />
          </div>
        )}
        {showActivities ? (
          <div className="flex w-full min-w-0 flex-col gap-2 sm:col-start-3 sm:flex-row sm:items-center">
            {kinds.length === 0 && (
              <>
                <p className="text-xs text-vn-ink-2">{t('form.dayPlan.noActivities')}</p>
                {addButton(addMainId)}
              </>
            )}
            {kinds.map((kind, index) => {
              const labelId = `${triggerId(index)}-label`;
              const fallback = kind !== 'any' && !isKindAvailable(availability, kind, session);
              return (
                <div key={`${scope ?? 'all'}-${index}`} className="min-w-0 sm:flex-1">
                  <span id={labelId} className="sr-only">
                    {t('form.dayPlan.activity', { n: index + 1 })}, {title}
                  </span>
                  <OptionSelect
                    id={triggerId(index)}
                    labelId={labelId}
                    describedBy={fallback ? `${triggerId(index)}-note` : undefined}
                    options={kindOptions(session, kind, availability, countedDistrictsLabel(countedDistricts, t, lang), canRemove, t)}
                    value={kind}
                    onChange={(value) =>
                      value === NO_ACTIVITY
                        ? removeKind(index)
                        : onChangeKinds(kinds.map((item, i) => (i === index ? value : item)))
                    }
                    menuClassName="min-w-[16rem] !max-h-[min(26rem,60vh)]"
                    dataSelect="activity-kind"
                  />
                  {fallback && (
                    <p id={`${triggerId(index)}-note`} role="status" className="mt-1 text-xs font-semibold text-amber-700">
                      {t('form.dayPlan.slotUnavailable', { kind: t(`form.activity.${kind}`) })}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <p className="w-full text-xs text-vn-ink-2 sm:col-start-3">{t('form.dayPlan.noActivityTime', { session: title })}</p>
        )}
        {mealDistricts.length > 1 && (
          <div className="flex w-full min-w-0 items-center gap-3 sm:contents">
            <span aria-hidden="true" className="shrink-0 text-xs font-bold text-vn-ink-2 sm:col-start-2 sm:justify-self-end">
              {t('form.dayPlan.district')}
            </span>
            <span id={`${baseId}-district-label`} className="sr-only">
              {t('form.dayPlan.district')}, {title}
            </span>
            <div className="min-w-0 flex-1 sm:col-start-3">
              <OptionSelect
                id={`${baseId}-district`}
                labelId={`${baseId}-district-label`}
                options={[
                  { value: AUTO_DISTRICT, label: t('form.dayPlan.districtAuto'), icon: Sparkles },
                  ...mealDistricts.map((value) => ({ value, label: formatDistrictLabel(value, lang), icon: MapPin }))
                ]}
                value={district ?? AUTO_DISTRICT}
                onChange={(value) => onChangeDistrict(value === AUTO_DISTRICT ? null : value)}
                dataSelect="session-district"
              />
            </div>
          </div>
        )}
      </div>

      {showMeal && scope !== null && (
        <p className="mt-2 text-xs text-vn-ink-2">
          <span className="font-semibold text-vn-ink">{mealSummaryText(form, meal, districts, t, lang)}</span>
          <span className="block">{t('form.dayPlan.mealsGlobal')}</span>
        </p>
      )}

      {missingDays.length > 0 && (
        <p className="mt-2 text-xs text-vn-ink-2">
          {t('form.dayPlan.sessionMissingDays', { session: title, days: missingDays.join(', ') })}
        </p>
      )}

      {hasMore && (
        <details open={open} onToggle={(event) => setOpen(event.currentTarget.open)} className="group mt-1">
          <summary className={SUMMARY_CLASS}>
            <span className="inline-flex min-h-11 items-center gap-1.5 px-1 text-xs font-bold text-vn-lacquer-deep">
              <ChevronDown className={CHEVRON_CLASS} aria-hidden="true" />
              {t('form.dayPlan.more')}
              <span className="sr-only"> {t('form.dayPlan.moreSr', { session: title })}</span>
            </span>
            {!open && mealCustom && (
              <span className="block px-1 pb-2 text-xs text-vn-ink-2">
                {t('form.dayPlan.customized', { summary: mealSummaryText(form, meal, districts, t, lang) })}
              </span>
            )}
          </summary>
          <div className="space-y-3 border-t border-vn-rule pt-3">
            {showMealDetails && (
              <MealDetails
                meal={meal}
                form={form}
                onPatch={onPatch}
                districts={districts}
                mealDistricts={mealDistricts}
                mealDays={mealDays}
                t={t}
                lang={lang}
              />
            )}
            {canAdd && kinds.length > 0 && addButton(addId)}
          </div>
        </details>
      )}
    </section>
  );
}

export default function StepDayPlan({ form, onPatch, errors, districtRows, t, lang, headingRef, availability, districtAvailability, highlighted }) {
  const days = tripDays(form);
  const slots = formActivitySlots(form);
  const districts = selectedDistricts(form);
  const sessionDistricts = sessionDistrictOptions(form);
  const overridden = customizedDays(form, sessionDistricts);
  // "Sửa riêng từng ngày" đóng mặc định; đã có ngày sửa riêng thì tự mở khi quay lại bước.
  const [daysOpen, setDaysOpen] = useState(() => overridden.length > 0);
  const [rawScope, setScope] = useState(null);
  const scope = daysOpen && rawScope !== null && rawScope <= days ? rawScope : null;
  const coverage = sessionCoverage(form);
  const daySessions = scope === null ? null : sessionsForDay(form, scope);
  const mealDays = applicableMealDays(form);
  const mealDistricts = sessionDistricts.filter((d) => (districtRows || []).some((row) => row.district === d));
  const isOverride = scope !== null && overridden.includes(scope);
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

      {hiddenSessions.length > 0 && (
        <p className="text-xs text-vn-ink-2">
          {t('form.dayPlan.sessionHidden', {
            sessions: hiddenSessions.map((session) => t(`form.dayPlan.session.${session}`)).join(', ')
          })}
        </p>
      )}

      {days > 1 && (
        <details
          open={daysOpen}
          onToggle={(event) => {
            const next = event.currentTarget.open;
            setDaysOpen(next);
            if (!next) setScope(null);
          }}
          className="group rounded-2xl border border-vn-rule px-3 sm:px-4"
        >
          <summary className={SUMMARY_CLASS}>
            <span className="inline-flex min-h-11 flex-wrap items-center gap-x-1.5 text-sm font-bold text-vn-ink">
              <CalendarDays className="h-4 w-4 shrink-0 text-vn-lacquer-deep" aria-hidden="true" />
              {t('form.dayPlan.perDay')}
              <ChevronDown className={cn(CHEVRON_CLASS, 'text-vn-ink-2')} aria-hidden="true" />
              {overridden.length > 0 && (
                <span className="text-xs font-semibold text-vn-lacquer-deep">
                  {t('form.dayPlan.perDayEdited', { days: overridden.join(', ') })}
                </span>
              )}
            </span>
          </summary>
          <div className="space-y-3 pb-3">
            <ScopePicker days={days} scope={scope} overridden={overridden} onChange={setScope} t={t} />
            {scope !== null && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-vn-paper px-3 py-2">
                <p className="min-w-0 flex-1 text-xs text-vn-ink-2">
                  {isOverride
                    ? t('form.dayPlan.customDay', { day: scope })
                    : t('form.dayPlan.usingTemplate', { day: scope })}
                </p>
                {isOverride && (
                  <button
                    type="button"
                    onClick={() =>
                      onPatch({
                        activity_slots: clearDayOverride(slots, scope),
                        activity_slots_custom: true,
                        session_districts: clearDayOverride(form.session_districts, scope)
                      })
                    }
                    className="inline-flex min-h-11 items-center gap-1 rounded-lg px-2 text-xs font-bold text-vn-lacquer-deep transition-colors hover:bg-vn-lacquer/10"
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    {t('form.dayPlan.resetDay')}
                  </button>
                )}
              </div>
            )}
          </div>
        </details>
      )}

      <div className="space-y-3">
        {SESSIONS.filter((session) => !hiddenSessions.includes(session)).map((session) => {
          const district = sessionDistrict(form, scope, session, sessionDistricts);
          return (
            <SessionRow
              key={session}
              session={session}
              scope={scope}
              form={form}
              onPatch={onPatch}
              slots={slots}
              availability={district ? districtAvailability?.[district] ?? null : availability}
              district={district}
              onChangeDistrict={(value) =>
                onPatch({ session_districts: setSessionDistrict(form, scope, session, value, sessionDistricts) })
              }
              onChangeKinds={(kinds) => patchSession(session, kinds)}
              canRemoveLast={canRemoveLast}
              showMeal={mealOpen(session)}
              showActivities={sessionOpen(session)}
              districts={districts}
              mealDistricts={mealDistricts}
              mealDays={mealDays[SESSION_MEAL[session]]}
              missingDays={scope === null && coverage[session].days.length > 0 ? coverage[session].missing : []}
              t={t}
              lang={lang}
            />
          );
        })}
      </div>

      <p className="text-xs font-semibold tabular-nums text-vn-ink-2">{t('form.dayPlan.load', { count: total })}</p>

      <FieldError id="trip-day-plan-error" message={errorMessage} />
    </section>
  );
}
