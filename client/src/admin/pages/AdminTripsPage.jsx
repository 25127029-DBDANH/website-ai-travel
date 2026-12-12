import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { adminApi } from '../../lib/adminApi.js';
import { isAbortError } from '../../lib/api.js';
import { useAdminI18n } from '../hooks/useAdminI18n.js';
import CsvExportButton from '../components/CsvExportButton.jsx';
import DataTable from '../components/DataTable.jsx';
import FilterBar, {
  FilterDateInput,
  FilterSearchInput,
  FilterSelect
} from '../components/FilterBar.jsx';
import StatusBadge from '../components/StatusBadge.jsx';
import { useUrlTableState } from '../hooks/useUrlTableState.js';
import {
  formatAdminCurrency,
  formatAdminDate,
  formatAdminDateTime,
  formatAdminNumber
} from '../lib/adminFormat.js';

const TRIP_FILTER_KEYS = ['q', 'ai_source', 'owner', 'from', 'to'];

export default function AdminTripsPage() {
  const { ta, lang } = useAdminI18n();
  const {
    filters,
    page,
    pageSize,
    hasActiveFilters,
    setFilters,
    setPage,
    setPageSize,
    resetAll
  } = useUrlTableState(TRIP_FILTER_KEYS);

  const [searchDraft, setSearchDraft] = useState(filters.q);
  const [result, setResult] = useState({ items: [], total: 0 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [reloadSeq, setReloadSeq] = useState(0);

  useEffect(() => {
    setSearchDraft(filters.q);
  }, [filters.q]);

  useEffect(() => {
    if (searchDraft === filters.q) return undefined;
    const timer = window.setTimeout(() => {
      setFilters({ q: searchDraft });
    }, 300);
    return () => window.clearTimeout(timer);
  }, [searchDraft, filters.q, setFilters]);

  const queryParams = useMemo(
    () => ({
      q: filters.q,
      ai_source: filters.ai_source,
      owner: filters.owner,
      from: filters.from,
      to: filters.to,
      page,
      page_size: pageSize
    }),
    [filters.q, filters.ai_source, filters.owner, filters.from, filters.to, page, pageSize]
  );

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setLoading(true);
    setError(null);

    adminApi
      .listTrips(queryParams, { signal: controller.signal })
      .then((res) => {
        if (!active) return;
        setResult({
          items: Array.isArray(res?.items) ? res.items : [],
          total: Number(res?.total) || 0
        });
      })
      .catch((err) => {
        if (!active || isAbortError(err)) return;
        setError(err);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [queryParams, reloadSeq]);

  const columns = useMemo(
    () => [
      {
        key: 'title',
        header: ta('admin.trips.col.title'),
        render: (row) => (
          <div className="min-w-0 max-w-[240px]">
            <p className="truncate font-semibold text-vn-ink" title={row.title || ''}>
              {row.title || ta('admin.none')}
            </p>
            <p className="text-[11px] tabular-nums text-vn-muted">{row.id}</p>
          </div>
        )
      },
      {
        key: 'owner',
        header: ta('admin.trips.col.owner'),
        render: (row) => {
          const owner = row.owner;
          if (owner?.type === 'user' && owner.user_id) {
            return (
              <Link
                to={`/admin/users/${encodeURIComponent(owner.user_id)}`}
                className="font-semibold text-vn-lacquer-deep underline-offset-2 hover:underline"
              >
                {owner.username || owner.user_id}
              </Link>
            );
          }
          return <StatusBadge tone="neutral">{ta('admin.trips.owner.guest')}</StatusBadge>;
        }
      },
      {
        key: 'days',
        header: ta('admin.trips.col.daysPlaces'),
        cellClassName: 'whitespace-nowrap text-xs tabular-nums text-vn-ink-2',
        render: (row) =>
          ta('admin.trips.daysCount', {
            days: formatAdminNumber(row.days ?? 0, lang),
            places: formatAdminNumber(row.place_count ?? 0, lang)
          })
      },
      {
        key: 'budget',
        align: 'right',
        header: ta('admin.trips.col.budget'),
        render: (row) => (
          <div className="whitespace-nowrap">
            <p className="font-semibold text-vn-ink">{formatAdminCurrency(row.budget, lang)}</p>
            {row.total_estimated != null ? (
              <p className="text-[11px] text-vn-muted">
                {formatAdminCurrency(row.total_estimated, lang)}
              </p>
            ) : null}
          </div>
        )
      },
      {
        key: 'ai_source',
        header: ta('admin.trips.col.aiSource'),
        render: (row) => <StatusBadge>{row.ai_source || 'unknown'}</StatusBadge>
      },
      {
        key: 'status',
        header: ta('admin.trips.col.status'),
        render: (row) => (
          <StatusBadge tone={row.status === 'active' || row.status === 'completed' ? 'positive' : 'neutral'}>
            {row.status || ta('admin.none')}
          </StatusBadge>
        )
      },
      {
        key: 'travel_date',
        header: ta('admin.trips.col.travelDate'),
        cellClassName: 'whitespace-nowrap text-xs tabular-nums text-vn-ink-2',
        render: (row) => formatAdminDate(row.travel_date, lang)
      },
      {
        key: 'created_at',
        header: ta('admin.trips.col.createdAt'),
        cellClassName: 'whitespace-nowrap text-xs tabular-nums text-vn-ink-2',
        render: (row) => formatAdminDateTime(row.created_at, lang)
      }
    ],
    [ta, lang]
  );

  return (
    <div className="space-y-5">
      <div>
        <h1 className="font-display text-2xl font-extrabold tracking-tight text-vn-ink">
          {ta('admin.trips.title')}
        </h1>
        <p className="mt-1 text-sm text-vn-muted">{ta('admin.trips.subtitle')}</p>
      </div>

      <FilterBar
        hasActiveFilters={hasActiveFilters}
        onReset={resetAll}
        actions={
          <CsvExportButton
            kind="trips"
            params={{
              q: filters.q,
              ai_source: filters.ai_source,
              owner: filters.owner,
              from: filters.from,
              to: filters.to
            }}
          />
        }
      >
        <FilterSearchInput
          label={ta('admin.trips.searchLabel')}
          placeholder={ta('admin.trips.searchPlaceholder')}
          value={searchDraft}
          onChange={setSearchDraft}
        />
        <FilterSelect
          label={ta('admin.trips.filterSource')}
          value={filters.ai_source}
          onChange={(val) => setFilters({ ai_source: val })}
          options={[
            { value: '', label: ta('admin.all') },
            { value: 'gemini', label: 'gemini' },
            { value: 'openai', label: 'openai' },
            { value: 'fallback', label: 'fallback' },
            { value: 'catalog', label: 'catalog' },
            { value: 'unknown', label: 'unknown' }
          ]}
        />
        <FilterSelect
          label={ta('admin.trips.filterOwner')}
          value={filters.owner}
          onChange={(val) => setFilters({ owner: val })}
          options={[
            { value: '', label: ta('admin.all') },
            { value: 'user', label: ta('admin.trips.owner.user') },
            { value: 'guest', label: ta('admin.trips.owner.guest') }
          ]}
        />
        <FilterDateInput
          label={ta('admin.trips.filterFrom')}
          value={filters.from}
          onChange={(val) => setFilters({ from: val })}
        />
        <FilterDateInput
          label={ta('admin.trips.filterTo')}
          value={filters.to}
          onChange={(val) => setFilters({ to: val })}
        />
      </FilterBar>

      <DataTable
        caption={ta('admin.trips.title')}
        columns={columns}
        rows={result.items}
        loading={loading}
        error={error ? ta('admin.loadError') : null}
        onRetry={() => setReloadSeq((prev) => prev + 1)}
        onResetFilters={hasActiveFilters ? resetAll : null}
        page={page}
        pageSize={pageSize}
        total={result.total}
        onPageChange={setPage}
        onPageSizeChange={setPageSize}
        minWidthClass="min-w-[820px]"
      />
    </div>
  );
}
