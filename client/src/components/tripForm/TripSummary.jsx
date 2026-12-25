import { ChevronUp, MapPinned, Pencil } from 'lucide-react';
import { cn } from '../../lib/cn.js';
import { formatTravelDate } from '../../lib/dateTimeInput.js';
import { formatVnd } from '../../lib/format.js';
import { formatDistrictLabel } from '../../lib/landingData.js';
import { customizedDays, formActivitySlots, sessionDistrict, sessionKinds, SESSION_MEAL, SESSIONS } from '../../lib/activityKinds.js';
import { compactVnd, dayHoursSummaryText, dayLoad, requestedMeals, selectedDistricts, sessionDistrictOptions } from '../../lib/tripFormLogic.js';
import { resolveBudgetDraftState } from '../../lib/tripWizardLogic.js';

export function stayLabel(form, t) {
  const value = String(form.start_location || '').trim();
  return value || t('form.summary.none');
}

// "Sáng (Quận 3): Tham quan · Chiều: Cà phê + Xem phim · Tối: Đi chơi đêm" theo mẫu chung.
export function dayPlanSummary(form, t, lang) {
  const slots = formActivitySlots(form);
  const districts = sessionDistrictOptions(form);
  return SESSIONS.map((session) => {
    const kinds = sessionKinds(slots, null, session);
    const district = sessionDistrict(form, null, session, districts);
    if (!kinds.length && !district) return null;
    const name = t(`form.dayPlan.sessionShort.${session}`);
    const label = district ? `${name} (${formatDistrictLabel(district, lang)})` : name;
    return kinds.length ? `${label}: ${kinds.map((kind) => t(`form.activity.${kind}`)).join(' + ')}` : label;
  }).filter(Boolean).join(' · ');
}

function buildRows(form, t, lang, budgetDraft = null) {
  // Bữa "gần lộ trình" trong buổi đã chọn quận thì ăn ở quận của buổi đó.
  const mealArea = (pref) => {
    const session = SESSIONS.find((item) => SESSION_MEAL[item] === pref.meal);
    const district = pref.area === 'district' ? pref.district : sessionDistrict(form, null, session, sessionDistrictOptions(form));
    return district ? formatDistrictLabel(district, lang) : t('form.meals.nearRoute');
  };
  const customDays = customizedDays(form, sessionDistrictOptions(form));
  const { effectiveVnd: effectiveBudget } = resolveBudgetDraftState({
    formBudget: form.budget,
    budgetDraft,
    focused: false
  });
  const perPersonPerDay = Math.round(
    effectiveBudget / Math.max(1, (form.group_size || 1) * (form.days || 1))
  );
  const timeParts = [
    t('common.days', { count: form.days }),
    formatTravelDate(form.travel_date, lang) || form.travel_date || t('form.review.flexibleDate'),
    dayHoursSummaryText(form, t)
  ].filter(Boolean);
  const groupTags = [
    t(`form.option.companions.${form.companions}`),
    t('form.options.groupCount', { count: form.group_size }),
    t(`form.option.transport_mode.${form.transport_mode}`)
  ].filter(Boolean);
  const extras = [
    form.must_visit?.length ? t('form.summary.mustVisitCount', { count: form.must_visit.length }) : null,
    form.avoid_districts?.length
      ? t('form.field.avoid_districts', {
          value: form.avoid_districts.map((d) => formatDistrictLabel(d, lang)).join(', ')
        })
      : null,
    form.dietary?.length ? form.dietary.map((item) => t(`form.option.dietary.${item}`)).join(', ') : null,
    form.prefer_indoor ? t('form.finetune.indoorOn') : null
  ].filter(Boolean);

  return [
    {
      id: 'days',
      step: 'when_where',
      label: t('form.summary.days'),
      value: timeParts.join(' · ')
    },
    { id: 'area', step: 'when_where', label: t('form.summary.area'), value: stayLabel(form, t) },
    { id: 'districts', step: 'when_where', label: t('form.districts.title'),
      value: selectedDistricts(form).map(d => formatDistrictLabel(d, lang)).join(', ') || t('form.summary.none') },
    { id: 'meals', step: 'day_plan', label: t('form.meals.title'),
      value: requestedMeals(form).filter(pref => pref.want).map(pref =>
        [t(`itinerary.meal.${pref.meal}`), t(`form.meals.cuisine.${pref.cuisine}`),
          mealArea(pref)].join(' · ')
      ).join(' / ') || t('form.summary.none') },
    {
      id: 'activities',
      step: 'day_plan',
      label: t('form.summary.activities'),
      value: dayPlanSummary(form, t, lang) || t('form.summary.none'),
      sub: [
        t('form.dayPlan.load', { count: dayLoad(form).total }),
        customDays.length ? t('form.summary.customDays', { days: customDays.join(', ') }) : null
      ].filter(Boolean).join(' · ')
    },
    { id: 'group', step: 'who', label: t('form.summary.group'), value: groupTags.join(' · ') },
    {
      id: 'budget',
      step: 'budget',
      label: t('form.summary.budget'),
      value: formatVnd(effectiveBudget, lang),
      sub: t('form.summary.perPersonDay', { amount: compactVnd(perPersonPerDay, lang) })
    },
    {
      id: 'extras',
      step: 'options',
      label: t('form.summary.optionsLabel'),
      value: extras.length ? extras.join(' · ') : t('form.summary.optionsDefault')
    }
  ];
}

function MatchCount({ matchInfo, t }) {
  return (
    <p role="status" aria-live="polite" className="min-h-0">
      {matchInfo && Number.isInteger(matchInfo.count) && (
        <span className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-800">
          <MapPinned className="h-4 w-4 shrink-0" aria-hidden="true" />
          {t('form.summary.matchCount', { count: matchInfo.count })}
        </span>
      )}
    </p>
  );
}

function SummaryRows({ rows, onEdit, currentStep, t }) {
  return (
    <ul className="divide-y divide-vn-rule">
      {rows.map((row) => (
        <li key={row.id}>
          <button
            type="button"
            onClick={() => onEdit(row.step)}
            aria-current={row.step === currentStep ? 'step' : undefined}
            className="group flex w-full items-start gap-2 rounded-lg px-1.5 py-2.5 text-left transition-colors hover:bg-vn-paper"
          >
            <span className="min-w-0 flex-1">
              <span
                className={cn(
                  'block text-[11px] font-bold',
                  row.step === currentStep ? 'text-vn-lacquer-deep' : 'text-vn-ink-2'
                )}
              >
                {row.label}
              </span>
              {row.chips?.length ? (
                <span className="mt-1 flex flex-wrap gap-1">
                  {row.chips.map((chip) => (
                    <span
                      key={chip}
                      className="max-w-full break-words rounded-full border border-vn-lacquer-soft bg-vn-lacquer/10 px-2 py-0.5 text-[11px] font-semibold text-vn-ink-2"
                    >
                      {chip}
                    </span>
                  ))}
                </span>
              ) : (
                <span className="mt-0.5 block break-words text-sm font-semibold leading-snug tabular-nums text-vn-ink">
                  {row.value}
                </span>
              )}
              {row.sub && <span className="mt-0.5 block break-words text-xs tabular-nums text-vn-ink-2">{row.sub}</span>}
            </span>
            <Pencil
              className="mt-1 h-3.5 w-3.5 shrink-0 text-vn-muted transition-colors group-hover:text-vn-lacquer-deep"
              aria-hidden="true"
            />
            <span className="sr-only">{t('form.wizard.edit')}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

// Cột phải trên desktop.
export function TripSummaryAside({ form, t, lang, matchInfo, onEdit, currentStep, budgetDraft = null }) {
  const rows = buildRows(form, t, lang, budgetDraft);
  return (
    <aside
      aria-labelledby="trip-summary-title"
      className="sticky top-20 hidden rounded-3xl border border-vn-rule bg-vn-paper-hi p-4 shadow-card lg:block"
    >
      <h3 id="trip-summary-title" className="font-display text-base font-extrabold text-vn-ink">
        {t('form.summary.title')}
      </h3>
      <p className="mt-0.5 text-xs text-vn-ink-2">{t('form.summary.editHint')}</p>
      <div className="mt-3">
        <MatchCount matchInfo={matchInfo} t={t} />
      </div>
      <div className="mt-1">
        <SummaryRows rows={rows} onEdit={onEdit} currentStep={currentStep} t={t} />
      </div>
    </aside>
  );
}

// Thanh dính đáy trên mobile, mở rộng được.
export function TripSummarySheet({ form, t, lang, matchInfo, onEdit, currentStep, budgetDraft = null, open, onToggle }) {
  const rows = buildRows(form, t, lang, budgetDraft);
  const activityCount = formActivitySlots(form).filter((row) => row.day === null).length;
  return (
    <div className="mb-3 lg:hidden">
      <button
        type="button"
        aria-expanded={open}
        aria-controls="trip-summary-sheet"
        onClick={onToggle}
        className="flex min-h-11 w-full items-center justify-between gap-2 rounded-xl border border-vn-rule bg-vn-paper px-3 py-2 text-left"
      >
        <span className="min-w-0 flex-1">
          <span className="block text-[11px] font-bold text-vn-ink-2">{t('form.summary.title')}</span>
          <span className="block truncate text-xs font-semibold text-vn-ink">
            {t('form.summary.compact', {
              days: t('common.days', { count: form.days }),
              area: stayLabel(form, t),
              count: activityCount
            })}
          </span>
        </span>
        <span className="sr-only">{open ? t('form.summary.hide') : t('form.summary.show')}</span>
        <ChevronUp
          aria-hidden="true"
          className={cn('h-4 w-4 shrink-0 text-vn-muted transition-transform duration-200', !open && 'rotate-180')}
        />
      </button>
      <div id="trip-summary-sheet" hidden={!open} className="mt-2 max-h-[45dvh] overflow-y-auto px-0.5">
        <MatchCount matchInfo={matchInfo} t={t} />
        <SummaryRows
          rows={rows}
          currentStep={currentStep}
          t={t}
          onEdit={(stepId) => {
            onToggle(false);
            onEdit(stepId);
          }}
        />
      </div>
    </div>
  );
}
