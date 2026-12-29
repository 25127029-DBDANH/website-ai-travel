import { MoreHorizontal } from 'lucide-react';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { cn } from '../../lib/cn.js';
import {
  getNextMenuIndex,
  groupMenuItems,
  menuShift,
  resolveMenuKeyAction,
  resolveTriggerKeyAction
} from './overflowMenuLogic.js';

export default function OverflowMenu({
  items = [],
  label = 'Thao tác khác',
  triggerLabel,
  triggerIcon: TriggerIcon = MoreHorizontal,
  align = 'right',
  indicator = false,
  disabled = false,
  buttonClassName,
  menuClassName
}) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const menuId = useId();
  const rootRef = useRef(null);
  const triggerRef = useRef(null);
  const itemRefs = useRef([]);
  const menuRef = useRef(null);
  const [shift, setShift] = useState(0);

  const visibleItems = items.filter(Boolean);

  const closeMenu = useCallback((restoreFocus = false) => {
    setOpen(false);
    setActiveIndex(-1);
    if (restoreFocus) {
      triggerRef.current?.focus();
    }
  }, []);

  const openMenu = useCallback(
    (direction = 'first') => {
      const next = getNextMenuIndex(visibleItems, -1, direction);
      setOpen(true);
      setActiveIndex(next);
    },
    [visibleItems]
  );

  // Move DOM focus to active menu item whenever menu opens or activeIndex changes
  useEffect(() => {
    if (!open || activeIndex < 0) return;
    const node = itemRefs.current[activeIndex];
    if (node && typeof node.focus === 'function') {
      node.focus();
    }
  }, [open, activeIndex]);

  // Near a screen edge (or a card that clips its content) the menu would be cut: slide it back in.
  useLayoutEffect(() => {
    if (!open || !menuRef.current) return;
    let clip = rootRef.current?.parentElement;
    while (clip && getComputedStyle(clip).overflowX === 'visible') clip = clip.parentElement;
    const bounds = (clip || document.documentElement).getBoundingClientRect();
    setShift((current) => {
      const { left, right } = menuRef.current.getBoundingClientRect();
      return menuShift({ left: left - current, right: right - current }, bounds);
    });
  }, [open]);

  // Close when clicking outside
  useEffect(() => {
    if (!open) return undefined;
    const handlePointerDown = (event) => {
      if (rootRef.current && !rootRef.current.contains(event.target)) {
        closeMenu(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('touchstart', handlePointerDown, { passive: true });
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('touchstart', handlePointerDown);
    };
  }, [open, closeMenu]);

  if (visibleItems.length === 0) return null;

  const handleTriggerClick = (event) => {
    event.stopPropagation();
    if (disabled) return;
    if (open) {
      closeMenu(false);
    } else {
      openMenu('first');
    }
  };

  const handleTriggerKeyDown = (event) => {
    const action = resolveTriggerKeyAction(event.key, open);
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();

    if (action === 'open-first' || action === 'focus-first') {
      openMenu('first');
    } else if (action === 'open-last' || action === 'focus-last') {
      openMenu('last');
    } else if (action === 'close-focus-trigger') {
      closeMenu(true);
    }
  };

  const handleMenuKeyDown = (event) => {
    const action = resolveMenuKeyAction(event.key);
    if (!action) return;

    if (action === 'close') {
      closeMenu(false);
      return;
    }

    event.preventDefault();
    event.stopPropagation();

    if (action === 'close-focus-trigger') {
      closeMenu(true);
      return;
    }

    const directionMap = {
      'move-next': 'next',
      'move-prev': 'prev',
      'move-first': 'first',
      'move-last': 'last'
    };
    const nextIndex = getNextMenuIndex(visibleItems, activeIndex, directionMap[action]);
    if (nextIndex >= 0) setActiveIndex(nextIndex);
  };

  const handleItemSelect = (event, item) => {
    event.stopPropagation();
    if (item.disabled) return;
    closeMenu(true);
    item.onSelect?.(event);
  };

  const renderEntry = ({ item, index }) => {
    if (item.type === 'divider') {
      return (
        <div
          key={item.id || `divider-${index}`}
          role="separator"
          className="my-1 border-t border-vn-rule/70"
        />
      );
    }

    const Icon = item.icon;
    const sharedClasses = cn(
      'flex w-full items-center justify-between gap-2.5 rounded-xl px-2.5 py-2 text-left text-xs font-semibold transition-colors duration-150 focus:outline-none focus-visible:bg-vn-paper',
      item.disabled
        ? 'cursor-not-allowed text-vn-muted/50'
        : item.tone === 'danger'
        ? 'text-rose-700 hover:bg-rose-50 focus-visible:bg-rose-50'
        : item.active
        ? 'bg-vn-lacquer/10 text-vn-lacquer-deep hover:bg-vn-lacquer/15'
        : 'text-vn-ink-2 hover:bg-vn-paper hover:text-vn-ink'
    );

    const content = (
      <>
        <span className="flex min-w-0 items-center gap-2">
          {Icon ? (
            <Icon
              className={cn(
                'h-4 w-4 shrink-0',
                item.disabled
                  ? 'text-vn-rule'
                  : item.tone === 'danger'
                  ? 'text-rose-600'
                  : item.active
                  ? 'text-vn-lacquer'
                  : 'text-vn-muted'
              )}
              aria-hidden="true"
            />
          ) : null}
          <span className="min-w-0">
            <span id={`${menuId}-${index}-label`} className="block truncate">{item.label}</span>
            {item.description ? (
              <span
                id={`${menuId}-${index}-description`}
                className={cn('mt-0.5 block text-[11px] font-normal leading-snug', !item.disabled && 'text-vn-muted')}
              >
                {item.description}
              </span>
            ) : null}
          </span>
        </span>
        {item.badge ? (
          <span
            id={`${menuId}-${index}-badge`}
            className={cn(
              'shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-bold',
              item.active
                ? 'bg-vn-lacquer text-white'
                : 'bg-vn-paper-2 text-vn-ink-2'
            )}
          >
            {item.badge}
          </span>
        ) : null}
      </>
    );

    // The name stays the label (and badge); the sentence below it is read as a description.
    const names = item.description
      ? {
          'aria-labelledby': [`${menuId}-${index}-label`, item.badge && `${menuId}-${index}-badge`].filter(Boolean).join(' '),
          'aria-describedby': `${menuId}-${index}-description`
        }
      : null;

    if (item.href && !item.disabled) {
      return (
        <a
          key={item.id || item.label}
          ref={(node) => {
            itemRefs.current[index] = node;
          }}
          role="menuitem"
          {...names}
          tabIndex={-1}
          href={item.href}
          target="_blank"
          rel="noopener noreferrer"
          onClick={() => closeMenu(true)}
          onMouseEnter={() => setActiveIndex(index)}
          className={sharedClasses}
        >
          {content}
        </a>
      );
    }

    return (
      <button
        key={item.id || item.label}
        ref={(node) => {
          itemRefs.current[index] = node;
        }}
        type="button"
        role="menuitem"
        {...names}
        tabIndex={-1}
        disabled={Boolean(item.disabled)}
        aria-disabled={item.disabled || undefined}
        onClick={(event) => handleItemSelect(event, item)}
        onMouseEnter={() => !item.disabled && setActiveIndex(index)}
        className={sharedClasses}
      >
        {content}
      </button>
    );
  };

  return (
    <div ref={rootRef} className="relative inline-flex">
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        title={label}
        onClick={handleTriggerClick}
        onKeyDown={handleTriggerKeyDown}
        className={cn(
          'relative inline-flex min-h-9 min-w-9 items-center justify-center gap-1.5 rounded-xl border border-vn-rule bg-vn-paper-hi px-2.5 py-1.5 text-xs font-semibold text-vn-ink-2 transition-[background-color,border-color,color,transform] duration-150 ease-out-strong hover:border-vn-ink-2 hover:bg-vn-paper hover:text-vn-ink active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-50',
          open && 'border-vn-lacquer-soft bg-vn-lacquer/10 text-vn-lacquer-deep',
          buttonClassName
        )}
      >
        <TriggerIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
        {triggerLabel ? <span>{triggerLabel}</span> : null}
        {indicator ? (
          <span
            aria-hidden="true"
            className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-vn-lacquer ring-2 ring-vn-paper-hi"
          />
        ) : null}
      </button>

      {open ? (
        <div
          id={menuId}
          ref={menuRef}
          role="menu"
          aria-label={label}
          onKeyDown={handleMenuKeyDown}
          onClick={(event) => event.stopPropagation()}
          style={shift ? { transform: `translateX(${shift}px)` } : undefined}
          className={cn(
            'absolute top-full z-40 mt-1.5 max-h-[min(70dvh,26rem)] min-w-[216px] max-w-[calc(100vw-2rem)] overflow-y-auto rounded-2xl border border-vn-rule bg-vn-paper-hi p-1.5 shadow-lift',
            align === 'left' ? 'left-0' : 'right-0',
            menuClassName
          )}
        >
          {groupMenuItems(visibleItems).map((group, groupIndex) =>
            group.heading ? (
              <div
                key={group.heading.id}
                role="group"
                aria-labelledby={`${menuId}-${group.heading.id}`}
                className={cn(groupIndex > 0 && 'mt-1 border-t border-vn-rule/70 pt-1')}
              >
                <p id={`${menuId}-${group.heading.id}`} className="px-2.5 pb-1 pt-1.5 text-[11px] font-bold text-vn-muted">
                  {group.heading.label}
                </p>
                {group.entries.map(renderEntry)}
              </div>
            ) : (
              group.entries.map(renderEntry)
            )
          )}
        </div>
      ) : null}
    </div>
  );
}
