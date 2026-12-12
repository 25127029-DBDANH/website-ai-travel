import { cn } from '../../lib/cn.js';

export default function StatTile({
  label,
  value,
  subtext = null,
  icon: Icon = null,
  loading = false,
  className = ''
}) {
  return (
    <div
      className={cn(
        'rounded-2xl border border-vn-rule bg-vn-paper-hi p-5',
        className
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <p className="text-xs font-semibold uppercase tracking-[0.08em] text-vn-muted">
          {label}
        </p>
        {Icon ? (
          <span
            className="grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-vn-rule bg-vn-paper text-vn-ink-2"
            aria-hidden="true"
          >
            <Icon className="h-4 w-4" />
          </span>
        ) : null}
      </div>

      {loading ? (
        <div className="mt-3 space-y-2" aria-hidden="true">
          <div className="h-8 w-28 rounded-lg bg-vn-paper-2 motion-safe:animate-pulse" />
          <div className="h-4 w-36 rounded bg-vn-paper-2 motion-safe:animate-pulse" />
        </div>
      ) : (
        <>
          <p className="mt-2 font-display text-2xl font-extrabold tabular-nums tracking-tight text-vn-ink sm:text-[26px]">
            {value}
          </p>
          {subtext ? (
            <div className="mt-1.5 text-xs font-medium text-vn-ink-2">
              {subtext}
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
