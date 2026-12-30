import { forwardRef, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { usePreferences } from '../../context/PreferencesContext.jsx';
import { useI18n } from '../../i18n/I18nContext.jsx';
import { htmlLangTag } from '../../i18n/localeTag.js';
import { formatVnd } from '../../lib/format.js';
import { displayPhotoSrc, sizedPhotoUrl } from '../../lib/itineraryPhoto.js';
import { formatClockTime } from '../../lib/preferences.js';
import { groupPdfDays, pdfGrandTotal } from '../../lib/tripPdf.js';
import { useStopPhoto } from '../itinerary/useStopPhoto.js';

function PrintStopThumb({ stop, eager }) {
  const photo = useStopPhoto(stop);
  if (!photo.url) return null;
  const src = displayPhotoSrc(sizedPhotoUrl(photo.url, 240, 180));
  if (!src) return null;

  return (
    <div className="trip-print-thumb">
      <img
        src={src}
        alt=""
        width="144"
        height="108"
        loading={eager ? 'eager' : 'lazy'}
        decoding="sync"
        onError={photo.onError}
      />
    </div>
  );
}

const TripPrintSheet = forwardRef(function TripPrintSheet(
  { trip, items = [], displayTitle = '', appTotal = 0, eagerImages = false },
  ref
) {
  const { lang, t } = useI18n();
  const prefCtx = usePreferences();
  const timeFormat = prefCtx?.prefs?.timeFormat || '24h';

  const model = useMemo(() => groupPdfDays(trip, items, lang), [trip, items, lang]);

  if (typeof document === 'undefined' || !trip) return null;

  const safeTrip = model.trip;
  const titleText =
    displayTitle ||
    safeTrip.title ||
    t('trip.title', { days: model.dayCount, prefs: 'Sài Gòn' });

  const memberLabel =
    model.memberCount > 1
      ? t('trip.membersMany', { count: model.memberCount })
      : t('trip.membersOne');

  const modeKey =
    safeTrip.transport_mode === 'walk'
      ? 'itinerary.transit.modeWalk'
      : safeTrip.transport_mode === 'self_drive'
        ? 'trip.route.self'
        : safeTrip.transport_mode === 'grab_car'
          ? 'pdf.doc.modeCar'
          : 'pdf.doc.modeBike';

  const activitiesCost = model.totals.activitiesCost;
  const transitCost = model.totals.transitCost;
  const { homeLegsCost, totalEstimated } = pdfGrandTotal(model.totals, appTotal);
  const plannedBudget = model.totals.plannedBudget;

  return createPortal(
    <div
      ref={ref}
      lang={htmlLangTag(lang)}
      aria-hidden="true"
      data-testid="trip-print-sheet"
      data-compact={model.compact ? 'true' : 'false'}
      className="trip-print-portal"
    >
      <div className="trip-print-sheet">
        {/* Masthead */}
        <div className="trip-print-header">
          <div className="trip-print-brand-row">
            <div className="trip-print-brand">
              <span className="trip-print-mark" aria-hidden="true">
                SG
              </span>
              <span className="text-xs font-bold text-[#8E2A20]">Sài Gòn Guide</span>
              <span className="text-xs text-[#64748b]">· {t('pdf.doc.kicker')}</span>
            </div>
            <span className="text-xs font-semibold text-[#475569] tabular-nums">
              {t('common.days', { count: model.dayCount })} ·{' '}
              {t('itinerary.stops', { count: items.length })}
            </span>
          </div>

          <h1 className="trip-print-title text-2xl font-bold leading-tight text-[#0f172a]">
            {titleText}
          </h1>

          <dl className="trip-print-meta-grid">
            <div className="trip-print-meta-cell">
              <dt className="text-xs font-semibold text-[#64748b]">{t('pdf.doc.datesLabel')}</dt>
              <dd className="mt-0.5 text-sm font-semibold text-[#0f172a]">
                {model.dateRangeLabel || t('pdf.doc.flexibleDate')}
              </dd>
            </div>
            <div className="trip-print-meta-cell">
              <dt className="text-xs font-semibold text-[#64748b]">{t('pdf.doc.groupLabel')}</dt>
              <dd className="mt-0.5 text-sm font-semibold text-[#0f172a]">
                {memberLabel} · {t(modeKey)}
              </dd>
            </div>
            <div className="trip-print-meta-cell">
              <dt className="text-xs font-semibold text-[#64748b]">{t('pdf.doc.estimatedLabel')}</dt>
              <dd className="mt-0.5 text-sm font-bold text-[#0f172a] tabular-nums">
                {formatVnd(totalEstimated, lang)}
              </dd>
            </div>
            <div className="trip-print-meta-cell">
              <dt className="text-xs font-semibold text-[#64748b]">{t('pdf.doc.budgetLabel')}</dt>
              <dd className="mt-0.5 text-sm font-semibold text-[#0f172a] tabular-nums">
                {plannedBudget > 0 ? formatVnd(plannedBudget, lang) : '—'}
              </dd>
            </div>
          </dl>

          {typeof safeTrip.special_notes === 'string' && safeTrip.special_notes.trim() ? (
            <p className="trip-print-trip-note text-xs text-[#475569]">
              <strong className="font-semibold text-[#0f172a]">{t('pdf.doc.notesLabel')}: </strong>
              {safeTrip.special_notes.trim()}
            </p>
          ) : null}
        </div>

        {/* Day sections */}
        {model.days.map((day) => (
          <div key={day.dayNumber} className="trip-print-day">
            <div className="trip-print-day-header">
              <div className="trip-print-day-heading">
                <span className="trip-print-day-pill text-xs font-bold">
                  {day.dayLabel}
                </span>
                {day.dateLabel ? (
                  <span className="text-sm font-semibold text-[#0f172a]">{day.dateLabel}</span>
                ) : null}
                <span className="text-xs text-[#64748b]">
                  · {t('itinerary.stops', { count: day.stops.length })}
                </span>
              </div>
              <span className="text-xs font-semibold text-[#475569] tabular-nums">
                {formatVnd(day.dayEstimated, lang)}
              </span>
            </div>

            {day.stops.length === 0 ? (
              <p className="py-2 text-xs text-[#64748b]">{t('itinerary.map.empty')}</p>
            ) : (
              <div className="trip-print-stops">
                {day.stops.map((entry) => {
                  const { stop } = entry;
                  const formattedTime = formatClockTime(entry.timeRange, timeFormat);
                  const addressLine = [stop.address, stop.district]
                    .map((s) => (typeof s === 'string' ? s.trim() : ''))
                    .filter(Boolean)
                    .filter((part, idx, arr) =>
                      idx === 0 || !arr[0].toLowerCase().includes(part.toLowerCase())
                    )
                    .join(', ');

                  return (
                    <div key={entry.key} className="trip-print-stop">
                      {entry.transitLine && entry.order > 1 ? (
                        <div className="trip-print-transit text-xs text-[#475569]">
                          <span className="font-semibold text-[#0f172a]">
                            {t('pdf.doc.transitPrefix')}:
                          </span>{' '}
                          <span>{entry.transitLine}</span>
                        </div>
                      ) : null}

                      <div className="trip-print-stop-body">
                        {!model.compact ? (
                          <PrintStopThumb stop={stop} eager={eagerImages} />
                        ) : null}

                        <div className="trip-print-stop-main">
                          <div className="trip-print-stop-top">
                            <div className="trip-print-stop-title-group">
                              <span className="trip-print-order text-xs font-bold tabular-nums">
                                {entry.order}
                              </span>
                              {formattedTime ? (
                                <span className="trip-print-time text-xs font-semibold text-[#0f172a] tabular-nums">
                                  {formattedTime}
                                </span>
                              ) : null}
                              <h3 className="trip-print-place-name text-base font-bold leading-snug text-[#0f172a]">
                                {stop.place_name}
                              </h3>
                            </div>

                            <div className="trip-print-cost text-sm font-semibold tabular-nums">
                              {entry.unitCost > 0 ? (
                                <span className="text-[#0f172a]">
                                  {formatVnd(
                                    model.memberCount > 1 ? entry.groupStopCost : entry.unitCost,
                                    lang
                                  )}
                                  {model.memberCount > 1 ? (
                                    <span className="block text-xs font-normal text-[#64748b]">
                                      {formatVnd(entry.unitCost, lang)}/
                                      {t('itinerary.card.perPersonShort')}
                                    </span>
                                  ) : null}
                                </span>
                              ) : (
                                <span className="text-[#047857]">{t('itinerary.free')}</span>
                              )}
                            </div>
                          </div>

                          <div className="trip-print-stop-details">
                            {addressLine || entry.mapsUrl ? (
                              <p className="trip-print-address text-xs text-[#475569]">
                                {addressLine ? <span>{addressLine}</span> : null}
                                {addressLine && entry.mapsUrl ? (
                                  <span className="text-[#94a3b8]"> · </span>
                                ) : null}
                                {entry.mapsUrl ? (
                                  <a
                                    href={entry.mapsUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="trip-print-map-link font-semibold text-[#1d4ed8]"
                                  >
                                    {t('pdf.doc.openMaps')} ↗
                                  </a>
                                ) : null}
                              </p>
                            ) : null}

                            {entry.notes.length > 0 ? (
                              <p className="trip-print-note text-xs text-[#475569]">
                                {entry.notes.join(' · ')}
                              </p>
                            ) : null}
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ))}

        {/* Totals ledger */}
        <div className="trip-print-totals">
          <h2 className="text-sm font-bold text-[#0f172a]">{t('pdf.doc.summaryTitle')}</h2>
          <dl className="trip-print-totals-rows">
            <div className="trip-print-totals-row text-xs text-[#475569]">
              <dt>{t('pdf.doc.activitiesTotal')}</dt>
              <dd className="font-semibold text-[#0f172a] tabular-nums">
                {formatVnd(activitiesCost, lang)}
              </dd>
            </div>
            <div className="trip-print-totals-row text-xs text-[#475569]">
              <dt>{t('pdf.doc.transitTotal')}</dt>
              <dd className="font-semibold text-[#0f172a] tabular-nums">
                {formatVnd(transitCost, lang)}
              </dd>
            </div>
            {homeLegsCost > 0 ? (
              <div className="trip-print-totals-row text-xs text-[#475569]">
                <dt>{t('pdf.doc.homeLegsTotal')}</dt>
                <dd className="font-semibold text-[#0f172a] tabular-nums">
                  {formatVnd(homeLegsCost, lang)}
                </dd>
              </div>
            ) : null}
            <div className="trip-print-totals-row trip-print-totals-row--grand text-sm font-bold text-[#0f172a]">
              <dt>{t('pdf.doc.grandTotal')}</dt>
              <dd className="tabular-nums">{formatVnd(totalEstimated, lang)}</dd>
            </div>
            {plannedBudget > 0 ? (
              <div className="trip-print-totals-row text-xs text-[#475569]">
                <dt>{t('pdf.doc.budgetLabel')}</dt>
                <dd className="font-semibold tabular-nums">{formatVnd(plannedBudget, lang)}</dd>
              </div>
            ) : null}
          </dl>
        </div>
      </div>
    </div>,
    document.body
  );
});

export default TripPrintSheet;
