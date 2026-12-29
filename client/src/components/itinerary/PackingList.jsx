import { useState } from 'react';
import { usePreferences } from '../../context/PreferencesContext.jsx';
import { useI18n } from '../../i18n/I18nContext.jsx';
import { localeTag } from '../../i18n/localeTag.js';
import { cn } from '../../lib/cn.js';
import { suggestPacking } from '../../lib/packingSuggestions.js';
import { formatClockTime } from '../../lib/preferences.js';

// T-264: mounted when the list opens. An item ticked before stays listed even if the plan no
// longer gives a reason for it, also right after it is unticked by mistake.
export default function PackingList({ trip, items, checked, rainDate, onToggle }) {
  const { lang, t } = useI18n();
  const timeFormat = usePreferences()?.prefs?.timeFormat || '24h';
  const [checkedAtOpen] = useState(checked);
  const suggestions = suggestPacking({ trip, items, rainDate, packed: [...checkedAtOpen, ...checked] });

  const reasonText = ({ key, params }) => {
    const shown = { ...params };
    if (shown.from) shown.from = formatClockTime(shown.from, timeFormat);
    if (shown.to) shown.to = formatClockTime(shown.to, timeFormat);
    if (shown.date) {
      shown.date = new Intl.DateTimeFormat(localeTag(lang), { day: 'numeric', month: 'numeric', timeZone: 'UTC' })
        .format(new Date(`${shown.date}T00:00:00Z`));
    }
    return t(`itinerary.packing.reason.${key}`, shown);
  };

  return (
    <div className="space-y-2">
      <p className="text-xs text-vn-muted">{t('itinerary.panel.packingHint')}</p>
      <div className="space-y-1.5">
        {suggestions.map(({ id, reason }) => {
          const isChecked = checked.includes(id);
          return (
            <label
              key={id}
              className={cn(
                'flex cursor-pointer items-center gap-3 rounded-xl border p-2.5 text-xs transition-colors',
                isChecked
                  ? 'border-vn-jade-soft bg-vn-jade-soft/25 text-vn-jade-ink'
                  : 'border-vn-rule bg-vn-paper-hi text-vn-ink-2 hover:bg-vn-paper'
              )}
            >
              <input
                type="checkbox"
                checked={isChecked}
                onChange={() => onToggle(id)}
                className="h-4 w-4 shrink-0 rounded accent-vn-lacquer"
              />
              <span className="min-w-0">
                <span className={cn('block font-semibold', isChecked && 'line-through')}>{t(`itinerary.packing.${id}`)}</span>
                <span className="mt-0.5 line-clamp-2 break-words text-[11px] text-vn-muted">{reasonText(reason)}</span>
              </span>
            </label>
          );
        })}
      </div>
    </div>
  );
}
