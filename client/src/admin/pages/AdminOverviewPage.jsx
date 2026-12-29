import { AlertCircle, CreditCard, Crown, Map, RefreshCw, UserCheck, Users } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { adminApi } from '../../lib/adminApi.js';
import { isAbortError } from '../../lib/api.js';
import { getPlanDisplayName } from '../../lib/billing.js';
import { cn } from '../../lib/cn.js';
import { useAdminI18n } from '../hooks/useAdminI18n.js';
import {
  ActivityTrendChart,
  AiSourceChart,
  RevenueBarChart
} from '../components/OverviewCharts.jsx';
import StatTile from '../components/StatTile.jsx';
import StatusBadge from '../components/StatusBadge.jsx';
import { formatAdminCurrency, formatAdminNumber } from '../lib/adminFormat.js';

const RANGES = ['7d', '30d', '90d'];

export default function AdminOverviewPage() {
  const { ta, lang } = useAdminI18n();
  const [searchParams, setSearchParams] = useSearchParams();
  const rawRange = searchParams.get('range');
  const range = RANGES.includes(rawRange) ? rawRange : '30d';

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [reloadSeq, setReloadSeq] = useState(0);

  const handleRangeChange = useCallback(
    (nextRange) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (nextRange === '30d') next.delete('range');
          else next.set('range', nextRange);
          return next;
        },
        { replace: true }
      );
    },
    [setSearchParams]
  );

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setLoading(true);
    setError(null);

    adminApi
      .getOverview(range, { signal: controller.signal })
      .then((res) => {
        if (!active) return;
        setData(res);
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
  }, [range, reloadSeq]);

  const totals = data?.totals || {};
  const series = Array.isArray(data?.series) ? data.series : [];

  const activeSubsEntries = useMemo(() => {
    const raw = totals.active_subscriptions;
    if (!raw || typeof raw !== 'object') return [];
    return Object.entries(raw)
      .map(([code, count]) => ({ code, count: Math.max(0, Number(count) || 0) }))
      .filter((entry) => entry.count > 0)
      .sort((a, b) => b.count - a.count || a.code.localeCompare(b.code));
  }, [totals.active_subscriptions]);

  const activeSubsTotal = useMemo(
    () => activeSubsEntries.reduce((sum, item) => sum + item.count, 0),
    [activeSubsEntries]
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 className="font-display text-2xl font-bold tracking-tight text-vn-ink">
            {ta('admin.overview.title')}
          </h1>
          <p className="mt-1 text-sm text-vn-muted">{ta('admin.overview.subtitle')}</p>
        </div>

        <div
          role="group"
          aria-label={ta('admin.overview.rangeLabel')}
          className="inline-flex rounded-xl border border-vn-rule bg-vn-paper-hi p-1"
        >
          {RANGES.map((opt) => {
            const active = range === opt;
            return (
              <button
                key={opt}
                type="button"
                aria-pressed={active}
                onClick={() => handleRangeChange(opt)}
                className={cn(
                  'min-h-[38px] rounded-lg px-3.5 text-xs max-[19em]:px-2.5 font-semibold transition-colors duration-150',
                  active
                    ? 'bg-vn-lacquer text-white'
                    : 'text-vn-ink-2 hover:bg-vn-paper hover:text-vn-ink'
                )}
              >
                {ta(`admin.overview.range.${opt}`)}
              </button>
            );
          })}
        </div>
      </div>

      {error ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-vn-lacquer-soft bg-vn-lacquer/10 px-5 py-4 text-sm text-vn-lacquer-deep"
        >
          <div className="flex items-center gap-2.5 font-medium">
            <AlertCircle className="h-5 w-5 shrink-0" aria-hidden="true" />
            <span>{ta('admin.loadError')}</span>
          </div>
          <button
            type="button"
            onClick={() => setReloadSeq((prev) => prev + 1)}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-vn-lacquer-soft bg-vn-paper-hi px-3.5 text-xs font-semibold text-vn-lacquer-deep hover:bg-vn-paper"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{ta('admin.retry')}</span>
          </button>
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-5">
        <StatTile
          label={ta('admin.overview.kpi.users')}
          value={formatAdminNumber(totals.users ?? 0, lang)}
          subtext={ta('admin.overview.kpi.newUsers', {
            count: formatAdminNumber(totals.new_users ?? 0, lang)
          })}
          icon={Users}
          loading={loading}
        />
        <StatTile
          label={ta('admin.overview.kpi.guestSessions')}
          value={formatAdminNumber(totals.guest_sessions ?? 0, lang)}
          icon={UserCheck}
          loading={loading}
        />
        <StatTile
          label={ta('admin.overview.kpi.trips')}
          value={formatAdminNumber(totals.trips ?? 0, lang)}
          subtext={ta('admin.overview.kpi.newTrips', {
            count: formatAdminNumber(totals.new_trips ?? 0, lang)
          })}
          icon={Map}
          loading={loading}
        />
        <StatTile
          label={ta('admin.overview.kpi.revenue')}
          value={formatAdminCurrency(totals.revenue_vnd ?? 0, lang)}
          icon={CreditCard}
          loading={loading}
        />
        <StatTile
          label={ta('admin.overview.kpi.activeSubs')}
          value={formatAdminNumber(activeSubsTotal, lang)}
          subtext={
            activeSubsEntries.length > 0 ? (
              <div className="flex flex-wrap gap-1.5 pt-0.5">
                {activeSubsEntries.map((item) => (
                  <StatusBadge key={item.code} tone={item.code === 'plus' ? 'positive' : 'neutral'}>
                    {`${getPlanDisplayName(item.code, lang)}: ${formatAdminNumber(item.count, lang)}`}
                  </StatusBadge>
                ))}
              </div>
            ) : (
              ta('admin.overview.kpi.noActiveSubs')
            )
          }
          icon={Crown}
          loading={loading}
        />
      </div>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
        <ActivityTrendChart series={series} loading={loading} />
        <RevenueBarChart series={series} loading={loading} />
      </div>

      <AiSourceChart sourceMap={totals.trips_by_ai_source} loading={loading} />
    </div>
  );
}
