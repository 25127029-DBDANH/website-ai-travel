import { Check, LocateFixed, MapPin, RotateCcw } from 'lucide-react';
import { usePreferences } from '../../context/PreferencesContext.jsx';
import { useEffect, useId, useMemo, useState } from 'react';
import { useNotifications } from '../../context/NotificationContext.jsx';
import { useArrivalCheck } from '../../hooks/useArrivalCheck.js';
import { useTripReminders } from '../../hooks/useTripReminders.js';
import { useI18n } from '../../i18n/I18nContext.jsx';
import { formatDistanceMeters, hasCoordinates } from '../../lib/geo.js';

const BUTTON =
  'inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-xl px-3.5 text-xs font-bold transition-colors active:scale-[0.98]';

// One watch per mount: a retry after "denied" remounts this with a new key.
function ArrivalStatus({ target, enabled, onNotify, onToggleVisited, onRetry }) {
  const { lang, t } = useI18n();
  const { status, distance, state } = useArrivalCheck({ enabled, target, onNotify, lang });
  if (!enabled) return null;

  const name = target.place_name;
  const blocked = status === 'denied' || status === 'unsupported';
  const arrived = state === 'arrived';
  // Live region only changes with the watch status, never on each GPS fix.
  const announce = arrived
    ? t('notify.arrival.title', { name })
    : status === 'denied' || status === 'unsupported' || status === 'error'
      ? t(`notify.geo.${status}`)
      : status === 'watching'
        ? t('notify.geo.watching', { name })
        : '';
  const showDistance = !blocked && (state === 'far' || state === 'near') && Number.isFinite(distance);

  return (
    <div className="mt-2 space-y-2">
      <p
        role="status"
        aria-live="polite"
        className={arrived ? 'sr-only' : blocked ? 'text-xs font-semibold text-rose-700' : 'text-xs text-vn-ink-2'}
      >
        {announce}
      </p>
      {showDistance ? (
        <p className="text-xs font-semibold tabular-nums text-vn-lacquer-deep">
          {t('notify.geo.distance', { distance: formatDistanceMeters(distance, lang), name })}
        </p>
      ) : null}
      {status === 'denied' ? (
        <button type="button" onClick={onRetry} className={`${BUTTON} border border-vn-rule bg-vn-paper-hi text-vn-ink hover:bg-vn-paper`}>
          <RotateCcw className="h-4 w-4" aria-hidden="true" />
          {t('notify.geo.retry')}
        </button>
      ) : null}
      {arrived ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-3">
          <p aria-hidden="true" className="min-w-0 flex-1 text-sm font-bold text-emerald-900">
            {t('notify.arrival.title', { name })}
          </p>
          <button
            type="button"
            onClick={() => onToggleVisited?.(target)}
            aria-label={`${t('notify.geo.markArrived')}: ${name}`}
            className={`${BUTTON} bg-emerald-700 text-white hover:bg-emerald-800`}
          >
            <Check className="h-4 w-4" aria-hidden="true" />
            {t('notify.geo.markArrived')}
          </button>
        </div>
      ) : null}
    </div>
  );
}

// T-069d: on-trip reminders + opt-in arrival check for "Đi thực tế".
// Coordinates stay inside useArrivalCheck: no API call, no log.
export default function CompanionAlerts({ dayItems, travelDate, dayNumber, onToggleVisited }) {
  const { lang, t } = useI18n();
  const { pushLocal } = useNotifications();
  const { prefs } = usePreferences();
  const [geoOn, setGeoOn] = useState(prefs.arrivalCheckDefault);
  useEffect(() => setGeoOn(prefs.arrivalCheckDefault), [prefs.arrivalCheckDefault]);
  const [attempt, setAttempt] = useState(0);
  const titleId = useId();

  const target = useMemo(() => dayItems.find((it) => !it.visited) ?? null, [dayItems]);
  // Rain mode is toggled in the itinerary panel; its effect is stored on the items.
  const rainMode = dayItems.some((it) => it.transit_info?.is_rain_mode);
  // Reminders follow the trip's own calendar: travel_date + (dayNumber − 1), HCMC time.
  useTripReminders({
    dayItems, travelDate, dayNumber, enabled: Boolean(travelDate) && prefs.tripReminders,
    rainMode, onNotify: pushLocal, lang, leadMinutes: prefs.reminderLeadMinutes, timeFormat: prefs.timeFormat
  });

  if (!target || !hasCoordinates(target)) return null;

  return (
    <section aria-labelledby={titleId} className="rounded-2xl border border-vn-rule bg-vn-paper-hi p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h4 id={titleId} className="flex items-center gap-1.5 text-sm font-extrabold text-vn-ink">
            <MapPin className="h-4 w-4 text-vn-lacquer-deep" aria-hidden="true" />
            {t('notify.geo.title')}
          </h4>
          <p className="mt-0.5 text-xs text-vn-ink-2">{t('notify.geo.privacy')}</p>
        </div>
        {/* Toggle button: the name stays fixed and aria-pressed carries the on/off state. */}
        <button
          type="button"
          aria-pressed={geoOn}
          onClick={() => setGeoOn((on) => !on)}
          className={`${BUTTON} border border-vn-rule bg-vn-paper-hi text-vn-ink hover:bg-vn-paper aria-pressed:border-vn-lacquer aria-pressed:bg-vn-lacquer/10 aria-pressed:text-vn-ink-2`}
        >
          <LocateFixed className="h-4 w-4" aria-hidden="true" />
          {t('notify.geo.enable')}
        </button>
      </div>
      <ArrivalStatus
        key={attempt}
        target={target}
        enabled={geoOn}
        onNotify={pushLocal}
        onToggleVisited={onToggleVisited}
        onRetry={() => setAttempt((n) => n + 1)}
      />
    </section>
  );
}
