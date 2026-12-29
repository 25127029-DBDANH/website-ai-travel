/**
 * T-264: packing list built from the trip itself. Every item carries the reason it is there,
 * taken from the itinerary; an item without a reason is not suggested.
 * Ids '1'–'7' are the ones older builds stored, so ticks saved before still match.
 */
import { mentionsChildren } from './childrenMention.js';
import { normalizeCandidateName, parseStopStartMinutes, sortDayStops } from './itineraryAdaptive.js';

export const PACKING_ITEM_IDS = [
  '1', '2', '3', '4', '5', '6', '7',
  'temple-wear', 'vehicle-papers', 'clothes', 'repellent', 'kids'
];

const EVENING_MIN = 17 * 60 + 30;
const CULTURE = new Set(['culture', 'sightseeing', 'attraction']);

// The itinerary has no "religious" type, only names. Accents matter: "Chùa" is a pagoda while
// "chua" is sour, and "Đình" is a communal house while "Dinh" is a palace.
const WORSHIP_VI =
  /(?:^|[^\p{L}])(?:chùa|đền|miếu|đình|nhà thờ|thánh đường|thánh thất|hội quán|tu viện|thiền viện|tịnh xá|quốc tự|nam viện|sơn tự)(?=$|[^\p{L}])/iu;
const WORSHIP_EN = /\b(?:temple|pagoda|church|cathedral|mosque|monastery)\b/i;
const CROWDED = /\b(?:cho|pho di bo|market|walking street|night market)\b/;

export function isWorshipStop(stop) {
  if (!CULTURE.has(stop?.category)) return false;
  const name = String(stop?.place_name || '').normalize('NFC');
  return WORSHIP_VI.test(name) || WORSHIP_EN.test(name);
}

const isCrowdedStop = (stop) =>
  stop?.category === 'shopping' ||
  (stop?.category !== 'food' && stop?.category !== 'cafe' && CROWDED.test(normalizeCandidateName(stop?.place_name)));

const isEvening = (stop) => (parseStopStartMinutes(stop) ?? 0) >= EVENING_MIN;

// Names the first stop behind a reason and counts the others ('visit' / 'visitMore').
function stopReason(key, stops) {
  if (stops.length === 0) return null;
  const name = stops[0].place_name;
  return stops.length === 1
    ? { key, params: { name } }
    : { key: `${key}More`, params: { name, count: stops.length - 1 } };
}

function longestDay(items) {
  const days = new Map();
  for (const stop of items) {
    const start = parseStopStartMinutes(stop);
    const end = parseStopStartMinutes({ start_time: stop.end_time });
    if (start === null || end === null || end <= start) continue;
    const day = days.get(stop.day_number) || { start: Infinity, end: 0 };
    if (start < day.start) Object.assign(day, { start, from: stop.start_time });
    if (end > day.end) Object.assign(day, { end, to: stop.end_time });
    days.set(stop.day_number, day);
  }
  return [...days.values()].sort((a, b) => b.end - b.start - (a.end - a.start))[0] || null;
}

function childrenReason(trip) {
  if (mentionsChildren(normalizeCandidateName(trip?.special_notes))) return { key: 'childNote', params: {} };
  return trip?.companion === 'family' ? { key: 'family', params: {} } : null;
}

/** [{ id, reason: { key, params } }] in a fixed order; ticked items always stay listed. */
export function suggestPacking({ trip, items = [], packed = [], rainDate = null } = {}) {
  const stops = sortDayStops(items)
    .sort((a, b) => Number(a.day_number) - Number(b.day_number));
  const days = Math.max(1, Number(trip?.days) || 1);
  const outdoor = stops.filter((stop) => stop.is_indoor === false);
  const outdoorDay = outdoor.filter((stop) => !isEvening(stop));
  const outdoorEvening = outdoor.filter(isEvening);
  const ticketed = stops.filter((stop) => CULTURE.has(stop.category) && Number(stop.estimated_cost) > 0);
  const spending = stops.filter((stop) => ['food', 'cafe', 'shopping'].includes(stop.category));
  const ownVehicle =
    trip?.transport_mode === 'self_drive' || stops.some((stop) => stop.transit_info?.mode === 'self_drive');
  const longest = longestDay(stops);

  const reasons = {
    1: stopReason('outdoorDay', outdoorDay),
    2: rainDate
      ? { key: 'rain', params: { date: rainDate } }
      : ownVehicle
        ? { key: 'ownVehicle', params: {} }
        : stopReason('outdoor', outdoor),
    3: stops.length > 0 ? { key: 'stops', params: { count: stops.length } } : null,
    4: stopReason('visit', stops.filter(isCrowdedStop)),
    5: longest ? { key: 'longDay', params: { from: longest.from, to: longest.to } } : null,
    6: spending.length > 0 ? { key: 'spending', params: { count: spending.length } } : null,
    7: stopReason('visit', ticketed),
    'temple-wear': stopReason('visit', stops.filter(isWorshipStop)),
    'vehicle-papers': ownVehicle ? { key: 'ownVehicle', params: {} } : null,
    clothes: days > 1 ? { key: 'days', params: { days } } : null,
    repellent: stopReason('eveningOutdoor', outdoorEvening),
    kids: childrenReason(trip)
  };

  return PACKING_ITEM_IDS
    .map((id) => ({ id, reason: reasons[id] || (packed.includes(id) ? { key: 'kept', params: {} } : null) }))
    .filter((entry) => entry.reason);
}
