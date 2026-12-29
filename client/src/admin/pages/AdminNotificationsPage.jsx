import { AlertCircle, CheckCircle2, ExternalLink, Megaphone, Trash2 } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import { adminApi } from '../../lib/adminApi.js';
import { isAbortError } from '../../lib/api.js';
import { generateUuidV4 } from '../../lib/auth.js';
import { useAdminI18n } from '../hooks/useAdminI18n.js';
import ConfirmDialog from '../components/ConfirmDialog.jsx';
import DataTable from '../components/DataTable.jsx';
import RecipientPicker from '../components/RecipientPicker.jsx';
import { useUrlTableState } from '../hooks/useUrlTableState.js';
import {
  BROADCAST_BODY_MAX,
  BROADCAST_TITLE_MAX,
  formatAdminDateTime,
  formatAdminNumber,
  validateBroadcastInput
} from '../lib/adminFormat.js';
import {
  addPeople,
  AUDIENCES,
  classifySendError,
  NO_RECIPIENTS,
  personName,
  toTarget
} from '../lib/recipients.js';

const NO_FILTERS = [];
const NAMES_SHOWN = 5;
const FIELD_ORDER = ['recipients', 'title', 'body', 'link'];

function audienceKey(row) {
  if (row.mode === 'search') return 'admin.notifications.to.group';
  if (row.mode === 'selected') return 'admin.notifications.to.selected';
  // Web-wide messages also reach guests, so nobody counted their recipients.
  return row.recipient_count == null ? 'admin.notifications.to.web' : 'admin.notifications.to.accounts';
}

export default function AdminNotificationsPage() {
  const { ta, lang } = useAdminI18n();
  const { page, pageSize, setPage, setPageSize } = useUrlTableState(NO_FILTERS);

  const titleId = useId();
  const bodyId = useId();
  const linkId = useId();

  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const presetId = searchParams.get('to');
  const presetPerson = useRef(location.state?.recipient);

  const recipientsId = useId();
  const [audience, setAudience] = useState('selected');
  const [selection, setSelection] = useState(NO_RECIPIENTS);
  const [accountCount, setAccountCount] = useState({ status: 'idle', value: null });
  const [countSeq, setCountSeq] = useState(0);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [link, setLink] = useState('');
  const [fieldErrors, setFieldErrors] = useState({});
  const [pendingPayload, setPendingPayload] = useState(null);
  const [checking, setChecking] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendProblem, setSendProblem] = useState(null);
  const [sendStatus, setSendStatus] = useState(null);
  // State updates come too late to stop the second click of a double click.
  const busy = useRef(false);
  // The key of an attempt whose answer was lost. The same message must go out with the same key.
  const lostAttempt = useRef(null);
  const form = useRef(null);

  const [removing, setRemoving] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteFailed, setDeleteFailed] = useState(false);
  const [deleted, setDeleted] = useState(false);
  const deletedNote = useRef(null);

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

  // Opened from a user's page: that person is already chosen.
  useEffect(() => {
    if (!presetId) return undefined;
    const known = presetPerson.current;
    if (known?.id === presetId) {
      setSelection((current) => addPeople(current, [known]));
      return undefined;
    }
    const controller = new AbortController();
    adminApi
      .getUserDetail(presetId, { signal: controller.signal })
      .then((res) => {
        if (!controller.signal.aborted && res?.user) setSelection((current) => addPeople(current, [res.user]));
      })
      .catch((err) => {
        if (controller.signal.aborted || isAbortError(err)) return;
        setSendStatus({ tone: 'error', text: ta('admin.recipients.presetError') });
      });
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a language change must not add the person again
  }, [presetId]);

  useEffect(() => {
    if (audience !== 'accounts') return undefined;
    const controller = new AbortController();
    setAccountCount({ status: 'loading', value: null });
    adminApi
      .previewRecipients({ mode: 'all' }, { signal: controller.signal })
      .then((res) => {
        if (!controller.signal.aborted) setAccountCount({ status: 'ready', value: Number(res?.recipient_count) || 0 });
      })
      .catch((err) => {
        if (controller.signal.aborted || isAbortError(err)) return;
        setAccountCount({ status: 'error', value: null });
      });
    return () => controller.abort();
  }, [audience, countSeq]);

  const number = (value) => formatAdminNumber(value, lang);
  const reloadHistory = () => {
    setReloadSeq((prev) => prev + 1);
    if (page !== 1) setPage(1);
  };

  const changeSelection = (next) => {
    setSelection(next);
    setFieldErrors((prev) => (prev.recipients ? { ...prev, recipients: undefined } : prev));
  };

  const showFieldErrors = (errors) => {
    setFieldErrors(errors);
    const first = FIELD_ORDER.find((name) => errors[name]);
    requestAnimationFrame(() => form.current?.querySelector(`[data-field="${first}"] input:not([type="radio"]), [data-field="${first}"] textarea`)?.focus());
  };

  const handleReviewSubmit = async (event) => {
    event.preventDefault();
    if (busy.current) return;
    setSendStatus(null);
    setSendProblem(null);
    const result = validateBroadcastInput({ title, body, link });
    const errors = { ...result.errors };
    if (audience === 'selected' && selection.people.length === 0) errors.recipients = 'recipients_required';
    if (Object.keys(errors).length) {
      showFieldErrors(errors);
      return;
    }
    setFieldErrors({});
    if (audience === 'web') {
      setPendingPayload({ audience, ...result.payload });
      return;
    }

    // The server counts, so an account deleted since the search is not promised a message.
    busy.current = true;
    setChecking(true);
    try {
      const recipients = toTarget(audience, selection);
      const { recipient_count: total } = await adminApi.previewRecipients(recipients);
      if (!total) {
        setSendStatus({ tone: 'error', text: ta('admin.notifications.nobody') });
        return;
      }
      const content = JSON.stringify([recipients, result.payload]);
      const requestKey = lostAttempt.current?.content === content ? lostAttempt.current.requestKey : generateUuidV4();
      setPendingPayload({ audience, ...result.payload, recipients, content, requestKey, expectedCount: total });
    } catch {
      setSendStatus({ tone: 'error', text: ta('admin.notifications.previewError') });
    } finally {
      busy.current = false;
      setChecking(false);
    }
  };

  const closeConfirm = () => {
    setPendingPayload(null);
    if (sendProblem === 'unknown') setSendStatus({ tone: 'error', text: ta('admin.notifications.unknownClosed') });
    setSendProblem(null);
  };

  const refuse = (text) => {
    setPendingPayload(null);
    setSendProblem(null);
    setSendStatus({ tone: 'error', text });
  };

  const handleSendFailure = async (err) => {
    const kind = classifySendError(err);
    if (pendingPayload.audience === 'web') {
      // This route has no key against repeats, so an unanswered send is never retried for the admin.
      if (kind === 'unknown') {
        reloadHistory();
        refuse(ta('admin.notifications.webUnknown'));
      } else refuse(ta('admin.notifications.sendError'));
      return;
    }
    if (kind === 'unknown') {
      lostAttempt.current = pendingPayload;
      setSendProblem('unknown');
    } else if (kind === 'changed') {
      try {
        const { recipient_count: total } = await adminApi.previewRecipients(pendingPayload.recipients);
        if (!total) return refuse(ta('admin.notifications.nobody'));
        setPendingPayload({ ...pendingPayload, expectedCount: total, requestKey: generateUuidV4() });
        setSendProblem('changed');
      } catch {
        refuse(ta('admin.notifications.previewError'));
      }
    } else if (kind === 'already') {
      lostAttempt.current = null;
      reloadHistory();
      refuse(ta('admin.notifications.already'));
    } else {
      lostAttempt.current = null;
      refuse(ta(kind === 'nobody' ? 'admin.notifications.nobody' : 'admin.notifications.sendError'));
    }
  };

  const handleConfirmSend = async () => {
    if (!pendingPayload || busy.current) return;
    busy.current = true;
    setSending(true);
    setSendStatus(null);
    try {
      const sent =
        pendingPayload.audience === 'web'
          ? await adminApi.sendBroadcast(pendingPayload)
          : await adminApi.sendNotification(pendingPayload);
      lostAttempt.current = null;
      setPendingPayload(null);
      setSendProblem(null);
      setSelection(NO_RECIPIENTS);
      setTitle('');
      setBody('');
      setLink('');
      setFieldErrors({});
      setSendStatus({
        tone: 'success',
        text:
          sent?.recipient_count == null
            ? ta('admin.notifications.sentWeb')
            : ta('admin.notifications.sentTo', { count: number(sent.recipient_count) })
      });
      if (presetId) {
        presetPerson.current = null;
        setSearchParams(new URLSearchParams(), { replace: true });
      }
      reloadHistory();
    } catch (err) {
      await handleSendFailure(err);
    } finally {
      busy.current = false;
      setSending(false);
    }
  };

  const handleDelete = async () => {
    if (!removing || busy.current) return;
    busy.current = true;
    setDeleting(true);
    setDeleteFailed(false);
    try {
      await adminApi.deleteNotification(removing.id);
      setRemoving(null);
      setDeleted(true);
      // The row and its button are gone: take the keyboard to the result.
      requestAnimationFrame(() => deletedNote.current?.focus());
      if (history.items.length === 1 && page > 1) setPage(page - 1);
      else setReloadSeq((prev) => prev + 1);
    } catch {
      setDeleteFailed(true);
    } finally {
      busy.current = false;
      setDeleting(false);
    }
  };

  let reach = ta('admin.notifications.reach.web');
  if (audience === 'selected') {
    reach = selection.people.length
      ? ta('admin.notifications.reach.count', { count: number(selection.people.length) })
      : ta('admin.notifications.reach.none');
  } else if (audience === 'accounts') {
    reach =
      accountCount.status === 'ready'
        ? ta('admin.notifications.reach.count', { count: number(accountCount.value) })
        : ta(`admin.notifications.reach.${accountCount.status === 'error' ? 'error' : 'loading'}`);
  }

  const confirmTitle = () => {
    if (!pendingPayload) return '';
    if (pendingPayload.audience === 'web') return ta('admin.notifications.confirmWeb');
    return ta(`admin.notifications.confirm${pendingPayload.audience === 'accounts' ? 'Accounts' : 'Count'}`, {
      count: number(pendingPayload.expectedCount)
    });
  };

  const columns = useMemo(
    () => [
      {
        key: 'title',
        header: ta('admin.notifications.col.title'),
        cellClassName: 'font-semibold text-vn-ink min-w-[160px] max-w-[240px] break-words'
      },
      {
        key: 'body',
        header: ta('admin.notifications.col.body'),
        cellClassName: 'min-w-[200px] max-w-[320px]',
        render: (row) => <p className="line-clamp-4 whitespace-pre-line break-words text-xs text-vn-ink-2">{row.body}</p>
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
        key: 'mode',
        header: ta('admin.notifications.col.audience'),
        cellClassName: 'min-w-[150px] max-w-[220px] text-xs text-vn-ink',
        render: (row) => <span className="break-words">{ta(audienceKey(row), { q: row.keyword || '' })}</span>
      },
      {
        key: 'recipient_count',
        header: ta('admin.notifications.col.recipients'),
        cellClassName: 'whitespace-nowrap text-xs tabular-nums text-vn-ink',
        render: (row) =>
          row.recipient_count == null
            ? ta('admin.notifications.notCounted')
            : ta('admin.notifications.people', { count: formatAdminNumber(row.recipient_count, lang) })
      },
      {
        key: 'read_count',
        header: ta('admin.notifications.col.read'),
        cellClassName: 'whitespace-nowrap text-xs tabular-nums text-vn-ink',
        render: (row) => ta('admin.notifications.people', { count: formatAdminNumber(row.read_count ?? 0, lang) })
      },
      {
        key: 'created_at',
        header: ta('admin.notifications.col.createdAt'),
        cellClassName: 'whitespace-nowrap text-xs tabular-nums text-vn-ink-2',
        render: (row) => formatAdminDateTime(row.created_at, lang)
      },
      {
        key: 'delete',
        header: <span className="sr-only">{ta('admin.notifications.delete')}</span>,
        align: 'right',
        render: (row) => (
          <button
            type="button"
            aria-haspopup="dialog"
            aria-label={ta('admin.notifications.deleteNamed', { title: row.title })}
            onClick={() => {
              setDeleted(false);
              setDeleteFailed(false);
              setRemoving(row);
            }}
            className="inline-flex min-h-[44px] items-center gap-2 whitespace-nowrap rounded-xl border border-vn-rule bg-vn-paper-hi px-3.5 text-sm font-semibold text-vn-ink transition-colors duration-150 hover:border-vn-ink-2"
          >
            <Trash2 className="h-4 w-4" aria-hidden="true" />
            {ta('admin.notifications.delete')}
          </button>
        )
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

        <form ref={form} onSubmit={handleReviewSubmit} noValidate className="mt-5 max-w-2xl space-y-5">
          <fieldset data-field="recipients" className="m-0 min-w-0 border-0 p-0">
            <legend className="label p-0">{ta('admin.recipients.legend')}</legend>
            <div className="grid gap-2 sm:grid-cols-3">
              {AUDIENCES.map((name) => (
                <label
                  key={name}
                  className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-vn-rule bg-vn-paper-hi px-3.5 py-3 transition-colors duration-150 hover:border-vn-ink-2 has-[:checked]:border-vn-lacquer has-[:checked]:bg-vn-lacquer/[0.07]"
                >
                  <input
                    type="radio"
                    name={`${recipientsId}-audience`}
                    value={name}
                    checked={audience === name}
                    onChange={() => {
                      setAudience(name);
                      setFieldErrors((prev) => ({ ...prev, recipients: undefined }));
                    }}
                    aria-describedby={`${recipientsId}-${name}`}
                    className="mt-0.5 h-4 w-4 shrink-0 accent-vn-lacquer"
                  />
                  <span className="min-w-0">
                    <span className="block text-sm font-semibold text-vn-ink">{ta(`admin.recipients.${name}`)}</span>
                    <span id={`${recipientsId}-${name}`} className="mt-0.5 block text-xs leading-relaxed text-vn-muted">
                      {ta(`admin.recipients.${name}Hint`)}
                    </span>
                  </span>
                </label>
              ))}
            </div>
            {audience === 'selected' ? (
              <div className="mt-4">
                <RecipientPicker selection={selection} onChange={changeSelection} />
              </div>
            ) : null}
            {fieldErrors.recipients ? (
              <p role="alert" className="mt-2 text-xs font-medium text-vn-lacquer-deep">
                {ta(`admin.notifications.error.${fieldErrors.recipients}`)}
              </p>
            ) : null}
          </fieldset>

          <div data-field="title">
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

          <div data-field="body">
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

          <div data-field="link">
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

          <div className="flex flex-wrap items-center gap-x-4 gap-y-3 border-t border-vn-rule pt-4">
            <button type="submit" aria-disabled={checking || sending} className="btn-primary !min-h-[44px] aria-disabled:opacity-70">
              {checking ? ta('admin.notifications.checking') : ta('admin.notifications.submit')}
            </button>
            <p role="status" className="min-w-0 flex-1 basis-60 text-sm font-semibold text-vn-ink">
              {reach}
            </p>
            {audience === 'accounts' && accountCount.status === 'error' ? (
              <button
                type="button"
                onClick={() => setCountSeq((prev) => prev + 1)}
                className="btn-secondary !min-h-[44px] !px-4 !py-2 text-sm"
              >
                {ta('admin.retry')}
              </button>
            ) : null}
          </div>
        </form>
      </section>

      <section className="space-y-3">
        <h2 className="font-display text-lg font-bold text-vn-ink">
          {ta('admin.notifications.historyTitle')}
        </h2>
        <p
          ref={deletedNote}
          tabIndex={-1}
          role="status"
          className="text-sm font-semibold text-vn-jade-ink outline-none empty:sr-only"
        >
          {deleted ? ta('admin.notifications.deleted') : ''}
        </p>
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
          minWidthClass="min-w-[1080px]"
        />
      </section>

      <ConfirmDialog
        open={Boolean(pendingPayload)}
        title={confirmTitle()}
        cancelLabel={ta('admin.notifications.confirmCancel')}
        confirmLabel={
          sending
            ? ta('admin.notifications.sending')
            : ta(sendProblem === 'unknown' ? 'admin.notifications.resend' : 'admin.notifications.confirmSend')
        }
        busy={sending}
        onCancel={closeConfirm}
        onConfirm={handleConfirmSend}
      >
        {pendingPayload ? (
          <div className="space-y-4 break-words">
            {pendingPayload.audience === 'selected' ? (
              <p>
                {selection.group
                  ? ta('admin.notifications.to.group', { q: selection.group })
                  : selection.people.slice(0, NAMES_SHOWN).map(personName).join(', ')}
                {!selection.group && selection.people.length > NAMES_SHOWN
                  ? ` ${ta('admin.notifications.andMore', { count: number(selection.people.length - NAMES_SHOWN) })}`
                  : ''}
              </p>
            ) : (
              <p>{ta(`admin.recipients.${pendingPayload.audience}Hint`)}</p>
            )}
            <div className="space-y-2 rounded-xl border border-vn-rule bg-vn-paper p-4">
              <p className="font-display text-sm font-bold text-vn-ink">{pendingPayload.title}</p>
              <p className="whitespace-pre-line text-sm text-vn-ink-2">{pendingPayload.body}</p>
              {pendingPayload.link ? (
                <p className="break-all text-xs font-semibold text-vn-lacquer-deep">{pendingPayload.link}</p>
              ) : null}
            </div>
            <p role="alert" className="font-semibold text-vn-lacquer-deep empty:hidden">
              {sendProblem
                ? ta(`admin.notifications.problem.${sendProblem}`, { count: number(pendingPayload.expectedCount) })
                : ''}
            </p>
          </div>
        ) : null}
      </ConfirmDialog>

      <ConfirmDialog
        open={Boolean(removing)}
        title={ta('admin.notifications.deleteTitle')}
        cancelLabel={ta('admin.notifications.confirmCancel')}
        confirmLabel={ta(deleting ? 'admin.notifications.deleting' : 'admin.notifications.deleteConfirm')}
        busy={deleting}
        onCancel={() => setRemoving(null)}
        onConfirm={handleDelete}
      >
        {removing ? (
          <div className="space-y-3 break-words">
            <p className="font-semibold text-vn-ink">{removing.title}</p>
            <p>
              {removing.recipient_count == null
                ? ta('admin.notifications.deleteWeb')
                : ta('admin.notifications.deleteCount', { count: number(removing.recipient_count) })}
            </p>
            <p role="alert" className="font-semibold text-vn-lacquer-deep empty:hidden">
              {deleteFailed ? ta('admin.notifications.deleteError') : ''}
            </p>
          </div>
        ) : null}
      </ConfirmDialog>
    </div>
  );
}
