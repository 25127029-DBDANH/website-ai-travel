import { Check } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { LANGUAGE_OPTIONS, useI18n } from '../i18n/I18nContext.jsx';
import { stepLanguageListboxKey } from '../i18n/localeTag.js';
import { cn } from '../lib/cn.js';

export { stepLanguageListboxKey };

export function FlagIcon({ code, className = '' }) {
  const baseClass = cn(
    'inline-block h-3.5 w-5 shrink-0 rounded-[2px] ring-1 ring-black/15',
    className
  );
  switch (code) {
    case 'vi':
      return (
        <svg viewBox="0 0 24 16" aria-hidden="true" focusable="false" className={baseClass}>
          <rect width="24" height="16" fill="#DA251D" />
          <polygon
            fill="#FFFF00"
            points="12,3.2 13.12,6.65 16.75,6.65 13.81,8.78 14.94,12.24 12,10.1 9.06,12.24 10.19,8.78 7.25,6.65 10.88,6.65"
          />
        </svg>
      );
    case 'en':
      return (
        <svg viewBox="0 0 24 16" aria-hidden="true" focusable="false" className={baseClass}>
          <rect width="24" height="16" fill="#012169" />
          <path d="M0,0 L24,16 M24,0 L0,16" stroke="#FFFFFF" strokeWidth="3.2" />
          <path d="M0,0 L24,16 M24,0 L0,16" stroke="#C8102E" strokeWidth="1.6" />
          <path d="M12,0 V16 M0,8 H24" stroke="#FFFFFF" strokeWidth="5.2" />
          <path d="M12,0 V16 M0,8 H24" stroke="#C8102E" strokeWidth="3" />
        </svg>
      );
    case 'zh':
      return (
        <svg viewBox="0 0 24 16" aria-hidden="true" focusable="false" className={baseClass}>
          <rect width="24" height="16" fill="#DE2910" />
          <polygon
            fill="#FFDE00"
            points="4.8,2.2 5.48,4.3 7.68,4.3 5.9,5.6 6.58,7.7 4.8,6.4 3.02,7.7 3.7,5.6 1.92,4.3 4.12,4.3"
          />
          <circle cx="9.6" cy="2.1" r="0.72" fill="#FFDE00" />
          <circle cx="11.2" cy="3.7" r="0.72" fill="#FFDE00" />
          <circle cx="11.2" cy="5.9" r="0.72" fill="#FFDE00" />
          <circle cx="9.6" cy="7.5" r="0.72" fill="#FFDE00" />
        </svg>
      );
    case 'ko':
      return (
        <svg viewBox="0 0 24 16" aria-hidden="true" focusable="false" className={baseClass}>
          <rect width="24" height="16" fill="#FFFFFF" />
          <circle cx="12" cy="8" r="3.6" fill="#CD2E3A" />
          <path d="M8.4,8 A3.6,3.6 0 0,0 15.6,8 A1.8,1.8 0 0,1 12,8 A1.8,1.8 0 0,0 8.4,8 Z" fill="#0047A0" />
          <circle cx="10.2" cy="8" r="1.8" fill="#CD2E3A" />
          <g stroke="#111111" strokeWidth="0.85" strokeLinecap="round">
            <path d="M4.6,3.4 L6.4,2.1 M5.1,4.2 L6.9,2.9 M5.6,5.0 L7.4,3.7" />
            <path d="M17.6,2.1 L19.4,3.4 M17.1,2.9 L18.9,4.2 M16.6,3.7 L18.4,5.0" />
            <path d="M4.6,12.6 L6.4,13.9 M5.1,11.8 L6.9,13.1 M5.6,11.0 L7.4,12.3" />
            <path d="M17.6,13.9 L19.4,12.6 M17.1,13.1 L18.9,11.8 M16.6,12.3 L18.4,11.0" />
          </g>
        </svg>
      );
    case 'ja':
      return (
        <svg viewBox="0 0 24 16" aria-hidden="true" focusable="false" className={baseClass}>
          <rect width="24" height="16" fill="#FFFFFF" />
          <circle cx="12" cy="8" r="4.2" fill="#BC002D" />
        </svg>
      );
    default:
      return null;
  }
}

export default function LanguageSelect({
  variant = 'field',
  labelId,
  className = '',
  onEscapeClose
}) {
  const { lang, setLang, t } = useI18n();
  const baseId = useId();
  const rootRef = useRef(null);
  const buttonRef = useRef(null);
  const listboxRef = useRef(null);

  const selectedIndex = Math.max(
    0,
    LANGUAGE_OPTIONS.findIndex((item) => item.code === lang)
  );
  const currentOption = LANGUAGE_OPTIONS[selectedIndex] || LANGUAGE_OPTIONS[0];

  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(selectedIndex);

  useEffect(() => {
    setActiveIndex(selectedIndex);
  }, [selectedIndex]);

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

  const closeAndRestoreFocus = () => {
    setOpen(false);
    buttonRef.current?.focus({ preventScroll: true });
  };

  const selectAtIndex = (index) => {
    const option = LANGUAGE_OPTIONS[index];
    if (!option) return;
    setLang(option.code);
    closeAndRestoreFocus();
  };

  const handleKeyDown = (event) => {
    if (event.nativeEvent?.isComposing || event.isComposing || event.keyCode === 229) return;
    const step = stepLanguageListboxKey(event.key, {
      open,
      activeIndex,
      selectedIndex,
      count: LANGUAGE_OPTIONS.length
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
      onEscapeClose?.();
      closeAndRestoreFocus();
    } else if (step.action === 'dismiss') {
      setOpen(false);
    }
  };

  const listboxId = `${baseId}-listbox`;
  const valueId = `${baseId}-value`;
  const srLabelId = `${baseId}-sr-label`;
  const resolvedLabelId = labelId || srLabelId;
  const isHeader = variant === 'header';

  return (
    <div
      ref={rootRef}
      data-language-select={variant}
      data-open={open ? 'true' : 'false'}
      className={cn('relative min-w-0', isHeader ? 'inline-block' : 'w-full', className)}
    >
      {!labelId ? (
        <span id={srLabelId} className="sr-only">
          {t('quick.language')}
        </span>
      ) : null}

      <button
        ref={buttonRef}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-labelledby={`${resolvedLabelId} ${valueId}`}
        onClick={() => {
          if (open) {
            setOpen(false);
          } else {
            setActiveIndex(selectedIndex);
            setOpen(true);
          }
        }}
        onKeyDown={handleKeyDown}
        className={cn(
          'touch-manipulation select-none transition-[background-color,border-color,color,transform] duration-150 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-vn-lacquer active:scale-[0.99]',
          isHeader
            ? 'inline-flex min-h-[44px] min-w-[44px] max-w-[168px] items-center justify-between gap-1.5 rounded-full border border-vn-rule bg-vn-paper-hi px-3 text-xs font-semibold text-vn-ink [@media(hover:hover)_and_(pointer:fine)]:hover:border-vn-ink-2'
            : 'flex min-h-[44px] w-full items-center justify-between gap-2.5 rounded-xl border border-vn-rule bg-vn-paper-hi px-3.5 py-2 text-sm font-semibold text-vn-ink [@media(hover:hover)_and_(pointer:fine)]:hover:border-vn-ink-2'
        )}
      >
        <span className="inline-flex min-w-0 items-center gap-2">
          <FlagIcon code={currentOption.code} />
          <span id={valueId} className="truncate" lang={currentOption.htmlLang}>
            {currentOption.label}
          </span>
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
          aria-labelledby={resolvedLabelId}
          aria-activedescendant={`${baseId}-opt-${LANGUAGE_OPTIONS[activeIndex]?.code || currentOption.code}`}
          onKeyDown={handleKeyDown}
          className={cn(
            'z-50 m-0 list-none overflow-hidden rounded-2xl border border-vn-rule bg-vn-paper-hi p-1.5 shadow-xl focus:outline-none',
            isHeader
              ? 'absolute right-0 top-full mt-1.5 w-48 max-w-[calc(100vw-1.5rem)]'
              : 'mt-1.5 w-full'
          )}
        >
          {LANGUAGE_OPTIONS.map((option, index) => {
            const isSelected = option.code === lang;
            const isActive = index === activeIndex;
            return (
              <li
                key={option.code}
                id={`${baseId}-opt-${option.code}`}
                role="option"
                lang={option.htmlLang}
                aria-selected={isSelected}
                onPointerEnter={() => setActiveIndex(index)}
                onClick={() => selectAtIndex(index)}
                className={cn(
                  'flex min-h-[44px] cursor-pointer select-none items-center justify-between gap-2.5 rounded-xl px-3 py-2 text-sm font-semibold transition-colors duration-100',
                  isSelected
                    ? 'bg-vn-lacquer/10 font-semibold text-vn-lacquer-deep'
                    : 'text-vn-ink',
                  isActive && !isSelected && 'bg-vn-paper-2/80',
                  isActive && isSelected && 'ring-1 ring-vn-lacquer-soft'
                )}
              >
                <span className="inline-flex min-w-0 items-center gap-2.5">
                  <FlagIcon code={option.code} />
                  <span className="truncate">{option.label}</span>
                </span>
                {isSelected ? (
                  <Check className="h-4 w-4 shrink-0 text-vn-lacquer-deep" strokeWidth={2.75} aria-hidden="true" />
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
