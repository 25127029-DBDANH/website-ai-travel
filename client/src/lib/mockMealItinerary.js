import snapshot from './catalogSnapshot.json' with { type: 'json' };
import { applicableMealDays, dayBounds, MEAL_WINDOWS, mealPreference } from './mealPlanning.js';
import { recalculateDayTransits } from './transitPricing.js';

// Additional reviewed places for districts underrepresented in the offline sample.
const extraPlaces = [
  { name_vi: 'Chùa Giác Ngộ', district: 'Quận 10', category: 'culture', latitude: 10.7609294, longitude: 106.6726707, entry_fee_vnd: 0 },
  { name_vi: 'Công viên Văn hóa Lê Thị Riêng', district: 'Quận 10', category: 'park', latitude: 10.7851478, longitude: 106.6647487, entry_fee_vnd: 0 },
  { name_vi: "Pizza 4P's", district: 'Quận 11', category: 'food', latitude: 10.7650708, longitude: 106.6553741, entry_fee_vnd: 450000 },
  { name_vi: 'Chợ Thiếc', district: 'Quận 11', category: 'shopping', latitude: 10.7595223, longitude: 106.6569758, entry_fee_vnd: 50000 },
  { name_vi: 'Khánh Vân Nam Viện', district: 'Quận 11', category: 'culture', latitude: 10.7573988, longitude: 106.6507351, entry_fee_vnd: 0 },
  { name_vi: 'Bún Chả Hà Nội Thảo Điền', district: 'Thủ Đức', category: 'food', latitude: 10.8045, longitude: 106.7335, entry_fee_vnd: 75000 },
  { name_vi: 'Cơm Niêu Thảo Điền', district: 'Thủ Đức', category: 'food', latitude: 10.8062, longitude: 106.7318, entry_fee_vnd: 120000 }
];

function canonicalDistrict(name) {
  return String(name || '').trim().replace(/^TP\.\s*/i, '');
}

export function mockDistrictPlaces(places, districts) {
  const wanted = new Set(districts.map(canonicalDistrict));
  const extra = [...snapshot.sampleDayPlaces, ...extraPlaces].map(row => ({
    place_name: row.name_vi, place_id: `offline-${row.district}-${row.name_vi}`,
    district: row.district, category: row.category, estimated_cost: row.entry_fee_vnd,
    latitude: row.latitude, longitude: row.longitude
  }));
  return [...places, ...extra]
    .filter(place => wanted.has(canonicalDistrict(place.district)))
    .map(place => {
      const normalized = canonicalDistrict(place.district);
      return normalized === place.district ? place : { ...place, district: normalized };
    });
}

const cuisines = {
  vietnamese: /phở|bún|cơm|hủ tiếu|bánh/i, chinese: /điểm tâm|dim sum|sủi cảo|hồng kông/i,
  asian: /sushi|ramen|kimchi|mì cay/i, western: /pizza|steak|burger/i,
  vegetarian: /chay|vegan/i, seafood_hotpot: /hải sản|lẩu|ốc/i
};

function clock(minutes) {
  return [Math.floor(minutes / 60), minutes % 60].map(n => String(n).padStart(2, '0')).join(':');
}

function planSlots(bounds, preferences, count) {
  const [start, end] = bounds;
  const slots = preferences.map(pref => {
    const [from, to] = MEAL_WINDOWS[pref.meal];
    const low = Math.max(start, from), high = Math.min(end, to);
    const at = Math.floor((low + high - 45) / 2);
    return { start: at, end: at + 45, pref };
  });
  // Fill the largest free interval first, leaving space for transfers.
  while (slots.length < count) {
    let cursor = start;
    const gaps = [];
    for (const slot of slots) {
      gaps.push([cursor, slot.start]);
      cursor = slot.end;
    }
    gaps.push([cursor, end]);
    const [low, high] = gaps.sort((a, b) => (b[1] - b[0]) - (a[1] - a[0]))[0];
    const duration = Math.min(60, Math.floor((high - low) / 2));
    const at = Math.floor((low + high - duration) / 2);
    slots.push({ start: at, end: at + duration });
    slots.sort((a, b) => a.start - b.start);
  }
  return slots;
}

export function mockMealItinerary(form, places, count, seed = 0) {
  const pool = mockDistrictPlaces(places, form.districts.filter(d => !form.avoid_districts?.includes(d)));
  const days = applicableMealDays(form);
  const used = new Map();
  const items = [];
  for (let day = 1; day <= form.days; day++) {
    const meals = Object.keys(days).filter(meal => days[meal].includes(day))
      .map(meal => mealPreference(form, meal, form.districts)).filter(pref => pref.want);
    const slots = planSlots(dayBounds(form, day), meals, count);
    const stops = [];
    for (const slot of slots) {
      const { pref } = slot;
      const candidates = pool.filter(p => pref ? p.category === 'food' &&
        (pref.area !== 'district' || canonicalDistrict(p.district) === canonicalDistrict(pref.district)) : p.category !== 'food');
      if (!candidates.length) continue;
      const matches = pref && cuisines[pref.cuisine] ? candidates.filter(p => cuisines[pref.cuisine].test(p.place_name)) : [];
      const choices = matches.length ? matches : candidates;
      const leastUsed = Math.min(...choices.map(p => used.get(p.place_id) || 0));
      const fresh = choices.filter(p => (used.get(p.place_id) || 0) === leastUsed);
      const place = fresh[(seed + stops.length + day - 1) % fresh.length];
      used.set(place.place_id, leastUsed + 1);
      const start_time = clock(slot.start), end_time = clock(slot.end);
      stops.push({ ...place, day_number: day, order_index: stops.length + 1, start_time, end_time,
        time_slot: `${start_time} - ${end_time}`, meal: pref?.meal || null, is_lunch: pref?.meal === 'lunch', visited: false });
    }
    items.push(...recalculateDayTransits(stops, day, { defaultMode: form.transport_mode, memberCount: form.member_count }));
  }
  return items;
}
