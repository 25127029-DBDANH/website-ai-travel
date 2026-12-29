import { MessageSquareText, Repeat2, Star } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useFeedbackText } from '../../components/feedback/useFeedbackText.js';
import { adminApi } from '../../lib/adminApi.js';
import { isAbortError } from '../../lib/api.js';
import { ISSUE_CODES } from '../../lib/feedback.js';
import CsvExportButton from '../components/CsvExportButton.jsx';
import DataTable from '../components/DataTable.jsx';
import { IssueRanking, StarDistribution } from '../components/FeedbackCharts.jsx';
import FeedbackDetail, { FEEDBACK_STATUSES, RatingText } from '../components/FeedbackDetail.jsx';
import FilterBar, { FilterDateInput, FilterSearchInput, FilterSelect } from '../components/FilterBar.jsx';
import StatTile from '../components/StatTile.jsx';
import StatusBadge from '../components/StatusBadge.jsx';
import { useAdminI18n } from '../hooks/useAdminI18n.js';
import { useUrlTableState } from '../hooks/useUrlTableState.js';
import { formatAdminDateTime, formatAdminNumber, formatAdminPercent } from '../lib/adminFormat.js';

const FILTER_KEYS = ['q', 'rating', 'issue', 'status', 'kind', 'from', 'to'];
const SMALL_SAMPLE = 10;
const STATUS_TONES = { new: 'warning', reviewed: 'neutral', resolved: 'positive' };

export default function AdminFeedbackPage() {
  const { ta, lang } = useAdminI18n();
  const { tf } = useFeedbackText();
  const { filters, page, pageSize, hasActiveFilters, setFilters, setPage, setPageSize, resetAll } =
    useUrlTableState(FILTER_KEYS);

  const [searchDraft, setSearchDraft] = useState(filters.q);
  const [result, setResult] = useState({ items: [], total: 0 });
  const [summary, setSummary] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [reloadSeq, setReloadSeq] = useState(0);
  const [openId, setOpenId] = useState(null);
  const [edits, setEdits] = useState({});
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    setSearchDraft(filters.q);
  }, [filters.q]);

  useEffect(() => {
    if (searchDraft === filters.q) return undefined;
    const timer = window.setTimeout(() => setFilters({ q: searchDraft }), 300);
    return () => window.clearTimeout(timer);
  }, [searchDraft, filters.q, setFilters]);

  useEffect(() => {
    const controller = new AbortController();
    const options = { signal: controller.signal };
    setLoading(true);
    setError(null);
    Promise.all([
      adminApi.listFeedback({ ...filters, page, page_size: pageSize }, options),
      adminApi.getFeedbackSummary(filters, options)
    ])
      .then(([list, nextSummary]) => {
        if (controller.signal.aborted) return;
        setResult({ items: Array.isArray(list?.items) ? list.items : [], total: Number(list?.total) || 0 });
        setSummary(nextSummary);
        setLoading(false);
      })
      .catch((err) => {
        if (controller.signal.aborted || isAbortError(err)) return;
        setError(err);
        setLoading(false);
      });
    return () => controller.abort();
  }, [filters, page, pageSize, reloadSeq]);

  const columns = useMemo(
    () => [
      { key: 'rating', header: ta('admin.feedback.col.rating'), render: (row) => <RatingText rating={row.rating} /> },
      {
        key: 'comment',
        header: ta('admin.feedback.col.content'),
        render: (row) => (
          <div className="min-w-[200px] max-w-[420px] space-y-1.5">
            {row.comment || !row.other_detail ? (
              <p className={row.comment ? 'line-clamp-2 break-words text-vn-ink' : 'text-vn-muted'}>
                {row.comment || ta('admin.feedback.noComment')}
              </p>
            ) : null}
            {row.other_detail ? (
              <p className="line-clamp-2 break-words text-vn-ink">
                <span className="font-semibold">{tf('issue.other')}:</span> {row.other_detail}
              </p>
            ) : null}
            {row.issues?.length ? (
              <div className="flex flex-wrap gap-1">
                {row.issues.map((code) => <StatusBadge key={code}>{tf(`issue.${code}`)}</StatusBadge>)}
              </div>
            ) : null}
          </div>
        )
      },
      {
        key: 'created_at',
        header: ta('admin.feedback.col.createdAt'),
        cellClassName: 'whitespace-nowrap text-xs tabular-nums text-vn-ink-2',
        render: (row) => formatAdminDateTime(row.created_at, lang)
      },
      {
        key: 'kind',
        header: ta('admin.feedback.col.kind'),
        cellClassName: 'whitespace-nowrap',
        render: (row) => ta(`admin.feedback.kind.${row.kind}`)
      },
      {
        key: 'status',
        header: ta('admin.feedback.col.status'),
        render: (row) => (
          <StatusBadge tone={STATUS_TONES[row.status]}>{ta(`admin.feedback.status.${row.status}`)}</StatusBadge>
        )
      },
      {
        key: 'open',
        header: <span className="sr-only">{ta('admin.feedback.open')}</span>,
        align: 'right',
        render: (row) => (
          <button
            type="button"
            aria-haspopup="dialog"
            onClick={() => {
              setSaved(false);
              setOpenId(row.id);
            }}
            className="inline-flex min-h-[44px] items-center whitespace-nowrap rounded-xl border border-vn-rule bg-vn-paper-hi px-3.5 text-sm font-semibold text-vn-ink transition-colors duration-150 hover:border-vn-ink-2"
          >
            {ta('admin.feedback.open')}
          </button>
        )
      }
    ],
    [ta, tf, lang]
  );

  const total = Number(summary?.total) || 0;
  const rated = Object.values(summary?.distribution ?? {}).reduce((sum, count) => sum + count, 0);
  const average = summary?.average_rating;
  const neverAny = !loading && !error && total === 0 && !hasActiveFilters;
  const openRow = result.items.find((row) => row.id === openId) ?? null;
  const all = { value: '', label: ta('admin.all') };

  function handleSaved(patch) {
    setEdits(({ [patch.id]: _done, ...rest }) => rest);
    setOpenId(null);
    setSaved(true);
    setReloadSeq((seq) => seq + 1);
  }

  return (
    <div className="space-y-5">
      <div>
        <h1 className="font-display text-2xl font-extrabold tracking-tight text-vn-ink">{ta('admin.feedback.title')}</h1>
        <p className="mt-1 max-w-[70ch] text-sm text-vn-muted">{ta('admin.feedback.subtitle')}</p>
      </div>

      {neverAny || error ? null : (
        <>
          {total > 0 && total < SMALL_SAMPLE ? (
            <p role="note" className="rounded-xl border border-vn-saffron bg-vn-saffron-soft/50 px-4 py-3 text-sm font-medium text-vn-ink">
              {ta('admin.feedback.smallSample', { count: formatAdminNumber(total, lang) })}
            </p>
          ) : null}
          <div className="grid gap-4 sm:grid-cols-3">
            <StatTile
              label={ta('admin.feedback.stat.total')}
              value={formatAdminNumber(total, lang)}
              icon={MessageSquareText}
              loading={!summary}
            />
            <StatTile
              label={ta('admin.feedback.stat.average')}
              value={average == null ? ta('admin.none') : `${formatAdminNumber(Math.round(average * 10) / 10, lang)}/5`}
              subtext={ta('admin.feedback.stat.averageSub', { count: formatAdminNumber(rated, lang) })}
              icon={Star}
              loading={!summary}
            />
            <StatTile
              label={ta('admin.feedback.stat.reuse')}
              value={formatAdminPercent(summary?.reuse_rate, lang)}
              subtext={ta('admin.feedback.stat.reuseSub')}
              icon={Repeat2}
              loading={!summary}
            />
          </div>
          <div className="grid items-start gap-4 lg:grid-cols-2">
            <StarDistribution
              distribution={summary?.distribution}
              loading={!summary}
              selected={filters.rating}
              onSelect={(rating) => setFilters({ rating })}
            />
            <IssueRanking
              issues={summary?.issues}
              total={total}
              loading={!summary}
              selected={filters.issue}
              onSelect={(issue) => setFilters({ issue })}
            />
          </div>
        </>
      )}

      <FilterBar
        hasActiveFilters={hasActiveFilters}
        onReset={resetAll}
        actions={<CsvExportButton kind="feedback" params={filters} />}
      >
        <FilterSearchInput
          label={ta('admin.feedback.search')}
          placeholder={ta('admin.feedback.searchPlaceholder')}
          value={searchDraft}
          onChange={setSearchDraft}
        />
        <FilterSelect
          label={ta('admin.feedback.filter.status')}
          value={filters.status}
          onChange={(status) => setFilters({ status })}
          options={[all, ...FEEDBACK_STATUSES.map((value) => ({ value, label: ta(`admin.feedback.status.${value}`) }))]}
        />
        <FilterSelect
          label={ta('admin.feedback.filter.rating')}
          value={filters.rating}
          onChange={(rating) => setFilters({ rating })}
          options={[all, ...[5, 4, 3, 2, 1].map((n) => ({ value: String(n), label: ta('admin.feedback.stars', { n }) }))]}
        />
        <FilterSelect
          label={ta('admin.feedback.filter.issue')}
          value={filters.issue}
          onChange={(issue) => setFilters({ issue })}
          options={[all, ...ISSUE_CODES.map((value) => ({ value, label: tf(`issue.${value}`) }))]}
        />
        <FilterSelect
          label={ta('admin.feedback.filter.kind')}
          value={filters.kind}
          onChange={(kind) => setFilters({ kind })}
          options={[all, ...['trip', 'general'].map((value) => ({ value, label: ta(`admin.feedback.kind.${value}`) }))]}
        />
        <FilterDateInput label={ta('admin.feedback.filter.from')} value={filters.from} onChange={(from) => setFilters({ from })} />
        <FilterDateInput label={ta('admin.feedback.filter.to')} value={filters.to} onChange={(to) => setFilters({ to })} />
      </FilterBar>

      <p role="status" className="text-sm font-semibold text-vn-jade-ink empty:sr-only">
        {saved ? ta('admin.feedback.detail.saved') : ''}
      </p>

      <DataTable
        caption={ta('admin.feedback.title')}
        columns={columns}
        rows={result.items}
        loading={loading && result.items.length === 0}
        error={error ? ta('admin.loadError') : null}
        onRetry={() => setReloadSeq((seq) => seq + 1)}
        emptyTitle={neverAny ? ta('admin.feedback.empty.title') : null}
        emptyBody={neverAny ? ta('admin.feedback.empty.body') : null}
        onResetFilters={hasActiveFilters ? resetAll : null}
        page={page}
        pageSize={pageSize}
        total={result.total}
        onPageChange={setPage}
        onPageSizeChange={setPageSize}
        minWidthClass="min-w-[820px]"
      />

      <FeedbackDetail
        row={openRow}
        edits={openRow ? edits[openRow.id] : undefined}
        onEdit={(value) => setEdits((prev) => ({ ...prev, [openRow.id]: value }))}
        onClose={() => setOpenId(null)}
        onSaved={handleSaved}
      />
    </div>
  );
}
