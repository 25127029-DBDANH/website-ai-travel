import { cn } from '../../lib/cn.js';
import { formatDistrictLabel } from '../../lib/landingData.js';
import { selectedDistricts, toggleListValue } from '../../lib/tripFormLogic.js';
import { FieldError, HIGHLIGHT_RING } from './controls.jsx';

export default function DistrictPicker({ form, onPatch, errors, rows, highlighted = false, t, lang }) {
  const selected = selectedDistricts(form);
  const options = [...rows, ...selected.filter(d => !rows.some(row => row.district === d))
    .map(district => ({ district, count: 0 }))];
  const invalid = Boolean(errors.districts) || selected.length === 0;
  return (
    <fieldset id="trip-districts" tabIndex={-1} aria-invalid={invalid}
      aria-describedby={invalid ? 'trip-districts-error' : 'trip-districts-hint'}
      className={cn(highlighted && HIGHLIGHT_RING)}>
      <legend className="label">{t('form.districts.title')}</legend>
      {!invalid && <p id="trip-districts-hint" className="mb-2 text-xs text-vn-ink-2">{t('form.districts.range')}</p>}
      {!rows.length && <p role="status">{t('form.districts.empty')}</p>}
      <div className="flex flex-wrap gap-2">
        {options.map(({ district, count }) => (
          <label key={district} className="flex min-h-11 max-w-full cursor-pointer items-center gap-2 rounded-xl border border-vn-rule px-3 text-sm has-[:checked]:border-vn-lacquer has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-50">
            <input type="checkbox" name="districts" checked={selected.includes(district)} data-skip-enter="true"
              className="accent-vn-lacquer"
              disabled={!selected.includes(district) && selected.length >= 5}
              onChange={() => onPatch({ districts: toggleListValue(selected, district) })} />
            <span className="break-words">{formatDistrictLabel(district, lang)} ({count})</span>
          </label>
        ))}
      </div>
      <FieldError id="trip-districts-error" message={invalid && t('form.districts.range')} />
    </fieldset>
  );
}
