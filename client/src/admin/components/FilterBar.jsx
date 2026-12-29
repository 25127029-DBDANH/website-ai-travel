import { RotateCcw, Search, X } from 'lucide-react';
import { useId } from 'react';
import { cn } from '../../lib/cn.js';
import { useAdminI18n } from '../hooks/useAdminI18n.js';

export function FilterField({ label, htmlFor, children, className = '' }) {
  return (
    <div className={cn('flex min-w-0 flex-col gap-1', className)}>
      <label htmlFor={htmlFor} className="text-xs font-semibold text-vn-ink-2">
        {label}
      </label>
      {children}
    </div>
  );
}

export function FilterSearchInput({
  id: providedId,
  label,
  placeholder,
  value,
  onChange,
  className = ''
}) {
  const autoId = useId();
  const id = providedId || autoId;

  return (
    <FilterField label={label} htmlFor={id} className={cn('min-w-[200px] flex-1', className)}>
      <div className="relative flex items-center">
        <Search
          className="pointer-events-none absolute left-3 h-4 w-4 text-vn-muted"
          aria-hidden="true"
        />
        <input
          id={id}
          type="search"
          value={value}
          placeholder={placeholder}
          onChange={(event) => onChange(event.target.value)}
          className="[&::-webkit-search-cancel-button]:hidden min-h-[44px] w-full rounded-xl border border-vn-rule bg-vn-paper-hi py-2 pl-9 pr-9 text-base text-vn-ink placeholder:text-vn-muted transition-[border-color,box-shadow] duration-150 focus:border-vn-lacquer focus:outline-none focus:ring-2 focus:ring-vn-lacquer/20 sm:text-sm"
        />
        {value ? (
          <button
            type="button"
            onClick={() => onChange('')}
            aria-label="Clear"
            className="absolute right-1.5 grid h-8 w-8 place-items-center rounded-lg text-vn-muted transition-colors duration-150 hover:bg-vn-paper-2 hover:text-vn-ink"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        ) : null}
      </div>
    </FilterField>
  );
}

export function FilterSelect({
  id: providedId,
  label,
  value,
  onChange,
  options = [],
  className = ''
}) {
  const autoId = useId();
  const id = providedId || autoId;

  return (
    <FilterField label={label} htmlFor={id} className={cn('min-w-[140px]', className)}>
      <select
        id={id}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="min-h-[44px] w-full rounded-xl border border-vn-rule bg-vn-paper-hi px-3 py-2 text-base text-vn-ink transition-[border-color,box-shadow] duration-150 focus:border-vn-lacquer focus:outline-none focus:ring-2 focus:ring-vn-lacquer/20 sm:text-sm"
      >
        {options.map((opt) => (
          <option key={String(opt.value)} value={opt.value}>
            {opt.label}
          </option>
        ))}
      </select>
    </FilterField>
  );
}

export function FilterDateInput({ id: providedId, label, value, onChange, className = '' }) {
  const autoId = useId();
  const id = providedId || autoId;

  return (
    <FilterField label={label} htmlFor={id} className={cn('min-w-[148px]', className)}>
      <input
        id={id}
        type="date"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="min-h-[44px] w-full rounded-xl border border-vn-rule bg-vn-paper-hi px-3 py-2 text-base text-vn-ink transition-[border-color,box-shadow] duration-150 focus:border-vn-lacquer focus:outline-none focus:ring-2 focus:ring-vn-lacquer/20 sm:text-sm"
      />
    </FilterField>
  );
}

export default function FilterBar({
  children,
  hasActiveFilters = false,
  onReset = null,
  actions = null,
  className = ''
}) {
  const { ta } = useAdminI18n();

  return (
    <div
      className={cn(
        'rounded-2xl border border-vn-rule bg-vn-paper-hi p-4',
        className
      )}
    >
      <div className="flex flex-wrap items-end gap-3">
        {children}
        {hasActiveFilters && onReset ? (
          <button
            type="button"
            onClick={onReset}
            className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-vn-rule bg-vn-paper px-3.5 text-sm font-semibold text-vn-ink-2 transition-colors duration-150 hover:border-vn-ink-2 hover:text-vn-ink active:scale-[0.98]"
          >
            <RotateCcw className="h-4 w-4" aria-hidden="true" />
            <span>{ta('admin.resetFilters')}</span>
          </button>
        ) : null}
        {actions ? (
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {actions}
          </div>
        ) : null}
      </div>
    </div>
  );
}
