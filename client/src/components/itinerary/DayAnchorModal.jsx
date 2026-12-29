import { Compass, MapPin, RotateCcw } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '../../i18n/I18nContext.jsx';
import { cleanAnchorLabel, useAddressedPoint } from '../../lib/anchorLabels.js';
import { HCMC_QUICK_ANCHORS, isSameAnchorCoords } from '../../lib/dayAnchors.js';
import { isValidSouthVnCoord } from '../../lib/geoApi.js';
import Modal from '../Modal.jsx';
import StartAddressField from '../tripForm/StartAddressField.jsx';

export default function DayAnchorModal({
  open,
  mode = 'start',
  dayNumber = 1,
  currentAnchor = null,
  dayStart = null,
  tripStart = null,
  prevDayEnd = null,
  hasCustomOverride = false,
  onSave,
  onSelectReturnStart,
  onResetDefault,
  onClose
}) {
  const { lang, t } = useI18n();
  const [label, setLabel] = useState('');
  const [lat, setLat] = useState(null);
  const [lng, setLng] = useState(null);
  const [error, setError] = useState('');
  const seededFor = useRef(null);
  // A point without a name shows its street address as soon as the lookup answers.
  const point = useMemo(() => ({ label, lat, lng }), [label, lat, lng]);
  const address = useAddressedPoint(point).label;

  // Seed once per opening: the anchors get a new identity whenever an address arrives, and
  // that must not overwrite what the traveller is typing.
  useEffect(() => {
    if (!open) {
      seededFor.current = null;
      return;
    }
    const key = `${mode}:${dayNumber}`;
    if (seededFor.current === key) return;
    seededFor.current = key;
    const seed = currentAnchor || (mode === 'start' ? dayStart : null);
    setLabel(cleanAnchorLabel(seed?.label));
    setLat(seed?.lat ?? null);
    setLng(seed?.lng ?? null);
    setError('');
  }, [open, mode, dayNumber, currentAnchor, dayStart]);

  const applyPreset = (preset) => {
    if (!preset) return;
    setLabel(cleanAnchorLabel(preset.label));
    setLat(preset.lat ?? null);
    setLng(preset.lng ?? null);
    setError('');
  };

  const handleFieldChange = (patch) => {
    if ('start_location' in patch) setLabel(patch.start_location ?? '');
    if ('start_lat' in patch) setLat(patch.start_lat ?? null);
    if ('start_lng' in patch) setLng(patch.start_lng ?? null);
    setError('');
  };

  const handleSeedPinOnMap = () => {
    const fallback = currentAnchor || dayStart || tripStart || {
      label: t('trip.anchor.pinFallbackLabel'),
      lat: 10.7769,
      lng: 106.7009
    };
    setLat(isValidSouthVnCoord(lat, lng) ? Number(lat) : fallback.lat);
    setLng(isValidSouthVnCoord(lat, lng) ? Number(lng) : fallback.lng);
    if (!String(label || '').trim()) setLabel(cleanAnchorLabel(fallback.label));
    setError('');
  };

  const handleSave = () => {
    if (!isValidSouthVnCoord(lat, lng)) {
      setError(t('trip.anchor.coordsRequired'));
      return;
    }
    // An empty label is fine: every screen looks the address up, or says "pinned spot".
    onSave?.({ label: address, lat: Number(lat), lng: Number(lng) });
    onClose?.();
  };

  const title =
    mode === 'end'
      ? t('trip.anchor.modalEndTitle', { day: dayNumber })
      : t('trip.anchor.modalStartTitle', { day: dayNumber });

  const hasValidCoords = isValidSouthVnCoord(lat, lng);
  const showTripStartPreset =
    Boolean(tripStart) && (mode === 'start' || !dayStart || !isSameAnchorCoords(tripStart, dayStart));

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      className="max-w-lg"
      footer={
        <>
          {mode === 'start' && hasCustomOverride && onResetDefault ? (
            <button
              type="button"
              onClick={() => {
                onResetDefault();
                onClose?.();
              }}
              className="btn-secondary mr-auto !px-3 !py-2 text-xs"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t('trip.anchor.resetDefaultBtn')}</span>
            </button>
          ) : null}
          <button
            type="button"
            onClick={onClose}
            className="btn-secondary !px-3.5 !py-2 text-xs"
          >
            {t('common.cancel')}
          </button>
          <button
            type="button"
            onClick={handleSave}
            className="btn-primary !px-3.5 !py-2 text-xs"
          >
            {t('trip.anchor.saveBtn')}
          </button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="space-y-2 rounded-2xl border border-vn-rule bg-vn-paper p-3">
          <p className="text-[11px] font-bold uppercase tracking-wider text-vn-muted">
            {t('trip.anchor.presetsLabel')}
          </p>
          <div className="flex flex-wrap gap-1.5">
            {mode === 'end' && dayStart && onSelectReturnStart ? (
              <button
                type="button"
                onClick={() => {
                  onSelectReturnStart();
                  onClose?.();
                }}
                className="inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-vn-jade bg-vn-jade-ink px-3 py-1.5 text-xs font-bold text-white transition-colors hover:brightness-110"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t('trip.anchor.presetReturnDayStart', { day: dayNumber })}</span>
              </button>
            ) : null}

            {mode === 'start' && dayNumber > 1 && prevDayEnd ? (
              <button
                type="button"
                onClick={() => {
                  if (hasCustomOverride && onResetDefault) {
                    onResetDefault();
                    onClose?.();
                  } else {
                    applyPreset(prevDayEnd);
                  }
                }}
                className="inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-vn-rule bg-vn-paper-hi px-2.5 py-1.5 text-xs font-semibold text-vn-ink-2 transition-colors hover:border-vn-lacquer-soft hover:text-vn-ink"
              >
                <Compass className="h-3.5 w-3.5 text-vn-lacquer" aria-hidden="true" />
                <span>{t('trip.anchor.presetPrevDayEnd', { day: dayNumber - 1 })}</span>
              </button>
            ) : null}

            {showTripStartPreset ? (
              <button
                type="button"
                onClick={() => applyPreset(tripStart)}
                className="inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-vn-rule bg-vn-paper-hi px-2.5 py-1.5 text-xs font-semibold text-vn-ink-2 transition-colors hover:border-vn-lacquer-soft hover:text-vn-ink"
              >
                <MapPin className="h-3.5 w-3.5 text-vn-lacquer" aria-hidden="true" />
                <span>{t('trip.anchor.presetTripStart')}</span>
              </button>
            ) : null}

            {!hasValidCoords ? (
              <button
                type="button"
                onClick={handleSeedPinOnMap}
                className="inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-dashed border-vn-lacquer-soft bg-vn-lacquer/5 px-2.5 py-1.5 text-xs font-semibold text-vn-lacquer-deep transition-colors hover:bg-vn-lacquer/10"
              >
                <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t('trip.anchor.pinOnMapBtn')}</span>
              </button>
            ) : null}
          </div>

          <div className="pt-1">
            <p className="mb-1 text-[11px] font-medium text-vn-muted">
              {t('trip.anchor.presetQuickHubs')}
            </p>
            <div className="flex flex-wrap gap-1.5">
              {HCMC_QUICK_ANCHORS.map((hub) => (
                <button
                  key={hub.id}
                  type="button"
                  onClick={() => applyPreset(hub)}
                  className="rounded-lg border border-vn-rule/80 bg-vn-paper-hi px-2 py-1 text-[11px] font-medium text-vn-ink-2 transition-colors hover:border-vn-lacquer-soft hover:text-vn-ink"
                >
                  {hub.shortLabel}
                </button>
              ))}
            </div>
          </div>
        </div>

        <StartAddressField
          inputId={`day-anchor-${mode}-${dayNumber}`}
          value={address || (hasValidCoords ? t('trip.anchor.pinnedOnMap') : label)}
          lat={lat}
          lng={lng}
          lang={lang}
          error={error}
          required={false}
          label={mode === 'end' ? t('trip.anchor.fieldEndLabel') : t('trip.anchor.fieldStartLabel')}
          hint={mode === 'end' ? t('trip.anchor.fieldEndHint') : t('trip.anchor.fieldStartHint')}
          placeholder={t('trip.anchor.fieldPlaceholder')}
          onChange={handleFieldChange}
          t={t}
        />
      </div>
    </Modal>
  );
}
