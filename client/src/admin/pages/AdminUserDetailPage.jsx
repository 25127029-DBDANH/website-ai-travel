import { AlertCircle, ArrowLeft, RefreshCw, Send, UserRound } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { adminApi } from '../../lib/adminApi.js';
import { isAbortError } from '../../lib/api.js';
import { getPlanDisplayName } from '../../lib/billing.js';
import { cn } from '../../lib/cn.js';
import { useAdminI18n } from '../hooks/useAdminI18n.js';
import BanDialog, { BanButton } from '../components/BanDialog.jsx';
import DataTable from '../components/DataTable.jsx';
import StatusBadge from '../components/StatusBadge.jsx';
import {
  formatAdminCurrency,
  formatAdminDate,
  formatAdminDateTime,
  formatAdminNumber
} from '../lib/adminFormat.js';
import { personName } from '../lib/recipients.js';

const USER_TABS = ['profile', 'subscriptions', 'payments', 'trips', 'timeline'];

function paymentTone(status) {
  if (status === 'paid') return 'positive';
  if (status === 'pending') return 'warning';
  if (status === 'failed' || status === 'cancelled') return 'danger';
  return 'neutral';
}

function subTone(status) {
  if (status === 'active') return 'positive';
  if (status === 'cancelled') return 'danger';
  return 'neutral';
}

function timelineTone(kind) {
  if (kind === 'payment') return 'positive';
  if (kind === 'subscription') return 'accent';
  if (kind === 'trip') return 'warning';
  return 'neutral';
}

export default function AdminUserDetailPage() {
  const { id } = useParams();
  const { ta, lang } = useAdminI18n();
  const [searchParams, setSearchParams] = useSearchParams();
  const tabBaseId = useId();
  const tabRefs = useRef([]);

  const rawTab = searchParams.get('tab');
  const activeTab = USER_TABS.includes(rawTab) ? rawTab : 'profile';

  const [data, setData] = useState(null);
  const [avatarFailed, setAvatarFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [reloadSeq, setReloadSeq] = useState(0);
  const [banOpen, setBanOpen] = useState(false);
  const [banNote, setBanNote] = useState('');

  const selectTab = (nextTab) => {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (nextTab === 'profile') next.delete('tab');
        else next.set('tab', nextTab);
        return next;
      },
      { replace: true }
    );
  };

  useEffect(() => {
    if (!id) return undefined;
    const controller = new AbortController();
    let active = true;
    setLoading(true);
    setError(null);
    setBanNote('');

    adminApi
      .getUserDetail(id, { signal: controller.signal })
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
  }, [id, reloadSeq]);

  const handleTabKeyDown = (event, index) => {
    let nextIndex = null;
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % USER_TABS.length;
    else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + USER_TABS.length) % USER_TABS.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = USER_TABS.length - 1;
    if (nextIndex === null) return;
    event.preventDefault();
    const nextTab = USER_TABS[nextIndex];
    selectTab(nextTab);
    const btn = tabRefs.current[nextIndex];
    btn?.focus();
    btn?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  };

  const user = data?.user || null;
  const subscriptions = Array.isArray(data?.subscriptions) ? data.subscriptions : [];
  const payments = Array.isArray(data?.payments) ? data.payments : [];
  const trips = Array.isArray(data?.trips) ? data.trips : [];
  const usage = Array.isArray(data?.usage) ? data.usage : [];
  const timeline = Array.isArray(data?.timeline) ? data.timeline : [];

  const subscriptionColumns = useMemo(
    () => [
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
        render: (row) => (
          <StatusBadge tone={subTone(row.status)}>
            {ta(`admin.subscriptions.status.${row.status}`) !== `admin.subscriptions.status.${row.status}`
              ? ta(`admin.subscriptions.status.${row.status}`)
              : row.status}
          </StatusBadge>
        )
      },
      {
        key: 'started_at',
        header: ta('admin.subscriptions.col.startedAt'),
        cellClassName: 'whitespace-nowrap text-xs tabular-nums',
        render: (row) => formatAdminDateTime(row.started_at, lang)
      },
      {
        key: 'expires_at',
        header: ta('admin.subscriptions.col.expiresAt'),
        cellClassName: 'whitespace-nowrap text-xs tabular-nums',
        render: (row) => formatAdminDateTime(row.expires_at, lang)
      }
    ],
    [ta, lang]
  );

  const paymentColumns = useMemo(
    () => [
      {
        key: 'id',
        header: ta('admin.payments.col.id'),
        cellClassName: 'text-xs text-vn-muted tabular-nums'
      },
      {
        key: 'plan_code',
        header: ta('admin.payments.col.plan'),
        render: (row) => `${getPlanDisplayName(row.plan_code || 'free', lang)} (${row.billing || '—'})`
      },
      {
        key: 'amount_vnd',
        align: 'right',
        header: ta('admin.payments.col.amount'),
        render: (row) => formatAdminCurrency(row.amount_vnd, lang)
      },
      {
        key: 'provider',
        header: ta('admin.payments.col.provider'),
        render: (row) => row.provider || ta('admin.none')
      },
      {
        key: 'status',
        header: ta('admin.payments.col.status'),
        render: (row) => (
          <StatusBadge tone={paymentTone(row.status)}>
            {ta(`admin.payments.status.${row.status}`) !== `admin.payments.status.${row.status}`
              ? ta(`admin.payments.status.${row.status}`)
              : row.status}
          </StatusBadge>
        )
      },
      {
        key: 'paid_at',
        header: ta('admin.payments.col.paidAt'),
        cellClassName: 'whitespace-nowrap text-xs tabular-nums',
        render: (row) => formatAdminDateTime(row.paid_at, lang)
      }
    ],
    [ta, lang]
  );

  const tripColumns = useMemo(
    () => [
      {
        key: 'title',
        header: ta('admin.trips.col.title'),
        cellClassName: 'font-semibold text-vn-ink max-w-[260px] truncate'
      },
      {
        key: 'days',
        header: ta('admin.trips.col.daysPlaces'),
        cellClassName: 'whitespace-nowrap text-xs tabular-nums',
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
        render: (row) => formatAdminCurrency(row.total_estimated ?? row.budget, lang)
      },
      {
        key: 'ai_source',
        header: ta('admin.trips.col.aiSource'),
        render: (row) => <StatusBadge>{row.ai_source || 'unknown'}</StatusBadge>
      },
      {
        key: 'created_at',
        header: ta('admin.trips.col.createdAt'),
        cellClassName: 'whitespace-nowrap text-xs tabular-nums',
        render: (row) => formatAdminDateTime(row.created_at, lang)
      }
    ],
    [ta, lang]
  );

  const usageColumns = useMemo(
    () => [
      { key: 'metric', header: ta('admin.userDetail.col.metric'), cellClassName: 'font-medium' },
      { key: 'period', header: ta('admin.userDetail.col.period'), cellClassName: 'tabular-nums' },
      {
        key: 'count',
        align: 'right',
        header: ta('admin.userDetail.col.count'),
        render: (row) => formatAdminNumber(row.count ?? 0, lang)
      }
    ],
    [ta, lang]
  );

  if (loading) {
    return (
      <div className="space-y-4" role="status" aria-busy="true">
        <div className="h-6 w-40 rounded bg-vn-paper-2 motion-safe:animate-pulse" />
        <div className="h-36 w-full rounded-2xl border border-vn-rule bg-vn-paper-hi motion-safe:animate-pulse" />
        <div className="h-64 w-full rounded-2xl border border-vn-rule bg-vn-paper-hi motion-safe:animate-pulse" />
      </div>
    );
  }

  if (error) {
    const isNotFound = Number(error?.status) === 404;
    return (
      <div className="space-y-4">
        <Link
          to="/admin/users"
          className="inline-flex min-h-[44px] items-center gap-2 text-sm font-semibold text-vn-lacquer-deep hover:underline"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          <span>{ta('admin.backToUsers')}</span>
        </Link>
        <div
          role="alert"
          className="flex flex-col items-center gap-3 rounded-2xl border border-vn-rule bg-vn-paper-hi p-10 text-center"
        >
          <AlertCircle className="h-8 w-8 text-vn-lacquer-deep" aria-hidden="true" />
          <p className="text-base font-bold text-vn-ink">
            {isNotFound ? ta('admin.userDetail.notFound') : ta('admin.loadError')}
          </p>
          {!isNotFound ? (
            <button
              type="button"
              onClick={() => setReloadSeq((prev) => prev + 1)}
              className="btn-secondary !min-h-[44px] text-sm"
            >
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              <span>{ta('admin.retry')}</span>
            </button>
          ) : null}
        </div>
      </div>
    );
  }

  if (!user) return null;

  const authMethods = [
    user.has_password ? ta('admin.userDetail.auth.password') : null,
    user.has_google ? ta('admin.userDetail.auth.google') : null
  ].filter(Boolean);

  return (
    <div className="space-y-6">
      <Link
        to="/admin/users"
        className="inline-flex min-h-[44px] items-center gap-2 text-sm font-semibold text-vn-ink-2 transition-colors duration-150 hover:text-vn-lacquer-deep"
      >
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        <span>{ta('admin.backToUsers')}</span>
      </Link>

      <section className="rounded-2xl border border-vn-rule bg-vn-paper-hi p-5 sm:p-6">
        <div className="flex flex-wrap items-center gap-4">
          {user.avatar_url && !avatarFailed ? (
            <img
              src={user.avatar_url}
              alt=""
              width="56"
              height="56"
              onError={() => setAvatarFailed(true)}
              className="h-14 w-14 shrink-0 rounded-full border border-vn-rule object-cover"
            />
          ) : (
            <span
              aria-hidden="true"
              className="grid h-14 w-14 shrink-0 place-items-center rounded-full border border-vn-rule bg-vn-paper text-vn-lacquer-deep"
            >
              <UserRound className="h-7 w-7" />
            </span>
          )}
          <div className="min-w-0 flex-1 basis-52">
            <h1 className="break-words font-display text-xl font-extrabold text-vn-ink sm:text-2xl">
              {user.full_name || user.username}
            </h1>
            <p className="mt-0.5 break-words text-sm text-vn-muted">
              {`@${user.username}`}
              {user.email ? ` · ${user.email}` : ''}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge tone={user.plan_code === 'plus' ? 'accent' : 'neutral'}>
              {getPlanDisplayName(user.plan_code || 'free', lang)}
            </StatusBadge>
            <StatusBadge tone={user.is_active ? 'positive' : 'danger'}>
              {user.is_active ? ta('admin.users.statusActive') : ta('admin.users.statusInactive')}
            </StatusBadge>
          </div>
        </div>
        {!user.is_active ? (
          <div className="mt-4 break-words rounded-xl border border-vn-lacquer-soft bg-vn-lacquer/[0.07] px-4 py-3 text-sm text-vn-ink">
            <p>{ta('admin.ban.since', { time: formatAdminDateTime(user.banned_at, lang) })}</p>
            <p className="mt-0.5 whitespace-pre-line font-semibold">
              {user.ban_reason ? ta('admin.ban.reasonGiven', { reason: user.ban_reason }) : ta('admin.ban.noReason')}
            </p>
          </div>
        ) : null}
        <div className="mt-5 flex flex-wrap items-start gap-2.5 border-t border-vn-rule pt-4">
          <Link
            to={`/admin/notifications?to=${encodeURIComponent(user.id)}`}
            state={{
              recipient: {
                id: user.id,
                username: user.username,
                full_name: user.full_name,
                email: user.email,
                is_active: user.is_active
              }
            }}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-vn-rule bg-vn-paper-hi px-3.5 text-sm font-semibold text-vn-ink transition-colors duration-150 hover:border-vn-ink-2"
          >
            <Send className="h-4 w-4" aria-hidden="true" />
            {ta('admin.userDetail.message')}
          </Link>
          <BanButton
            user={user}
            onOpen={() => {
              setBanNote('');
              setBanOpen(true);
            }}
          />
        </div>
        <p role="status" className="mt-3 text-sm font-semibold text-vn-jade-ink empty:sr-only">
          {banNote}
        </p>
      </section>

      <BanDialog
        user={banOpen ? user : null}
        onClose={() => setBanOpen(false)}
        onDone={(updated, { banned }) => {
          setData((prev) => ({ ...prev, user: { ...prev.user, ...updated } }));
          setBanOpen(false);
          setBanNote(ta(banned ? 'admin.ban.banned' : 'admin.ban.unbanned', { name: personName(updated) }));
        }}
      />

      <div>
        <div
          role="tablist"
          aria-label={ta('admin.userDetail.tabsLabel')}
          className="scrollbar-thin flex overflow-x-auto border-b border-vn-rule"
        >
          {USER_TABS.map((tabKey, idx) => {
            const isSelected = activeTab === tabKey;
            const countSuffix =
              tabKey === 'subscriptions'
                ? ` (${subscriptions.length})`
                : tabKey === 'payments'
                  ? ` (${payments.length})`
                  : tabKey === 'trips'
                    ? ` (${trips.length})`
                    : tabKey === 'timeline'
                      ? ` (${timeline.length})`
                      : '';
            return (
              <button
                key={tabKey}
                ref={(el) => {
                  tabRefs.current[idx] = el;
                }}
                type="button"
                role="tab"
                id={`${tabBaseId}-tab-${tabKey}`}
                aria-selected={isSelected}
                tabIndex={isSelected ? 0 : -1}
                onClick={() => selectTab(tabKey)}
                onKeyDown={(event) => handleTabKeyDown(event, idx)}
                className={cn(
                  'relative min-h-[44px] shrink-0 whitespace-nowrap px-4 py-2.5 text-sm font-semibold transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-vn-lacquer',
                  isSelected
                    ? "text-vn-lacquer-deep after:absolute after:inset-x-0 after:bottom-0 after:border-b-[3px] after:border-vn-lacquer after:content-['']"
                    : 'text-vn-ink-2 hover:text-vn-ink'
                )}
              >
                {`${ta(`admin.userDetail.tab.${tabKey}`)}${countSuffix}`}
              </button>
            );
          })}
        </div>

        <div
          role="tabpanel"
          aria-labelledby={`${tabBaseId}-tab-${activeTab}`}
          className="pt-5"
        >
          {activeTab === 'profile' ? (
            <div className="space-y-6">
              <dl className="grid grid-cols-1 gap-4 rounded-2xl border border-vn-rule bg-vn-paper-hi p-5 sm:grid-cols-2 lg:grid-cols-3">
                {[
                  [ta('admin.userDetail.field.id'), user.id],
                  [ta('admin.userDetail.field.username'), user.username],
                  [ta('admin.userDetail.field.fullName'), user.full_name || ta('admin.none')],
                  [ta('admin.userDetail.field.email'), user.email || ta('admin.none')],
                  [
                    ta('admin.userDetail.field.verified'),
                    user.email_verified ? ta('admin.yes') : ta('admin.no')
                  ],
                  [
                    ta('admin.userDetail.field.active'),
                    user.is_active ? ta('admin.users.statusActive') : ta('admin.users.statusInactive')
                  ],
                  [
                    ta('admin.userDetail.field.plan'),
                    getPlanDisplayName(user.plan_code || 'free', lang)
                  ],
                  [
                    ta('admin.userDetail.field.authMethod'),
                    authMethods.length > 0 ? authMethods.join(', ') : ta('admin.none')
                  ],
                  [ta('admin.userDetail.field.createdAt'), formatAdminDateTime(user.created_at, lang)],
                  [ta('admin.userDetail.field.lastTrip'), formatAdminDateTime(user.last_trip_at, lang)]
                ].map(([label, val]) => (
                  <div key={label} className="min-w-0">
                    <dt className="text-xs font-semibold uppercase tracking-[0.06em] text-vn-muted">
                      {label}
                    </dt>
                    <dd className="mt-1 break-words text-sm font-semibold text-vn-ink">
                      {val}
                    </dd>
                  </div>
                ))}
              </dl>

              <div className="space-y-2">
                <h2 className="font-display text-base font-bold text-vn-ink">
                  {ta('admin.userDetail.usageTitle')}
                </h2>
                <DataTable
                  caption={ta('admin.userDetail.usageTitle')}
                  columns={usageColumns}
                  rows={usage}
                  rowKey={(row, idx) => `${row.metric}-${row.period}-${idx}`}
                  emptyBody={ta('admin.userDetail.usageEmpty')}
                  showPagination={false}
                  minWidthClass="min-w-[420px]"
                />
              </div>
            </div>
          ) : null}

          {activeTab === 'subscriptions' ? (
            <DataTable
              caption={ta('admin.userDetail.tab.subscriptions')}
              columns={subscriptionColumns}
              rows={subscriptions}
              showPagination={false}
              minWidthClass="min-w-[540px]"
            />
          ) : null}

          {activeTab === 'payments' ? (
            <DataTable
              caption={ta('admin.userDetail.tab.payments')}
              columns={paymentColumns}
              rows={payments}
              showPagination={false}
              minWidthClass="min-w-[640px]"
            />
          ) : null}

          {activeTab === 'trips' ? (
            <DataTable
              caption={ta('admin.userDetail.tab.trips')}
              columns={tripColumns}
              rows={trips}
              showPagination={false}
              minWidthClass="min-w-[620px]"
            />
          ) : null}

          {activeTab === 'timeline' ? (
            <div className="rounded-2xl border border-vn-rule bg-vn-paper-hi p-5">
              {timeline.length === 0 ? (
                <p className="py-8 text-center text-sm text-vn-muted">
                  {ta('admin.userDetail.timelineEmpty')}
                </p>
              ) : (
                <ol className="m-0 list-none divide-y divide-vn-rule/70 p-0">
                  {timeline.map((event, idx) => {
                    const kindKey = `admin.userDetail.kind.${event.kind}`;
                    const kindLabel = ta(kindKey) !== kindKey ? ta(kindKey) : event.kind;
                    return (
                      <li
                        key={`${event.at}-${event.kind}-${event.ref_id || idx}`}
                        className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
                      >
                        <div className="flex min-w-0 items-center gap-3">
                          <StatusBadge tone={timelineTone(event.kind)}>{kindLabel}</StatusBadge>
                          <div className="min-w-0">
                            <p className="truncate text-sm font-semibold text-vn-ink">
                              {event.label}
                            </p>
                            {event.ref_id ? (
                              <p className="text-xs tabular-nums text-vn-muted">{event.ref_id}</p>
                            ) : null}
                          </div>
                        </div>
                        <time
                          dateTime={event.at}
                          className="shrink-0 text-xs tabular-nums text-vn-ink-2"
                        >
                          {formatAdminDateTime(event.at, lang)}
                        </time>
                      </li>
                    );
                  })}
                </ol>
              )}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
