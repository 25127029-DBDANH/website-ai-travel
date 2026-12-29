import { ArrowRight, Calendar, Wallet } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useI18n } from '../i18n/I18nContext.jsx';
import { cn } from '../lib/cn.js';
import { formatVnd } from '../lib/format.js';
import { assetUrl } from '../lib/api.js';
import { useCuratedTrip } from '../lib/curatedTrips.js';
import PlacePhotoFallback from './place/PlacePhotoFallback.jsx';

export default function CuratedTripCard({ trip }) {
  const { lang, t } = useI18n();
  const navigate = useNavigate();
  const [loading, setLoading] = useState(false);
  const [imgFailed, setImgFailed] = useState(false);

  const handleUseTrip = async () => {
    if (loading) return;
    setLoading(true);
    try {
      const tripId = await useCuratedTrip(trip.id);
      if (tripId) {
        navigate(`/trip/${tripId}`);
      }
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  return (
    <article className="group relative flex flex-col overflow-hidden rounded-2xl border border-vn-rule bg-vn-paper-hi transition-[transform,border-color,box-shadow] duration-200 ease-out-strong hover:-translate-y-0.5 hover:border-vn-rule hover:shadow-lift">
      <div className="relative h-48 w-full overflow-hidden bg-vn-paper-2">
        {trip.cover_photo && !imgFailed ? (
          <>
            <img
              src={assetUrl(trip.cover_photo)}
              alt={trip.title}
              width="400"
              height="192"
              loading="lazy"
              decoding="async"
              onError={() => setImgFailed(true)}
              className="h-full w-full object-cover transition-transform duration-500 ease-out-strong group-hover:scale-[1.03]"
            />
            <div className="absolute inset-0 bg-gradient-to-t from-vn-ink/75 via-vn-ink/15 to-transparent" />
          </>
        ) : (
          <PlacePhotoFallback
            place={{ place_name: trip.highlights?.[0] || trip.title }}
            variant="card"
            className="h-full w-full"
          />
        )}

        <span
          className={cn(
            'absolute left-3 top-3 rounded-full border px-2.5 py-1 text-xs font-semibold',
            trip.tagColor || 'border-vn-rule bg-vn-paper-hi text-vn-ink'
          )}
        >
          {trip.tag}
        </span>

        <div
          className={cn(
            'absolute bottom-3 left-3 right-3 flex items-center justify-between text-xs font-semibold',
            trip.cover_photo && !imgFailed ? 'text-white' : 'rounded-lg bg-vn-ink/85 px-2.5 py-1 text-white'
          )}
        >
          <span className="inline-flex items-center gap-1.5">
            <Calendar className="h-3.5 w-3.5 text-white/90" />
            {t('common.days', { count: trip.days })}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <Wallet className="h-3.5 w-3.5 text-white/90" />
            ~ {formatVnd(trip.budget, lang)}
          </span>
        </div>
      </div>

      <div className="flex flex-1 flex-col p-5">
        <h3 className="font-display text-base font-bold leading-snug text-vn-ink transition-colors group-hover:text-vn-lacquer-deep">
          {trip.title}
        </h3>

        <p className="mt-1.5 line-clamp-2 text-sm leading-relaxed text-vn-ink-2">
          {trip.description}
        </p>

        <div className="mt-3">
          <span className="text-xs font-medium text-vn-muted">{t('curated.highlights')}</span>
          <p className="mt-1 text-sm font-medium leading-relaxed text-vn-ink-2">
            {trip.highlights.slice(0, 3).join(' · ')}
          </p>
        </div>

        <div className="mt-auto border-t border-vn-rule pt-4">
          <button
            type="button"
            onClick={handleUseTrip}
            disabled={loading}
            className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-vn-ink px-4 py-2.5 text-xs font-semibold text-white transition-[transform,background-color] duration-200 ease-out-strong hover:bg-vn-lacquer active:scale-[0.98] disabled:opacity-60"
          >
            {loading ? (
              t('curated.loading')
            ) : (
              <>
                {t('curated.useTrip')}
                <ArrowRight className="h-3.5 w-3.5" />
              </>
            )}
          </button>
        </div>
      </div>
    </article>
  );
}
