import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '../../i18n/I18nContext.jsx';
import { assetUrl } from '../../lib/api.js';
import { sizedPhotoUrl } from '../../lib/itineraryPhoto.js';
import { formatLandingKm, formatLandingVnd } from '../../lib/landingData.js';
import PlacePhotoFallback from '../place/PlacePhotoFallback.jsx';

export default function DayStopSummary({ anchor, stop, onDismiss }) {
  const { lang, t } = useI18n();
  const panel = useRef(null);
  const rawPhoto = stop?.detail?.seed?.photoUrl || stop?.photoUrl || null;
  const photoSrc = rawPhoto ? assetUrl(sizedPhotoUrl(rawPhoto, 120, 96)) : null;
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [photoSrc]);
  useLayoutEffect(() => {
    const position = () => {
      const rect = anchor.getBoundingClientRect();
      const node = panel.current;
      if (rect.bottom < 0 || rect.top > window.innerHeight) return onDismiss();
      node.style.left = Math.max(0, Math.min(rect.left, window.innerWidth - node.offsetWidth)) + 'px';
      node.style.top = (rect.bottom + node.offsetHeight <= window.innerHeight
        ? rect.bottom - 1 : Math.max(0, rect.top - node.offsetHeight + 1)) + 'px';
    };
    const escape = (event) => { if (event.key === 'Escape') onDismiss(); };
    position();
    window.addEventListener('scroll', position, true);
    window.addEventListener('resize', position);
    document.addEventListener('keydown', escape);
    return () => {
      window.removeEventListener('scroll', position, true);
      window.removeEventListener('resize', position);
      document.removeEventListener('keydown', escape);
    };
  }, [anchor, onDismiss]);

  return createPortal(
    <div ref={panel} id="day-stop-summary" role="tooltip"
      onPointerLeave={(event) => {
        if (!(event.relatedTarget instanceof Node && anchor.contains(event.relatedTarget))
            && !anchor.matches(':focus-visible')) onDismiss();
      }}
      className="fixed z-50 w-64 max-w-full rounded-xl border border-vn-rule bg-white p-3 text-sm text-vn-ink shadow-lift">
      <div className="flex items-center gap-3">
        {photoSrc && !imgFailed ? (
          <img
            src={photoSrc}
            alt=""
            width="60"
            height="48"
            loading="lazy"
            decoding="async"
            onError={() => setImgFailed(true)}
            className="h-12 w-[60px] shrink-0 rounded object-cover"
          />
        ) : (
          <PlacePhotoFallback
            place={stop?.detail?.seed || stop}
            variant="compact"
            className="h-12 w-[60px] shrink-0 rounded"
          />
        )}
        <div>{lang === 'vi' ? stop.hoursVi : stop.hoursEn}<br />{formatLandingVnd(stop.foodCost, lang)}</div>
      </div>
      <p className="mt-2 font-semibold">{stop.index ? t('landing.day.legLabel', { km: formatLandingKm(stop.legKm, lang) }) : t('landing.day.startPoint')}</p>
      {stop.fares.map((fare) => <div key={fare.key} className="flex justify-between"><span>{fare.label}</span>{formatLandingVnd(fare.fareVnd, lang)}</div>)}
    </div>, document.body
  );
}
