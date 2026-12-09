import { AlertTriangle, Check, ChevronDown, Loader2, MapPin, Plus, Search, SlidersHorizontal, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { cn } from '../../lib/cn.js';
import { formatDistrictLabel } from '../../lib/landingData.js';
import {
  derivePace,
  FORM_DIETARY,
  MAX_AVOID_DISTRICTS,
  MAX_MUST_VISIT,
  toggleListValue
} from '../../lib/tripFormLogic.js';
import { DISTRICTS, TRIP_OPTION_VALUES } from '../../lib/tripOptions.js';
import { isImeComposing, normalizePlaceResult } from '../../lib/tripWizardLogic.js';
import { Accordion, FieldError, HIGHLIGHT_RING, OptionChips, ToggleOption } from './controls.jsx';

// Nhóm nào chứa field lỗi thì tự mở, để focusFirstErrorField tìm được ô cần sửa.
const SECTION_FIELDS = {
  pace: ['pace_override'],
  must_visit: ['must_visit'],
  avoid: ['avoid_districts'],
  dietary: ['dietary'],
  notes: ['special_notes', 'custom_notes']
};

const ALL_ADVANCED_FIELDS = Object.values(SECTION_FIELDS).flat();

export default function StepFinetune({ form, onPatch, errors, t, lang = 'vi', highlighted, districtRows, onSearchPlaces }) {
  const [placeQuery, setPlaceQuery] = useState('');
  const [results, setResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  const [userToggled, setUserToggled] = useState({});

  const hl = (key) => (highlighted?.has(key) ? HIGHLIGHT_RING : '');
  const errorText = (field) => (errors?.[field] ? t(`form.validation.${errors[field]}`) : '');
  const mustVisit = form.must_visit || [];
  const atLimit = mustVisit.length >= MAX_MUST_VISIT;

  const hasAdvancedError = ALL_ADVANCED_FIELDS.some((field) => Boolean(errors?.[field]));
  const isAdvancedOpen = panelOpen || hasAdvancedError;

  const customizedCount = [
    Boolean(form.pace_override),
    mustVisit.length > 0,
    (form.avoid_districts || []).length > 0,
    (form.dietary || []).length > 0,
    Boolean(form.prefer_indoor) || Boolean(String(form.custom_notes || '').trim())
  ].filter(Boolean).length;

  const isOpen = (id) => {
    if (SECTION_FIELDS[id].some((field) => errors?.[field])) return true;
    if (id in userToggled) return userToggled[id];
    return SECTION_FIELDS[id].some((field) => highlighted?.has(field));
  };
  const toggle = (id) =>
    setUserToggled((cur) => {
      const hasHighlight = SECTION_FIELDS[id].some((field) => highlighted?.has(field));
      const currentlyOpen = id in cur ? cur[id] : hasHighlight;
      return { ...cur, [id]: !currentlyOpen };
    });

  useEffect(() => {
    const trimmed = placeQuery.trim();
    if (!trimmed) {
      setResults([]);
      setSearching(false);
      setSearchError(false);
      return undefined;
    }

    let active = true;
    setSearching(true);
    setSearchError(false);

    const timer = setTimeout(async () => {
      try {
        const response = await onSearchPlaces({ q: trimmed, limit: 6 });
        if (!active) return;
        const rawList = Array.isArray(response) ? response : response?.results || [];
        const normalized = rawList
          .map(normalizePlaceResult)
          .filter(Boolean)
          .filter((item, idx, arr) => arr.findIndex((other) => other.id === item.id) === idx);
        setResults(normalized);
      } catch {
        if (!active) return;
        setResults([]);
        setSearchError(true);
      } finally {
        if (active) setSearching(false);
      }
    }, 300);

    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [placeQuery, onSearchPlaces]);

  const handleAddPlace = (place) => {
    if (atLimit || mustVisit.some((item) => item.id === place.id)) return;
    onPatch({ must_visit: [...mustVisit, place] });
    setPlaceQuery('');
    setResults([]);
  };

  const handleRemovePlace = (id) => {
    onPatch({ must_visit: mustVisit.filter((item) => item.id !== id) });
  };

  const empty = t('form.finetune.empty');
  const currentPace = derivePace(form);
  const currentPaceLabel = t(`form.option.pace.${currentPace}`);
  const avoidList = form.avoid_districts || [];
  const activeDistrictNames = Array.isArray(districtRows)
    ? districtRows.map((row) => row?.district).filter(Boolean)
    : DISTRICTS;
  const avoidDistrictOptions = [
    ...activeDistrictNames,
    ...avoidList.filter((name) => !activeDistrictNames.includes(name))
  ];

  const summaries = {
    pace: form.pace_override ? currentPaceLabel : t('form.summary.paceAuto', { pace: currentPaceLabel }),
    must_visit: mustVisit.length ? mustVisit.map((p) => p.name).join(', ') : empty,
    avoid: form.avoid_districts.length
      ? form.avoid_districts.map((d) => formatDistrictLabel(d, lang)).join(', ')
      : empty,
    dietary: form.dietary.length
      ? form.dietary.map((item) => t(`form.option.dietary.${item}`)).join(', ')
      : empty,
    notes:
      [form.prefer_indoor ? t('form.finetune.indoorOn') : null, form.custom_notes.trim() || null]
        .filter(Boolean)
        .join(' · ') || empty
  };

  return (
    <div className="border-t border-vn-rule pt-5">
      <button
        id="trip-advanced-toggle"
        type="button"
        aria-expanded={isAdvancedOpen}
        aria-controls="trip-advanced-panel"
        onClick={() => setPanelOpen((cur) => !cur)}
        className="flex min-h-12 w-full items-center justify-between gap-3 rounded-2xl border border-vn-rule bg-vn-paper px-4 py-3 text-left transition-colors hover:border-vn-lacquer-soft"
      >
        <span className="flex min-w-0 flex-1 items-center gap-2.5">
          <SlidersHorizontal className="h-4 w-4 shrink-0 text-vn-lacquer-deep" aria-hidden="true" />
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-bold text-vn-ink">{t('form.advanced')}</span>
              {customizedCount > 0 ? (
                <span className="rounded-full bg-vn-lacquer/10 px-2 py-0.5 text-[11px] font-bold text-vn-lacquer-deep">
                  {t('form.advancedActive', { count: customizedCount })}
                </span>
              ) : null}
            </span>
            <span className="mt-0.5 block truncate text-xs text-vn-ink-2">
              {t('form.advancedHint')}
            </span>
          </span>
        </span>
        <ChevronDown
          aria-hidden="true"
          className={cn(
            'h-4 w-4 shrink-0 text-vn-muted transition-transform duration-200 ease-out-strong',
            isAdvancedOpen && 'rotate-180 text-vn-lacquer-deep'
          )}
        />
      </button>

      <div
        id="trip-advanced-panel"
        role="region"
        aria-labelledby="trip-advanced-toggle"
        hidden={!isAdvancedOpen}
        className="mt-3 rounded-2xl border border-vn-rule bg-vn-paper-hi px-3 sm:px-4"
      >
        <Accordion
          id="trip-ft-pace"
          title={t('form.finetune.paceSection')}
          summary={summaries.pace}
          open={isOpen('pace')}
          onToggle={() => toggle('pace')}
        >
          <fieldset className={cn('min-w-0', hl('pace_override'))}>
            <legend className="sr-only">{t('form.finetune.paceSection')}</legend>
            <div className="grid gap-2 sm:grid-cols-3">
              {TRIP_OPTION_VALUES.pace.map((option) => {
                const selected = currentPace === option;
                return (
                  <button
                    key={option}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => onPatch({ pace_override: option })}
                    className={cn(
                      'flex min-h-11 items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-xs font-semibold transition-colors',
                      selected
                        ? 'border-vn-lacquer bg-vn-lacquer/10 text-vn-lacquer-deep'
                        : 'border-vn-rule bg-vn-paper-hi text-vn-ink-2 hover:border-vn-lacquer-soft hover:text-vn-ink'
                    )}
                  >
                    <span className="min-w-0 flex-1">{t(`form.option.pace.${option}`)}</span>
                    {selected && <Check className="h-3.5 w-3.5 shrink-0 text-vn-lacquer-deep" strokeWidth={3} aria-hidden="true" />}
                  </button>
                );
              })}
            </div>
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-vn-ink-2">
                {form.pace_override ? t('form.finetune.paceCustomHint') : t('form.finetune.paceAutoHint')}
              </p>
              {form.pace_override && (
                <button
                  type="button"
                  onClick={() => onPatch({ pace_override: null })}
                  className="inline-flex min-h-8 items-center gap-0.5 text-xs font-semibold text-vn-ink-2 hover:text-vn-ink"
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                  {t('form.finetune.paceReset')}
                </button>
              )}
            </div>
          </fieldset>
        </Accordion>

        <Accordion
          id="trip-ft-must-visit"
          title={t('form.mustVisitLabel')}
          summary={summaries.must_visit}
          open={isOpen('must_visit')}
          onToggle={() => toggle('must_visit')}
        >
          <div className="min-w-0">
            <div className="flex items-baseline justify-between gap-2">
              <label className="label" htmlFor="trip-must-visit">
                {t('form.mustVisitLabel')}
              </label>
              <span className="text-xs font-semibold tabular-nums text-vn-muted">
                {t('form.mustVisitCount', { count: mustVisit.length, max: MAX_MUST_VISIT })}
              </span>
            </div>

            <div className="relative">
              <Search
                className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-vn-muted"
                aria-hidden="true"
              />
              <input
                id="trip-must-visit"
                type="search"
                enterKeyHint="search"
                data-skip-enter="true"
                value={placeQuery}
                disabled={atLimit}
                onChange={(event) => setPlaceQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !isImeComposing(event)) event.preventDefault();
                }}
                placeholder={
                  atLimit
                    ? t('form.mustVisitMaxReached', { max: MAX_MUST_VISIT })
                    : t('form.mustVisitPlaceholder')
                }
                aria-invalid={Boolean(errors?.must_visit) || undefined}
                aria-describedby={errors?.must_visit ? 'trip-must-visit-error' : 'trip-must-visit-hint'}
                className="input pl-10 disabled:cursor-not-allowed disabled:bg-vn-paper disabled:text-vn-muted"
              />
              {searching && (
                <Loader2
                  className="absolute right-3.5 top-1/2 h-4 w-4 -translate-y-1/2 animate-spin text-vn-lacquer-deep"
                  aria-hidden="true"
                />
              )}
            </div>
            <FieldError id="trip-must-visit-error" message={errorText('must_visit')} />
            <p id="trip-must-visit-hint" className="mt-1.5 text-xs text-vn-ink-2">
              {t('form.mustVisitHint', { max: MAX_MUST_VISIT })}
            </p>

            {placeQuery.trim() && (
              <div className="mt-2 overflow-hidden rounded-xl border border-vn-rule bg-vn-paper-hi">
                {searching ? (
                  <p role="status" className="px-3.5 py-2.5 text-xs text-vn-ink-2">
                    {t('form.mustVisitSearching')}
                  </p>
                ) : searchError ? (
                  <p role="alert" className="px-3.5 py-2.5 text-xs font-semibold text-rose-700">
                    {t('form.mustVisitError')}
                  </p>
                ) : results.length === 0 ? (
                  <p role="status" className="px-3.5 py-2.5 text-xs text-vn-ink-2">
                    {t('form.mustVisitEmpty')}
                  </p>
                ) : (
                  <ul className="divide-y divide-vn-rule">
                    {results.map((place) => {
                      const alreadyAdded = mustVisit.some((item) => item.id === place.id);
                      return (
                        <li key={place.id}>
                          <button
                            type="button"
                            disabled={alreadyAdded || atLimit}
                            onClick={() => handleAddPlace(place)}
                            className="flex min-h-11 w-full items-center justify-between gap-2 px-3.5 py-2 text-left text-xs transition-colors hover:bg-vn-lacquer/10 disabled:cursor-not-allowed disabled:opacity-60"
                          >
                            <span className="min-w-0 flex-1">
                              <span className="block truncate font-semibold text-vn-ink">{place.name}</span>
                              {place.district && (
                                <span className="block text-[11px] text-vn-muted">{place.district}</span>
                              )}
                            </span>
                            <span
                              className={cn(
                                'inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-bold',
                                alreadyAdded
                                  ? 'bg-emerald-50 text-emerald-700'
                                  : 'bg-vn-lacquer/10 text-vn-lacquer-deep'
                              )}
                            >
                              {alreadyAdded ? (
                                <>
                                  <Check className="h-3 w-3" aria-hidden="true" />
                                  {t('form.mustVisitAdded')}
                                </>
                              ) : (
                                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                              )}
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            )}

            {mustVisit.length > 0 && (
              <div className="mt-2.5 flex flex-wrap gap-1.5">
                {mustVisit.map((place) => (
                  <span
                    key={place.id}
                    className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-vn-lacquer-soft bg-vn-lacquer/10 py-1 pl-3 pr-1 text-xs font-semibold text-vn-ink-2"
                  >
                    <MapPin className="h-3 w-3 shrink-0 text-vn-lacquer-deep" aria-hidden="true" />
                    <span className="min-w-0 truncate" title={place.name}>
                      {place.name}
                    </span>
                    {place.district && <span className="shrink-0 text-vn-lacquer-deep">· {place.district}</span>}
                    <button
                      type="button"
                      onClick={() => handleRemovePlace(place.id)}
                      aria-label={t('form.mustVisitRemove', { name: place.name })}
                      className="grid h-7 w-7 shrink-0 place-items-center rounded-full text-vn-lacquer-deep transition-colors hover:bg-vn-lacquer-soft/50"
                    >
                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>
        </Accordion>

        <Accordion
          id="trip-ft-avoid"
          title={t('form.options.avoid_districts')}
          summary={summaries.avoid}
          open={isOpen('avoid')}
          onToggle={() => toggle('avoid')}
        >
          <fieldset
            id="trip-avoid-districts"
            tabIndex={-1}
            aria-invalid={Boolean(errors?.avoid_districts) || undefined}
            aria-describedby={errors?.avoid_districts ? 'trip-avoid-districts-error' : 'trip-avoid-districts-hint'}
            className={cn(
              'min-w-0 outline-none focus-visible:ring-2 focus-visible:ring-vn-lacquer focus-visible:ring-offset-2',
              hl('avoid_districts')
            )}
          >
            <legend className="sr-only">{t('form.options.avoid_districts')}</legend>
            {avoidDistrictOptions.length === 0 ? (
              <p role="status" className="text-xs text-vn-ink-2">
                {t('form.districts.empty')}
              </p>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {avoidDistrictOptions.map((name) => {
                  const selected = avoidList.includes(name);
                  const disabled = !selected && avoidList.length >= MAX_AVOID_DISTRICTS;
                  return (
                    <button
                      key={name}
                      type="button"
                      aria-pressed={selected}
                      disabled={disabled}
                      onClick={() => onPatch({ avoid_districts: toggleListValue(avoidList, name) })}
                      className={cn(
                        'inline-flex min-h-10 items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-45',
                        selected
                          ? 'border-rose-300 bg-rose-50 text-rose-700'
                          : 'border-vn-rule bg-vn-paper-hi text-vn-ink-2 hover:border-vn-lacquer-soft hover:text-vn-ink'
                      )}
                    >
                      {selected && <Check className="h-3.5 w-3.5 shrink-0" strokeWidth={2.5} aria-hidden="true" />}
                      <span>{formatDistrictLabel(name, lang)}</span>
                    </button>
                  );
                })}
              </div>
            )}
            <p id="trip-avoid-districts-hint" className="mt-1.5 text-xs text-vn-ink-2">
              {t('form.options.avoidHint', { max: MAX_AVOID_DISTRICTS })}
            </p>
            {avoidList.includes('Quận 1') && (
              <p role="status" className="mt-1.5 flex items-start gap-1.5 text-xs font-semibold text-amber-700">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{t('form.options.avoidDistrict1')}</span>
              </p>
            )}
            <FieldError id="trip-avoid-districts-error" message={errorText('avoid_districts')} />
          </fieldset>
        </Accordion>

        <Accordion
          id="trip-ft-dietary"
          title={t('form.options.dietary')}
          summary={summaries.dietary}
          open={isOpen('dietary')}
          onToggle={() => toggle('dietary')}
        >
          <OptionChips
            name="dietary"
            values={FORM_DIETARY}
            value={form.dietary}
            multiple
            highlighted={highlighted?.has('dietary')}
            onChange={(dietary) => onPatch({ dietary })}
            t={t}
          />
        </Accordion>

        <Accordion
          id="trip-ft-notes"
          title={t('form.finetune.notesSection')}
          summary={summaries.notes}
          open={isOpen('notes')}
          onToggle={() => toggle('notes')}
        >
          <div className="space-y-3">
            <ToggleOption
              id="trip-prefer-indoor"
              label={t('form.preferIndoorLabel')}
              hint={t('form.preferIndoorHint')}
              checked={Boolean(form.prefer_indoor)}
              onChange={(prefer_indoor) => onPatch({ prefer_indoor })}
            />
            <div className="min-w-0">
              <label className="label" htmlFor="trip-special-notes">
                {t('form.options.special_notes')}
              </label>
              <textarea
                id="trip-special-notes"
                rows={2}
                maxLength={500}
                value={form.custom_notes}
                onChange={(event) => onPatch({ custom_notes: event.target.value })}
                placeholder={t('form.options.specialNotesPlaceholder')}
                aria-invalid={Boolean(errors?.special_notes) || undefined}
                aria-describedby={errors?.special_notes ? 'trip-special-notes-error' : undefined}
                className={cn(
                  'input min-h-[4.5rem] resize-y py-2.5 text-base sm:text-sm',
                  errors?.special_notes && 'border-rose-400 focus:border-rose-500 focus:ring-rose-100'
                )}
              />
              <FieldError id="trip-special-notes-error" message={errorText('special_notes')} />
            </div>
          </div>
        </Accordion>
      </div>
    </div>
  );
}
