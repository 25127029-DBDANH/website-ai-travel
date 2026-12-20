export const MEAL_WINDOWS = {
  breakfast: [390, 540],
  lunch: [660, 810],
  dinner: [1050, 1200]
};
export const CUISINES = ['any', 'vietnamese', 'chinese', 'asian', 'western', 'vegetarian', 'seafood_hotpot'];

function timeMinutes(time) {
  const [hours, minutes] = time.split(':').map(Number);
  return hours * 60 + minutes;
}

export function dayBounds(form, day) {
  const schedule = form.day_schedules?.find(entry => entry.day_number === day && (entry.day_start || entry.day_end)) || form;
  const start = timeMinutes(schedule.day_start || '08:30');
  const end = schedule.day_end ? timeMinutes(schedule.day_end) : Math.max(1320, Math.min(1439, start + 240));
  return [start, end];
}

export function applicableMealDays(form) {
  const result = { breakfast: [], lunch: [], dinner: [] };
  for (let day = 1; day <= Math.min(form.days, 14); day++) {
    const [start, end] = dayBounds(form, day);
    for (const [meal, [from, to]] of Object.entries(MEAL_WINDOWS)) {
      if (Math.min(end, to) - Math.max(start, from) >= 45) result[meal].push(day);
    }
  }
  return result;
}

export function mealPreference(form, meal, districts) {
  const saved = form.meals?.find(entry => entry?.meal === meal);
  const area = saved?.area === 'district' && districts.includes(saved.district) ? 'district' : 'near_route';
  return {
    meal, want: saved?.want !== false,
    cuisine: CUISINES.includes(saved?.cuisine) ? saved.cuisine : 'any',
    area, ...(area === 'district' ? { district: saved.district } : {})
  };
}

// Bữa ăn đã đổi khác mặc định (món "gì cũng được", gần lộ trình) → phần "Tuỳ chỉnh thêm" tự mở (T-209).
export function isMealCustomized(pref) {
  return Boolean(pref?.want) && (pref.cuisine !== 'any' || pref.area === 'district');
}

export function itineraryMeal(item) {
  if (Object.prototype.hasOwnProperty.call(MEAL_WINDOWS, item?.meal)) return item.meal;
  if (item?.activity_kind) return null;
  return item?.is_lunch ? 'lunch' : null;
}
