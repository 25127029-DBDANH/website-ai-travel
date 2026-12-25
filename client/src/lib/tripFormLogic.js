import { isDayLocked } from './billing.js';
import { formatDistrictLabel } from './landingData.js';
import {
  activitySlotsPayload,
  derivedDayLoad,
  dropOverridesBeyond,
  formActivitySlots,
  interestsFromSlots,
  kindsFromInterests,
  kindsFromPreferences,
  preferencesFromSlots,
  sessionDistrictsPayload,
  slotKinds,
  slotsFromTemplate,
  suggestedActivitySlots,
  templateFromKinds,
  validateActivitySlots
} from './activityKinds.js';
import { applicableMealDays, mealPreference } from './mealPlanning.js';
import { localeTag, translateKey } from '../i18n/localeTag.js';
import { preferenceOptions } from '../i18n/translations.js';
import {
  addDateDays,
  AI_TRANSPORT_MODE,
  CATALOG_DISTRICTS,
  clampGroupSize,
  DEFAULT_STAY_LOCATION,
  defaultTripOptions,
  DISTRICTS,
  ENERGY_FOR_PACE,
  hcmcDate,
  INTEREST_KEYS,
  INTERESTS,
  LEGACY_PREFERENCE_INTERESTS,
  MAX_INTERESTS,
  parseTimeToMinutes,
  validateDayHours,
  normalizeCompanion,
  normalizeTransportMode,
  paceFromEnergy,
  PLACES_PER_DAY_BY_PACE,
  TRIP_OPTION_VALUES
} from './tripOptions.js';
import { isValidSouthVnCoord } from './geoApi.js';
import { knownStartCoords } from './startLocation.js';

export { MIN_DAY_HOURS_MINUTES, parseTimeToMinutes, validateDayHours } from './tripOptions.js';
export { AI_TRANSPORT_MODE, CATALOG_DISTRICTS, clampGroupSize, PLACES_PER_DAY_BY_PACE };

function allowedDistricts(districtRows) {
  if (Array.isArray(districtRows) && districtRows.length > 0) {
    const names = districtRows
      .map((row) => (typeof row === 'string' ? row : row?.district))
      .filter(Boolean);
    if (names.length > 0) return names;
  }
  return DISTRICTS;
}

export const DEFAULT_BUDGET_VND = 3_000_000;
export const FORM_DIETARY = ['vegetarian', 'vegan', 'no_seafood', 'no_spicy', 'nut_allergy'];
export const MAX_AVOID_DISTRICTS = 3;
export const MAX_MUST_VISIT = 5;
export const GROUP_COMPANIONS = ['family', 'friends'];
export const LONG_TRIP_DAYS = 5;

export const DEFAULT_INTERESTS = ['street_food', 'cafe_hopping'];

export function compactVnd(value, lang = 'vi') {
  return new Intl.NumberFormat(localeTag(lang), {
    notation: 'compact',
    maximumFractionDigits: 1
  }).format(value);
}

export function toggleListValue(list, item) {
  return list.includes(item) ? list.filter((value) => value !== item) : [...list, item];
}

// Suy ra vibe_spend (20/50/80) gửi backend theo mức ngân sách mỗi người mỗi ngày.
export function spendFromBudget(budget, days = 1, groupSize = 1) {
  const total = Number(budget);
  if (!Number.isFinite(total) || total <= 0) return 50;
  const safeDays = Math.max(1, Math.round(Number(days) || 1));
  const safeGroup = Math.max(1, Math.round(Number(groupSize) || 1));
  const perPersonPerDay = total / (safeDays * safeGroup);
  if (perPersonPerDay <= 600_000) return 20;
  if (perPersonPerDay <= 1_200_000) return 50;
  return 80;
}

// T-207: nhịp độ không còn chọn tay; suy ra từ số bữa muốn ăn + số khung hoạt động của mẫu chung.
export function dayLoad(form) {
  if (!form || typeof form !== 'object') return derivedDayLoad({}, 0);
  const wantedMeals = requestedMeals(form).filter((pref) => pref.want).length;
  return derivedDayLoad(form, wantedMeals);
}

export function derivePace(form) {
  return dayLoad(form).pace;
}

export function sanitizeInterests(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((key, index) => INTEREST_KEYS.includes(key) && list.indexOf(key) === index)
    .slice(0, MAX_INTERESTS);
}

// Hợp các giá trị `legacy` của mọi interest đã chọn, giữ thứ tự xuất hiện.
export function preferencesFromInterests(interests) {
  const result = [];
  for (const key of sanitizeInterests(interests)) {
    const entry = INTERESTS.find((item) => item.key === key);
    for (const pref of entry?.legacy || []) {
      if (preferenceOptions.includes(pref) && !result.includes(pref)) result.push(pref);
    }
  }
  return result;
}

// Map ngược preferences cũ → interests. Lấy xen kẽ để mỗi preference có ít nhất 1 interest
// trước khi chạm trần MAX_INTERESTS.
export function interestsFromPreferences(preferences) {
  const prefs = (Array.isArray(preferences) ? preferences : []).filter(
    (pref, index, list) => preferenceOptions.includes(pref) && list.indexOf(pref) === index
  );
  const lists = prefs.map((pref) => LEGACY_PREFERENCE_INTERESTS[pref] || []);
  const result = [];
  const longest = Math.max(0, ...lists.map((list) => list.length));
  for (let round = 0; round < longest; round += 1) {
    for (const list of lists) {
      const key = list[round];
      if (key && !result.includes(key) && result.length < MAX_INTERESTS) result.push(key);
    }
  }
  return result;
}

function legacyPace(form) {
  if (TRIP_OPTION_VALUES.pace.includes(form.pace_override)) return form.pace_override;
  if (TRIP_OPTION_VALUES.pace.includes(form.pace)) return form.pace;
  if (
    form.vibe_energy !== undefined &&
    form.vibe_energy !== null &&
    form.vibe_energy !== '' &&
    Number.isFinite(Number(form.vibe_energy))
  ) {
    return paceFromEnergy(Number(form.vibe_energy));
  }
  return null;
}

const sameList = (a, b) => a.length === b.length && a.every((item, index) => item === b[index]);

// Chuyển field cũ (draft v1–v5, form cũ) sang field mới. Không ghi đè field mới đã có.
// T-207: sở thích / nhịp độ cũ → mẫu chung của "Lịch từng buổi".
export function migrateLegacyForm(form) {
  if (!form || typeof form !== 'object') return form;
  const next = { ...form };
  if (!Array.isArray(next.activity_slots)) {
    const interests = Array.isArray(next.interests)
      ? sanitizeInterests(next.interests)
      : interestsFromPreferences(next.preferences);
    const pace = legacyPace(next);
    const userInterests = interests.length > 0 && !sameList(interests, DEFAULT_INTERESTS);
    const kinds = userInterests ? kindsFromInterests(interests) : [];
    if (kinds.length > 0 || pace === 'packed') {
      next.activity_slots = slotsFromTemplate(templateFromKinds(kinds, pace));
      next.activity_slots_custom = true;
    } else {
      next.activity_slots = suggestedActivitySlots();
      next.activity_slots_custom = false;
    }
  }
  next.activity_slots_custom = Boolean(next.activity_slots_custom);
  delete next.interests;
  delete next.pace_override;
  delete next.template_pace;
  // quick_notes trùng ý đã bỏ: ac_preferred → prefer_indoor, limited_walking → mobility.
  const quickNotes = Array.isArray(next.quick_notes) ? next.quick_notes : [];
  if (quickNotes.includes('ac_preferred')) next.prefer_indoor = true;
  if (quickNotes.includes('limited_walking')) next.mobility = 'limited';
  delete next.quick_notes;
  delete next.preferences;
  delete next.pace;
  delete next.vibe_energy;
  delete next.vibe_spend;
  delete next.budget_preset;
  return next;
}

export function quickSampleTravelDate(selectedDate, now = new Date()) {
  return selectedDate || addDateDays(hcmcDate(now), 1);
}

export function describeFilledFields(keys, form, t, formatVndFn, lang, parseMeta = null) {
  return keys
    .map((key) => {
      switch (key) {
        case 'start_location':
          return t('form.field.start_location', { value: form.start_location.split(',')[0] });
        case 'districts':
          return Array.isArray(form.districts) && form.districts.length
            ? `${t('form.districts.title')}: ${form.districts.map((d) => formatDistrictLabel(d, lang)).join(', ')}`
            : null;
        case 'days':
          return t('form.field.days', { value: form.days });
        case 'companions':
          return t('form.field.companions', { value: t(`form.option.companions.${form.companions}`) });
        case 'group_size':
          return t('form.field.group_size', { value: form.group_size });
        case 'budget': {
          const formattedTotal = formatVndFn(form.budget, lang);
          const perPerson = parseMeta?.budget_per_person;
          if (perPerson && form.group_size > 0 && form.budget === perPerson * form.group_size) {
            return `${t('form.field.budget', { value: formattedTotal })} (${formatVndFn(perPerson, lang)} × ${t('form.field.group_size', { value: form.group_size })})`;
          }
          return t('form.field.budget', { value: formattedTotal });
        }
        case 'activity_slots': {
          const kinds = slotKinds(formActivitySlots(form)).filter((kind) => kind !== 'any');
          return kinds.length
            ? t('form.field.dayPlan', { value: kinds.map((kind) => t(`form.activity.${kind}`)).join(', ') })
            : null;
        }
        case 'transport_mode':
          return t('form.field.transport_mode', {
            value: t(`form.option.transport_mode.${form.transport_mode}`)
          });
        case 'dietary':
          return t('form.field.dietary', {
            value: form.dietary.map((item) => t(`form.option.dietary.${item}`)).join(', ')
          });
        case 'day_start':
          return t('form.field.day_hours', { start: form.day_start, end: form.day_end });
        case 'travel_date':
          return form.travel_date ? t('form.field.travel_date', { value: lang === 'vi' ? form.travel_date.split('-').reverse().join('/') : form.travel_date }) : null;
        case 'has_children':
          return form.has_children ? t('form.field.has_children') : null;
        case 'has_elderly':
          return form.has_elderly ? t('form.field.has_elderly') : null;
        case 'avoid_districts':
          return t('form.field.avoid_districts', {
            value: form.avoid_districts.map((d) => formatDistrictLabel(d, lang)).join(', ')
          });
        default:
          return null;
      }
    })
    .filter(Boolean);
}

export function missingParsedLabels(parsed, t) {
  return [
    !parsed.days ? t('form.sentence.missingDays') : null,
    !parsed.budget ? t('form.sentence.missingBudget') : null,
    parsed.unsupported_districts?.length
      ? t('form.sentence.unsupportedDistricts', { districts: parsed.unsupported_districts.join(', ') })
      : null
  ].filter(Boolean);
}

export function hasValidStartCoords(form) {
  return (
    form?.start_lat !== null &&
    form?.start_lat !== undefined &&
    form?.start_lng !== null &&
    form?.start_lng !== undefined &&
    isValidSouthVnCoord(form.start_lat, form.start_lng)
  );
}

export function defaultTripForm(startLocation = DEFAULT_STAY_LOCATION) {
  const days = 3;
  const group_size = 1;
  // T-218 #9: the default "Quận 1" (or any district-level start) comes with coordinates.
  const startCoords = knownStartCoords(startLocation);
  return {
    ...defaultTripOptions(),
    start_location: startLocation,
    districts: null, // Follow the starting address until the first manual selection.
    meals: [],
    start_lat: startCoords?.lat ?? null,
    start_lng: startCoords?.lng ?? null,
    days,
    travel_date: '',
    day_start: '',
    day_end: '',
    day_schedules: [],
    has_children: false,
    has_elderly: false,
    mobility: 'normal',
    prefer_indoor: false,
    transport_manual: false,
    must_visit: [],
    group_size,
    budget: DEFAULT_BUDGET_VND,
    // T-207: khung hoạt động theo buổi (mẫu chung + ghi đè ngày). Chưa đụng → gợi ý điền sẵn.
    activity_slots: suggestedActivitySlots(),
    activity_slots_custom: false,
    session_districts: []
  };
}

export function nextBudget(raw, previous) {
  const text = String(raw ?? '').trim();
  if (!text) return previous;
  const value = Number(text);
  if (!Number.isFinite(value) || value <= 0) return previous;
  return Math.round(value);
}

export function companionsPatch(current, nextCompanions) {
  const companions = normalizeCompanion(nextCompanions);
  const currentCompanion = normalizeCompanion(current.companions);
  const keepSize = GROUP_COMPANIONS.includes(currentCompanion) && GROUP_COMPANIONS.includes(companions);
  const group_size = keepSize ? clampGroupSize(companions, current.group_size) : clampGroupSize(companions, 4);
  return { companions, group_size };
}

export function daysPatch(current, nextDays) {
  const days = Math.min(14, Math.max(1, Math.round(Number(nextDays) || 1)));
  const patch = { days };
  const existingSchedules = Array.isArray(current.day_schedules) ? current.day_schedules : [];
  if (
    current.days === 1 &&
    days > 1 &&
    existingSchedules.length === 0 &&
    current.day_start &&
    (parseTimeToMinutes(current.day_start) ?? 0) >= 15 * 60
  ) {
    // Khi nâng từ mẫu 1 ngày buổi tối sang nhiều ngày, chỉ giữ khung tối cho Ngày 1 để các ngày sau linh hoạt.
    patch.day_schedules = [
      {
        day_number: 1,
        day_start: current.day_start,
        day_end: current.day_end || '23:30'
      }
    ];
    patch.day_start = '';
    patch.day_end = '';
  } else if (existingSchedules.length > 0) {
    patch.day_schedules = existingSchedules.filter(
      (entry) => Number(entry?.day_number) >= 1 && Number(entry?.day_number) <= days
    );
  }
  if (Array.isArray(current.activity_slots) && current.activity_slots.some((row) => row?.day > days)) {
    patch.activity_slots = current.activity_slots.filter((row) => row?.day === null || row?.day <= days);
  }
  if (Array.isArray(current.session_districts) && current.session_districts.some((row) => row?.day > days)) {
    patch.session_districts = dropOverridesBeyond(current.session_districts, days);
  }
  return patch;
}

export function groupSizePatch(current, nextSize) {
  const group_size = clampGroupSize(current.companions, nextSize);
  return { group_size };
}

export function groupSizeDropdownPatch(current, nextSize) {
  const size = Math.min(20, Math.max(1, Math.round(Number(nextSize) || 1)));
  if (size === 1) {
    return { companions: 'solo', group_size: 1 };
  }
  const currentCompanion = normalizeCompanion(current?.companions);
  if (size === 2) {
    return {
      companions: GROUP_COMPANIONS.includes(currentCompanion) ? currentCompanion : 'couple',
      group_size: 2
    };
  }
  return {
    companions: GROUP_COMPANIONS.includes(currentCompanion) ? currentCompanion : 'friends',
    group_size: size
  };
}

export function customBudgetPatch(current, raw) {
  return {
    budget: nextBudget(raw, current.budget)
  };
}

export function districtFromStartLocation(startLocation) {
  const value = String(startLocation || '').toLocaleLowerCase('vi-VN');
  const numbered = value.match(/\b(?:quận|quan|district|q\.?)\s*(1[0-2]|[1-9])\b/);
  if (numbered) return ['2', '9'].includes(numbered[1]) ? 'Thủ Đức' : `Quận ${numbered[1]}`;
  const matches = [
    [/thủ\s*đức|thu\s*duc|thảo\s*điền|thao\s*dien/, 'Thủ Đức'],
    [/bình\s*thạnh|binh\s*thanh/, 'Bình Thạnh'],
    [/phú\s*nhuận|phu\s*nhuan/, 'Phú Nhuận'],
    [/chợ\s*lớn|cho\s*lon/, 'Quận 5']
  ];
  return matches.find(([pattern]) => pattern.test(value))?.[1] || 'Quận 1';
}

export function selectedDistricts(form) {
  return Array.isArray(form.districts) ? form.districts : [districtFromStartLocation(form.start_location)];
}

export function validateDistricts(form) {
  const count = selectedDistricts(form).length;
  return count >= 1 && count <= 5 ? {} : { districts: 'range' };
}

export function requestedMeals(form, applicable = applicableMealDays(form)) {
  const districts = selectedDistricts(form);
  return Object.entries(applicable)
    .filter(([, days]) => days.length)
    .map(([meal]) => {
      const pref = mealPreference(form, meal, districts);
      return pref.want ? pref : { meal, want: false, cuisine: pref.cuisine, area: 'near_route' };
    });
}

export function validateMeals(form, districtRows) {
  const applicable = applicableMealDays(form);
  const wanted = requestedMeals(form, applicable).filter(pref => pref.want);
  if (districtRows && wanted.some(pref => pref.area === 'district' && !districtRows.some(row => row.district === pref.district))) {
    return { meals: 'inactive' };
  }
  // T-207: bỏ kiểm "capacity" theo nhịp độ; số điểm/ngày giờ = số bữa + số khung hoạt động.
  return {};
}

export function rawSpecialNotes(customNotes = '') {
  return String(customNotes || '').trim();
}

export function buildSpecialNotes(customNotes = '') {
  return rawSpecialNotes(customNotes).slice(0, 500);
}

function parsedPatch(parsed, districtRows, baseForm = null) {
  const patch = {};
  const allowed = allowedDistricts(districtRows);
  const parsedDistricts = (
    Array.isArray(parsed.districts) && parsed.districts.length
      ? parsed.districts
      : parsed.district
        ? [parsed.district]
        : []
  )
    .filter((district, index, list) => allowed.includes(district) && list.indexOf(district) === index)
    .slice(0, 5);

  if (parsedDistricts.length) {
    patch.districts = parsedDistricts;
    patch.start_location =
      parsed.start_location && parsedDistricts[0] === parsed.district
        ? parsed.start_location
        : `${parsedDistricts[0]}, TP. Hồ Chí Minh`;
    const coords = knownStartCoords(patch.start_location);
    patch.start_lat = coords?.lat ?? null;
    patch.start_lng = coords?.lng ?? null;
  } else if (parsed.start_location && !parsed.district && !(parsed.districts?.length > 0)) {
    patch.start_location = parsed.start_location;
    const coords = knownStartCoords(patch.start_location);
    patch.start_lat = coords?.lat ?? null;
    patch.start_lng = coords?.lng ?? null;
  }
  if (parsed.days) patch.days = parsed.days;
  if (parsed.day_start && parsed.day_end) {
    patch.day_start = parsed.day_start;
    patch.day_end = parsed.day_end;
  }
  if (parsed.travel_date) patch.travel_date = parsed.travel_date;
  if (parsed.has_children) patch.has_children = true;
  if (parsed.has_elderly) patch.has_elderly = true;
  if (parsed.budget) {
    patch.budget = parsed.budget;
  }
  // T-207: sở thích / nhịp độ trong câu → gợi ý kind cho mẫu chung "Lịch từng buổi".
  const parsedKinds = kindsFromPreferences(parsed.preferences);
  const parsedPace = TRIP_OPTION_VALUES.pace.includes(parsed.pace) ? parsed.pace : null;
  if (parsedKinds.length > 0 || parsedPace === 'packed') {
    patch.activity_slots = slotsFromTemplate(templateFromKinds(parsedKinds, parsedPace));
    patch.activity_slots_custom = true;
  }
  if (parsed.transportation) {
    patch.transport_mode = normalizeTransportMode(parsed.transportation);
    patch.transport_manual = true;
  }
  const dietary = (parsed.dietary || []).filter((value) => FORM_DIETARY.includes(value));
  if (dietary.length) patch.dietary = dietary;

  const avoid = (parsed.avoid_districts || [])
    .filter((district) => allowed.includes(district))
    .slice(0, MAX_AVOID_DISTRICTS);
  if (avoid.length) {
    patch.avoid_districts = avoid;
    // "Tránh Quận 1" = bỏ tick Quận 1 ở "Khu vực muốn đi"; đó là nơi duy nhất để đổi lại.
    const current = patch.districts ?? selectedDistricts({ ...baseForm, ...patch });
    const kept = current.filter((district) => !avoid.includes(district));
    if (kept.length < current.length) {
      patch.districts = kept.length ? kept : allowed.filter((district) => !avoid.includes(district)).slice(0, 3);
    }
  }

  let companions = parsed.companions ? normalizeCompanion(parsed.companions) : null;
  const size = parsed.group_size || null;
  if (!companions && size) companions = size > 1 ? 'friends' : 'solo';
  if (companions) {
    patch.companions = companions;
    patch.group_size =
      companions === 'solo' || companions === 'couple'
        ? clampGroupSize(companions)
        : clampGroupSize(companions, size ?? 4);
    if (companions === 'solo' && size > 1) {
      patch.companions = 'friends';
      patch.group_size = clampGroupSize('friends', size);
    }
  }
  if (parsed.budget_is_per_person && parsed.budget_per_person > 0) {
    const headcount = patch.group_size ?? Math.max(1, Math.round(Number(baseForm?.group_size) || 1));
    const total = parsed.budget_per_person * headcount;
    patch.budget = total <= 1_000_000_000 ? total : parsed.budget_per_person;
  }
  return patch;
}

const sameValue = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Fields parsedPatch writes together. A re-parse reverts a group only when every field of it
// still holds the previous parse's value; one hand edit keeps the whole group (T-184).
export const PARSE_REVERT_GROUPS = [
  ['companions', 'group_size'],
  ['start_location', 'start_lat', 'start_lng'],
  ['transport_mode', 'transport_manual'],
  ['day_start', 'day_end'],
  ['activity_slots', 'activity_slots_custom']
];

// A per-person budget was computed from group_size, so it joins the people group.
function revertGroups(keys, lastParse) {
  const groups = PARSE_REVERT_GROUPS.map((group) => [...group]);
  if (lastParse.budget_per_person) groups[0].push('budget');
  const grouped = new Set(groups.flat());
  return [
    ...groups.map((group) => group.filter((key) => keys.includes(key))).filter((group) => group.length),
    ...keys.filter((key) => !grouped.has(key)).map((key) => [key])
  ];
}

// Undo the previous parse for field groups the user has not touched since, then apply the new one.
export function applyParsedToForm(form, parsed, lastParse = null, districtRows) {
  const base = { ...form };
  if (lastParse) {
    for (const group of revertGroups(lastParse.revertKeys || lastParse.keys, lastParse)) {
      if (group.every((key) => sameValue(base[key], lastParse.after[key]))) {
        for (const key of group) base[key] = lastParse.before[key];
      }
    }
  }

  const patch = parsedPatch(parsed, districtRows, base);
  if (lastParse?.after?.day_start &&
      (form.day_start !== lastParse.after.day_start || form.day_end !== lastParse.after.day_end)) {
    delete patch.day_start;
    delete patch.day_end;
  }
  const displayKeys = Object.keys(patch).filter(
    (key) =>
      key !== 'day_end' && key !== 'transport_manual' && key !== 'start_lat' && key !== 'start_lng' && key !== 'activity_slots_custom'
  );
  const next = { ...base, ...patch };
  const revertKeys = Object.keys(patch);

  return {
    form: next,
    parse: {
      keys: displayKeys,
      revertKeys,
      before: Object.fromEntries(revertKeys.map((key) => [key, base[key]])),
      after: Object.fromEntries(revertKeys.map((key) => [key, next[key]])),
      budget_per_person: parsed.budget_is_per_person ? parsed.budget_per_person : null
    }
  };
}

export function isValidTravelDate(dateStr, now = new Date()) {
  const value = String(dateStr || '').trim();
  if (!value) return true;
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() + 1 !== month ||
    check.getUTCDate() !== day
  ) {
    return false;
  }
  const today = hcmcDate(now);
  const minDate = addDateDays(today, -1);
  const maxDate = addDateDays(today, 365);
  return value >= minDate && value <= maxDate;
}

export function normalizeDaySchedules(daySchedules, days = 14) {
  if (!Array.isArray(daySchedules)) return [];
  const maxDay = Math.min(14, Math.max(1, Math.round(Number(days) || 14)));
  const byDay = new Map();
  for (const entry of daySchedules) {
    if (!entry || typeof entry !== 'object') continue;
    const dayNumber = Math.round(Number(entry.day_number));
    if (!Number.isInteger(dayNumber) || dayNumber < 1 || dayNumber > maxDay) continue;
    const dayStart = String(entry.day_start || '').trim();
    const dayEnd = String(entry.day_end || '').trim();
    if (!dayStart && !dayEnd) continue;
    byDay.set(dayNumber, { day_number: dayNumber, day_start: dayStart, day_end: dayEnd });
  }
  return [...byDay.values()].sort((a, b) => a.day_number - b.day_number);
}

export function getInvalidScheduleDays(daySchedules, days = 14) {
  const entries = normalizeDaySchedules(daySchedules, days);
  const invalid = {};
  for (const entry of entries) {
    const err = validateDayHours(entry.day_start, entry.day_end);
    if (Object.keys(err).length > 0) {
      invalid[entry.day_number] = err;
    }
  }
  return invalid;
}

export function validateDaySchedules(daySchedules, days = 14) {
  const entries = normalizeDaySchedules(daySchedules, days);
  for (const entry of entries) {
    const err = validateDayHours(entry.day_start, entry.day_end);
    const code = err.day_start || err.day_end;
    if (code) return { day_schedules: code };
  }
  return {};
}

export function dayHoursSummaryText(form, t) {
  const days = Math.max(1, Number(form?.days) || 1);
  const perDay = normalizeDaySchedules(form?.day_schedules, days);
  if (perDay.length > 0) {
    if (perDay.length <= 2) {
      return perDay
        .map((entry) =>
          `${t('form.dayHoursDayItem', { day: entry.day_number })}: ${entry.day_start}–${entry.day_end}`
        )
        .join(' · ');
    }
    return t('form.dayHoursPerDaySummary', { count: perDay.length });
  }
  if (form?.day_start && form?.day_end) {
    return `${form.day_start} – ${form.day_end}`;
  }
  return null;
}

export function isValidInterestList(interests) {
  return (
    Array.isArray(interests) &&
    interests.length >= 1 &&
    interests.length <= MAX_INTERESTS &&
    sanitizeInterests(interests).length === interests.length
  );
}

export function validateTripForm(form, budgetDraft = null, now = new Date(), districtRows, maxDays = null) {
  const errors = { ...validateDistricts(form), ...validateMeals(form, districtRows) };
  const start = String(form.start_location || '').trim();
  if (!start || start.length > 200) {
    errors.start_location = 'start';
  } else if (!hasValidStartCoords(form)) {
    // T-218 #9: an address without coordinates gives a plan without a first leg.
    errors.start_location = 'start_coords';
  }
  if (!Number.isInteger(form.days) || form.days < 1 || form.days > 14) {
    errors.days = 'days';
  } else if (isDayLocked(form.days, maxDays)) {
    errors.days = 'days_locked';
  }
  if (!isValidTravelDate(form.travel_date, now)) {
    errors.travel_date = 'travel_date';
  }
  if (!Number.isInteger(form.group_size) || form.group_size < 1 || form.group_size > 20) {
    errors.group_size = 'group_size';
  }

  const budgetValue = budgetDraft !== null ? Number(String(budgetDraft).trim()) : form.budget;
  if (
    (budgetDraft !== null && !String(budgetDraft).trim()) ||
    !Number.isFinite(budgetValue) ||
    budgetValue <= 0 ||
    budgetValue > 1_000_000_000
  ) {
    errors.budget = 'budget';
  }

  Object.assign(errors, validateActivitySlots(form));

  Object.assign(errors, validateDayHours(form.day_start, form.day_end));
  Object.assign(errors, validateDaySchedules(form.day_schedules, form.days));

  if (Array.isArray(form.must_visit) && form.must_visit.length > MAX_MUST_VISIT) {
    errors.must_visit = 'must_visit';
  }

  if (rawSpecialNotes(form.custom_notes).length > 500) {
    errors.special_notes = 'special_notes';
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors
  };
}

export function buildAiRequest(rawForm, districtRows) {
  const form = migrateLegacyForm(rawForm);
  const start_location = String(form.start_location || '').trim();
  const companion = normalizeCompanion(form.companions);
  const member_count = clampGroupSize(companion, form.group_size);
  // T-207: interests / preferences / pace / places_per_day suy ra từ "Lịch từng buổi".
  const slots = formActivitySlots(form);
  const interests = interestsFromSlots(slots);
  const { pace, places_per_day } = dayLoad(form);
  const vibe_energy = ENERGY_FOR_PACE[pace] ?? 50;
  const transport_mode = normalizeTransportMode(form.transport_mode);
  const days = Math.min(14, Math.max(1, Math.round(Number(form.days) || 1)));
  const budget = Math.round(Number(form.budget) || 0);
  const vibe_spend = spendFromBudget(budget, days, member_count);
  const preferences = preferencesFromSlots(slots).filter((pref) => preferenceOptions.includes(pref));
  const dietary = (form.dietary || []).filter((item) => TRIP_OPTION_VALUES.dietary.includes(item));
  const allowed = allowedDistricts(districtRows);
  // Quận đang được tick luôn thắng quận từng ghi "tránh" trong câu mô tả hoặc bản nháp cũ.
  const avoid_districts = (form.avoid_districts || [])
    .filter((district) => allowed.includes(district) && !selectedDistricts(form).includes(district))
    .slice(0, MAX_AVOID_DISTRICTS);

  const req = {
    start_location,
    budget,
    days,
    districts: selectedDistricts(form),
    meals: requestedMeals(form),
    places_per_day,
    companion,
    member_count,
    transport_mode,
    preferences,
    pace,
    interests,
    vibe_energy,
    vibe_spend,
    special_notes: buildSpecialNotes(form.custom_notes),
    dietary,
    avoid_districts,
    activity_slots: activitySlotsPayload(form)
  };
  const sessionDistricts = sessionDistrictsPayload(
    form,
    req.districts.filter((district) => allowed.includes(district))
  );
  if (sessionDistricts.length > 0) req.session_districts = sessionDistricts;

  if (
    form.start_lat !== null &&
    form.start_lat !== undefined &&
    form.start_lng !== null &&
    form.start_lng !== undefined &&
    isValidSouthVnCoord(form.start_lat, form.start_lng)
  ) {
    req.start_lat = Number(form.start_lat);
    req.start_lng = Number(form.start_lng);
  }

  const travelDate = String(form.travel_date || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(travelDate)) {
    req.travel_date = travelDate;
  }

  const dayStart = String(form.day_start || '').trim();
  const dayEnd = String(form.day_end || '').trim();
  if (
    dayStart &&
    dayEnd &&
    Object.keys(validateDayHours(dayStart, dayEnd)).length === 0
  ) {
    req.day_start = dayStart;
    req.day_end = dayEnd;
  }

  const validDaySchedules = normalizeDaySchedules(form.day_schedules, days).filter(
    (entry) => Object.keys(validateDayHours(entry.day_start, entry.day_end)).length === 0
  );
  if (validDaySchedules.length > 0) {
    req.day_schedules = validDaySchedules;
  }

  if (form.has_children === true) req.has_children = true;
  if (form.has_elderly === true) req.has_elderly = true;
  if (form.mobility === 'limited') req.mobility = 'limited';
  if (form.prefer_indoor === true) req.prefer_indoor = true;

  const mustVisitIds = [];
  for (const item of form.must_visit || []) {
    const id = typeof item === 'string' ? item.trim() : String(item?.id ?? item?.place_id ?? '').trim();
    if (id && !mustVisitIds.includes(id)) mustVisitIds.push(id);
    if (mustVisitIds.length >= MAX_MUST_VISIT) break;
  }
  if (mustVisitIds.length > 0) {
    req.must_visit_ids = mustVisitIds;
  }

  return req;
}

export function buildTripCreatePayload(aiRequest, generated, source = 'form') {
  const tripPayload = {
    ...aiRequest,
    group_type: aiRequest.companion,
    source
  };
  for (const key of ['budget_warning', 'district_warning', 'meal_warning']) {
    if (generated?.[key]) tripPayload[key] = generated[key];
  }
  if (generated?.itinerary_items?.length) {
    tripPayload.itinerary_items = generated.itinerary_items;
  }
  return tripPayload;
}

export function isAbortError(error) {
  return error?.name === 'AbortError' || error?.code === 'REQUEST_ABORTED';
}

export function canUseLocalItineraryFallback(error) {
  if (isAbortError(error)) return false;
  if (error?.status === 402 || error?.code === 'PLAN_LIMIT_REACHED') return false;
  return (
    error?.code === 'AI_UNAVAILABLE' ||
    error?.status === 0 ||
    [408, 429, 500, 502, 503, 504].includes(error?.status)
  );
}

export function createGenerationSession() {
  let seq = 0;
  let controller = null;

  return {
    start() {
      controller?.abort();
      seq += 1;
      controller = new AbortController();
      return { seq, signal: controller.signal };
    },
    isCurrent(runSeq, signal) {
      return runSeq === seq && !signal?.aborted;
    },
    cancel() {
      seq += 1;
      const active = controller;
      controller = null;
      active?.abort();
      return Boolean(active);
    },
    finish(runSeq) {
      if (runSeq === seq) {
        controller = null;
      }
    }
  };
}

export async function executeConceptRequest({
  session,
  tripRequest,
  suggestTripConcept,
  onFallbackConcept,
  onSuccess,
  onError,
  onFinally
}) {
  const { seq, signal } = session.start();
  try {
    const suggestedConcept = await suggestTripConcept(tripRequest, { signal });
    if (!session.isCurrent(seq, signal)) return { cancelled: true };
    onSuccess?.(suggestedConcept);
    return { cancelled: false, concept: suggestedConcept };
  } catch (requestError) {
    if (!session.isCurrent(seq, signal) || isAbortError(requestError)) {
      return { cancelled: true };
    }
    if (canUseLocalItineraryFallback(requestError)) {
      const fallbackConcept = onFallbackConcept?.(requestError);
      onSuccess?.(fallbackConcept);
      return { cancelled: false, concept: fallbackConcept };
    }
    onError?.(requestError);
    return { cancelled: false, error: requestError };
  } finally {
    if (session.isCurrent(seq, signal)) {
      session.finish(seq);
      onFinally?.();
    }
  }
}

export async function executeApproveConcept({
  session,
  pendingTrip,
  concept,
  source = 'form',
  generateAiItinerary,
  createTrip,
  onStageChange,
  onSuccess,
  onError,
  onFinally
}) {
  const { seq, signal } = session.start();
  try {
    let generated;
    if (concept.fallback_reason) {
      generated = { source: 'fallback', itinerary_items: null };
    } else {
      try {
        generated = await generateAiItinerary({ ...pendingTrip, approved_concept: concept }, { signal });
      } catch (requestError) {
        if (!session.isCurrent(seq, signal) || isAbortError(requestError)) {
          return { cancelled: true };
        }
        if (!canUseLocalItineraryFallback(requestError)) throw requestError;
        generated = { source: 'fallback', itinerary_items: null };
      }
    }

    if (!session.isCurrent(seq, signal)) return { cancelled: true };
    onStageChange?.('save');
    const trip = await createTrip(buildTripCreatePayload(pendingTrip, generated, source), { signal });
    if (!session.isCurrent(seq, signal)) return { cancelled: true };
    onSuccess?.(trip, generated);
    return { cancelled: false, trip, generated };
  } catch (requestError) {
    if (!session.isCurrent(seq, signal) || isAbortError(requestError)) {
      return { cancelled: true };
    }
    onError?.(requestError);
    return { cancelled: false, error: requestError };
  } finally {
    if (session.isCurrent(seq, signal)) {
      session.finish(seq);
      onFinally?.();
    }
  }
}

export function makeFallbackConcept(tripRequest, error, formatVndFn, lang, modelName) {
  const district = tripRequest.districts.join(', ');
  const model = modelName || translateKey(lang, 'ai.defaultName');
  return {
    source: 'fallback',
    summary: translateKey(lang, 'form.concept.fallbackSummary', {
      days: tripRequest.days,
      prefs: tripRequest.preferences.join(', '),
      district,
      budget: formatVndFn(tripRequest.budget, lang)
    }),
    highlights: [],
    recommended_districts: tripRequest.districts,
    route_overview: district,
    confirmation_question: translateKey(lang, 'form.concept.fallbackConfirm', { model }),
    fallback_reason: error?.message || ''
  };
}
