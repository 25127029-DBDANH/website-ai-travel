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
