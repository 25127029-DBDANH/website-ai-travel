/** T-264: numbers the itinerary tools show before the traveller decides. All come from the trip. */
import { legCostForGroup } from './dayAnchors.js';
import { applyRushSchedule, legArrivesInRush, sortDayStops } from './itineraryAdaptive.js';
import { computeLegTransit, RUSH_HOUR_BUFFER_MIN } from './transitPricing.js';

/** Stops whose visit time moves once the rush-hour buffer is on: [{ orderIndex, name, from, to }]. */
export function previewRushSchedule(dayItems, dayNumber) {
  const buffered = sortDayStops(dayItems, dayNumber).map((stop, index) => {
    const transit = stop.transit_info;
    // The first ride of the day starts at the day anchor; nothing before it can push it.
    if (index === 0 || stop.visited || !transit || transit.is_rush_hour || !legArrivesInRush(stop)) return stop;
    const duration_min = (Number(transit.duration_min) || 0) + RUSH_HOUR_BUFFER_MIN;
    return { ...stop, transit_info: { ...transit, duration_min, is_rush_hour: true } };
  });
  return applyRushSchedule(buffered, dayNumber)
    .map((stop, index) => ({
      orderIndex: stop.order_index,
      name: stop.place_name,
      from: buffered[index].start_time,
      to: stop.start_time
    }))
    .filter((move) => move.from !== move.to);
}

/** Ride cost of the legs still ahead, now and with rain mode on (GrabCar, rain fare). */
export function estimateRainRideCost({ dayItems = [], returnLeg = null, memberCount = 1, mode = 'grab_bike' }) {
  const legs = dayItems.filter((stop) => !stop.visited).map((stop) => stop.transit_info);
  if (returnLeg && !returnLeg.visited) legs.push(returnLeg.transit_info);
  let before = 0;
  let after = 0;
  for (const transit of legs) {
    if (!transit) continue;
    before += legCostForGroup(transit, memberCount, mode);
    if (!(Number(transit.distance_km) > 0)) continue;
    const rainy = computeLegTransit(
      null,
      { transit_info: { ...transit, is_rain_mode: true } },
      { defaultMode: mode, memberCount }
    );
    after += legCostForGroup(rainy, memberCount, mode);
  }
  return { before, after };
}

/**
 * How one day stands against an equal share of the trip budget. `dayLeft` and `tripLeft` are
 * negative when over. Null without a budget: there is nothing to compare with.
 */
export function dayBudgetStatus({ tripBudget, dayCount = 1, dayEstimated = 0, tripEstimated = null }) {
  const budget = Number(tripBudget);
  if (!(budget > 0)) return null;
  const days = Math.max(1, Number(dayCount) || 1);
  const share = Math.round(budget / days);
  return {
    budget,
    days,
    share,
    dayLeft: share - Math.round(Number(dayEstimated) || 0),
    tripLeft: tripEstimated === null ? null : budget - Math.round(Number(tripEstimated) || 0)
  };
}

/** Why no swap is offered: 'visited' | 'free' | 'rides' | 'none'. */
export function explainNoSavings(dayItems, targets = []) {
  const open = dayItems.filter((stop) => !stop.visited);
  if (open.length === 0) return 'visited';
  if (open.every((stop) => !(Number(stop.estimated_cost) > 0))) return 'free';
  // The catalog did find cheaper tickets; longer rides ate the difference.
  return targets.some((target) => target?.alternatives?.length > 0) ? 'rides' : 'none';
}

/** Outdoor stop rain mode should offer first: the tapped one, a rainy one, else the next one. */
export function pickRainTarget(dayItems, { orderIndex = null, isRainy = () => false } = {}) {
  const open = sortDayStops(dayItems).filter((stop) => !stop.is_indoor && !stop.visited);
  return (
    open.find((stop) => orderIndex !== null && Number(stop.order_index) === Number(orderIndex)) ||
    open.find(isRainy) ||
    open[0] ||
    null
  );
}
