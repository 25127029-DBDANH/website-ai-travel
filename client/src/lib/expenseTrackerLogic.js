/**
 * Pure UI and accessibility helpers for ExpenseTrackerView.
 */

export function buildExpenseAriaLabels(exp, t) {
  const name = String(exp?.name || '').trim();
  const editBase = t('companion.expense.editActualAria');
  const deleteBase = t('companion.expense.deleteAria');
  return {
    editInputLabel: name ? `${editBase}: ${name}` : editBase,
    deleteButtonLabel: name ? `${deleteBase}: ${name}` : deleteBase
  };
}

export function shouldAutoFocusExpenseInput({ mobile = false, isDesktop = false } = {}) {
  return mobile ? !isDesktop : Boolean(isDesktop);
}

export function getExpenseDiffTone(diff) {
  if (diff > 0) return 'text-rose-700';
  if (diff < 0) return 'text-emerald-700';
  return 'text-vn-muted';
}

// ---------------------------------------------------------------------------
// T-218: expense edits are stored with the trip (backend companion), not in component
// state. Shape mirrors server/app/schemas/trip.py CompanionExpenses.
// ---------------------------------------------------------------------------
export const EXPENSE_CATEGORIES = ['transport', 'food', 'cafe', 'sightseeing', 'other'];
const MAX_VND = 1_000_000_000;
const ROW_ID_RE = /^[A-Za-z0-9_-]{1,96}$/;
const CUSTOM_ID_RE = /^custom-[A-Za-z0-9_-]{1,64}$/;

function clampVnd(value) {
  const num = Math.round(Number(value));
  if (!Number.isFinite(num)) return 0;
  return Math.min(MAX_VND, Math.max(0, num));
}

function clampDay(value, maxDay = 14) {
  const num = Math.trunc(Number(value));
  if (!Number.isFinite(num) || num < 1) return 1;
  return Math.min(Math.max(1, maxDay), num);
}

export function normalizeExpenseState(raw) {
  const overrides = {};
  const rawOverrides = raw && typeof raw.overrides === 'object' && !Array.isArray(raw.overrides) ? raw.overrides : {};
  for (const [rowId, value] of Object.entries(rawOverrides)) {
    if (!ROW_ID_RE.test(rowId) || !value || typeof value !== 'object') continue;
    overrides[rowId] = { actual: clampVnd(value.actual) };
  }
  const removed = Array.isArray(raw?.removed)
    ? [...new Set(raw.removed.filter((rowId) => typeof rowId === 'string' && ROW_ID_RE.test(rowId)))]
    : [];
  const custom = Array.isArray(raw?.custom)
    ? raw.custom
        .filter((row) => row && CUSTOM_ID_RE.test(String(row.id || '')) && String(row.name || '').trim())
        .map((row) => ({
          id: String(row.id),
          name: String(row.name).trim().slice(0, 120),
          amount: clampVnd(row.amount),
          category: EXPENSE_CATEGORIES.includes(row.category) ? row.category : 'other',
          day_number: clampDay(row.day_number)
        }))
    : [];
  return { overrides, removed, custom };
}

export function applyExpenseState(plannedRows = [], state, { formatDay = (n) => String(n) } = {}) {
  const { overrides, removed, custom } = normalizeExpenseState(state);
  const removedIds = new Set(removed);
  const rows = plannedRows
    .filter((row) => !removedIds.has(row.id))
    .map((row) => {
      const override = overrides[row.id];
      return override ? { ...row, actual: override.actual, isRecorded: true, isEdited: true } : row;
    });
  for (const row of custom) {
    rows.push({
      id: row.id,
      name: `${row.name} (${formatDay(row.day_number)})`,
      planned: 0,
      actual: row.amount,
      isRecorded: true,
      isCustom: true,
      category: row.category,
      dayNumber: row.day_number,
      isTransit: row.category === 'transport'
    });
  }
  return rows;
}

export function withActualAmount(state, rowId, amount) {
  const current = normalizeExpenseState(state);
  const value = Number(amount);
  if (!ROW_ID_RE.test(String(rowId || '')) || amount === '' || !Number.isFinite(value)) return current;
  if (CUSTOM_ID_RE.test(rowId) && current.custom.some((row) => row.id === rowId)) {
    return {
      ...current,
      custom: current.custom.map((row) => (row.id === rowId ? { ...row, amount: clampVnd(value) } : row))
    };
  }
  return { ...current, overrides: { ...current.overrides, [rowId]: { actual: clampVnd(value) } } };
}

export function withCustomExpense(state, { id, name, amount, category = 'other', dayNumber = 1, maxDay = 14 } = {}) {
  const current = normalizeExpenseState(state);
  const label = String(name || '').trim().slice(0, 120);
  const rowId = String(id || '');
  if (!label || !CUSTOM_ID_RE.test(rowId) || current.custom.length >= 100) return current;
  return {
    ...current,
    custom: [
      ...current.custom.filter((row) => row.id !== rowId),
      {
        id: rowId,
        name: label,
        amount: clampVnd(amount),
        category: EXPENSE_CATEGORIES.includes(category) ? category : 'other',
        day_number: clampDay(dayNumber, maxDay)
      }
    ]
  };
}

export function withoutExpense(state, rowId) {
  const current = normalizeExpenseState(state);
  if (current.custom.some((row) => row.id === rowId)) {
    return { ...current, custom: current.custom.filter((row) => row.id !== rowId) };
  }
  if (!ROW_ID_RE.test(String(rowId || ''))) return current;
  const { [rowId]: _dropped, ...overrides } = current.overrides;
  return { ...current, overrides, removed: [...new Set([...current.removed, rowId])] };
}

export function newCustomExpenseId(now = Date.now(), random = Math.random()) {
  return `custom-${Math.trunc(now)}-${Math.floor(random * 1e6)}`;
}
