import { applicableMealDays, dayBounds } from './mealPlanning.js';

// Hợp đồng T-206 ↔ T-207 (.orchestra/tasks/_common-day-plan.md): 10 mã hoạt động, 3 buổi.
export const ACTIVITY_KINDS = ['any', 'food', 'sightseeing', 'cafe', 'dessert', 'cinema', 'shopping', 'park', 'fun', 'night'];
export const SESSIONS = ['morning', 'afternoon', 'evening'];
export const SESSION_MEAL = { morning: 'breakfast', afternoon: 'lunch', evening: 'dinner' };
export const MAX_SLOTS_PER_SESSION = 2;
export const MAX_ACTIVITY_SLOTS = 60;
export const MIN_PLACES_PER_DAY = 3;
export const MAX_PLACES_PER_DAY = 6;

// Gợi ý điền sẵn khi người dùng chưa đụng vào bước "Lịch từng buổi".
export const SUGGESTED_TEMPLATE = { morning: ['sightseeing'], afternoon: ['cafe'], evening: ['night'] };

// kind → interests (InterestKey của backend) và preferences cũ, để qua validator cũ.
export const KIND_INTERESTS = {
  any: [],
  food: ['local_classics'],
  sightseeing: ['history', 'museums_art'],
  cafe: ['cafe_hopping'],
  dessert: ['street_food'],
  cinema: ['local_life'],
  shopping: ['markets'],
  park: ['parks'],
  fun: ['family_fun'],
  night: ['nightlife_street']
};

export const KIND_PREFERENCES = {
  any: [],
  food: ['food'],
  sightseeing: ['culture'],
  cafe: ['cafe'],
  dessert: ['food'],
  cinema: ['culture'],
  shopping: ['shopping'],
  park: ['nature'],
  fun: ['nature'],
  night: ['nightlife']
};

// Draft cũ / parser: interest hoặc preference → kind gợi ý cho mẫu chung.
const INTEREST_KIND = {
  street_food: 'dessert',
  local_classics: 'food',
  seafood_nhau: 'food',
  cafe_hopping: 'cafe',
  coffee_retro: 'cafe',
  rooftop_night: 'night',
  nightlife_street: 'night',
  french_architecture: 'sightseeing',
  temples_churches: 'sightseeing',
  museums_art: 'sightseeing',
  history: 'sightseeing',
  markets: 'shopping',
  riverside: 'park',
  parks: 'park',
  photo_spots: 'sightseeing',
  local_life: 'sightseeing',
  chinatown: 'sightseeing',
  family_fun: 'fun'
};

const PREFERENCE_KIND = {
  food: 'food',
  culture: 'sightseeing',
  cafe: 'cafe',
  shopping: 'shopping',
  nature: 'park',
  nightlife: 'night'
};

export const DEFAULT_PREFERENCES = ['food', 'culture'];

export function isActivityKind(kind) {
  return ACTIVITY_KINDS.includes(kind);
}

export function isKindAllowedInSession(kind, session) {
  return isActivityKind(kind) && SESSIONS.includes(session) && (kind !== 'night' || session === 'evening');
}

// ---------------------------------------------------------------------------
// Số điểm theo kind × buổi (GET /places/activity-availability). null = không biết → coi như có.
// ---------------------------------------------------------------------------
export function normalizeAvailability(data) {
  const kinds = data?.kinds;
  if (!kinds || typeof kinds !== 'object' || Array.isArray(kinds)) return null;
  const result = {};
  for (const kind of ACTIVITY_KINDS) {
    if (kind === 'any') continue;
    const row = kinds[kind];
    if (!row || typeof row !== 'object') continue;
    const counts = {};
    for (const session of SESSIONS) {
      const value = Number(row[session]);
      if (Number.isInteger(value) && value >= 0) counts[session] = value;
    }
    result[kind] = counts;
  }
  return result;
}

export function availabilityCount(availability, kind, session) {
  if (kind === 'any' || !availability) return null;
  const value = availability[kind]?.[session];
  return Number.isInteger(value) ? value : null;
}

export function isKindAvailable(availability, kind, session) {
  if (!isKindAllowedInSession(kind, session)) return false;
  const count = availabilityCount(availability, kind, session);
  return count === null || count > 0;
}

// Danh sách mở ra khi bấm 1 ô hoạt động (T-209): kind hợp lệ ở buổi đó, số điểm, có chọn được không.
// Ô đang chọn luôn chọn lại được dù 0 điểm (form báo "AI sẽ chọn loại khác").
export function activityKindOptions(session, current, availability) {
  return ACTIVITY_KINDS.filter((kind) => isKindAllowedInSession(kind, session)).map((kind) => {
    const available = isKindAvailable(availability, kind, session);
    return {
      kind,
      available,
      count: availabilityCount(availability, kind, session),
      disabled: !available && kind !== current
    };
  });
}

// ---------------------------------------------------------------------------
// Khung buổi theo giờ của ngày. Heuristic phía form; backend là nguồn đúng ([SLOT_SKIPPED]).
// sáng: đầu ngày → 11:30 · chiều: 13:00 → 17:30 · tối: 17:30 → cuối ngày.
// ---------------------------------------------------------------------------
const SESSION_RULES = {
  morning: { from: null, to: 690, min: 60 },
  afternoon: { from: 780, to: 1050, min: 60 },
  evening: { from: 1050, to: null, min: 90 }
};

export function sessionsForDay(form, day) {
  const [start, end] = dayBounds(form || {}, day);
  const result = {};
  for (const session of SESSIONS) {
    const rule = SESSION_RULES[session];
    const from = rule.from === null ? start : Math.max(start, rule.from);
    const to = rule.to === null ? end : Math.min(end, rule.to);
    result[session] = to - from >= rule.min;
  }
  return result;
}

export function tripDays(form) {
  return Math.min(14, Math.max(1, Math.round(Number(form?.days) || 1)));
}

// Với mỗi buổi: các ngày có buổi đó và các ngày không có.
export function sessionCoverage(form) {
  const days = tripDays(form);
  const coverage = Object.fromEntries(SESSIONS.map((s) => [s, { days: [], missing: [] }]));
  for (let day = 1; day <= days; day += 1) {
    const sessions = sessionsForDay(form, day);
    for (const session of SESSIONS) coverage[session][sessions[session] ? 'days' : 'missing'].push(day);
  }
  return coverage;
}

// ---------------------------------------------------------------------------
// activity_slots: danh sách dòng {day: null|N, session, kind} đúng hợp đồng.
// day: null = mẫu chung; có bất kỳ dòng day: N thì ngày N chỉ dùng dòng của ngày N.
// ---------------------------------------------------------------------------
function slotOrder(a, b) {
  const dayA = a.day ?? 0;
  const dayB = b.day ?? 0;
  if (dayA !== dayB) return dayA - dayB;
  return SESSIONS.indexOf(a.session) - SESSIONS.indexOf(b.session);
}

export function sanitizeActivitySlots(list, days = 14) {
  if (!Array.isArray(list)) return null;
  const maxDay = Math.min(14, Math.max(1, Math.round(Number(days) || 14)));
  const perGroup = new Map();
  const result = [];
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const day = entry.day === null || entry.day === undefined ? null : Math.round(Number(entry.day));
    if (day !== null && (!Number.isInteger(day) || day < 1 || day > maxDay)) continue;
    if (!isKindAllowedInSession(entry.kind, entry.session)) continue;
    const key = `${day ?? 'all'}:${entry.session}`;
    const count = perGroup.get(key) || 0;
    if (count >= MAX_SLOTS_PER_SESSION) continue;
    perGroup.set(key, count + 1);
    result.push({ day, session: entry.session, kind: entry.kind });
    if (result.length >= MAX_ACTIVITY_SLOTS) break;
  }
  // sort ổn định: giữ thứ tự trong cùng (ngày, buổi).
  return result.map((row, index) => ({ row, index }))
    .sort((a, b) => slotOrder(a.row, b.row) || a.index - b.index)
    .map(({ row }) => row);
}

export function slotsFromTemplate(template, day = null) {
  const rows = [];
  for (const session of SESSIONS) {
    for (const kind of (template?.[session] || []).slice(0, MAX_SLOTS_PER_SESSION)) {
      if (isKindAllowedInSession(kind, session)) rows.push({ day, session, kind });
    }
  }
  return rows;
}

// Gợi ý mặc định; kind nào 0 điểm ở buổi đó thì dùng 'any'.
export function suggestedActivitySlots(availability = null) {
  const template = {};
  for (const session of SESSIONS) {
    template[session] = SUGGESTED_TEMPLATE[session].map((kind) =>
      isKindAvailable(availability, kind, session) ? kind : 'any'
    );
  }
  return slotsFromTemplate(template);
}

export function formActivitySlots(form) {
  const sanitized = sanitizeActivitySlots(form?.activity_slots, tripDays(form));
  return sanitized ?? suggestedActivitySlots();
}

export function hasDayOverride(slots, day) {
  return (slots || []).some((row) => row.day === day);
}

export function overrideDays(slots) {
  return [...new Set((slots || []).filter((row) => row.day !== null).map((row) => row.day))].sort((a, b) => a - b);
}

// Dòng hiệu lực của 1 ngày (day = null → mẫu chung).
export function effectiveSlotsForDay(slots, day) {
  if (day !== null && hasDayOverride(slots, day)) return (slots || []).filter((row) => row.day === day);
  return (slots || []).filter((row) => row.day === null);
}

export function sessionKinds(slots, scope, session) {
  return effectiveSlotsForDay(slots, scope)
    .filter((row) => row.session === session)
    .map((row) => row.kind);
}

// Đặt lại danh sách kind của 1 buổi trong phạm vi (null = mẫu chung, N = ngày N).
// Sửa 1 ngày chưa có ghi đè thì chép mẫu chung sang ngày đó trước.
export function setSessionKinds(slots, scope, session, kinds) {
  const list = Array.isArray(slots) ? slots : [];
  let base = list;
  if (scope !== null && !hasDayOverride(list, scope)) {
    base = [...list, ...list.filter((row) => row.day === null).map((row) => ({ ...row, day: scope }))];
  }
  const cleanKinds = (kinds || []).filter((kind) => isKindAllowedInSession(kind, session)).slice(0, MAX_SLOTS_PER_SESSION);
  const others = base.filter((row) => !(row.day === scope && row.session === session));
  const next = [...others, ...cleanKinds.map((kind) => ({ day: scope, session, kind }))];
  // Lưu ý: xoá hết dòng của 1 ngày ghi đè = ngày đó quay về mẫu chung (UI không cho bỏ ô cuối).
  return sanitizeActivitySlots(next) ?? [];
}

export function clearDayOverride(slots, day) {
  return (slots || []).filter((row) => row.day !== day);
}

export function dropOverridesBeyond(slots, days) {
  return (slots || []).filter((row) => row.day === null || row.day <= days);
}

// ---------------------------------------------------------------------------
// session_districts: quận của từng buổi, dòng {day: null|N, session, district: string|null}.
// day: null = mọi ngày; dòng của ngày N thay dòng chung của đúng buổi đó; district: null = để hệ thống chọn.
// `allowed` = các quận đang chọn cho chuyến đi: dòng trỏ tới quận đã bỏ chọn coi như không có.
// ---------------------------------------------------------------------------
export function sanitizeSessionDistricts(list, days = 14) {
  const rows = new Map();
  for (const entry of Array.isArray(list) ? list : []) {
    if (!entry || typeof entry !== 'object' || !SESSIONS.includes(entry.session)) continue;
    const day = entry.day === null || entry.day === undefined ? null : Number(entry.day);
    if (day !== null && (!Number.isInteger(day) || day < 1 || day > days)) continue;
    const district = typeof entry.district === 'string' && entry.district.trim() && entry.district.length <= 40 ? entry.district : null;
    if (day === null && district === null) continue;
    rows.set(`${day ?? 'all'}:${entry.session}`, { day, session: entry.session, district });
  }
  return [...rows.values()].sort(slotOrder);
}

function sessionDistrictRows(form, allowed) {
  return sanitizeSessionDistricts(form?.session_districts, tripDays(form))
    .filter((row) => row.district === null || allowed.includes(row.district));
}

export function sessionDistrict(form, scope, session, allowed) {
  const rows = sessionDistrictRows(form, allowed).filter((row) => row.session === session);
  const row = (scope !== null && rows.find((item) => item.day === scope)) || rows.find((item) => item.day === null);
  return row?.district ?? null;
}

export function setSessionDistrict(form, scope, session, district, allowed) {
  const rows = sessionDistrictRows(form, allowed).filter((row) => !(row.day === scope && row.session === session));
  const shared = scope === null ? null : sessionDistrict(form, null, session, allowed);
  // Trùng với mẫu chung thì không cần dòng riêng.
  return district === shared ? rows : [...rows, { day: scope, session, district }].sort(slotOrder);
}

export function sessionDistrictsPayload(form, allowed) {
  const coverage = sessionCoverage(form);
  const mealDays = applicableMealDays(form);
  return sessionDistrictRows(form, allowed).filter(({ day, session }) => {
    const open = [...coverage[session].days, ...mealDays[SESSION_MEAL[session]]];
    return day === null ? open.length > 0 : open.includes(day);
  });
}

// Ngày sửa riêng = có hoạt động riêng hoặc có quận riêng.
export function customizedDays(form, allowed) {
  const rows = [...formActivitySlots(form), ...sessionDistrictRows(form, allowed)];
  return overrideDays(rows);
}

// ---------------------------------------------------------------------------
// Chuyển đổi từ field cũ (interests / preferences / pace) sang mẫu chung.
// ---------------------------------------------------------------------------
const PREFERRED_SESSIONS = {
  night: ['evening'],
  food: ['afternoon', 'evening', 'morning'],
  cafe: ['afternoon', 'evening', 'morning'],
  dessert: ['afternoon', 'evening', 'morning']
};

export function templateFromKinds(kinds, pace = null) {
  const unique = [...new Set((kinds || []).filter((kind) => isActivityKind(kind) && kind !== 'any'))];
  const template = { morning: [], afternoon: [], evening: [] };
  for (const kind of unique) {
    const order = PREFERRED_SESSIONS[kind] || ['morning', 'afternoon', 'evening'];
    const target =
      order.find((session) => template[session].length === 0) ||
      order.find((session) => template[session].length < MAX_SLOTS_PER_SESSION);
    if (target) template[target].push(kind);
  }
  for (const session of SESSIONS) {
    if (template[session].length === 0) template[session] = [...SUGGESTED_TEMPLATE[session]];
  }
  if (pace === 'packed') {
    for (const session of ['morning', 'afternoon']) {
      if (template[session].length < MAX_SLOTS_PER_SESSION) template[session].push('any');
    }
  }
  return template;
}

export function kindsFromInterests(interests) {
  return (Array.isArray(interests) ? interests : []).map((key) => INTEREST_KIND[key]).filter(Boolean);
}

export function kindsFromPreferences(preferences) {
  return (Array.isArray(preferences) ? preferences : []).map((key) => PREFERENCE_KIND[key]).filter(Boolean);
}

// ---------------------------------------------------------------------------
// Suy ra field cũ gửi kèm (backend bỏ qua khi có activity_slots, nhưng validator cũ vẫn cần).
// ---------------------------------------------------------------------------
export function slotKinds(slots) {
  return [...new Set((slots || []).map((row) => row.kind))];
}

export function interestsFromSlots(slots, max = 5) {
  const result = [];
  for (const kind of slotKinds(slots)) {
    for (const key of KIND_INTERESTS[kind] || []) {
      if (!result.includes(key) && result.length < max) result.push(key);
    }
  }
  return result;
}

export function preferencesFromSlots(slots) {
  const result = [];
  for (const kind of slotKinds(slots)) {
    for (const key of KIND_PREFERENCES[kind] || []) if (!result.includes(key)) result.push(key);
  }
  return result.length ? result : [...DEFAULT_PREFERENCES];
}

// Số khung hoạt động thật sự dùng ở 1 ngày (bỏ buổi nằm ngoài giờ của ngày đó).
export function activityCountForDay(form, slots, day) {
  const sessions = sessionsForDay(form, day);
  return effectiveSlotsForDay(slots, day).filter((row) => sessions[row.session]).length;
}

export function emptyActivityDays(form, slots = formActivitySlots(form)) {
  const days = tripDays(form);
  const result = [];
  for (let day = 1; day <= days; day += 1) {
    if (activityCountForDay(form, slots, day) === 0) result.push(day);
  }
  return result;
}

export function validateActivitySlots(form) {
  const raw = form?.activity_slots;
  if (raw !== undefined && raw !== null && !Array.isArray(raw)) return { activity_slots: 'activity_invalid' };
  const rows = Array.isArray(raw) ? raw : formActivitySlots(form);
  const counts = new Map();
  for (const row of rows) {
    if (!row || !isActivityKind(row.kind) || !SESSIONS.includes(row.session)) return { activity_slots: 'activity_invalid' };
    if (row.kind === 'night' && row.session !== 'evening') return { activity_slots: 'activity_night' };
    const key = `${row.day ?? 'all'}:${row.session}`;
    counts.set(key, (counts.get(key) || 0) + 1);
    if (counts.get(key) > MAX_SLOTS_PER_SESSION) return { activity_slots: 'activity_max' };
  }
  if (emptyActivityDays(form, formActivitySlots(form)).length > 0) return { activity_slots: 'activity_empty_day' };
  return {};
}

// Dòng gửi backend: mẫu chung giữ nguyên; ngày ghi đè chỉ giữ buổi nằm trong giờ của ngày đó.
export function activitySlotsPayload(form) {
  const slots = formActivitySlots(form);
  const days = tripDays(form);
  const rows = [];
  for (const row of slots) {
    if (row.day === null) rows.push(row);
    else if (row.day <= days && sessionsForDay(form, row.day)[row.session]) rows.push(row);
  }
  return rows.slice(0, MAX_ACTIVITY_SLOTS);
}

export function paceFromPlaceCount(count) {
  if (count <= 4) return 'relaxed';
  if (count <= 6) return 'moderate';
  return 'packed';
}

// places_per_day/pace suy từ số bữa muốn ăn + số khung hoạt động của mẫu chung.
export function derivedDayLoad(form, wantedMealCount = 0) {
  const slots = formActivitySlots(form);
  let activityCount = slots.filter((row) => row.day === null).length;
  if (activityCount === 0) {
    // Mẫu chung rỗng (mọi ngày đều sửa riêng): lấy ngày nhiều khung nhất.
    for (const day of overrideDays(slots)) {
      activityCount = Math.max(activityCount, slots.filter((row) => row.day === day).length);
    }
  }
  const total = Math.max(0, Number(wantedMealCount) || 0) + activityCount;
  return {
    total,
    places_per_day: Math.min(MAX_PLACES_PER_DAY, Math.max(MIN_PLACES_PER_DAY, total)),
    pace: paceFromPlaceCount(total)
  };
}
