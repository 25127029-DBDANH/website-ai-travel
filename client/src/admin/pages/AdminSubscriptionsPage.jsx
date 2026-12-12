import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { adminApi } from '../../lib/adminApi.js';
import { isAbortError } from '../../lib/api.js';
import { getPlanDisplayName } from '../../lib/billing.js';
import { useAdminI18n } from '../hooks/useAdminI18n.js';
import DataTable from '../components/DataTable.jsx';
import FilterBar, { FilterSelect } from '../components/FilterBar.jsx';
import StatusBadge from '../components/StatusBadge.jsx';
import { useUrlTableState } from '../hooks/useUrlTableState.js';
import { formatAdminDateTime } from '../lib/adminFormat.js';

const SUB_FILTER_KEYS = ['status', 'plan'];

function subTone(status) {
  if (status === 'active') return 'positive';
  if (status === 'cancelled') return 'danger';
  return 'neutral';
}

export default function AdminSubscriptionsPage() {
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
  } = useUrlTableState(SUB_FILTER_KEYS);

  const [result, setResult] = useState({ items: [], total: 0 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [reloadSeq, setReloadSeq] = useState(0);

  const queryParams = useMemo(
    () => ({
      status: filters.status,
      plan: filters.plan,
      page,
      page_size: pageSize
    }),
    [filters.status, filters.plan, page, pageSize]
  );

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setLoading(true);
    setError(null);

    adminApi
      .listSubscriptions(queryParams, { signal: controller.signal })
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
        key: 'username',
        header: ta('admin.subscriptions.col.user'),
        render: (row) =>
          row.user_id ? (
            <Link
              to={`/admin/users/${encodeURIComponent(row.user_id)}`}
              className="font-semibold text-vn-lacquer-deep underline-offset-2 hover:underline"
            >
              {row.username || row.user_id}
            </Link>
          ) : (
            row.username || ta('admin.none')
          )
      },
      {
        key: 'plan_code',
        header: ta('admin.subscriptions.col.plan'),
        render: (row) => (
          <StatusBadge tone={row.plan_code === 'plus' ? 'accent' : 'neutral'}>
            {getPlanDisplayName(row.plan_code || 'free', lang)}
          </StatusBadge>
        )
      },
      {
        key: 'status',
        header: ta('admin.subscriptions.col.status'),
        render: (row) => {
          const key = `admin.subscriptions.status.${row.status}`;
          const label = ta(key) !== key ? ta(key) : row.status;
          return <StatusBadge tone={subTone(row.status)}>{label}</StatusBadge>;
        }
      },
      {
        key: 'started_at',
        header: ta('admin.subscriptions.col.startedAt'),
        cellClassName: 'whitespace-nowrap text-xs tabular-nums text-vn-ink-2',
        render: (row) => formatAdminDateTime(row.started_at, lang)
      },
      {
        key: 'expires_at',
        header: ta('admin.subscriptions.col.expiresAt'),
        cellClassName: 'whitespace-nowrap text-xs tabular-nums text-vn-ink-2',
        render: (row) => formatAdminDateTime(row.expires_at, lang)
      }
    ],
    [ta, lang]
  );

  return (
    <div className="space-y-5">
      <div>
        <h1 className="font-display text-2xl font-extrabold tracking-tight text-vn-ink">
          {ta('admin.subscriptions.title')}
        </h1>
        <p className="mt-1 text-sm text-vn-muted">{ta('admin.subscriptions.subtitle')}</p>
      </div>

      <FilterBar hasActiveFilters={hasActiveFilters} onReset={resetAll}>
        <FilterSelect
          label={ta('admin.subscriptions.filterStatus')}
          value={filters.status}
          onChange={(val) => setFilters({ status: val })}
          options={[
            { value: '', label: ta('admin.all') },
            { value: 'active', label: ta('admin.subscriptions.status.active') },
            { value: 'expired', label: ta('admin.subscriptions.status.expired') },
            { value: 'cancelled', label: ta('admin.subscriptions.status.cancelled') }
          ]}
        />
        <FilterSelect
          label={ta('admin.subscriptions.filterPlan')}
          value={filters.plan}
          onChange={(val) => setFilters({ plan: val })}
          options={[
            { value: '', label: ta('admin.all') },
            { value: 'plus', label: getPlanDisplayName('plus', lang) },
            { value: 'free', label: getPlanDisplayName('free', lang) }
          ]}
        />
      </FilterBar>

      <DataTable
        caption={ta('admin.subscriptions.title')}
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
        minWidthClass="min-w-[600px]"
      />
    </div>
  );
}
