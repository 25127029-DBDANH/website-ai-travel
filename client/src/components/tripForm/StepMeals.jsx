import { formatDistrictLabel } from '../../lib/landingData.js';
import { CUISINES, mealPreference } from '../../lib/mealPlanning.js';

// Bữa ăn trong bước "Lịch từng buổi" (T-209): mặc định chỉ hiện công tắc bật/tắt;
// chọn món + khu vực nằm trong phần "Tuỳ chỉnh thêm". Bữa ăn áp dụng cho mọi ngày.
function patchMeal(form, onPatch, pref, patch) {
  onPatch({ meals: [...(form.meals || []).filter((entry) => entry.meal !== pref.meal), { ...pref, ...patch }] });
}

export function MealSwitch({ meal, form, onPatch, districts, t }) {
  const pref = mealPreference(form, meal, districts);
  return (
    <label className="inline-flex min-h-11 shrink-0 cursor-pointer items-center gap-2 text-sm font-semibold text-vn-ink">
      <input type="checkbox" switch="" role="switch" checked={pref.want} data-skip-enter="true"
        onChange={(event) => patchMeal(form, onPatch, pref, { want: event.target.checked })} />
      {t(`itinerary.meal.${meal}`)}
    </label>
  );
}

export function MealDetails({ meal, form, onPatch, districts, mealDistricts, mealDays, t, lang }) {
  const pref = mealPreference(form, meal, districts);
  const update = (patch) => patchMeal(form, onPatch, pref, patch);
  return (
    <fieldset className="min-w-0 max-w-md space-y-2">
      <legend className="text-sm font-semibold text-vn-ink">{t(`itinerary.meal.${meal}`)}</legend>
      <p className="text-xs text-vn-ink-2">{t('form.meals.days', { days: mealDays.join(', ') })}</p>
      <label className="block text-sm font-semibold">{t('form.meals.what')}
        <select className="input mt-1 w-full" value={pref.cuisine}
          onChange={(event) => update({ cuisine: event.target.value })}>
          {CUISINES.map((value) => <option key={value} value={value}>{t(`form.meals.cuisine.${value}`)}</option>)}
        </select>
      </label>
      <fieldset className="min-w-0">
        <legend className="text-sm font-semibold">{t('form.meals.where')}</legend>
        <div className="flex flex-wrap gap-x-4">
          {['near_route', 'district'].map((area) => (
            <label key={area} className="flex min-h-11 items-center gap-2 text-sm">
              <input type="radio" disabled={area === 'district' && !mealDistricts.length} name={`meal-area-${meal}`} checked={area === pref.area} data-skip-enter="true"
                onChange={() => update({ area, district: area === 'district' ? mealDistricts[0] : undefined })} />
              {t(area === 'district' ? 'form.meals.inDistrict' : 'form.meals.nearRoute')}
            </label>
          ))}
        </div>
        {pref.area === 'district' && <><label className="block text-sm">{t('form.meals.district')}
          <select className="input mt-1 w-full" value={pref.district} aria-describedby={`meal-district-hint-${meal}`}
            onChange={(event) => update({ district: event.target.value })}>
            {!mealDistricts.includes(pref.district) && <option value={pref.district} disabled>{formatDistrictLabel(pref.district, lang)}</option>}
            {mealDistricts.map((d) => <option key={d} value={d}>{formatDistrictLabel(d, lang)}</option>)}
          </select>
        </label>
        <p id={`meal-district-hint-${meal}`} className="mt-1 text-sm text-vn-ink-2">{t('form.meals.districtHint')}</p></>}
      </fieldset>
    </fieldset>
  );
}

// Dòng tóm tắt bữa ăn (khi đang sửa 1 ngày cụ thể, hoặc khi phần tuỳ chỉnh đang đóng).
export function mealSummaryText(form, meal, districts, t, lang) {
  const pref = mealPreference(form, meal, districts);
  const label = t(`itinerary.meal.${meal}`);
  if (!pref.want) return `${label}: ${t('form.dayPlan.mealSkipped')}`;
  const where = pref.area === 'district' ? formatDistrictLabel(pref.district, lang) : t('form.meals.nearRoute');
  return `${label}: ${t(`form.meals.cuisine.${pref.cuisine}`)} · ${where}`;
}
