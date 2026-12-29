import { useEffect, useId, useState } from 'react';
import { Lock, LockOpen } from 'lucide-react';
import { useAuth } from '../../context/AuthContext.jsx';
import { adminApi } from '../../lib/adminApi.js';
import { cn } from '../../lib/cn.js';
import { useAdminI18n } from '../hooks/useAdminI18n.js';
import { formatAdminDateTime } from '../lib/adminFormat.js';
import { personName } from '../lib/recipients.js';
import ConfirmDialog from './ConfirmDialog.jsx';

export const BAN_REASON_MAX = 300;

/** Ban or unban. On the admin's own account it stays visible but off, and says why. */
export function BanButton({ user, onOpen, icon = true, className = '' }) {
  const id = useId();
  const { ta } = useAdminI18n();
  const { user: me } = useAuth();
  const banned = user.is_active === false;
  const self = !banned && me?.id != null && String(me.id) === String(user.id);
  const Icon = banned ? LockOpen : Lock;

  return (
    <div className={cn('flex flex-col items-start gap-1', className)}>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-disabled={self || undefined}
        aria-describedby={self ? `${id}-self` : undefined}
        aria-label={ta(banned ? 'admin.ban.unbanUser' : 'admin.ban.banUser', { name: personName(user) })}
        onClick={() => !self && onOpen(user)}
        className="inline-flex min-h-[44px] items-center gap-2 whitespace-nowrap rounded-xl border border-vn-rule bg-vn-paper-hi px-3.5 text-sm font-semibold text-vn-ink transition-colors duration-150 hover:border-vn-ink-2 aria-disabled:cursor-not-allowed aria-disabled:border-vn-rule aria-disabled:bg-vn-paper-2 aria-disabled:text-vn-muted"
      >
        {icon ? <Icon className="h-4 w-4" aria-hidden="true" /> : null}
        {ta(banned ? 'admin.ban.unban' : 'admin.ban.ban')}
      </button>
      {self ? (
        <span id={`${id}-self`} className="text-xs text-vn-muted">
          {ta('admin.ban.self')}
        </span>
      ) : null}
    </div>
  );
}

/** Open while `user` is set. `onDone` receives the updated account. */
export default function BanDialog({ user, onClose, onDone }) {
  const id = useId();
  const { ta, lang } = useAdminI18n();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const userId = user?.id;

  useEffect(() => {
    setReason('');
    setError('');
  }, [userId]);

  const banning = user?.is_active !== false;
  const name = user ? personName(user) : '';

  async function confirm() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      onDone(await adminApi.setUserBan(userId, { banned: banning, reason }), { banned: banning });
    } catch (err) {
      setError(
        ta(
          err?.code === 'ADMIN_SELF_BAN'
            ? 'admin.ban.self'
            : Number(err?.status) === 404
              ? 'admin.userDetail.notFound'
              : 'admin.ban.error'
        )
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <ConfirmDialog
      open={Boolean(user)}
      title={ta(banning ? 'admin.ban.confirmBan' : 'admin.ban.confirmUnban', { name })}
      cancelLabel={ta('admin.notifications.confirmCancel')}
      confirmLabel={
        busy ? ta('admin.ban.working') : error ? ta('admin.retry') : ta(banning ? 'admin.ban.ban' : 'admin.ban.unban')
      }
      busy={busy}
      onCancel={onClose}
      onConfirm={confirm}
    >
      {user ? (
        <div className="space-y-4 break-words">
          <p>{ta(banning ? 'admin.ban.effect' : 'admin.ban.unbanEffect')}</p>
          {banning ? (
            <div>
              <div className="mb-1.5 flex items-baseline justify-between gap-2">
                <label htmlFor={`${id}-reason`} className="text-sm font-semibold text-vn-ink">
                  {ta('admin.ban.reason')}
                </label>
                <span className="text-xs tabular-nums text-vn-muted">
                  {ta('admin.notifications.charCount', { count: reason.length, max: BAN_REASON_MAX })}
                </span>
              </div>
              <textarea
                id={`${id}-reason`}
                rows={3}
                maxLength={BAN_REASON_MAX}
                readOnly={busy}
                value={reason}
                aria-describedby={`${id}-reason-hint`}
                placeholder={ta('admin.ban.reasonPlaceholder')}
                onChange={(event) => setReason(event.target.value)}
                className="input resize-y !px-3 !py-2"
              />
              <p id={`${id}-reason-hint`} className="mt-1 text-xs text-vn-muted">
                {ta('admin.ban.reasonHint')}
              </p>
            </div>
          ) : (
            <p className="rounded-xl bg-vn-paper px-4 py-3 text-vn-ink">
              {ta('admin.ban.since', { time: formatAdminDateTime(user.banned_at, lang) })}
              <br />
              {user.ban_reason ? ta('admin.ban.reasonGiven', { reason: user.ban_reason }) : ta('admin.ban.noReason')}
            </p>
          )}
          <p role="alert" className="font-semibold text-vn-lacquer-deep empty:hidden">
            {error}
          </p>
        </div>
      ) : null}
    </ConfirmDialog>
  );
}
