import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { adminApi } from '../../lib/adminApi.js';
import { isAbortError } from '../../lib/api.js';
import { useAdminI18n } from '../hooks/useAdminI18n.js';
import DataTable from '../components/DataTable.jsx';
import FilterBar, { FilterSelect } from '../components/FilterBar.jsx';
import StatusBadge from '../components/StatusBadge.jsx';
import { useUrlTableState } from '../hooks/useUrlTableState.js';
import { formatAdminDateTime } from '../lib/adminFormat.js';

const AUDIT_FILTER_KEYS = ['action'];

function actionTone(action) {
  if (action === 'broadcast' || action === 'notification.send') return 'accent';
  if (action === 'user.ban' || action === 'notification.delete') return 'danger';
  if (action === 'export') return 'warning';
  return 'neutral';
}

function formatMetaEntries(meta) {
  if (!meta || typeof meta !== 'object') return [];
  return Object.entries(meta)
    .filter(([, val]) => val !== null && val !== undefined && val !== '')
    .slice(0, 6)
    .map(([key, val]) => ({
      key,
      value: typeof val === 'object' ? JSON.stringify(val) : String(val)
    }));
}

export default function AdminAuditLogPage() {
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
  } = useUrlTableState(AUDIT_FILTER_KEYS);

  const [result, setResult] = useState({ items: [], total: 0 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [reloadSeq, setReloadSeq] = useState(0);

  const queryParams = useMemo(
    () => ({
      action: filters.action,
      page,
      page_size: pageSize
    }),
    [filters.action, page, pageSize]
  );

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setLoading(true);
    setError(null);

    adminApi
      .listAuditLog(queryParams, { signal: controller.signal })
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
        key: 'created_at',
        header: ta('admin.audit.col.createdAt'),
        cellClassName: 'whitespace-nowrap text-xs tabular-nums text-vn-ink-2',
        render: (row) => formatAdminDateTime(row.created_at, lang)
      },
      {
        key: 'admin_username',
        header: ta('admin.audit.col.admin'),
        render: (row) =>
          row.admin_user_id ? (
            <Link
              to={`/admin/users/${encodeURIComponent(row.admin_user_id)}`}
              className="font-semibold text-vn-lacquer-deep underline-offset-2 hover:underline"
            >
              {row.admin_username || row.admin_user_id}
            </Link>
          ) : (
            row.admin_username || ta('admin.none')
          )
      },
      {
        key: 'action',
        header: ta('admin.audit.col.action'),
        render: (row) => {
          const key = `admin.audit.action.${row.action}`;
          const label = ta(key) !== key ? ta(key) : row.action;
          return <StatusBadge tone={actionTone(row.action)}>{label}</StatusBadge>;
        }
      },
      {
        key: 'target',
        header: ta('admin.audit.col.target'),
        cellClassName: 'max-w-[200px] truncate text-xs font-medium text-vn-ink',
        render: (row) => row.target || ta('admin.none')
      },
      {
        key: 'meta',
        header: ta('admin.audit.col.meta'),
        render: (row) => {
          const entries = formatMetaEntries(row.meta);
          if (entries.length === 0) return ta('admin.none');
          return (
            <div className="flex flex-wrap gap-1.5">
              {entries.map((entry) => (
                <span
                  key={entry.key}
                  className="inline-flex max-w-[220px] truncate rounded-md border border-vn-rule bg-vn-paper px-2 py-0.5 text-[11px] text-vn-ink-2"
                  title={`${entry.key}: ${entry.value}`}
                >
                  {`${entry.key}: ${entry.value}`}
                </span>
              ))}
            </div>
          );
        }
      }
    ],
    [ta, lang]
  );

  return (
    <div className="space-y-5">
      <div>
        <h1 className="font-display text-2xl font-extrabold tracking-tight text-vn-ink">
          {ta('admin.audit.title')}
        </h1>
        <p className="mt-1 text-sm text-vn-muted">{ta('admin.audit.subtitle')}</p>
      </div>

      <FilterBar hasActiveFilters={hasActiveFilters} onReset={resetAll}>
        <FilterSelect
          label={ta('admin.audit.filterAction')}
          value={filters.action}
          onChange={(val) => setFilters({ action: val })}
          options={[
            { value: '', label: ta('admin.all') },
            { value: 'view_user', label: ta('admin.audit.action.view_user') },
            { value: 'broadcast', label: ta('admin.audit.action.broadcast') },
            { value: 'notification.send', label: ta('admin.audit.action.notification.send') },
            { value: 'notification.delete', label: ta('admin.audit.action.notification.delete') },
            { value: 'user.ban', label: ta('admin.audit.action.user.ban') },
            { value: 'user.unban', label: ta('admin.audit.action.user.unban') },
            { value: 'export', label: ta('admin.audit.action.export') },
            { value: 'feedback.update', label: ta('admin.audit.action.feedback.update') }
          ]}
        />
      </FilterBar>

      <DataTable
        caption={ta('admin.audit.title')}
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
        minWidthClass="min-w-[700px]"
      />
    </div>
  );
}
