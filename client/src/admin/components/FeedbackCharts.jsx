import { ISSUE_CODES } from '../../lib/feedback.js';
import { useFeedbackText } from '../../components/feedback/useFeedbackText.js';
import { cn } from '../../lib/cn.js';
import { useAdminI18n } from '../hooks/useAdminI18n.js';
import { formatAdminNumber, formatAdminPercent } from '../lib/adminFormat.js';
import { ChartCard } from './OverviewCharts.jsx';

/** Horizontal bars where every row is also a filter for the table below. */
function FilterBars({ rows, base, selected, onSelect, labelWidth = '7.5rem' }) {
  const { ta, lang } = useAdminI18n();
  const max = Math.max(1, ...rows.map((row) => row.count));
  return (
    <ul className="m-0 list-none space-y-1 p-0">
      {rows.map((row) => (
        <li key={row.id}>
          <button
            type="button"
            aria-pressed={selected === row.id}
            onClick={() => onSelect(selected === row.id ? '' : row.id)}
            style={{ gridTemplateColumns: `${labelWidth} minmax(0, 1fr) auto` }}
            className={cn(
              'grid min-h-[44px] w-full items-center gap-3 rounded-xl border px-2 py-1 text-left text-sm transition-colors duration-150',
              selected === row.id
                ? 'border-vn-lacquer bg-vn-lacquer/10'
                : 'border-transparent hover:border-vn-rule hover:bg-vn-paper'
            )}
          >
            <span className="font-medium leading-snug text-vn-ink">{row.label}</span>
            <span className="h-3 overflow-hidden rounded-sm bg-vn-paper-2" aria-hidden="true">
              <span className="block h-full rounded-sm bg-vn-jade" style={{ width: `${(row.count / max) * 100}%` }} />
            </span>
            <span className="min-w-[4.5rem] text-right tabular-nums text-vn-ink">
              <span aria-hidden="true">
                <strong>{formatAdminNumber(row.count, lang)}</strong>{' '}
                <span className="text-xs text-vn-ink-2">{formatAdminPercent(row.count / Math.max(1, base), lang)}</span>
              </span>
              <span className="sr-only">
                {ta('admin.feedback.share', {
                  count: formatAdminNumber(row.count, lang),
                  percent: formatAdminPercent(row.count / Math.max(1, base), lang)
                })}
              </span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

export function StarDistribution({ distribution = {}, loading, selected, onSelect }) {
  const { ta } = useAdminI18n();
  const rows = [5, 4, 3, 2, 1].map((n) => ({
    id: String(n),
    label: ta('admin.feedback.stars', { n }),
    count: Number(distribution[n]) || 0
  }));
  const rated = rows.reduce((sum, row) => sum + row.count, 0);
  return (
    <ChartCard title={ta('admin.feedback.chart.stars')} loading={loading}>
      <FilterBars rows={rows} base={rated} labelWidth="4rem" selected={selected} onSelect={onSelect} />
    </ChartCard>
  );
}

export function IssueRanking({ issues = {}, total = 0, loading, selected, onSelect }) {
  const { ta } = useAdminI18n();
  const { tf } = useFeedbackText();
  const rows = ISSUE_CODES.map((code) => ({
    id: code,
    label: tf(`issue.${code}`),
    count: Number(issues[code]) || 0
  }))
    .filter((row) => row.count > 0 || row.id === selected)
    .sort((a, b) => b.count - a.count);
  return (
    <ChartCard
      title={ta('admin.feedback.chart.issues')}
      description={ta('admin.feedback.chart.issuesDesc')}
      loading={loading}
    >
      {rows.length === 0 ? (
        <p className="py-8 text-sm text-vn-ink-2">{ta('admin.feedback.chart.noIssues')}</p>
      ) : (
        <FilterBars rows={rows} base={total} selected={selected} onSelect={onSelect} />
      )}
    </ChartCard>
  );
}
