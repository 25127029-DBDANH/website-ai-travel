// T-218: owner-only companion data of a trip (expenses, day anchors, packing), stored on
// the backend with the trip (GET/PATCH /api/v1/trips/{id}/companion). Shape mirrors
// server/app/schemas/trip.py TripCompanion.
import { sanitizeDayAnchors } from './dayAnchors.js';
import { normalizeExpenseState } from './expenseTrackerLogic.js';

const PACKING_ID_RE = /^[A-Za-z0-9_-]{1,32}$/;
export const MAX_ANCHOR_TRANSIT_VND = 100_000_000;

export function normalizePacking(raw) {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.filter((id) => typeof id === 'string' && PACKING_ID_RE.test(id)))].slice(0, 30);
}

export function clampAnchorTransit(value) {
  const num = Math.round(Number(value));
  if (!Number.isFinite(num)) return 0;
  return Math.max(-MAX_ANCHOR_TRANSIT_VND, Math.min(MAX_ANCHOR_TRANSIT_VND, num));
}

export function normalizeCompanion(raw) {
  return {
    expenses: normalizeExpenseState(raw?.expenses),
    anchors: sanitizeDayAnchors(raw?.anchors),
    packing: normalizePacking(raw?.packing),
    anchor_transit_vnd: clampAnchorTransit(raw?.anchor_transit_vnd)
  };
}

export function togglePacked(packing, itemId) {
  const current = normalizePacking(packing);
  return current.includes(itemId) ? current.filter((id) => id !== itemId) : normalizePacking([...current, itemId]);
}

/**
 * One-time hand-off of anchors that older builds kept in this browser's localStorage.
 * Backend anchors win; local ones are only uploaded when the trip has none yet.
 */
export function planLegacyAnchorMigration(backendAnchors, legacyAnchors) {
  const legacy = sanitizeDayAnchors(legacyAnchors);
  const hasLegacy = Object.keys(legacy).length > 0;
  const hasBackend = Object.keys(sanitizeDayAnchors(backendAnchors)).length > 0;
  return {
    upload: hasLegacy && !hasBackend ? legacy : null,
    clearLegacy: hasLegacy
  };
}
