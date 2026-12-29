import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { adminApi } from '../../lib/adminApi.js';
import { isAbortError } from '../../lib/api.js';
import { getPlanDisplayName } from '../../lib/billing.js';
import { useAdminI18n } from '../hooks/useAdminI18n.js';
import BanDialog, { BanButton } from '../components/BanDialog.jsx';
import CsvExportButton from '../components/CsvExportButton.jsx';
import DataTable from '../components/DataTable.jsx';
import FilterBar, { FilterSearchInput, FilterSelect } from '../components/FilterBar.jsx';
import StatusBadge from '../components/StatusBadge.jsx';
import { useUrlTableState } from '../hooks/useUrlTableState.js';
import { formatAdminDate, formatAdminDateTime, formatAdminNumber } from '../lib/adminFormat.js';
import { personName } from '../lib/recipients.js';

const USER_FILTER_KEYS = ['q', 'plan', 'active'];
const DEFAULT_SORT = '-created_at';

export default function AdminUsersPage() {
  const { ta, lang } = useAdminI18n();
  const {
    filters,
    page,
    pageSize,
    sort,
    hasActiveFilters,
    setFilters,
    setPage,
    setPageSize,
    setSort,
    resetAll
  } = useUrlTableState(USER_FILTER_KEYS, { defaultSort: DEFAULT_SORT });

  const [searchDraft, setSearchDraft] = useState(filters.q);
  const [result, setResult] = useState({ items: [], total: 0 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [reloadSeq, setReloadSeq] = useState(0);
  const [banTarget, setBanTarget] = useState(null);
  const [banNote, setBanNote] = useState('');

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
      plan: filters.plan,
      active: filters.active,
      sort: sort || DEFAULT_SORT,
      page,
      page_size: pageSize
    }),
    [filters.q, filters.plan, filters.active, sort, page, pageSize]
  );

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setLoading(true);
    setError(null);

    adminApi
      .listUsers(queryParams, { signal: controller.signal })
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
        key: 'user',
        header: ta('admin.users.col.user'),
        render: (row) => (
          <div className="min-w-0">
            <Link
              to={`/admin/users/${encodeURIComponent(row.id)}`}
              className="font-bold text-vn-lacquer-deep underline-offset-2 hover:underline"
            >
              {row.username || row.id}
            </Link>
            {/* On a phone the status column is off screen. */}
            {!row.is_active ? (
              <div className="my-1 sm:hidden">
                <StatusBadge tone="danger">{ta('admin.users.statusInactive')}</StatusBadge>
              </div>
            ) : null}
            {row.full_name ? (
              <p className="truncate text-xs text-vn-muted">{row.full_name}</p>
            ) : null}
          </div>
        )
      },
      {
        key: 'email',
        header: ta('admin.users.col.email'),
        render: (row) => (
          <div className="min-w-0 max-w-[240px]">
            <p className="truncate text-sm text-vn-ink" title={row.email || ''}>
              {row.email || ta('admin.none')}
            </p>
            {row.email ? (
              <p className="mt-0.5 text-[11px] font-medium text-vn-muted">
                {row.email_verified ? ta('admin.users.verified') : ta('admin.users.unverified')}
              </p>
            ) : null}
          </div>
        )
      },
      {
        key: 'plan_code',
        header: ta('admin.users.col.plan'),
        render: (row) => {
          const code = row.plan_code || 'free';
          return (
            <StatusBadge tone={code === 'plus' ? 'accent' : 'neutral'}>
              {getPlanDisplayName(code, lang)}
            </StatusBadge>
          );
        }
      },
      {
        key: 'is_active',
        header: ta('admin.users.col.status'),
        render: (row) => (
          <div className="max-w-[220px]">
            <StatusBadge tone={row.is_active ? 'positive' : 'danger'}>
              {row.is_active ? ta('admin.users.statusActive') : ta('admin.users.statusInactive')}
            </StatusBadge>
            {!row.is_active && row.ban_reason ? (
              <p className="mt-1 line-clamp-2 break-words text-xs text-vn-ink-2" title={row.ban_reason}>
                {row.ban_reason}
              </p>
            ) : null}
          </div>
        )
      },
      {
        key: 'trips',
        sortKey: 'trips',
        align: 'right',
        header: ta('admin.users.col.trips'),
        render: (row) => formatAdminNumber(row.trip_count ?? 0, lang)
      },
      {
        key: 'last_trip_at',
        header: ta('admin.users.col.lastTrip'),
        cellClassName: 'whitespace-nowrap text-xs text-vn-ink-2 tabular-nums',
        render: (row) => formatAdminDateTime(row.last_trip_at, lang)
      },
      {
        key: 'created_at',
        sortKey: 'created_at',
        header: ta('admin.users.col.createdAt'),
        cellClassName: 'whitespace-nowrap text-xs text-vn-ink-2 tabular-nums',
        render: (row) => formatAdminDate(row.created_at, lang)
      },
      {
        key: 'ban',
        header: <span className="sr-only">{ta('admin.ban.column')}</span>,
        render: (row) => (
          <BanButton
            user={row}
            icon={false}
            onOpen={(user) => {
              setBanNote('');
              setBanTarget(user);
            }}
          />
        )
      }
    ],
    [ta, lang]
  );

  return (
    <div className="space-y-5">
      <div>
        <h1 className="font-display text-2xl font-extrabold tracking-tight text-vn-ink">
          {ta('admin.users.title')}
        </h1>
        <p className="mt-1 text-sm text-vn-muted">{ta('admin.users.subtitle')}</p>
      </div>

      <FilterBar
        hasActiveFilters={hasActiveFilters}
        onReset={resetAll}
        actions={
          <CsvExportButton
            kind="users"
            params={{
              q: filters.q,
              plan: filters.plan,
              active: filters.active,
              sort: sort || DEFAULT_SORT
            }}
          />
        }
      >
        <FilterSearchInput
          label={ta('admin.users.searchLabel')}
          placeholder={ta('admin.users.searchPlaceholder')}
          value={searchDraft}
          onChange={setSearchDraft}
        />
        <FilterSelect
          label={ta('admin.users.filterPlan')}
          value={filters.plan}
          onChange={(val) => setFilters({ plan: val })}
          options={[
            { value: '', label: ta('admin.all') },
            { value: 'free', label: getPlanDisplayName('free', lang) },
            { value: 'plus', label: getPlanDisplayName('plus', lang) }
          ]}
        />
        <FilterSelect
          label={ta('admin.users.filterStatus')}
          value={filters.active}
          onChange={(val) => setFilters({ active: val })}
          options={[
            { value: '', label: ta('admin.all') },
            { value: 'true', label: ta('admin.users.statusActive') },
            { value: 'false', label: ta('admin.users.statusInactive') }
          ]}
        />
        <FilterSelect
          label={ta('admin.users.filterSort')}
          value={sort || DEFAULT_SORT}
          onChange={setSort}
          options={[
            { value: '-created_at', label: ta('admin.users.sort.newest') },
            { value: 'created_at', label: ta('admin.users.sort.oldest') },
            { value: '-trips', label: ta('admin.users.sort.mostTrips') },
            { value: 'trips', label: ta('admin.users.sort.leastTrips') }
          ]}
        />
      </FilterBar>

      <p role="status" className="text-sm font-semibold text-vn-jade-ink empty:sr-only">
        {banNote}
      </p>

      <DataTable
        caption={ta('admin.users.title')}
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
        sort={sort || DEFAULT_SORT}
        onSortChange={setSort}
        minWidthClass="min-w-[1020px]"
      />

      <BanDialog
        user={banTarget}
        onClose={() => setBanTarget(null)}
        onDone={(updated, { banned }) => {
          // The row stays even when it no longer matches the filter, so a slip can be undone here.
          setResult((prev) => ({ ...prev, items: prev.items.map((row) => (row.id === updated.id ? updated : row)) }));
          setBanTarget(null);
          setBanNote(ta(banned ? 'admin.ban.banned' : 'admin.ban.unbanned', { name: personName(updated) }));
        }}
      />
    </div>
  );
}
