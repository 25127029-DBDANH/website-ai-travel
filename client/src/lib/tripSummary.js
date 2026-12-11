import { legCostForGroup } from './dayAnchors.js';
import { itineraryMeal } from './mealPlanning.js';
import { resolveCategoryKey } from './placeDetail.js';

/**
 * Determine whether an itinerary item belongs to "Dining & Cafe" in trip summaries.
 */
export function isDiningSummaryItem(item) {
  if (!item || typeof item !== 'object') return false;
  const category = resolveCategoryKey(item.category);
  return category === 'food' || category === 'cafe' || Boolean(itineraryMeal(item));
}

/**
 * Aggregate planned/estimated trip costs by category (activities, dining/cafe, transport).
 */
export function computeSummaryExpenses(
  items = [],
  { memberCount = 1, initialBudget = 0, onlyVisited = false, returnLegs = [], transportMode = null } = {}
) {
  const safeMembers = Math.max(1, Number(memberCount) || 1);
  const safeBudget = Number.isFinite(Number(initialBudget)) ? Number(initialBudget) : 0;

  let activitiesCost = 0;
  let diningCost = 0;
  let transportCost = 0;

  const list = Array.isArray(items) ? items : [];
  const source = onlyVisited ? list.filter((it) => Boolean(it?.visited)) : list;

  for (const item of source) {
    if (!item || typeof item !== 'object') continue;
    const cost = (Number(item.estimated_cost) || 0) * safeMembers;
    if (isDiningSummaryItem(item)) {
      diningCost += cost;
    } else {
      activitiesCost += cost;
    }
    transportCost += legCostForGroup(item.transit_info, safeMembers, transportMode);
  }

  const extraLegs = Array.isArray(returnLegs) ? returnLegs : [];
  for (const leg of extraLegs) {
    if (!leg || typeof leg !== 'object') continue;
    if (onlyVisited && !leg.visited) continue;
    transportCost += legCostForGroup(leg.transit_info, safeMembers, transportMode);
  }

  const totalSpent = activitiesCost + diningCost + transportCost;
  const diff = safeBudget - totalSpent;

  return {
    activitiesCost,
    diningCost,
    transportCost,
    totalSpent,
    remaining: Math.abs(diff),
    isUnderBudget: diff >= 0
  };
}

/**
 * Derive progress state from visited stop count vs total planned stops.
 */
export function getSummaryProgressState(visitedCount, totalStops) {
  const total = Math.max(0, Number(totalStops) || 0);
  const visited = Math.max(0, Number(visitedCount) || 0);
  if (total > 0 && visited >= total) return 'completed';
  if (visited > 0) return 'in_progress';
  return 'not_started';
}

/**
 * Unvisited itinerary expenses start at 0 until the traveler checks in or enters actual spend.
 */
export function initialExpenseActual(plannedCost, visited) {
  return visited ? Math.max(0, Number(plannedCost) || 0) : 0;
}

export function shouldShowExpenseDiff(expense) {
  return Boolean(expense?.isRecorded);
}

// T-218 #13: the stop's own time slot decides how long it lasts (a 60-minute slot is 60
// minutes), not a fixed 90-minute default.
function hhmmToMinutes(value) {
  const match = /^\s*(\d{1,2}):(\d{2})/.exec(String(value || ''));
  if (!match) return null;
  const hours = Number(match[1]);
  const mins = Number(match[2]);
  if (hours > 23 || mins > 59) return null;
  return hours * 60 + mins;
}

export function stopDurationMinutes(stop, fallback = 60) {
  const start = hhmmToMinutes(stop?.start_time);
  const end = hhmmToMinutes(stop?.end_time);
  if (start !== null && end !== null && end > start) return end - start;
  const slot = String(stop?.time_slot || '').split(/\s*[-–]\s*/);
  const slotStart = hhmmToMinutes(slot[0]);
  const slotEnd = hhmmToMinutes(slot[1]);
  if (slotStart !== null && slotEnd !== null && slotEnd > slotStart) return slotEnd - slotStart;
  const suggested = Math.round(Number(stop?.suggested_duration));
  if (Number.isFinite(suggested) && suggested > 0) return suggested;
  return fallback;
}

export function formatStopUnitCost(estimatedCost, memberCount, formatVndFn, lang, t) {
  const cost = Number(estimatedCost) || 0;
  if (cost <= 0) return t('itinerary.free');
  const formatted = formatVndFn(cost, lang);
  return Number(memberCount) > 1 ? `${formatted}/${t('itinerary.card.perPersonShort')}` : formatted;
}
