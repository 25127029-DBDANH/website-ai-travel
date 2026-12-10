import { formatDistrictLabel } from '../../lib/landingData.js';
import { CUISINES, mealPreference } from '../../lib/mealPlanning.js';

// Một bữa ăn (Ăn sáng / trưa / tối) trong bước "Lịch từng buổi". Bữa ăn áp dụng cho mọi ngày.
export function MealCard({ meal, form, onPatch, districts, mealDistricts, mealDays, t, lang }) {
  const label = t(`itinerary.meal.${meal}`);
  const pref = mealPreference(form, meal, districts);
  const update = (patch) => onPatch({
    meals: [...(form.meals || []).filter(entry => entry.meal !== pref.meal), { ...pref, ...patch }]
  });
  return (
    <fieldset className="min-w-0 space-y-2 rounded-xl border border-vn-rule bg-vn-paper px-3 pb-3 sm:px-4">
      <legend className="px-1 text-sm font-bold text-vn-ink">{label}</legend>
      <p className="text-xs text-vn-ink-2">{t('form.meals.days', { days: mealDays.join(', ') })}</p>
      <label className="flex min-h-11 items-center gap-2 text-sm">
        <input type="checkbox" switch="" role="switch" checked={pref.want} data-skip-enter="true"
          onChange={event => update({ want: event.target.checked })} />
        {t('form.meals.want')}
      </label>
      {pref.want && <>
        <label className="block text-sm font-semibold">{t('form.meals.what')}
          <select className="input mt-1 w-full" value={pref.cuisine}
            onChange={event => update({ cuisine: event.target.value })}>
            {CUISINES.map(value => <option key={value} value={value}>{t(`form.meals.cuisine.${value}`)}</option>)}
          </select>
        </label>
        <fieldset className="min-w-0">
          <legend className="text-sm font-semibold">{t('form.meals.where')}</legend>
          <div className="flex flex-wrap gap-x-4">
            {['near_route', 'district'].map(area => (
              <label key={area} className="flex min-h-11 items-center gap-2 text-sm">
                <input type="radio" disabled={area === 'district' && !mealDistricts.length} name={`meal-area-${meal}`} checked={area === pref.area} data-skip-enter="true"
                  onChange={() => update({ area, district: area === 'district' ? mealDistricts[0] : undefined })} />
                {t(area === 'district' ? 'form.meals.inDistrict' : 'form.meals.nearRoute')}
              </label>
            ))}
          </div>
          {pref.area === 'district' && <label className="block text-sm">{t('form.meals.district')}
            <select className="input mt-1 w-full" value={pref.district}
              onChange={event => update({ district: event.target.value })}>
              {!mealDistricts.includes(pref.district) && <option value={pref.district} disabled>{formatDistrictLabel(pref.district, lang)}</option>}
              {mealDistricts.map(d => <option key={d} value={d}>{formatDistrictLabel(d, lang)}</option>)}
            </select>
          </label>}
        </fieldset>
      </>}
    </fieldset>
  );
}

// Dòng tóm tắt bữa ăn khi đang sửa 1 ngày cụ thể (bữa ăn chỉ chỉnh ở "Mọi ngày").
export function mealSummaryText(form, meal, districts, t, lang) {
  const pref = mealPreference(form, meal, districts);
  const label = t(`itinerary.meal.${meal}`);
  if (!pref.want) return `${label}: ${t('form.dayPlan.mealSkipped')}`;
  const where = pref.area === 'district' ? formatDistrictLabel(pref.district, lang) : t('form.meals.nearRoute');
  return `${label}: ${t(`form.meals.cuisine.${pref.cuisine}`)} · ${where}`;
}
