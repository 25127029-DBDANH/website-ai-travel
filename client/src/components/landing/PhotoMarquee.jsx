import { MapPin } from 'lucide-react';
import { useReducedMotion } from 'motion/react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { DEMO } from '../../demo.jsx';
import { useI18n } from '../../i18n/I18nContext.jsx';
import { api, assetUrl } from '../../lib/api.js';
import { cn } from '../../lib/cn.js';
import { buildMarqueeTrack } from '../../lib/marqueePhotos.js';
import { useOpenPlace } from '../../context/PlaceDrawerContext.jsx';
import { usePreferences } from '../../context/PreferencesContext.jsx';
import PlacePhotoFallback from '../place/PlacePhotoFallback.jsx';

const FALLBACK_SURFACES = [
  'bg-vn-paper-2',
  'bg-vn-lacquer/15',
  'bg-vn-paper-2',
  'bg-accent-100'
];

function MarqueeCard({ card, failed, onFail, onOpen, isCopy }) {
  const showPhoto = Boolean(card.src && !failed);
  return (
    <figure className="relative h-40 w-56 shrink-0 overflow-hidden rounded-2xl border border-vn-rule bg-vn-paper-2 transition-transform duration-200 ease-out-strong hover:-translate-y-0.5 sm:h-44 sm:w-64">
      {showPhoto ? (
        <>
          <img
            src={card.src}
            alt={card.name || ''}
            width="256"
            height="176"
            loading="lazy"
            decoding="async"
            onError={() => onFail?.(card.src)}
            className="absolute inset-0 h-full w-full object-cover"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-vn-ink/75 via-vn-ink/15 to-transparent" />
          <figcaption className="absolute inset-x-0 bottom-0 flex items-end justify-between gap-2 p-3">
            <div className="min-w-0">
              <p className="truncate text-xs font-bold text-white">
                {card.name || <MapPin className="inline h-3.5 w-3.5 -translate-y-px text-white/80" />}
              </p>
              {card.district && (
                <p className="mt-0.5 flex items-center gap-1 text-[10px] font-semibold text-white/80">
                  <MapPin className="h-2.5 w-2.5" />
                  {card.district}
                </p>
              )}
            </div>
            {card.category && (
              <span className="shrink-0 rounded-full bg-vn-ink/80 px-2 py-0.5 text-[10px] font-semibold text-white">
                {card.category}
              </span>
            )}
          </figcaption>
        </>
      ) : card.seed || card.name ? (
        <PlacePhotoFallback
          place={card.seed || card}
          variant="card"
          title={card.name}
          subtitle={card.district}
          className="absolute inset-0"
        />
      ) : (
        <div className={cn('absolute inset-0', card.surface || 'bg-vn-paper-2')} />
      )}
      {card.seed && (
        <button type="button" onClick={onOpen} tabIndex={isCopy ? -1 : 0} aria-hidden={isCopy || undefined} aria-label={card.name} className="absolute inset-0 rounded-2xl focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-vn-lacquer" />
      )}
    </figure>
  );
}

export default function PhotoMarquee() {
  const { lang, t } = useI18n();
  const prefCtx = usePreferences();
  const prefs = prefCtx?.prefs;
  const [photos, setPhotos] = useState(null);
  const [failedSrcs, setFailedSrcs] = useState(() => new Set());
  const markSrcFailed = (src) => {
    if (!src) return;
    setFailedSrcs((prev) => {
      if (prev.has(src)) return prev;
      const next = new Set(prev);
      next.add(src);
      return next;
    });
  };
  const systemReduced = useReducedMotion();
  const reducedMotion = Boolean(systemReduced);
  const marqueeDisabled = reducedMotion || prefs?.landingMarquee === false;
  const openPlace = useOpenPlace();
  const [inView, setInView] = useState(false);
  const [pageVisible, setPageVisible] = useState(() => !document.hidden);
  const stripRef = useRef(null);

  useEffect(() => {
    const node = stripRef.current;
    if (!node) return undefined;
    const observer = new IntersectionObserver(
      ([entry]) => setInView(entry.isIntersecting),
      { rootMargin: '160px 0px' }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const handleVisibility = () => setPageVisible(!document.hidden);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => document.removeEventListener('visibilitychange', handleVisibility);
  }, []);

  // Dải ảnh tự chạy chỉ tốn khung hình khi đang thấy và tab đang mở.
  const scrolling = !marqueeDisabled && inView && pageVisible;

  useEffect(() => {
    let cancelled = false;
    api
      .listPhotos(20)
      .then((data) => {
        if (!cancelled) setPhotos(Array.isArray(data?.photos) ? data.photos : []);
      })
      .catch(() => {
        if (!cancelled) setPhotos([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const cards = useMemo(() => {
    if (!photos || photos.length === 0) {
      return Array.from({ length: 12 }, (_, index) => ({
        key: `fallback-${index}`,
        surface: FALLBACK_SURFACES[index % FALLBACK_SURFACES.length]
      }));
    }
    return photos.map((photo) => ({
      key: photo.place_id,
      name: lang === 'vi' && photo.name_vi ? photo.name_vi : photo.name,
      district: photo.district,
      category: photo.category,
      src: assetUrl(photo.photo_url),
      seed: photo
    }));
  }, [photos, lang]);

  const activeCards = useMemo(() => {
    const live = cards.filter((card) => !card.src || !failedSrcs.has(card.src));
    return live.length >= 4 ? live : cards;
  }, [cards, failedSrcs]);

  const track = useMemo(() => buildMarqueeTrack(activeCards, { reduced: marqueeDisabled }), [activeCards, marqueeDisabled]);

  if (DEMO) {
    return (
      <section
        aria-label={t('hero.gallery')}
        className="relative overflow-hidden border-b border-vn-rule bg-vn-paper-hi py-10 sm:py-12"
      >
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <h2 className="font-display text-lg font-bold text-vn-ink">
                {t('hero.gallery')}
              </h2>
              <p className="mt-1 text-sm text-vn-ink-2">{t('hero.galleryHint')}</p>
            </div>
            <div className="hidden items-center gap-1.5 sm:flex">
              {['hero.card.area1', 'hero.card.area3', 'hero.card.area5'].map((key) => (
                <span
                  key={key}
                  className="rounded-full border border-vn-rule bg-vn-paper px-2.5 py-1 text-xs font-semibold text-vn-ink-2"
                >
                  {t(key)}
                </span>
              ))}
            </div>
          </div>
        </div>

        <div className="group relative mt-6 overflow-hidden">
          <div className={marqueeDisabled ? 'overflow-x-auto pb-1' : undefined}>
            <div
              className={cn(
                'flex w-max gap-4 px-4',
                !marqueeDisabled && 'animate-marquee group-hover:[animation-play-state:paused]'
              )}
            >
              {Array.from({ length: 6 }, (_, index) => (
                <figure
                  key={index}
                  aria-hidden="true"
                  className="h-40 w-56 shrink-0 rounded-2xl border border-vn-rule bg-vn-ink sm:h-44 sm:w-64"
                />
              ))}
            </div>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section
      aria-label={t('hero.gallery')}
      className="relative overflow-hidden border-b border-vn-rule bg-vn-paper-hi py-10 sm:py-12"
    >
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h2 className="font-display text-lg font-bold text-vn-ink">
              {t('hero.gallery')}
            </h2>
            <p className="mt-1 text-sm text-vn-ink-2">{t('hero.galleryHint')}</p>
          </div>
          <div className="hidden items-center gap-1.5 sm:flex">
            {['hero.card.area1', 'hero.card.area3', 'hero.card.area5'].map((key) => (
              <span
                key={key}
                className="rounded-full border border-vn-rule bg-vn-paper px-2.5 py-1 text-xs font-semibold text-vn-ink-2"
              >
                {t(key)}
              </span>
            ))}
          </div>
        </div>
      </div>

      <div
        className="group relative mt-6 overflow-hidden"
        aria-hidden={photos !== null && photos.length === 0}
      >
        <div ref={stripRef} className={marqueeDisabled ? 'overflow-x-auto pb-1' : undefined}>
          <div
            data-marquee-running={scrolling ? 'true' : 'false'}
            className={cn(
              'flex gap-4 px-4',
              marqueeDisabled ? 'w-max' : 'w-max animate-marquee group-hover:[animation-play-state:paused] group-focus-within:[animation-play-state:paused]',
              !scrolling && !marqueeDisabled && '[animation-play-state:paused]'
            )}
          >
            {track.map((card, index) => (
              <MarqueeCard
                key={`${card.key}-${index}`}
                card={card}
                failed={Boolean(card.src && failedSrcs.has(card.src))}
                onFail={markSrcFailed}
                isCopy={index >= activeCards.length}
                onOpen={() => openPlace({ id: card.seed.place_id, seed: card.seed })}
              />
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
