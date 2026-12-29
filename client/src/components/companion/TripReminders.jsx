import { useNotifications } from '../../context/NotificationContext.jsx';
import { usePreferences } from '../../context/PreferencesContext.jsx';
import { useTripReminders } from '../../hooks/useTripReminders.js';
import { useI18n } from '../../i18n/I18nContext.jsx';

// T-264: sits on the trip page itself, so reminders run on every tab. Shows nothing: the bell
// (NotificationContext) does. Reminders follow travel_date + (day − 1), HCMC time.
export default function TripReminders({ tripId, items, travelDate }) {
  const { lang } = useI18n();
  const { pushLocal } = useNotifications();
  const { prefs } = usePreferences();
  useTripReminders({
    items, tripId, travelDate, enabled: Boolean(travelDate) && prefs.tripReminders,
    onNotify: pushLocal, lang, leadMinutes: prefs.reminderLeadMinutes, timeFormat: prefs.timeFormat
  });
  return null;
}
