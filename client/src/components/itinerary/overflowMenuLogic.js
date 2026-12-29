/**
 * Pure keyboard navigation helpers for OverflowMenu.
 * Kept framework-free so menu navigation can be unit tested directly with node:test.
 */

export function getEnabledIndices(items = []) {
  const indices = [];
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (item && !item.disabled && !item.type) {
      indices.push(i);
    }
  }
  return indices;
}

/**
 * Splits a flat item list at each { type: 'heading' } so the menu can render named groups.
 * Every entry keeps its index in the flat list, which keyboard navigation uses.
 */
export function groupMenuItems(items = []) {
  const groups = [{ heading: null, entries: [] }];
  items.forEach((item, index) => {
    if (item.type === 'heading') groups.push({ heading: item, entries: [] });
    else groups[groups.length - 1].entries.push({ item, index });
  });
  return groups.filter((group) => group.heading || group.entries.length > 0);
}

/** Pixels to move a menu sideways so it stays inside `bounds`. The left edge wins. */
export function menuShift({ left, right }, bounds, margin = 8) {
  const minLeft = bounds.left + margin;
  const overflow = Math.max(0, right - (bounds.right - margin));
  return Math.max(minLeft - left, -overflow) || 0;
}

export function getNextMenuIndex(items = [], currentIndex = -1, direction = 'next') {
  const enabled = getEnabledIndices(items);
  if (enabled.length === 0) return -1;

  if (direction === 'first') return enabled[0];
  if (direction === 'last') return enabled[enabled.length - 1];

  const pos = enabled.indexOf(currentIndex);
  if (direction === 'next') {
    if (pos === -1) return enabled[0];
    return enabled[(pos + 1) % enabled.length];
  }

  if (direction === 'prev') {
    if (pos === -1) return enabled[enabled.length - 1];
    return enabled[(pos - 1 + enabled.length) % enabled.length];
  }

  return enabled[0];
}

export function resolveTriggerKeyAction(key, isOpen) {
  if (key === 'Escape' && isOpen) return 'close-focus-trigger';
  if (key === 'ArrowDown') return isOpen ? 'focus-first' : 'open-first';
  if (key === 'ArrowUp') return isOpen ? 'focus-last' : 'open-last';
  if (key === 'Enter' || key === ' ') return isOpen ? 'close-focus-trigger' : 'open-first';
  return null;
}

export function resolveMenuKeyAction(key) {
  switch (key) {
    case 'ArrowDown':
      return 'move-next';
    case 'ArrowUp':
      return 'move-prev';
    case 'Home':
      return 'move-first';
    case 'End':
      return 'move-last';
    case 'Escape':
      return 'close-focus-trigger';
    case 'Tab':
      return 'close';
    default:
      return null;
  }
}
