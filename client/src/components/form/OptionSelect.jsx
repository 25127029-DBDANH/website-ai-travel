import { Check } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { cn } from '../../lib/cn.js';
import { isImeComposing, stepOptionSelectKey } from '../../lib/tripWizardLogic.js';

export { stepOptionSelectKey };

function findFirstEnabled(options) {
  return options.findIndex((opt) => !opt?.disabled);
}

export default function OptionSelect({
  id,
  labelId,
  describedBy,
  invalid = false,
  options = [],
  value,
  onChange,
  placeholder = '',
  disabled = false,
  align = 'left',
  className = '',
  triggerClassName = '',
  menuClassName = '',
  dataSelect
}) {
  const baseId = useId();
  const rootRef = useRef(null);
  const buttonRef = useRef(null);
  const listboxRef = useRef(null);

  const selectedIndex = options.findIndex((item) => item.value === value);
  const currentOption = selectedIndex >= 0 ? options[selectedIndex] : null;

  const [open, setOpen] = useState(false);
  const [openUp, setOpenUp] = useState(false);
  const [activeIndex, setActiveIndex] = useState(() =>
    selectedIndex >= 0 ? selectedIndex : findFirstEnabled(options)
  );

  useEffect(() => {
    setActiveIndex(selectedIndex >= 0 ? selectedIndex : findFirstEnabled(options));
  }, [selectedIndex, options.length]);

  // Before paint: flip upward when space below is tight, and cap the height so the menu
  // never runs past the viewport bottom or under the sticky site header.
  useLayoutEffect(() => {
    const list = listboxRef.current;
    const rect = buttonRef.current?.getBoundingClientRect();
    if (!open || !list || !rect) return;
    const headerBottom = document.querySelector('header')?.getBoundingClientRect().bottom ?? 0;
    const spaceBelow = window.innerHeight - rect.bottom;
    const spaceAbove = rect.top - Math.max(0, headerBottom);
    const cssMax = parseFloat(getComputedStyle(list).maxHeight) || Infinity;
    const up = spaceBelow < Math.min(cssMax, list.scrollHeight) + 14 && spaceAbove > spaceBelow;
    setOpenUp(up);
    const height = Math.min(cssMax, Math.max(176, (up ? spaceAbove : spaceBelow) - 14));
    // Callers size the menu with `!max-h-*`, so the cap needs the same priority.
    list.style.setProperty('max-height', `${height}px`, 'important');
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;

    listboxRef.current?.focus({ preventScroll: true });

    const handleOutsidePointerDown = (event) => {
      if (!rootRef.current?.contains(event.target)) {
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', handleOutsidePointerDown);
    return () => {
      document.removeEventListener('pointerdown', handleOutsidePointerDown);
    };
  }, [open]);

  // Keep active option visible in long lists (e.g. 1..20 travelers) without scrolling the page.
  useEffect(() => {
    if (!open || activeIndex < 0) return;
    const activeEl = document.getElementById(`${baseId}-opt-${activeIndex}`);
    const list = listboxRef.current;
    if (!activeEl || !list) return;
    const top = activeEl.offsetTop - 6;
    const bottom = activeEl.offsetTop + activeEl.offsetHeight + 6;
    if (top < list.scrollTop) list.scrollTop = top;
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
  }, [open, activeIndex, baseId]);

  const closeAndRestoreFocus = () => {
    setOpen(false);
    buttonRef.current?.focus({ preventScroll: true });
  };

  const selectAtIndex = (index) => {
    const option = options[index];
    if (!option || option.disabled) return;
    onChange?.(option.value);
    closeAndRestoreFocus();
  };

  const handleKeyDown = (event) => {
    if (disabled || isImeComposing(event)) return;
    const step = stepOptionSelectKey(event.key, {
      open,
      activeIndex,
      selectedIndex,
      options
    });
    if (step.preventDefault) {
      event.preventDefault();
    }
    if (step.action === 'open') {
      setActiveIndex(step.nextIndex);
      setOpen(true);
    } else if (step.action === 'move') {
      setActiveIndex(step.nextIndex);
    } else if (step.action === 'select') {
      event.stopPropagation();
      selectAtIndex(step.nextIndex);
    } else if (step.action === 'close') {
      event.stopPropagation();
      closeAndRestoreFocus();
    } else if (step.action === 'dismiss') {
      setOpen(false);
    }
  };

  const listboxId = `${baseId}-listbox`;
  const valueId = `${baseId}-value`;
  const TriggerIcon = currentOption?.icon || null;

  return (
    <div
      ref={rootRef}
      data-option-select={dataSelect || 'true'}
      data-open={open ? 'true' : 'false'}
      className={cn('relative min-w-0', className)}
    >
      <button
        ref={buttonRef}
        id={id}
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-labelledby={labelId ? `${labelId} ${valueId}` : undefined}
        aria-describedby={describedBy}
        aria-invalid={invalid || undefined}
        onClick={() => {
          if (disabled) return;
          if (open) {
            setOpen(false);
          } else {
            setActiveIndex(selectedIndex >= 0 ? selectedIndex : findFirstEnabled(options));
            setOpen(true);
          }
        }}
        onKeyDown={handleKeyDown}
        className={cn(
          'flex min-h-11 w-full touch-manipulation select-none items-center justify-between gap-2.5 rounded-xl border bg-vn-paper-hi px-3.5 py-2.5 text-left text-sm font-semibold text-vn-ink transition-[background-color,border-color,color,transform] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-vn-lacquer focus-visible:ring-offset-2 active:scale-[0.99] disabled:cursor-not-allowed disabled:bg-vn-paper disabled:text-vn-muted',
          invalid ? 'border-rose-400' : 'border-vn-rule [@media(hover:hover)_and_(pointer:fine)]:hover:border-vn-lacquer-soft',
          triggerClassName
        )}
      >
        <span className="inline-flex min-w-0 flex-1 items-center gap-2.5">
          {TriggerIcon ? (
            <TriggerIcon className="h-4 w-4 shrink-0 text-vn-lacquer-deep" aria-hidden="true" />
          ) : currentOption?.symbol ? (
            <span aria-hidden="true" className="shrink-0 font-semibold text-vn-lacquer-deep">
              {currentOption.symbol}
            </span>
          ) : null}
          <span id={valueId} className="truncate">
            {currentOption ? currentOption.triggerLabel || currentOption.label : placeholder}
          </span>
          {currentOption?.badge ? (
            <span className="shrink-0 rounded-full border border-emerald-200 bg-emerald-50 px-1.5 py-px text-xs font-semibold text-emerald-800">
              {currentOption.badge}
            </span>
          ) : null}
        </span>
        <span
          aria-hidden="true"
          className={cn(
            'shrink-0 text-xs leading-none text-vn-muted transition-transform duration-150',
            open && 'rotate-180 text-vn-lacquer-deep'
          )}
        >
          ▾
        </span>
      </button>

      {open ? (
        <ul
          ref={listboxRef}
          id={listboxId}
          role="listbox"
          tabIndex={-1}
          data-lenis-prevent
          aria-labelledby={labelId}
          aria-activedescendant={activeIndex >= 0 ? `${baseId}-opt-${activeIndex}` : undefined}
          onKeyDown={handleKeyDown}
          className={cn(
            'scrollbar-visible absolute z-50 m-0 max-h-64 w-full list-none overflow-y-auto overscroll-contain rounded-2xl border border-vn-rule bg-vn-paper-hi p-1.5 shadow-xl focus:outline-none',
            openUp ? 'bottom-full mb-1.5' : 'top-full mt-1.5',
            align === 'right' ? 'right-0' : 'left-0',
            menuClassName
          )}
        >
          {options.map((option, index) => {
            const isSelected = option.value === value;
            const isActive = index === activeIndex;
            const OptIcon = option.icon || null;
            return (
              <li
                key={String(option.value)}
                id={`${baseId}-opt-${index}`}
                role="option"
                aria-selected={isSelected}
                aria-disabled={option.disabled || undefined}
                onPointerEnter={() => {
                  if (!option.disabled) setActiveIndex(index);
                }}
                onClick={() => selectAtIndex(index)}
                className={cn(
                  'flex min-h-11 select-none items-center justify-between gap-2.5 rounded-xl px-3 py-2 text-sm font-semibold transition-colors duration-100',
                  option.disabled ? 'cursor-not-allowed text-vn-muted opacity-55' : 'cursor-pointer',
                  isSelected
                    ? 'bg-vn-lacquer/10 font-semibold text-vn-lacquer-deep'
                    : !option.disabled && 'text-vn-ink',
                  isActive && !isSelected && !option.disabled && 'bg-vn-paper-2/80',
                  isActive && isSelected && 'ring-1 ring-vn-lacquer-soft'
                )}
              >
                <span className="inline-flex min-w-0 flex-1 items-center gap-2.5">
                  {OptIcon ? (
                    <OptIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
                  ) : option.symbol ? (
                    <span aria-hidden="true" className="w-6 shrink-0 text-center text-xs font-semibold text-vn-ink-2">
                      {option.symbol}
                    </span>
                  ) : null}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{option.label}</span>
                    {option.description ? (
                      <span className="block truncate text-xs font-normal text-vn-ink-2">
                        {option.description}
                      </span>
                    ) : null}
                  </span>
                </span>
                <span className="inline-flex shrink-0 items-center gap-1.5">
                  {option.badge ? (
                    <span className="rounded-full border border-emerald-200 bg-emerald-50 px-1.5 py-px text-xs font-semibold text-emerald-800">
                      {option.badge}
                    </span>
                  ) : null}
                  {isSelected ? (
                    <Check className="h-4 w-4 shrink-0 text-vn-lacquer-deep" strokeWidth={2.75} aria-hidden="true" />
                  ) : null}
                </span>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
