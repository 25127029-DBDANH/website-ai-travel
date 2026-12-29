import { Star } from 'lucide-react';
import { useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { useFeedbackText } from '../../components/feedback/useFeedbackText.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { adminApi } from '../../lib/adminApi.js';
import { useAdminI18n } from '../hooks/useAdminI18n.js';
import { formatAdminDateTime } from '../lib/adminFormat.js';
import ConfirmDialog from './ConfirmDialog.jsx';
import StatusBadge from './StatusBadge.jsx';

export const FEEDBACK_STATUSES = ['new', 'reviewed', 'resolved'];
const NOTE_MAX = 4000;
const LINK_CLASS = 'inline-flex min-h-[44px] items-center font-semibold text-vn-lacquer-deep underline underline-offset-2';

export function RatingText({ rating }) {
  const { ta } = useAdminI18n();
  if (!rating) return ta('admin.none');
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap font-semibold tabular-nums">
      <Star className="h-4 w-4 fill-vn-saffron text-vn-ink-2" aria-hidden="true" />
      <span aria-hidden="true">{rating}/5</span>
      <span className="sr-only">{ta('admin.feedback.stars', { n: rating })}</span>
    </span>
  );
}

function TripReference({ row }) {
  const { ta } = useAdminI18n();
  const { user } = useAuth();
  if (!row.trip_id) return ta('admin.feedback.detail.tripGone');
  if (!row.user_id) return ta('admin.feedback.detail.guestTrip');
  // The trip page only opens for its owner, so do not offer a link that ends in "not found".
  if (row.user_id === user?.id) {
    return (
      <Link className={LINK_CLASS} to={`/trip/${encodeURIComponent(row.trip_id)}`}>
        {ta('admin.feedback.detail.openTrip')}
      </Link>
    );
  }
  return (
    <Link className={LINK_CLASS} to={`/admin/users/${encodeURIComponent(row.user_id)}?tab=trips`}>
      {ta('admin.feedback.detail.ownerTrips')}
    </Link>
  );
}

/** `edits` is owned by the page, so a note survives closing the dialog before it was saved. */
export default function FeedbackDetail({ row, edits, onEdit, onClose, onSaved }) {
  const id = useId();
  const { ta, lang } = useAdminI18n();
  const { tf } = useFeedbackText();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const value = { status: row?.status ?? 'new', admin_note: row?.admin_note ?? '', ...edits };

  async function save() {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try {
      onSaved(await adminApi.updateFeedback(row.id, value));
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  const facts = row
    ? [
        [ta('admin.feedback.col.createdAt'), formatAdminDateTime(row.created_at, lang)],
        [ta('admin.feedback.col.rating'), <RatingText key="rating" rating={row.rating} />],
        row.would_reuse && [ta('admin.feedback.detail.reuse'), tf(`reuse.${row.would_reuse}`)],
        [
          ta('admin.feedback.detail.sender'),
          row.user_id ? (
            <Link key="user" className={LINK_CLASS} to={`/admin/users/${encodeURIComponent(row.user_id)}`}>
              {ta('admin.feedback.detail.account')}
            </Link>
          ) : (
            ta('admin.feedback.detail.guest')
          )
        ],
        row.kind === 'trip' && [ta('admin.feedback.detail.trip'), <TripReference key="trip" row={row} />],
        row.page && [ta('admin.feedback.detail.page'), row.page],
        row.lang && [ta('admin.feedback.detail.lang'), row.lang]
      ].filter(Boolean)
    : [];

  return (
    <ConfirmDialog
      open={Boolean(row)}
      title={ta('admin.feedback.detail.title')}
      cancelLabel={ta('admin.feedback.detail.close')}
      confirmLabel={busy ? ta('admin.feedback.detail.saving') : ta('admin.feedback.detail.save')}
      busy={busy}
      onCancel={() => {
        setFailed(false);
        onClose();
      }}
      onConfirm={save}
    >
      {row ? (
        <div className="space-y-5">
          {row.comment || !row.other_detail ? (
            <p className="whitespace-pre-wrap break-words rounded-xl bg-vn-paper px-4 py-3 text-base text-vn-ink">
              {row.comment || <span className="text-vn-muted">{ta('admin.feedback.noComment')}</span>}
            </p>
          ) : null}
          {row.issues?.length ? (
            <div className="flex flex-wrap gap-1.5">
              {row.issues.map((code) => <StatusBadge key={code} tone="warning">{tf(`issue.${code}`)}</StatusBadge>)}
            </div>
          ) : null}
          {row.other_detail ? (
            <div>
              <p className="mb-1 text-xs font-semibold text-vn-ink-2">{ta('admin.feedback.detail.other')}</p>
              <p className="whitespace-pre-wrap break-words rounded-xl bg-vn-paper px-4 py-3 text-base text-vn-ink">
                {row.other_detail}
              </p>
            </div>
          ) : null}
          <dl className="m-0 grid grid-cols-[minmax(0,8rem)_minmax(0,1fr)] items-center gap-x-4 gap-y-2">
            {facts.map(([label, content]) => (
              <div key={label} className="contents">
                <dt className="text-vn-muted">{label}</dt>
                <dd className="m-0 break-words text-vn-ink">{content}</dd>
              </div>
            ))}
          </dl>
          <fieldset className="m-0 min-w-0 border-0 p-0" disabled={busy}>
            <legend className="mb-1.5 p-0 text-xs font-semibold text-vn-ink-2">{ta('admin.feedback.filter.status')}</legend>
            <div className="flex flex-wrap gap-2">
              {FEEDBACK_STATUSES.map((status) => (
                <label
                  key={status}
                  className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-xl border border-vn-rule bg-vn-paper-hi px-3.5 font-semibold text-vn-ink has-[:checked]:border-vn-lacquer has-[:checked]:bg-vn-lacquer/10"
                >
                  <input
                    type="radio"
                    name={`${id}-status`}
                    value={status}
                    checked={value.status === status}
                    onChange={() => onEdit({ ...edits, status })}
                    className="h-4 w-4 accent-vn-lacquer"
                  />
                  {ta(`admin.feedback.status.${status}`)}
                </label>
              ))}
            </div>
          </fieldset>
          <div>
            <label htmlFor={`${id}-note`} className="mb-1.5 block text-xs font-semibold text-vn-ink-2">
              {ta('admin.feedback.detail.note')}
            </label>
            <textarea
              id={`${id}-note`}
              rows={3}
              maxLength={NOTE_MAX}
              readOnly={busy}
              value={value.admin_note ?? ''}
              placeholder={ta('admin.feedback.detail.notePlaceholder')}
              onChange={(event) => onEdit({ ...edits, admin_note: event.target.value })}
              className="w-full rounded-xl border border-vn-rule bg-vn-paper-hi px-3 py-2 text-base text-vn-ink placeholder:text-vn-muted focus:border-vn-lacquer focus:outline-none focus:ring-2 focus:ring-vn-lacquer/20 sm:text-sm"
            />
          </div>
          <p role="alert" className="font-semibold text-vn-lacquer-deep empty:hidden">
            {failed ? ta('admin.feedback.detail.saveError') : ''}
          </p>
        </div>
      ) : null}
    </ConfirmDialog>
  );
}
