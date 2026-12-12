import { AlertCircle, CheckCircle2, ExternalLink, Megaphone } from 'lucide-react';
import { useEffect, useId, useMemo, useState } from 'react';
import { adminApi } from '../../lib/adminApi.js';
import { isAbortError } from '../../lib/api.js';
import { useAdminI18n } from '../hooks/useAdminI18n.js';
import ConfirmDialog from '../components/ConfirmDialog.jsx';
import DataTable from '../components/DataTable.jsx';
import { useUrlTableState } from '../hooks/useUrlTableState.js';
import {
  BROADCAST_BODY_MAX,
  BROADCAST_TITLE_MAX,
  formatAdminDateTime,
  validateBroadcastInput
} from '../lib/adminFormat.js';

const NO_FILTERS = [];

export default function AdminNotificationsPage() {
  const { ta, lang } = useAdminI18n();
  const { page, pageSize, setPage, setPageSize } = useUrlTableState(NO_FILTERS);

  const titleId = useId();
  const bodyId = useId();
  const linkId = useId();

  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [link, setLink] = useState('');
  const [fieldErrors, setFieldErrors] = useState({});
  const [pendingPayload, setPendingPayload] = useState(null);
  const [sending, setSending] = useState(false);
  const [sendStatus, setSendStatus] = useState(null);

  const [history, setHistory] = useState({ items: [], total: 0 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [reloadSeq, setReloadSeq] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setLoading(true);
    setError(null);

    adminApi
      .listNotifications({ page, page_size: pageSize }, { signal: controller.signal })
      .then((res) => {
        if (!active) return;
        setHistory({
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
  }, [page, pageSize, reloadSeq]);

  const handleReviewSubmit = (event) => {
    event.preventDefault();
    setSendStatus(null);
    const result = validateBroadcastInput({ title, body, link });
    if (!result.valid) {
      setFieldErrors(result.errors);
      return;
    }
    setFieldErrors({});
    setPendingPayload(result.payload);
  };

  const handleConfirmSend = async () => {
    if (!pendingPayload || sending) return;
    setSending(true);
    setSendStatus(null);
    try {
      await adminApi.sendBroadcast(pendingPayload);
      setPendingPayload(null);
      setTitle('');
      setBody('');
      setLink('');
      setFieldErrors({});
      setSendStatus({ tone: 'success', text: ta('admin.notifications.sentSuccess') });
      setReloadSeq((prev) => prev + 1);
    } catch (err) {
      setPendingPayload(null);
      setSendStatus({
        tone: 'error',
        text: err?.message ? `${ta('admin.notifications.sendError')} (${err.message})` : ta('admin.notifications.sendError')
      });
    } finally {
      setSending(false);
    }
  };

  const columns = useMemo(
    () => [
      {
        key: 'title',
        header: ta('admin.notifications.col.title'),
        cellClassName: 'font-semibold text-vn-ink max-w-[240px]'
      },
      {
        key: 'body',
        header: ta('admin.notifications.col.body'),
        cellClassName: 'max-w-[360px] text-xs text-vn-ink-2 whitespace-pre-line'
      },
      {
        key: 'link',
        header: ta('admin.notifications.col.link'),
        render: (row) =>
          row.link ? (
            <span className="inline-flex max-w-[180px] items-center gap-1 truncate text-xs font-medium text-vn-lacquer-deep">
              <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">{row.link}</span>
            </span>
          ) : (
            ta('admin.none')
          )
      },
      {
        key: 'created_at',
        header: ta('admin.notifications.col.createdAt'),
        cellClassName: 'whitespace-nowrap text-xs tabular-nums text-vn-ink-2',
        render: (row) => formatAdminDateTime(row.created_at, lang)
      }
    ],
    [ta, lang]
  );

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-extrabold tracking-tight text-vn-ink">
          {ta('admin.notifications.title')}
        </h1>
        <p className="mt-1 text-sm text-vn-muted">{ta('admin.notifications.subtitle')}</p>
      </div>

      <section className="rounded-2xl border border-vn-rule bg-vn-paper-hi p-5 sm:p-6">
        <div className="flex items-center gap-2.5">
          <span className="grid h-9 w-9 place-items-center rounded-xl bg-vn-lacquer/10 text-vn-lacquer-deep">
            <Megaphone className="h-4 w-4" aria-hidden="true" />
          </span>
          <h2 className="font-display text-lg font-bold text-vn-ink">
            {ta('admin.notifications.composeTitle')}
          </h2>
        </div>

        <form onSubmit={handleReviewSubmit} noValidate className="mt-5 max-w-2xl space-y-4">
          <div>
            <div className="flex items-baseline justify-between gap-2">
              <label htmlFor={titleId} className="label !mb-1">
                {ta('admin.notifications.field.title')}
              </label>
              <span className="text-xs tabular-nums text-vn-muted">
                {ta('admin.notifications.charCount', {
                  count: title.trim().length,
                  max: BROADCAST_TITLE_MAX
                })}
              </span>
            </div>
            <input
              id={titleId}
              type="text"
              value={title}
              maxLength={BROADCAST_TITLE_MAX + 20}
              placeholder={ta('admin.notifications.field.titlePlaceholder')}
              aria-invalid={Boolean(fieldErrors.title)}
              aria-describedby={fieldErrors.title ? `${titleId}-err` : undefined}
              onChange={(event) => {
                setTitle(event.target.value);
                if (fieldErrors.title) {
                  setFieldErrors((prev) => ({ ...prev, title: undefined }));
                }
              }}
              className="input"
            />
            {fieldErrors.title ? (
              <p id={`${titleId}-err`} role="alert" className="mt-1 text-xs font-medium text-vn-lacquer-deep">
                {ta(`admin.notifications.error.${fieldErrors.title}`)}
              </p>
            ) : null}
          </div>

          <div>
            <div className="flex items-baseline justify-between gap-2">
              <label htmlFor={bodyId} className="label !mb-1">
                {ta('admin.notifications.field.body')}
              </label>
              <span className="text-xs tabular-nums text-vn-muted">
                {ta('admin.notifications.charCount', {
                  count: body.trim().length,
                  max: BROADCAST_BODY_MAX
                })}
              </span>
            </div>
            <textarea
              id={bodyId}
              rows={4}
              value={body}
              placeholder={ta('admin.notifications.field.bodyPlaceholder')}
              aria-invalid={Boolean(fieldErrors.body)}
              aria-describedby={fieldErrors.body ? `${bodyId}-err` : undefined}
              onChange={(event) => {
                setBody(event.target.value);
                if (fieldErrors.body) {
                  setFieldErrors((prev) => ({ ...prev, body: undefined }));
                }
              }}
              className="input min-h-[112px] resize-y"
            />
            {fieldErrors.body ? (
              <p id={`${bodyId}-err`} role="alert" className="mt-1 text-xs font-medium text-vn-lacquer-deep">
                {ta(`admin.notifications.error.${fieldErrors.body}`)}
              </p>
            ) : null}
          </div>

          <div>
            <label htmlFor={linkId} className="label !mb-1">
              {ta('admin.notifications.field.link')}
            </label>
            <input
              id={linkId}
              type="text"
              value={link}
              placeholder={ta('admin.notifications.field.linkPlaceholder')}
              aria-invalid={Boolean(fieldErrors.link)}
              aria-describedby={fieldErrors.link ? `${linkId}-err` : `${linkId}-hint`}
              onChange={(event) => {
                setLink(event.target.value);
                if (fieldErrors.link) {
                  setFieldErrors((prev) => ({ ...prev, link: undefined }));
                }
              }}
              className="input"
            />
            <p id={`${linkId}-hint`} className="mt-1 text-xs text-vn-muted">
              {ta('admin.notifications.field.linkHint')}
            </p>
            {fieldErrors.link ? (
              <p id={`${linkId}-err`} role="alert" className="mt-1 text-xs font-medium text-vn-lacquer-deep">
                {ta(`admin.notifications.error.${fieldErrors.link}`)}
              </p>
            ) : null}
          </div>

          {sendStatus ? (
            <div
              role={sendStatus.tone === 'error' ? 'alert' : 'status'}
              aria-live="polite"
              className={
                sendStatus.tone === 'error'
                  ? 'flex items-start gap-2 rounded-xl border border-vn-lacquer-soft bg-vn-lacquer/10 px-4 py-3 text-sm font-medium text-vn-lacquer-deep'
                  : 'flex items-start gap-2 rounded-xl border border-vn-jade-soft bg-vn-jade-soft/45 px-4 py-3 text-sm font-medium text-vn-jade-ink'
              }
            >
              {sendStatus.tone === 'error' ? (
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              ) : (
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              )}
              <span>{sendStatus.text}</span>
            </div>
          ) : null}

          <div className="pt-1">
            <button type="submit" disabled={sending} className="btn-primary !min-h-[44px]">
              {sending ? ta('admin.notifications.sending') : ta('admin.notifications.submit')}
            </button>
          </div>
        </form>
      </section>

      <section className="space-y-3">
        <h2 className="font-display text-lg font-bold text-vn-ink">
          {ta('admin.notifications.historyTitle')}
        </h2>
        <DataTable
          caption={ta('admin.notifications.historyTitle')}
          columns={columns}
          rows={history.items}
          loading={loading}
          error={error ? ta('admin.loadError') : null}
          onRetry={() => setReloadSeq((prev) => prev + 1)}
          page={page}
          pageSize={pageSize}
          total={history.total}
          onPageChange={setPage}
          onPageSizeChange={setPageSize}
          minWidthClass="min-w-[640px]"
        />
      </section>

      <ConfirmDialog
        open={Boolean(pendingPayload)}
        title={ta('admin.notifications.confirmTitle')}
        cancelLabel={ta('admin.notifications.confirmCancel')}
        confirmLabel={sending ? ta('admin.notifications.sending') : ta('admin.notifications.confirmSend')}
        busy={sending}
        onCancel={() => setPendingPayload(null)}
        onConfirm={handleConfirmSend}
      >
        <p className="text-sm text-vn-ink-2">{ta('admin.notifications.confirmWarning')}</p>
        {pendingPayload ? (
          <div className="mt-4 space-y-2 rounded-xl border border-vn-rule bg-vn-paper p-4">
            <p className="font-display text-sm font-bold text-vn-ink">{pendingPayload.title}</p>
            <p className="whitespace-pre-line text-sm text-vn-ink-2">{pendingPayload.body}</p>
            {pendingPayload.link ? (
              <p className="break-all text-xs font-semibold text-vn-lacquer-deep">
                {pendingPayload.link}
              </p>
            ) : null}
          </div>
        ) : null}
      </ConfirmDialog>
    </div>
  );
}
