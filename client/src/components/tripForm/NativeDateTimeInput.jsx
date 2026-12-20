import { cn } from '../../lib/cn.js';
import {
  isBadDateTimeInput,
  joinDescribedBy,
  nextBadInputState
} from '../../lib/dateTimeInput.js';

const INVALID_CLASS = 'border-rose-400 focus:border-rose-500 focus:ring-rose-100';

export default function NativeDateTimeInput({
  type = 'time',
  badInput = false,
  onBadInputChange,
  invalid = false,
  describedBy,
  badInputErrorId,
  className,
  onBlur,
  onInput,
  onChange,
  onKeyUp,
  ...rest
}) {
  const syncBadInput = (eventType, input) => {
    if (!onBadInputChange) return;
    const next = nextBadInputState(badInput, eventType, isBadDateTimeInput(input));
    if (next !== Boolean(badInput)) onBadInputChange(next);
  };

  const isInvalid = Boolean(invalid || badInput);
  const ariaDescribedBy = joinDescribedBy(badInput ? badInputErrorId : null, describedBy);

  return (
    <input
      {...rest}
      type={type}
      aria-invalid={isInvalid || undefined}
      aria-describedby={ariaDescribedBy}
      className={cn(className, isInvalid && INVALID_CLASS)}
      onBlur={(event) => {
        syncBadInput('blur', event.currentTarget);
        onBlur?.(event);
      }}
      onInput={(event) => {
        syncBadInput('input', event.currentTarget);
        onInput?.(event);
      }}
      onChange={(event) => {
        syncBadInput('change', event.currentTarget);
        onChange?.(event);
      }}
      onKeyUp={(event) => {
        syncBadInput('keyup', event.currentTarget);
        onKeyUp?.(event);
      }}
    />
  );
}
