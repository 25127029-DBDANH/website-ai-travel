import { X } from 'lucide-react';
import { useEffect, useId, useRef } from 'react';
import { useAdminI18n } from '../hooks/useAdminI18n.js';

function isOutsideDialog(event, dialogEl) {
  if (!dialogEl) return false;
  const rect = dialogEl.getBoundingClientRect();
  return (
    event.clientX < rect.left ||
    event.clientX > rect.right ||
    event.clientY < rect.top ||
    event.clientY > rect.bottom
  );
}

export default function ConfirmDialog({
  open,
  title,
  cancelLabel,
  confirmLabel,
  busy = false,
  onCancel,
  onConfirm,
  children
}) {
  const { ta } = useAdminI18n();
  const titleId = useId();
  const dialogRef = useRef(null);
  const pressedOutsideRef = useRef(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      if (!dialog.open && typeof dialog.showModal === 'function') {
        dialog.showModal();
      }
    } else if (dialog.open && typeof dialog.close === 'function') {
      dialog.close();
    }
  }, [open]);

  const handleClose = () => {
    const dialog = dialogRef.current;
    if (dialog) dialog.returnValue = '';
    if (open && !busy) {
      onCancel?.();
    }
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      data-lenis-prevent
      {...{ closedby: busy ? 'none' : 'any' }}
      className="admin-dialog w-[min(32rem,calc(100vw-2rem))] rounded-3xl border border-vn-rule bg-vn-paper-hi p-0 text-vn-ink shadow-soft"
      onCancel={(event) => {
        if (busy) {
          event.preventDefault();
          return;
        }
        onCancel?.();
      }}
      onClose={handleClose}
      onPointerDown={(event) => {
        pressedOutsideRef.current =
          !busy && event.target === dialogRef.current && isOutsideDialog(event, dialogRef.current);
      }}
      onClick={(event) => {
        if (busy) return;
        if (typeof HTMLDialogElement !== 'undefined' && 'closedBy' in HTMLDialogElement.prototype) return;
        if (event.target !== dialogRef.current) return;
        if (pressedOutsideRef.current && isOutsideDialog(event, dialogRef.current)) {
          onCancel?.();
        }
        pressedOutsideRef.current = false;
      }}
    >
      <div className="flex items-start justify-between gap-3 border-b border-vn-rule px-6 py-5">
        <h2 id={titleId} className="font-display text-lg font-extrabold text-vn-ink">
          {title}
        </h2>
        <button
          type="button"
          disabled={busy}
          onClick={onCancel}
          aria-label={ta('admin.notifications.confirmCancel')}
          className="grid h-10 w-10 shrink-0 place-items-center rounded-full text-vn-muted transition-colors duration-150 hover:bg-vn-paper-2 hover:text-vn-ink disabled:opacity-50"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      <div className="px-6 py-5 text-sm leading-relaxed text-vn-ink-2">
        {children}
      </div>

      <div className="flex flex-wrap justify-end gap-2.5 border-t border-vn-rule bg-vn-paper/60 px-6 py-4">
        <button
          type="button"
          autoFocus
          disabled={busy}
          onClick={onCancel}
          className="btn-secondary !min-h-[44px] !px-4 !py-2 text-sm"
        >
          {cancelLabel}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={onConfirm}
          className="btn-primary !min-h-[44px] !px-5 !py-2 text-sm"
        >
          {confirmLabel}
        </button>
      </div>
    </dialog>
  );
}
