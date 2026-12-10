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

export function formatStopUnitCost(estimatedCost, memberCount, formatVndFn, lang, t) {
  const cost = Number(estimatedCost) || 0;
  if (cost <= 0) return t('itinerary.free');
  const formatted = formatVndFn(cost, lang);
  return Number(memberCount) > 1 ? `${formatted}/${t('itinerary.card.perPersonShort')}` : formatted;
}
