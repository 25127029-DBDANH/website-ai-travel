import { X } from 'lucide-react';
import { useRef } from 'react';
import { useLocationPermission } from '../hooks/useLocationPermission.js';
import { useI18n } from '../i18n/I18nContext.jsx';
import { settingsPlatform } from '../lib/locationPermission.js';

const button = 'min-h-11 max-w-full rounded-xl px-3 py-2 font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-vn-ink';

export default function LocationPermissionToast() {
  const { t } = useI18n();
  const panel = useRef(null);
  const { reminder, controls, previousFocus } = useLocationPermission(panel);
  const denied = reminder === 'denied' || reminder === 'settings';
  const message = denied ? t(`location.denied.${settingsPlatform(navigator)}`) : t('location.prompt');

  return (
    <div
      ref={panel}
      className="pointer-events-none fixed inset-x-3 top-[max(0.75rem,env(safe-area-inset-top))] z-40 sm:left-auto sm:right-4 sm:w-96"
      onFocus={(event) => {
        if (!panel.current.contains(event.relatedTarget)) previousFocus.current = event.relatedTarget;
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          controls.current.dismiss();
        }
      }}
    >
      <div className={reminder ? 'pointer-events-auto max-h-[60vh] overflow-y-auto rounded-2xl border border-vn-rule bg-vn-paper-hi p-4 text-sm text-vn-ink shadow-lift' : undefined}>
        <div className="flex items-start gap-2">
          <p role="status" aria-atomic="true" className="min-w-0 flex-1 leading-relaxed">
            {reminder && message}
            {reminder === 'settings' && ' ' + t('location.applySettings')}
          </p>
          {reminder && (
            <button type="button" className={button + ' shrink-0'} aria-label={t('common.close')} onClick={() => controls.current.dismiss()}>
              <X size={16} aria-hidden="true" />
            </button>
          )}
        </div>
        {reminder && (
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" className={button + ' bg-vn-lacquer text-white'} onClick={() => controls.current.request()}>{t('location.enable')}</button>
            <button type="button" className={button + ' border border-vn-rule'} onClick={() => controls.current.mute()}>{t('location.mute')}</button>
          </div>
        )}
      </div>
    </div>
  );
}
