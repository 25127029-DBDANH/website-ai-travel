import { Calendar } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { cn } from '../../lib/cn.js';
import {
  formatTypedDate,
  joinDescribedBy,
  parseIsoDateUtc,
  parseTypedDate,
  parseTypedTime
} from '../../lib/dateTimeInput.js';
import { isImeComposing } from '../../lib/tripWizardLogic.js';

const INVALID_CLASS = 'border-rose-400 focus:border-rose-500 focus:ring-rose-100';

function formatCanonical(mode, value) {
  if (!value) return '';
  if (mode === 'date') return formatTypedDate(value) || value;
  return value;
}

export default function TypedDateTimeInput({
  mode = 'time',
  id,
  value = '',
  onValueChange,
  onErrorChange,
  clearVersion = 0,
  today,
  min,
  max,
  calendarLabel,
  invalid = false,
  describedBy,
  placeholder,
  className,
  onBlur,
  onKeyDown,
  ...rest
}) {
  const [draft, setDraft] = useState(() => formatCanonical(mode, value));
  const [localError, setLocalError] = useState(null);
  const localErrorRef = useRef(null);
  const lastSyncedValueRef = useRef(value);
  const lastClearVersionRef = useRef(clearVersion);
  const onErrorChangeRef = useRef(onErrorChange);
  const inputRef = useRef(null);
  const pickerRef = useRef(null);

  useEffect(() => {
    onErrorChangeRef.current = onErrorChange;
  }, [onErrorChange]);

  useEffect(() => {
    const clearTriggered = clearVersion !== lastClearVersionRef.current;
    const externalValueChanged = value !== lastSyncedValueRef.current;
    if (!clearTriggered && !externalValueChanged) return;
    lastClearVersionRef.current = clearVersion;
    lastSyncedValueRef.current = value;
    setDraft(formatCanonical(mode, value));
    if (localErrorRef.current !== null) {
      localErrorRef.current = null;
      setLocalError(null);
      onErrorChangeRef.current?.(null);
    }
  }, [clearVersion, mode, value]);

  const updateLocalError = (next) => {
    const normalized = next || null;
    if (localErrorRef.current === normalized) return;
    localErrorRef.current = normalized;
    setLocalError(normalized);
    onErrorChangeRef.current?.(normalized);
  };

  const emitValue = (nextValue) => {
    if (lastSyncedValueRef.current === nextValue && value === nextValue) return;
    lastSyncedValueRef.current = nextValue;
    onValueChange?.(nextValue);
  };

  const parseInput = (raw) =>
    mode === 'date' ? parseTypedDate(raw, { today, min, max }) : parseTypedTime(raw);

  const handleChange = (event) => {
    const nextDraft = event.target.value;
    setDraft(nextDraft);

    const parsed = parseInput(nextDraft);
    if (parsed.ok) {
      updateLocalError(null);
      emitValue(parsed.value);
    }
  };

  const commitDraft = () => {
    const parsed = parseInput(draft);
    if (parsed.ok) {
      updateLocalError(null);
      setDraft(parsed.formatted);
      emitValue(parsed.value);
    } else {
      updateLocalError(parsed.error);
      emitValue('');
    }
  };

  const handleBlur = (event) => {
    commitDraft();
    onBlur?.(event);
  };

  const handleKeyDown = (event) => {
    if (event.key === 'Enter') {
      if (isImeComposing(event)) {
        onKeyDown?.(event);
        return;
      }
      event.preventDefault();
      commitDraft();
    }
    onKeyDown?.(event);
  };

  const openCalendarPicker = () => {
    const picker = pickerRef.current;
    if (picker && typeof picker.showPicker === 'function') {
      try {
        picker.showPicker();
        return;
      } catch {
        // Fallback below when showPicker is blocked or unsupported.
      }
    }
    inputRef.current?.focus();
  };

  const handlePickerChange = (event) => {
    const iso = event.target.value;
    const formatted = iso ? formatTypedDate(iso) : '';
    setDraft(formatted);
    updateLocalError(null);
    emitValue(iso);
  };

  const isInvalid = Boolean(invalid || localError);
  const ariaDescribedBy = joinDescribedBy(describedBy);

  const inputProps = {
    ...rest,
    ref: inputRef,
    id,
    type: 'text',
    autoComplete: 'off',
    autoCorrect: 'off',
    autoCapitalize: 'none',
    spellCheck: false,
    'data-skip-enter': 'true',
    value: draft,
    placeholder,
    'aria-invalid': isInvalid || undefined,
    'aria-describedby': ariaDescribedBy,
    onChange: handleChange,
    onBlur: handleBlur,
    onKeyDown: handleKeyDown
  };

  if (mode === 'date') {
    const pickerValue = parseIsoDateUtc(value) ? value : '';
    return (
      <div className="relative flex items-stretch gap-2">
        <input
          {...inputProps}
          className={cn(className, 'min-w-0 flex-1', isInvalid && INVALID_CLASS)}
        />
        <button
          type="button"
          onClick={openCalendarPicker}
          aria-label={calendarLabel}
          className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-xl border border-vn-rule bg-vn-paper-hi text-vn-ink-2 transition-colors hover:border-vn-lacquer-soft hover:text-vn-ink disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Calendar className="h-4 w-4" aria-hidden="true" />
        </button>
        <input
          ref={pickerRef}
          type="date"
          tabIndex={-1}
          aria-hidden="true"
          min={min}
          max={max}
          value={pickerValue}
          onChange={handlePickerChange}
          className="pointer-events-none absolute bottom-0 right-0 h-px w-px opacity-0"
        />
      </div>
    );
  }

  return <input {...inputProps} className={cn(className, isInvalid && INVALID_CLASS)} />;
}
