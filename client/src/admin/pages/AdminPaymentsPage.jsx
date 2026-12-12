import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { adminApi } from '../../lib/adminApi.js';
import { isAbortError } from '../../lib/api.js';
import { getPlanDisplayName } from '../../lib/billing.js';
import { useAdminI18n } from '../hooks/useAdminI18n.js';
import CsvExportButton from '../components/CsvExportButton.jsx';
import DataTable from '../components/DataTable.jsx';
import FilterBar, { FilterDateInput, FilterSelect } from '../components/FilterBar.jsx';
import StatusBadge from '../components/StatusBadge.jsx';
import { useUrlTableState } from '../hooks/useUrlTableState.js';
import { formatAdminCurrency, formatAdminDateTime } from '../lib/adminFormat.js';

const PAYMENT_FILTER_KEYS = ['status', 'plan', 'provider', 'from', 'to'];

function paymentTone(status) {
  if (status === 'paid') return 'positive';
  if (status === 'pending') return 'warning';
  if (status === 'failed' || status === 'cancelled') return 'danger';
  return 'neutral';
}

export default function AdminPaymentsPage() {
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
  } = useUrlTableState(PAYMENT_FILTER_KEYS);

  const [result, setResult] = useState({ items: [], total: 0 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [reloadSeq, setReloadSeq] = useState(0);

  const queryParams = useMemo(
    () => ({
      status: filters.status,
      plan: filters.plan,
      provider: filters.provider,
      from: filters.from,
      to: filters.to,
      page,
      page_size: pageSize
    }),
    [filters.status, filters.plan, filters.provider, filters.from, filters.to, page, pageSize]
  );

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setLoading(true);
    setError(null);

    adminApi
      .listPayments(queryParams, { signal: controller.signal })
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
        key: 'id',
        header: ta('admin.payments.col.id'),
        cellClassName: 'whitespace-nowrap text-xs tabular-nums text-vn-muted'
      },
      {
        key: 'username',
        header: ta('admin.payments.col.user'),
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
        header: ta('admin.payments.col.plan'),
        render: (row) => (
          <div className="whitespace-nowrap">
            <span className="font-semibold text-vn-ink">
              {getPlanDisplayName(row.plan_code || 'free', lang)}
            </span>
            {row.billing ? (
              <span className="ml-1.5 text-xs text-vn-muted">{`· ${row.billing}`}</span>
            ) : null}
          </div>
        )
      },
      {
        key: 'amount_vnd',
        align: 'right',
        header: ta('admin.payments.col.amount'),
        cellClassName: 'whitespace-nowrap font-bold text-vn-ink',
        render: (row) => formatAdminCurrency(row.amount_vnd, lang)
      },
      {
        key: 'provider',
        header: ta('admin.payments.col.provider'),
        render: (row) => <StatusBadge>{row.provider || ta('admin.none')}</StatusBadge>
      },
      {
        key: 'status',
        header: ta('admin.payments.col.status'),
        render: (row) => {
          const key = `admin.payments.status.${row.status}`;
          const label = ta(key) !== key ? ta(key) : row.status;
          return <StatusBadge tone={paymentTone(row.status)}>{label}</StatusBadge>;
        }
      },
      {
        key: 'created_at',
        header: ta('admin.payments.col.createdAt'),
        cellClassName: 'whitespace-nowrap text-xs tabular-nums text-vn-ink-2',
        render: (row) => formatAdminDateTime(row.created_at, lang)
      },
      {
        key: 'paid_at',
        header: ta('admin.payments.col.paidAt'),
        cellClassName: 'whitespace-nowrap text-xs tabular-nums text-vn-ink-2',
        render: (row) => formatAdminDateTime(row.paid_at, lang)
      }
    ],
    [ta, lang]
  );

  return (
    <div className="space-y-5">
      <div>
        <h1 className="font-display text-2xl font-extrabold tracking-tight text-vn-ink">
          {ta('admin.payments.title')}
        </h1>
        <p className="mt-1 text-sm text-vn-muted">{ta('admin.payments.subtitle')}</p>
      </div>

      <FilterBar
        hasActiveFilters={hasActiveFilters}
        onReset={resetAll}
        actions={
          <CsvExportButton
            kind="payments"
            params={{
              status: filters.status,
              plan: filters.plan,
              provider: filters.provider,
              from: filters.from,
              to: filters.to
            }}
          />
        }
      >
        <FilterSelect
          label={ta('admin.payments.filterStatus')}
          value={filters.status}
          onChange={(val) => setFilters({ status: val })}
          options={[
            { value: '', label: ta('admin.all') },
            { value: 'paid', label: ta('admin.payments.status.paid') },
            { value: 'pending', label: ta('admin.payments.status.pending') },
            { value: 'failed', label: ta('admin.payments.status.failed') },
            { value: 'cancelled', label: ta('admin.payments.status.cancelled') },
            { value: 'refunded', label: ta('admin.payments.status.refunded') }
          ]}
        />
        <FilterSelect
          label={ta('admin.payments.filterPlan')}
          value={filters.plan}
          onChange={(val) => setFilters({ plan: val })}
          options={[
            { value: '', label: ta('admin.all') },
            { value: 'plus', label: getPlanDisplayName('plus', lang) },
            { value: 'free', label: getPlanDisplayName('free', lang) }
          ]}
        />
        <FilterSelect
          label={ta('admin.payments.filterProvider')}
          value={filters.provider}
          onChange={(val) => setFilters({ provider: val })}
          options={[
            { value: '', label: ta('admin.all') },
            { value: 'mock', label: 'mock' },
            { value: 'payos', label: 'payos' },
            { value: 'vnpay', label: 'vnpay' },
            { value: 'momo', label: 'momo' },
            { value: 'stripe', label: 'stripe' }
          ]}
        />
        <FilterDateInput
          label={ta('admin.payments.filterFrom')}
          value={filters.from}
          onChange={(val) => setFilters({ from: val })}
        />
        <FilterDateInput
          label={ta('admin.payments.filterTo')}
          value={filters.to}
          onChange={(val) => setFilters({ to: val })}
        />
      </FilterBar>

      <DataTable
        caption={ta('admin.payments.title')}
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
