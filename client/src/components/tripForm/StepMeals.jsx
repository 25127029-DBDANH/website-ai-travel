import { formatDistrictLabel } from '../../lib/landingData.js';
import { applicableMealDays, CUISINES, mealPreference, MEAL_WINDOWS } from '../../lib/mealPlanning.js';
import { selectedDistricts } from '../../lib/tripFormLogic.js';
import { FieldError, StepHeader } from './controls.jsx';

export default function StepMeals({ form, onPatch, errors, districtRows, t, lang, headingRef }) {
  const days = applicableMealDays(form);
  const districts = selectedDistricts(form);
  const mealDistricts = districts.filter(d => districtRows.some(row => row.district === d) && !form.avoid_districts?.includes(d));
  const update = (pref, patch) => onPatch({
    meals: [...(form.meals || []).filter(entry => entry.meal !== pref.meal), { ...pref, ...patch }]
  });
  return (
    <section id="trip-meals" tabIndex={-1} className="space-y-4"
      aria-describedby={errors.meals ? 'trip-meals-error' : undefined}>
      <StepHeader headingRef={headingRef} title={t('form.meals.title')} hint={t('form.meals.hint')} />
      {!Object.values(days).some(list => list.length) && <p>{t('form.meals.none')}</p>}
      {Object.keys(MEAL_WINDOWS).map(meal => {
        const label = t(`itinerary.meal.${meal}`);
        if (!days[meal].length) return (
          <p key={meal} className="text-sm text-vn-ink-2">{t('form.meals.outside', { meal: label })}</p>
        );
        const pref = mealPreference(form, meal, districts);
        return (
          <fieldset key={meal} className="min-w-0 space-y-2 rounded-xl border border-vn-rule px-4 pb-3">
            <legend className="px-1 font-bold">{label}</legend>
            <p className="text-xs text-vn-ink-2">{t('form.meals.days', { days: days[meal].join(', ') })}</p>
            <label className="flex min-h-11 items-center gap-2">
              <input type="checkbox" switch="" role="switch" checked={pref.want} data-skip-enter="true"
                onChange={event => update(pref, { want: event.target.checked })} />
              {t('form.meals.want')}
            </label>
            {pref.want && <>
              <label className="block text-sm font-semibold">{t('form.meals.what')}
                <select className="input mt-1 w-full" value={pref.cuisine}
                  onChange={event => update(pref, { cuisine: event.target.value })}>
                  {CUISINES.map(value => <option key={value} value={value}>{t(`form.meals.cuisine.${value}`)}</option>)}
                </select>
              </label>
              <fieldset>
                <legend className="text-sm font-semibold">{t('form.meals.where')}</legend>
                <div className="flex flex-wrap gap-x-4">
                  {['near_route', 'district'].map(area => (
                    <label key={area} className="flex min-h-11 items-center gap-2">
                      <input type="radio" disabled={area === 'district' && !mealDistricts.length} name={`meal-area-${meal}`} checked={area === pref.area} data-skip-enter="true"
                        onChange={() => update(pref, { area, district: area === 'district' ? mealDistricts[0] : undefined })} />
                      {t(area === 'district' ? 'form.meals.inDistrict' : 'form.meals.nearRoute')}
                    </label>
                  ))}
                </div>
                {pref.area === 'district' && <label className="block text-sm">{t('form.meals.district')}
                  <select className="input mt-1 w-full" value={pref.district}
                    onChange={event => update(pref, { district: event.target.value })}>
                    {!mealDistricts.includes(pref.district) && <option value={pref.district} disabled>{formatDistrictLabel(pref.district, lang)}</option>}
                    {mealDistricts.map(d => <option key={d} value={d}>{formatDistrictLabel(d, lang)}</option>)}
                  </select>
                </label>}
              </fieldset>
            </>}
          </fieldset>
        );
      })}
      <FieldError id="trip-meals-error" message={errors.meals && t(`form.meals.${errors.meals}`)} />
    </section>
  );
}
