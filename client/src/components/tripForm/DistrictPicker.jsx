import { Star } from 'lucide-react';
import { cn } from '../../lib/cn.js';
import { formatDistrictLabel } from '../../lib/landingData.js';
import { selectedDistricts, toggleListValue } from '../../lib/tripFormLogic.js';
import { FieldError } from './controls.jsx';

export function normalizeDistrictStrengths(row, maxItems = 3) {
  if (!Array.isArray(row?.strengths)) return [];
  const seen = new Set();
  const list = [];
  for (const entry of row.strengths) {
    const interest = typeof entry?.interest === 'string' ? entry.interest.trim() : '';
    if (!interest || seen.has(interest)) continue;
    seen.add(interest);
    list.push(entry);
    if (list.length >= maxItems) break;
  }
  return list;
}

export function resolveInterestLabel(interestKey, t) {
  if (!interestKey) return '';
  const key = `form.interest.${interestKey}`;
  const label = t(key);
  return label && label !== key ? label : '';
}

export function getMatchingStrengths(row, interests) {
  const interestSet = interests instanceof Set ? interests : new Set(Array.isArray(interests) ? interests : []);
  if (interestSet.size === 0) return [];
  return normalizeDistrictStrengths(row).filter((entry) => interestSet.has(entry.interest));
}

export default function DistrictPicker({ form, onPatch, errors, rows = [], t, lang }) {
  const safeRows = Array.isArray(rows) ? rows : [];
  const selected = selectedDistricts(form);
  const interestSet = new Set(Array.isArray(form?.interests) ? form.interests : []);
  const options = [
    ...safeRows,
    ...selected
      .filter((d) => !safeRows.some((row) => row.district === d))
      .map((district) => ({ district, count: 0 }))
  ];
  const hasAnyStrengths = options.some((row) =>
    normalizeDistrictStrengths(row).some((entry) => Boolean(resolveInterestLabel(entry.interest, t)))
  );
  const invalid = Boolean(errors?.districts) || selected.length === 0;

  return (
    <fieldset
      id="trip-districts"
      tabIndex={-1}
      aria-invalid={invalid}
      aria-describedby={invalid ? 'trip-districts-error' : 'trip-districts-hint'}
      className="min-w-0"
    >
      <legend className="label">{t('form.districts.title')}</legend>
      {!invalid && (
        <p id="trip-districts-hint" className="mb-2 text-xs text-vn-ink-2">
          {t('form.districts.range')}
        </p>
      )}
      {!safeRows.length && <p role="status">{t('form.districts.empty')}</p>}
      <div className={hasAnyStrengths ? 'grid grid-cols-1 gap-2 sm:grid-cols-2' : 'flex flex-wrap gap-2'}>
        {options.map((row) => {
          const { district, count } = row;
          const isChecked = selected.includes(district);
          const isDisabled = !isChecked && selected.length >= 5;
          const strengths = normalizeDistrictStrengths(row);
          const strengthLabels = strengths
            .map((entry) => resolveInterestLabel(entry.interest, t))
            .filter(Boolean);
          const matchesInterest =
            strengthLabels.length > 0 && strengths.some((entry) => interestSet.has(entry.interest));

          return (
            <label
              key={district}
              className={cn(
                'flex min-h-11 min-w-0 max-w-full items-start gap-2.5 rounded-xl border px-3 py-2.5 text-sm transition-colors',
                isDisabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer',
                isChecked
                  ? 'border-vn-lacquer bg-vn-lacquer/5'
                  : matchesInterest
                    ? 'border-vn-jade-soft bg-vn-jade-soft/15 hover:border-vn-jade'
                    : 'border-vn-rule bg-vn-paper-hi hover:border-vn-lacquer-soft'
              )}
            >
              <input
                type="checkbox"
                checked={isChecked}
                data-skip-enter="true"
                disabled={isDisabled}
                onChange={() => onPatch({ districts: toggleListValue(selected, district) })}
                className="mt-0.5 h-4 w-4 shrink-0 accent-vn-lacquer"
              />
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="break-words font-medium text-vn-ink">
                    {formatDistrictLabel(district, lang)} ({count})
                  </span>
                  {matchesInterest && (
                    <span className="inline-flex items-center gap-1 rounded-full border border-vn-jade-soft bg-vn-jade-soft/45 px-2 py-0.5 text-[11px] font-semibold leading-tight text-vn-jade-ink">
                      <Star className="h-3 w-3 shrink-0" aria-hidden="true" />
                      <span>{t('form.districts.matchesInterest')}</span>
                    </span>
                  )}
                </span>
                {strengthLabels.length > 0 && (
                  <span className="mt-1 block break-words text-xs leading-snug text-vn-muted">
                    {strengthLabels.join(' · ')}
                  </span>
                )}
              </span>
            </label>
          );
        })}
      </div>
      <FieldError id="trip-districts-error" message={invalid && t('form.districts.range')} />
    </fieldset>
  );
}
