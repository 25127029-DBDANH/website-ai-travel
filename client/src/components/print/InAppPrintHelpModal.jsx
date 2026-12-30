import { Check, Copy } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { useI18n } from '../../i18n/I18nContext.jsx';
import Modal from '../Modal.jsx';

export default function InAppPrintHelpModal({ open, onClose, capability, feature = 'pdf' }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const inputRef = useRef(null);
  const urlInputId = useId();

  const isCalendar = feature === 'calendar';
  const prefix = isCalendar ? 'calendar.inApp' : 'pdf.inApp';
  const browserName = capability?.recommendedBrowser || 'Safari / Chrome';
  const appName = capability?.appName || '';
  const currentUrl = typeof window !== 'undefined' ? window.location.href : '';

  const handleCopyUrl = async () => {
    if (!currentUrl) return;
    try {
      if (navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(currentUrl);
        setCopied(true);
        return;
      }
    } catch {
      // Fall back to selecting the read-only input below.
    }
    if (inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
      try {
        document.execCommand?.('copy');
        setCopied(true);
      } catch {
        setCopied(false);
      }
    }
  };

  return (
    <Modal
      open={open}
      onClose={() => {
        setCopied(false);
        onClose?.();
      }}
      title={t(`${prefix}.title`)}
      className="max-w-md"
      footer={
        <button
          type="button"
          onClick={() => {
            setCopied(false);
            onClose?.();
          }}
          className="btn-primary !px-4 !py-2 text-xs"
        >
          {t('itinerary.panel.done')}
        </button>
      }
    >
      <div className="space-y-4">
        <p className="text-sm leading-relaxed text-vn-ink-2">
          {appName
            ? t(`${prefix}.bodyNamed`, { app: appName, browser: browserName })
            : t(`${prefix}.bodyGeneric`, { browser: browserName })}
        </p>

        <ol className="space-y-2 rounded-2xl border border-vn-rule bg-vn-paper p-3.5 text-sm text-vn-ink">
          <li className="flex items-start gap-2.5">
            <span className="mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full bg-vn-lacquer text-xs font-bold text-white">
              1
            </span>
            <span>{t('pdf.inApp.step1')}</span>
          </li>
          <li className="flex items-start gap-2.5">
            <span className="mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full bg-vn-lacquer text-xs font-bold text-white">
              2
            </span>
            <span>{t(`${prefix}.step2`, { browser: browserName })}</span>
          </li>
        </ol>

        <div className="space-y-1.5">
          <label htmlFor={urlInputId} className="block text-xs font-semibold text-vn-ink-2">
            {t('pdf.inApp.copyHint', { browser: browserName })}
          </label>
          <div className="flex items-center gap-2">
            <input
              ref={inputRef}
              id={urlInputId}
              type="text"
              readOnly
              value={currentUrl}
              onFocus={(e) => e.target.select()}
              className="input min-w-0 flex-1 !py-2 text-sm font-medium"
            />
            <button
              type="button"
              onClick={handleCopyUrl}
              className="btn-secondary shrink-0 !px-3 !py-2.5 text-xs"
            >
              {copied ? (
                <Check className="h-4 w-4 text-vn-jade-ink" aria-hidden="true" />
              ) : (
                <Copy className="h-4 w-4" aria-hidden="true" />
              )}
              <span>{copied ? t('share.copiedShort') : t('share.copy')}</span>
            </button>
          </div>
        </div>
      </div>
    </Modal>
  );
}
