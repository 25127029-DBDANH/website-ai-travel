import { Loader2, LocateFixed, MapPin, X } from 'lucide-react';
import { lazy, Suspense, useEffect, useId, useRef, useState } from 'react';
import { cn } from '../../lib/cn.js';
import { geoApi, isValidSouthVnCoord } from '../../lib/geoApi.js';
import { knownStartCoords } from '../../lib/startLocation.js';
import { deriveAddressPopupState, isImeComposing } from '../../lib/tripWizardLogic.js';
import { FieldError, HIGHLIGHT_RING } from './controls.jsx';

const StartAddressMap = lazy(() => import('./StartAddressMap.jsx'));

const DEBOUNCE_MS = 350;

export default function StartAddressField({
  value,
  lat,
  lng,
  lang = 'vi',
  error,
  highlighted = false,
  inputId = 'trip-start',
  label = null,
  hint = null,
  placeholder = null,
  required = true,
  onChange,
  t
}) {
  const baseId = useId();
  const rootRef = useRef(null);
  const inputRef = useRef(null);
  const searchAbortRef = useRef(null);
  const reverseAbortRef = useRef(null);
  const resolveAbortRef = useRef(null);
  const shouldSearchRef = useRef(false);

  const [suggestions, setSuggestions] = useState([]);
  const [listOpen, setListOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [searching, setSearching] = useState(false);
  const [searchStatus, setSearchStatus] = useState(''); // '' | 'empty' | 'error' | 'rate_limited'
  const [locating, setLocating] = useState(false);
  const [reversing, setReversing] = useState(false);
  const [resolving, setResolving] = useState(false);
  const [geoNotice, setGeoNotice] = useState('');

  const hasCoords =
    lat !== null && lat !== undefined && lng !== null && lng !== undefined && isValidSouthVnCoord(lat, lng);

  // Close dropdown on outside click.
  useEffect(() => {
    if (!listOpen) return undefined;
    const handleOutside = (event) => {
      if (!rootRef.current?.contains(event.target)) {
        setListOpen(false);
        setActiveIndex(-1);
      }
    };
    document.addEventListener('pointerdown', handleOutside);
    return () => document.removeEventListener('pointerdown', handleOutside);
  }, [listOpen]);

  // Cleanup active AbortControllers on unmount.
  useEffect(
    () => () => {
      searchAbortRef.current?.abort();
      reverseAbortRef.current?.abort();
      resolveAbortRef.current?.abort();
    },
    []
  );

  // T-218 #9: a typed address that was never picked from the list is geocoded when the
  // field loses focus (district names resolve locally). If that fails, say so here: the
  // step then blocks with an inline error instead of saving a plan without a first leg.
  const resolveTypedAddress = async () => {
    if (hasCoords) return;
    const typed = String(value || '');
    const trimmed = typed.trim();
    if (trimmed.length < 3) return;
    const known = knownStartCoords(trimmed);
    if (known) {
      setGeoNotice('');
      onChange({ start_location: typed, start_lat: known.lat, start_lng: known.lng });
      return;
    }
    resolveAbortRef.current?.abort();
    const controller = new AbortController();
    resolveAbortRef.current = controller;
    setResolving(true);
    try {
      const results = await geoApi.searchAddresses(trimmed, { limit: 1, lang, signal: controller.signal });
      if (controller.signal.aborted) return;
      const best = results.find((item) => isValidSouthVnCoord(item.lat, item.lng));
      if (best) {
        shouldSearchRef.current = false;
        setGeoNotice(t('form.address.autoResolved', { label: best.label }));
        onChange({ start_location: typed, start_lat: best.lat, start_lng: best.lng });
      } else {
        setGeoNotice(t('form.address.unresolved'));
      }
    } catch (err) {
      if (err?.name === 'AbortError' || controller.signal.aborted) return;
      setGeoNotice(t('form.address.unresolved'));
    } finally {
      if (!controller.signal.aborted) setResolving(false);
    }
  };

  // Debounced address autocomplete (>= 3 chars, 350 ms, AbortController).
  useEffect(() => {
    if (!shouldSearchRef.current) return undefined;
    const trimmed = String(value || '').trim();
    searchAbortRef.current?.abort();

    if (trimmed.length < 3) {
      setSuggestions([]);
      setListOpen(false);
      setActiveIndex(-1);
      setSearching(false);
      setSearchStatus('');
      return undefined;
    }

    setSuggestions([]);
    setListOpen(true);
    setActiveIndex(-1);
    setSearching(true);
    setSearchStatus('');

    const timer = window.setTimeout(async () => {
      const controller = new AbortController();
      searchAbortRef.current = controller;
      try {
        const results = await geoApi.searchAddresses(trimmed, {
          limit: 5,
          lang,
          signal: controller.signal
        });
        if (controller.signal.aborted) return;
        setSuggestions(results);
        setListOpen(true);
        setActiveIndex(results.length > 0 ? 0 : -1);
        setSearchStatus(results.length === 0 ? 'empty' : '');
      } catch (err) {
        if (err?.name === 'AbortError' || controller.signal.aborted) return;
        setSuggestions([]);
        setListOpen(true);
        setActiveIndex(-1);
        setSearchStatus(err?.code === 'GEO_RATE_LIMITED' ? 'rate_limited' : 'error');
      } finally {
        if (!controller.signal.aborted) {
          setSearching(false);
        }
      }
    }, DEBOUNCE_MS);

    return () => {
      window.clearTimeout(timer);
    };
  }, [value, lang]);

  const handleSelectSuggestion = (item) => {
    shouldSearchRef.current = false;
    searchAbortRef.current?.abort();
    resolveAbortRef.current?.abort();
    setResolving(false);
    setListOpen(false);
    setActiveIndex(-1);
    setSuggestions([]);
    setSearchStatus('');
    setGeoNotice('');
    onChange({
      start_location: item.label,
      start_lat: item.lat,
      start_lng: item.lng
    });
  };

  // The pin moved but has no address. Keeping the previous address would name the wrong
  // place, here and in the Google Maps link.
  const keepUnnamedPin = (nextLat, nextLng) => {
    shouldSearchRef.current = false;
    setGeoNotice(t('form.address.reverseError'));
    onChange({ start_location: t('trip.anchor.pinnedOnMap'), start_lat: nextLat, start_lng: nextLng });
  };

  const runReverseLookup = async (nextLat, nextLng) => {
    reverseAbortRef.current?.abort();
    const controller = new AbortController();
    reverseAbortRef.current = controller;
    setReversing(true);
    setGeoNotice('');
    try {
      const resolved = await geoApi.reverseAddress(nextLat, nextLng, { signal: controller.signal });
      if (controller.signal.aborted) return;
      if (resolved?.label) {
        shouldSearchRef.current = false;
        onChange({
          start_location: resolved.label,
          start_lat: nextLat,
          start_lng: nextLng
        });
      } else {
        keepUnnamedPin(nextLat, nextLng);
      }
    } catch (err) {
      if (err?.name === 'AbortError' || controller.signal.aborted) return;
      if (err?.code === 'GEO_OUT_OF_RANGE') setGeoNotice(t('form.address.geoOutOfRange'));
      else keepUnnamedPin(nextLat, nextLng);
    } finally {
      if (!controller.signal.aborted) {
        setReversing(false);
      }
    }
  };

  const handleUseMyLocation = () => {
    resolveAbortRef.current?.abort();
    setResolving(false);
    setGeoNotice('');
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setGeoNotice(t('form.address.geoUnsupported'));
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        setLocating(false);
        const nextLat = Math.round(pos.coords.latitude * 1e6) / 1e6;
        const nextLng = Math.round(pos.coords.longitude * 1e6) / 1e6;
        if (!isValidSouthVnCoord(nextLat, nextLng)) {
          setGeoNotice(t('form.address.geoOutOfRange'));
          return;
        }
        shouldSearchRef.current = false;
        onChange({ start_lat: nextLat, start_lng: nextLng });
        await runReverseLookup(nextLat, nextLng);
      },
      (geoErr) => {
        setLocating(false);
        setGeoNotice(
          geoErr?.code === 1 ? t('form.address.geoDenied') : t('form.address.geoError')
        );
      },
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 60_000 }
    );
  };

  const handleMovePin = async (nextLat, nextLng) => {
    if (!isValidSouthVnCoord(nextLat, nextLng)) {
      setGeoNotice(t('form.address.geoOutOfRange'));
      return;
    }
    shouldSearchRef.current = false;
    onChange({ start_lat: nextLat, start_lng: nextLng });
    await runReverseLookup(nextLat, nextLng);
  };

  const handleInputKeyDown = (event) => {
    if (isImeComposing(event)) return;
    if (event.key === 'ArrowDown') {
      if (suggestions.length > 0) {
        event.preventDefault();
        setListOpen(true);
        setActiveIndex((cur) => (cur + 1) % suggestions.length);
      }
    } else if (event.key === 'ArrowUp') {
      if (suggestions.length > 0 && listOpen) {
        event.preventDefault();
        setActiveIndex((cur) => (cur <= 0 ? suggestions.length - 1 : cur - 1));
      }
    } else if (event.key === 'Enter') {
      if (listOpen && activeIndex >= 0 && suggestions[activeIndex]) {
        event.preventDefault();
        event.stopPropagation();
        handleSelectSuggestion(suggestions[activeIndex]);
      }
    } else if (event.key === 'Escape') {
      if (listOpen) {
        event.preventDefault();
        event.stopPropagation();
        setListOpen(false);
        setActiveIndex(-1);
      }
    }
  };

  const listboxId = `${baseId}-address-listbox`;
  const optionId = (idx) => `${baseId}-address-opt-${idx}`;
  const hintId = `${inputId}-hint`;
  const errorId = `${inputId}-error`;
  const popupState = deriveAddressPopupState({ listOpen, suggestions, searching, searchStatus });
  const hasSuggestionPopup = popupState === 'suggestions';
  const showPopup = popupState !== 'closed';

  return (
    <div ref={rootRef} className={cn('min-w-0', highlighted && HIGHLIGHT_RING)}>
      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
        <label htmlFor={inputId} className="label mb-0">
          {label || t('form.address.label')}{' '}
          {required ? <span aria-hidden="true" className="text-rose-600">*</span> : null}
        </label>
        <button
          type="button"
          onClick={handleUseMyLocation}
          disabled={locating || reversing}
          className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-vn-rule bg-vn-paper-hi px-3 py-1.5 text-xs font-bold text-vn-lacquer-deep transition-colors hover:border-vn-lacquer-soft hover:bg-vn-lacquer/5 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {locating || reversing ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <LocateFixed className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          <span>{locating ? t('form.address.locating') : t('form.address.useMyLocation')}</span>
        </button>
      </div>

      <p id={hintId} className="mb-2 text-xs leading-relaxed text-vn-ink-2">
        {hint ?? t('form.address.hint')}
      </p>

      <div className="relative">
        <MapPin
          className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-vn-muted"
          aria-hidden="true"
        />
        <input
          ref={inputRef}
          id={inputId}
          type="text"
          role="combobox"
          autoComplete="off"
          enterKeyHint="next"
          data-skip-enter="true"
          maxLength={200}
          value={value}
          onChange={(event) => {
            shouldSearchRef.current = true;
            resolveAbortRef.current?.abort();
            setResolving(false);
            setGeoNotice('');
            setSearchStatus('');
            // District names resolve while typing so the map does not appear (and move the
            // buttons below) at the moment the user clicks away.
            const known = knownStartCoords(event.target.value);
            onChange({
              start_location: event.target.value,
              start_lat: known?.lat ?? null,
              start_lng: known?.lng ?? null
            });
          }}
          onFocus={() => {
            if (suggestions.length > 0) setListOpen(true);
          }}
          onBlur={(event) => {
            if (rootRef.current?.contains(event.relatedTarget)) return;
            resolveTypedAddress();
          }}
          onKeyDown={handleInputKeyDown}
          placeholder={placeholder || t('form.address.placeholder')}
          aria-autocomplete="list"
          aria-expanded={hasSuggestionPopup}
          aria-controls={hasSuggestionPopup ? listboxId : undefined}
          aria-activedescendant={hasSuggestionPopup && activeIndex >= 0 ? optionId(activeIndex) : undefined}
          aria-required={required ? 'true' : undefined}
          aria-invalid={Boolean(error) || undefined}
          aria-describedby={error ? errorId : hintId}
          className={cn(
            'input pl-10 pr-10',
            error && 'border-rose-400 focus:border-rose-500 focus:ring-rose-100'
          )}
        />
        {searching || resolving ? (
          <Loader2
            className="pointer-events-none absolute right-3.5 top-1/2 h-4 w-4 -translate-y-1/2 animate-spin text-vn-lacquer-deep"
            aria-hidden="true"
          />
        ) : value ? (
          <button
            type="button"
            aria-label={t('form.address.clear')}
            onClick={() => {
              shouldSearchRef.current = false;
              searchAbortRef.current?.abort();
              resolveAbortRef.current?.abort();
              setResolving(false);
              setSuggestions([]);
              setListOpen(false);
              setActiveIndex(-1);
              setSearchStatus('');
              setGeoNotice('');
              onChange({ start_location: '', start_lat: null, start_lng: null });
              inputRef.current?.focus();
            }}
            className="absolute right-1.5 top-1/2 grid h-8 w-8 -translate-y-1/2 place-items-center rounded-lg text-vn-muted transition-colors hover:bg-vn-paper-2 hover:text-vn-ink"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        ) : null}

        {showPopup ? (
          <div className="absolute left-0 right-0 top-full z-50 mt-1.5 overflow-hidden rounded-2xl border border-vn-rule bg-vn-paper-hi shadow-xl">
            {suggestions.length > 0 ? (
              <ul
                id={listboxId}
                role="listbox"
                aria-label={t('form.address.suggestionsLabel')}
                data-lenis-prevent
                className="scrollbar-visible m-0 max-h-64 list-none divide-y divide-vn-rule/60 overflow-y-auto overscroll-contain p-1"
              >
                {suggestions.map((item, idx) => {
                  const isActive = idx === activeIndex;
                  const sub = [item.ward, item.district, item.city].filter(Boolean).join(', ');
                  return (
                    <li
                      key={`${item.label}-${item.lat}-${item.lng}`}
                      id={optionId(idx)}
                      role="option"
                      aria-selected={isActive}
                      onMouseDown={(event) => event.preventDefault()}
                      // Not pointerenter: the list can open under a resting mouse, and Enter would
                      // then pick that row instead of the first suggestion.
                      onPointerMove={(event) => {
                        if (event.movementX || event.movementY) setActiveIndex(idx);
                      }}
                      onClick={() => handleSelectSuggestion(item)}
                      className={cn(
                        'flex min-h-11 cursor-pointer items-start gap-2.5 rounded-xl px-3 py-2 text-left transition-colors',
                        isActive ? 'bg-vn-lacquer/10 text-vn-ink' : 'text-vn-ink hover:bg-vn-paper-2/70'
                      )}
                    >
                      <MapPin
                        className={cn(
                          'mt-0.5 h-4 w-4 shrink-0',
                          isActive ? 'text-vn-lacquer-deep' : 'text-vn-muted'
                        )}
                        aria-hidden="true"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block break-words text-sm font-semibold leading-snug">
                          {item.label}
                        </span>
                        {sub ? (
                          <span className="mt-0.5 block truncate text-[11px] text-vn-ink-2">{sub}</span>
                        ) : null}
                      </span>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p
                role="status"
                aria-live="polite"
                className="px-3.5 py-2.5 text-xs font-medium text-vn-ink-2"
              >
                {popupState === 'searching'
                  ? t('form.address.searching')
                  : popupState === 'rate_limited'
                    ? t('form.address.rateLimited')
                    : popupState === 'error'
                      ? t('form.address.searchError')
                      : t('form.address.noResults')}
              </p>
            )}
          </div>
        ) : null}
      </div>

      <FieldError id={errorId} message={error} />

      {geoNotice ? (
        <p role="status" aria-live="polite" className="mt-1.5 text-xs font-medium text-amber-800">
          {geoNotice}
        </p>
      ) : null}

      {hasCoords ? (
        <Suspense
          fallback={
            <div
              role="status"
              className="mt-3 flex h-52 items-center justify-center rounded-2xl border border-vn-rule bg-vn-paper-2 text-xs font-semibold text-vn-ink-2 sm:h-56"
            >
              {t('form.address.mapLoading')}
            </div>
          }
        >
          <StartAddressMap
            lat={Number(lat)}
            lng={Number(lng)}
            onMovePin={handleMovePin}
            ariaLabel={t('form.address.mapAria')}
            dragHint={t('form.address.dragHint')}
          />
        </Suspense>
      ) : null}
    </div>
  );
}
