import snapshot from './catalogSnapshot.json' with { type: 'json' };

export const COMPANION_SIZES = { solo: 1, couple: 2, friends: 4, family: 4 };

export const COMPANION_ALIAS = {
  solo: 'solo',
  couple: 'couple',
  friends: 'friends',
  family: 'family',
  colleagues: 'friends'
};

export const AI_TRANSPORT_MODE = {
  walk: 'walk',
  walking: 'walk',
  grab_bike: 'grab_bike',
  motorbike: 'grab_bike',
  grab: 'grab_bike',
  grab_car: 'grab_car',
  car: 'grab_car',
  self_drive: 'self_drive',
  own_vehicle: 'self_drive',
  public: 'public',
  bus: 'public',
  metro_walking: 'public'
};

export const PLACES_PER_DAY_BY_PACE = {
  relaxed: 3,
  moderate: 4,
  packed: 6
};

export const TRIP_OPTION_VALUES = {
  companions: ['solo', 'couple', 'friends', 'family'],
  transport_mode: ['grab_bike', 'grab_car', 'self_drive', 'public', 'walk'],
  pace: ['relaxed', 'moderate', 'packed'],
  dietary: ['vegetarian', 'vegan', 'no_seafood', 'no_spicy', 'halal', 'nut_allergy']
};

// ---------------------------------------------------------------------------
// T-044 form redesign — shared contract `.orchestra/work/T-044/contract.md`.
// ---------------------------------------------------------------------------

export const MAX_INTERESTS = 5;

// Mục 2 của hợp đồng: 18 sở thích, giữ đúng chính tả key; `legacy` là preferences cũ suy ra.
export const INTERESTS = [
  { key: 'street_food', legacy: ['food'] },
  { key: 'local_classics', legacy: ['food'] },
  { key: 'seafood_nhau', legacy: ['food', 'nightlife'] },
  { key: 'cafe_hopping', legacy: ['cafe'] },
  { key: 'coffee_retro', legacy: ['cafe'] },
  { key: 'rooftop_night', legacy: ['nightlife'] },
  { key: 'nightlife_street', legacy: ['nightlife'] },
  { key: 'french_architecture', legacy: ['culture'] },
  { key: 'temples_churches', legacy: ['culture'] },
  { key: 'museums_art', legacy: ['culture'] },
  { key: 'history', legacy: ['culture'] },
  { key: 'markets', legacy: ['shopping'] },
  { key: 'riverside', legacy: ['nature'] },
  { key: 'parks', legacy: ['nature'] },
  { key: 'photo_spots', legacy: ['culture'] },
  { key: 'local_life', legacy: ['culture'] },
  { key: 'chinatown', legacy: ['culture', 'food'] },
  { key: 'family_fun', legacy: ['nature'] }
];

export const INTEREST_KEYS = INTERESTS.map((item) => item.key);

// Map ngược preferences cũ (sentence parser, draft v1) sang interests mặc định.
export const LEGACY_PREFERENCE_INTERESTS = {
  food: ['street_food', 'local_classics'],
  culture: ['history', 'french_architecture'],
  cafe: ['cafe_hopping'],
  shopping: ['markets'],
  nature: ['riverside', 'parks'],
  nightlife: ['nightlife_street']
};

export function interestImage(key) {
  return `/images/form/interest-${key}.webp`;
}

export const DEFAULT_STAY_LOCATION = 'Quận 1, TP. Hồ Chí Minh';

export const DAY_PRESETS = [1, 2, 3];

// Chuyển vibe_energy cũ (draft v2) sang pace: < 34 → relaxed; < 67 → moderate; còn lại → packed.
export function paceFromEnergy(energy) {
  const value = Number(energy);
  if (!Number.isFinite(value)) return 'moderate';
  if (value < 34) return 'relaxed';
  if (value < 67) return 'moderate';
  return 'packed';
}

// Giá trị vibe_energy gửi backend suy từ pace.
export const ENERGY_FOR_PACE = { relaxed: 25, moderate: 50, packed: 80 };

// Gợi ý phương tiện ở bước "Ai đi cùng". null = không có gợi ý riêng.
export function suggestTransport(form) {
  if (!form) return null;
  if (form.mobility === 'limited' || form.has_elderly) return 'grab_car';
  if (form.companions === 'solo' || form.companions === 'couple') return 'grab_bike';
  return null;
}

export const ACTIVE_DISTRICTS = Object.freeze([
  'Quận 1',
  'Quận 3',
  'Quận 5',
  'Quận 10',
  'Quận 11',
  'Bình Thạnh',
  'Thủ Đức'
]);

// Fallback list of 7 active HCMC districts merged with catalogSnapshot.json counts
// (live counts come from GET /api/v1/places/districts).
const snapshotDistrictEntries = Object.entries(snapshot.districts || {});
const snapshotDistrictCounts = new Map(snapshotDistrictEntries);
const activeDistrictNames = [
  ...ACTIVE_DISTRICTS,
  ...snapshotDistrictEntries
    .map(([name]) => name)
    .filter((name) => !ACTIVE_DISTRICTS.includes(name))
];

export const CATALOG_DISTRICTS = activeDistrictNames.map((name) => ({
  name,
  count: snapshotDistrictCounts.get(name) ?? 0
}));

export const DISTRICTS = CATALOG_DISTRICTS.map((item) => item.name);

export function clampGroupSize(companions, size) {
  const normalized = normalizeCompanion(companions);
  if (normalized === 'solo') return 1;
  if (normalized === 'couple') return 2;
  const value = Number.isFinite(size) ? Math.round(size) : 4;
  return Math.min(20, Math.max(2, value));
}

const hcmcCalendar = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Ho_Chi_Minh',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit'
});

export function hcmcDate(now = new Date()) {
  const parts = hcmcCalendar.formatToParts(now);
  const part = (type) => parts.find((value) => value.type === type).value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

export function addDateDays(date, days) {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

export function normalizeCompanion(value) {
  return COMPANION_ALIAS[value] || 'solo';
}

export function normalizeTransportMode(value) {
  return AI_TRANSPORT_MODE[value] || 'grab_bike';
}

export function defaultTripOptions() {
  return {
    companions: 'solo',
    group_size: 1,
    transport_mode: 'grab_bike',
    dietary: [],
    avoid_districts: [],
    custom_notes: ''
  };
}

export function mergeParsedOptions(options, parsed) {
  if (!parsed) return { ...options };
  const next = { ...options };
  if (parsed.companions) next.companions = normalizeCompanion(parsed.companions);
  if (parsed.group_size) next.group_size = parsed.group_size;
  else if (parsed.companions) next.group_size = COMPANION_SIZES[next.companions];
  if (parsed.transportation) next.transport_mode = normalizeTransportMode(parsed.transportation);
  if (parsed.pace && TRIP_OPTION_VALUES.pace.includes(parsed.pace)) next.pace = parsed.pace;
  if (parsed.dietary?.length) next.dietary = parsed.dietary;
  if (parsed.avoid_districts?.length) next.avoid_districts = parsed.avoid_districts;
  return next;
}

export function validateTripOptions(options) {
  if (!TRIP_OPTION_VALUES.companions.includes(options.companions)) return 'companions';
  if (!Number.isInteger(options.group_size) || options.group_size < 1 || options.group_size > 20) {
    return 'group_size';
  }
  if (!TRIP_OPTION_VALUES.transport_mode.includes(options.transport_mode)) return 'transport_mode';
  if (!TRIP_OPTION_VALUES.pace.includes(options.pace)) return 'pace';
  return null;
}

export function hasParsedTripContent(parsed) {
  return Boolean(
    parsed &&
      (parsed.days ||
        parsed.budget ||
        parsed.preferences?.length ||
        parsed.companions ||
        parsed.transportation ||
        parsed.group_size ||
        parsed.start_location ||
        parsed.district ||
        parsed.districts?.length ||
        parsed.pace ||
        (parsed.day_start && parsed.day_end) ||
        parsed.travel_date ||
        parsed.has_children ||
        parsed.has_elderly ||
        parsed.dietary?.length ||
        parsed.avoid_districts?.length)
  );
}

export const MIN_DAY_HOURS_MINUTES = 240;

export function parseTimeToMinutes(value) {
  const match = String(value || '').trim().match(/^(\d{2}):(\d{2})$/);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
  return hours * 60 + minutes;
}

export function validateDayHours(dayStart, dayEnd) {
  const start = String(dayStart || '').trim();
  const end = String(dayEnd || '').trim();
  if (!start && !end) return {};
  if (start && !end) return { day_end: 'day_hours_incomplete' };
  if (!start && end) return { day_start: 'day_hours_incomplete' };

  const startMins = parseTimeToMinutes(start);
  const endMins = parseTimeToMinutes(end);
  const errors = {};
  if (startMins === null) errors.day_start = 'day_hours';
  if (endMins === null) errors.day_end = 'day_hours';
  if (Object.keys(errors).length > 0) return errors;
  if (endMins - startMins < MIN_DAY_HOURS_MINUTES) {
    return { day_end: 'day_hours_min' };
  }
  return {};
}
