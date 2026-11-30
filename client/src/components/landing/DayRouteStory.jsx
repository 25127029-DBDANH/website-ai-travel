import { useMotionValueEvent, useReducedMotion, useScroll, useSpring } from 'motion/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '../../i18n/I18nContext.jsx';
import { cn } from '../../lib/cn.js';
import {
  buildSampleDayRoute,
  formatLandingKm,
  formatLandingVnd,
  projectCatalogMap,
  roundThousandVnd
} from '../../lib/landingData.js';

export default function DayRouteStory({ catalogPlaces, totalPlaces }) {
  const { lang, t } = useI18n();
  const reduced = useReducedMotion();
  const sectionRef = useRef(null);
  const pathRef = useRef(null);
  const bikeRef = useRef(null);
  const lenAtRef = useRef([0, 0, 0, 0, 0]);
  const totalLenRef = useRef(0);

  const [compactMap, setCompactMap] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(max-width: 820px)').matches : false
  );
  const [activeIdx, setActiveIdx] = useState(() => (reduced ? 4 : 0));
  const [nearPinIdx, setNearPinIdx] = useState(-1);

  const dayRoute = useMemo(() => buildSampleDayRoute(catalogPlaces), [catalogPlaces]);
  const mapData = useMemo(
    () => projectCatalogMap(catalogPlaces, dayRoute.stops),
    [catalogPlaces, dayRoute.stops]
  );

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const mq = window.matchMedia('(max-width: 820px)');
    const onChange = (e) => setCompactMap(e.matches);
    setCompactMap(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const placeBikeAt = useCallback(
    (rawLen) => {
      const pathEl = pathRef.current;
      const bikeEl = bikeRef.current;
      const total = totalLenRef.current;
      if (!pathEl || !bikeEl || total <= 0) return;

      const len = Math.max(0, Math.min(total, rawLen));
      pathEl.style.strokeDasharray = `${total}`;
      pathEl.style.strokeDashoffset = `${Math.max(0, total - len)}`;

      const p = pathEl.getPointAtLength(len);
      const q = pathEl.getPointAtLength(Math.min(total, len + 2.5));
      let angle = (Math.atan2(q.y - p.y, q.x - p.x) * 180) / Math.PI;
      const flip = Math.abs(angle) > 90;
      if (flip) angle = angle > 0 ? angle - 180 : angle + 180;
      angle = Math.max(-35, Math.min(35, angle));

      bikeEl.setAttribute(
        'transform',
        `translate(${p.x.toFixed(1)} ${p.y.toFixed(1)}) rotate(${angle.toFixed(1)}) scale(${flip ? -1 : 1} 1)`
      );

      const lenAt = lenAtRef.current;
      let idx = 0;
      for (let i = 0; i < lenAt.length; i += 1) {
        if (len >= lenAt[i] - 4) idx = i;
      }
      setActiveIdx((prev) => (prev === idx ? prev : idx));

      if (reduced || len < 5) {
        setNearPinIdx((prev) => (prev === -1 ? prev : -1));
      } else {
        const foundNear = lenAt.findIndex((l) => Math.abs(len - l) < 16);
        setNearPinIdx((prev) => (prev === foundNear ? prev : foundNear));
      }
    },
    [reduced]
  );

  // Đo độ dài thật của SVG path tới từng ghim 1..5.
  useEffect(() => {
    const pathEl = pathRef.current;
    if (!pathEl || typeof pathEl.getTotalLength !== 'function') return;
    const total = pathEl.getTotalLength();
    totalLenRef.current = total;

    const computedLenAt = mapData.pins.map((pin, idx) => {
      if (idx === 0) return 0;
      if (idx === mapData.pins.length - 1) return total;
      let bestLen = 0;
      let bestDist = Infinity;
      const step = Math.max(0.5, total / 1200);
      for (let l = 0; l <= total; l += step) {
        const pt = pathEl.getPointAtLength(l);
        const d = (pt.x - pin.x) ** 2 + (pt.y - pin.y) ** 2;
        if (d < bestDist) {
          bestDist = d;
          bestLen = l;
        }
      }
      return bestLen;
    });
    lenAtRef.current = computedLenAt;

    if (reduced) {
      placeBikeAt(total);
    } else {
      const sec = sectionRef.current;
      if (sec) {
        const rect = sec.getBoundingClientRect();
        const span = Math.max(1, sec.offsetHeight - window.innerHeight);
        const rawProg = -rect.top / span;
        const normalized = Math.min(1, Math.max(0, (rawProg - 0.04) / 0.9));
        placeBikeAt(normalized * total);
      } else {
        placeBikeAt(0);
      }
    }
  }, [mapData.pathD, mapData.pins, reduced, placeBikeAt]);

  const { scrollYProgress } = useScroll({
    target: sectionRef,
    offset: ['start start', 'end end']
  });

  const smoothProgress = useSpring(scrollYProgress, {
    stiffness: 150,
    damping: 26,
    mass: 0.3
  });

  useMotionValueEvent(smoothProgress, 'change', (value) => {
    if (reduced) return;
    const total = totalLenRef.current;
    if (total <= 0) return;
    const normalized = Math.min(1, Math.max(0, (value - 0.04) / 0.9));
    placeBikeAt(normalized * total);
  });

  const currentStop = dayRoute.stops[activeIdx] || dayRoute.stops[0];
  const roundedDayTotal = formatLandingVnd(roundThousandVnd(dayRoute.dayTotal), lang);
  const roundedBikeTotal = formatLandingVnd(roundThousandVnd(dayRoute.bikeTotal), lang, { approx: true, roundTo: 1000 });
  const approxDayTotal = formatLandingVnd(roundThousandVnd(dayRoute.dayTotal), lang, { approx: true, roundTo: 1000 });

  const visibleLabels = useMemo(() => {
    if (!compactMap) return mapData.districtLabels;
    const { x0, x1, y0, y1 } = mapData.mobileBounds;
    return mapData.districtLabels.filter(
      (lbl) => lbl.x > x0 + 50 && lbl.x < x1 - 50 && lbl.y > y0 + 22 && lbl.y < y1 - 16
    );
  }, [compactMap, mapData.districtLabels, mapData.mobileBounds]);

  const formattedCatalogTotal = new Intl.NumberFormat(lang === 'vi' ? 'vi-VN' : 'en-US').format(totalPlaces);

  const handleSelectStop = useCallback(
    (idx) => {
      const target = sectionRef.current?.querySelector(`[data-stop="${idx}"]`);
      if (!target) return;
      target.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'center' });
    },
    [reduced]
  );

  return (
    <section
      ref={sectionRef}
      id="mot-ngay"
      aria-labelledby="day-route-heading"
      className="relative isolate scroll-mt-[68px] border-b border-vn-rule bg-vn-ink py-12 sm:py-16 lg:py-24"
    >
      <div aria-hidden="true" className="landing-backdrop landing-backdrop--day" />
      <div className="mx-auto flex max-w-[1240px] flex-col gap-6 px-4 sm:px-6 lg:grid lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:gap-x-12 lg:gap-y-0 lg:px-10">
        {/* Đầu mục phần Một ngày */}
        <div className="lg:col-start-1 lg:row-start-1 lg:pb-6">
          <div className="rounded-2xl border-2 border-vn-lacquer/80 bg-vn-paper-hi/[0.95] px-5 py-4 shadow-[0_18px_38px_-18px_rgba(29,25,21,0.55)] sm:px-7 sm:py-5">
            <h2
              id="day-route-heading"
              className="editorial-h2 text-[clamp(32px,6vw,54px)] text-vn-ink"
            >
              {t('landing.day.title')}{' '}
              <em className="text-vn-lacquer-deep italic tabular-nums">
                {t('landing.day.titleAccent', { amount: roundedDayTotal })}
              </em>
            </h2>
            <p className="mt-3.5 max-w-[46ch] text-[17px] leading-[1.6] text-vn-ink-2">
              {t('landing.day.lead')}
            </p>
          </div>
        </div>

        {/* Bản đồ chấm dính theo nhịp cuộn */}
        <aside
          aria-label={t('landing.day.mapTitle')}
          className="sticky top-[60px] z-10 -mx-4 border-b border-vn-rule/80 bg-vn-paper-hi px-4 py-2 shadow-[0_10px_24px_-16px_rgba(29,25,21,0.45)] sm:top-[68px] lg:top-[88px] lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:mx-0 lg:self-start lg:border-b-0 lg:bg-transparent lg:p-0 lg:shadow-none"
        >
          <div className="rounded-2xl border border-vn-rule bg-vn-map p-2.5 shadow-[0_22px_48px_-24px_rgba(29,25,21,0.58)] sm:rounded-[20px] sm:p-4">
            <div className="hidden items-baseline justify-between gap-3 px-1 pb-2.5 sm:flex">
              <strong className="text-[15px] font-bold text-vn-ink">{t('landing.day.mapTitle')}</strong>
              <span className="text-[13.5px] font-medium text-vn-muted tabular-nums">
                {t('landing.day.mapStats', { km: formatLandingKm(dayRoute.totalKm, lang) })}
              </span>
            </div>

            <div className="relative overflow-hidden rounded-xl">
              <svg
                viewBox={compactMap ? mapData.mobileViewBox : mapData.viewBox}
                preserveAspectRatio="xMidYMid slice"
                role="img"
                aria-label={t('landing.day.mapAria')}
                className="block aspect-[5/4] max-h-[34svh] w-full sm:aspect-[4/3] sm:max-h-none"
              >
                <g aria-hidden="true">
                  {mapData.dots.map((dot, idx) => (
                    <circle
                      key={idx}
                      cx={dot.x}
                      cy={dot.y}
                      r="3.4"
                      fill={dot.isFood ? '#C9893A' : '#9E9485'}
                      opacity="0.88"
                    />
                  ))}
                </g>

                <g aria-hidden="true">
                  {visibleLabels.map((lbl) => (
                    <text
                      key={lbl.district}
                      x={lbl.x}
                      y={lbl.y}
                      textAnchor="middle"
                      className="fill-[#564D42] stroke-vn-map stroke-[6px] text-[16px] font-bold tracking-[0.13em] [paint-order:stroke] [stroke-linejoin:round]"
                    >
                      {lang === 'vi' ? lbl.labelVi : lbl.labelEn}
                    </text>
                  ))}
                </g>

                <path
                  d={mapData.pathD}
                  fill="none"
                  stroke="#C0392B"
                  strokeOpacity="0.55"
                  strokeWidth="3.5"
                  strokeDasharray="5 9"
                  strokeLinecap="round"
                />
                <path
                  id="route-draw"
                  ref={pathRef}
                  d={mapData.pathD}
                  fill="none"
                  stroke="#C0392B"
                  strokeWidth="6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />

                <g aria-hidden="true">
                  {mapData.pins.map((pin, idx) => {
                    const isDone = idx <= activeIdx;
                    const isNear = idx === nearPinIdx;
                    const stop = dayRoute.stops[idx];
                    const pinLabel = stop
                      ? `${idx + 1}. ${lang === 'vi' ? stop.nameVi : stop.nameEn} (${stop.time})`
                      : `${idx + 1}`;
                    return (
                      <g
                        key={pin.index}
                        transform={`translate(${pin.x} ${pin.y})`}
                        onClick={() => handleSelectStop(idx)}
                        className="cursor-pointer"
                      >
                        <title>{pinLabel}</title>
                        <circle r="22" fill="transparent" />
                        {isNear && <circle r="20" fill="#C0392B" className="pin-active-halo" />}
                        <circle
                          r="14"
                          fill={isDone ? '#C0392B' : '#FFFFFF'}
                          stroke="#C0392B"
                          strokeWidth="3"
                        />
                        <text
                          y="5.5"
                          textAnchor="middle"
                          fill={isDone ? '#FFFFFF' : '#8E2A20'}
                          className="pointer-events-none text-[16px] font-extrabold select-none"
                        >
                          {idx + 1}
                        </text>
                      </g>
                    );
                  })}
                </g>

                <g
                  id="route-bike"
                  ref={bikeRef}
                  aria-hidden="true"
                  transform={`translate(${mapData.pins[0]?.x || 0} ${mapData.pins[0]?.y || 0})`}
                >
                  <g className={cn(!reduced && activeIdx === 0 && 'bike-idle')}>
                    <circle r="23" fill="#FFFFFF" stroke="#1D1915" strokeWidth="2.2" />
                    <g
                      transform="translate(-14 -10) scale(1.28)"
                      fill="none"
                      stroke="#1D1915"
                      strokeWidth="2.2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <circle cx="4" cy="12" r="3.5" />
                      <circle cx="18" cy="12" r="3.5" />
                      <path d="M4 12 8.5 5h5.5L18 12M11.5 5l2-3.2h3.2" />
                    </g>
                  </g>
                </g>
              </svg>
            </div>

            <dl className="mt-2 grid grid-cols-[0.72fr_0.94fr_1.06fr_1.28fr] gap-1.5 sm:mt-3 sm:grid-cols-4 sm:gap-2">
              <div className="min-w-0 rounded-xl bg-white px-2 py-1.5 sm:px-3 sm:py-2.5">
                <dt className="truncate text-[10px] font-bold uppercase tracking-[0.05em] text-vn-muted sm:text-[11.5px]">
                  {t('landing.day.meterStop')}
                </dt>
                <dd className="mt-0.5 whitespace-nowrap text-[13px] font-extrabold leading-tight text-vn-ink tabular-nums sm:mt-1 sm:text-[19px]">
                  {activeIdx + 1}/{dayRoute.stops.length}
                </dd>
              </div>
              <div className="min-w-0 rounded-xl bg-white px-2 py-1.5 sm:px-3 sm:py-2.5">
                <dt className="truncate text-[10px] font-bold uppercase tracking-[0.05em] text-vn-muted sm:text-[11.5px]">
                  {t('landing.day.meterKm')}
                </dt>
                <dd className="mt-0.5 whitespace-nowrap text-[13px] font-extrabold leading-tight text-vn-ink tabular-nums sm:mt-1 sm:text-[19px]">
                  {formatLandingKm(currentStop.cumKm, lang)} km
                </dd>
              </div>
              <div className="min-w-0 rounded-xl bg-white px-2 py-1.5 sm:px-3 sm:py-2.5">
                <dt className="truncate text-[10px] font-bold uppercase tracking-[0.05em] text-vn-muted sm:text-[11.5px]">
                  {t('landing.day.meterRide')}
                </dt>
                <dd className="mt-0.5 whitespace-nowrap text-[13px] font-extrabold leading-tight text-vn-ink tabular-nums sm:mt-1 sm:text-[19px]">
                  {formatLandingVnd(currentStop.cumBike, lang)}
                </dd>
              </div>
              <div className="min-w-0 rounded-xl bg-white px-2 py-1.5 sm:px-3 sm:py-2.5">
                <dt className="truncate text-[10px] font-bold uppercase tracking-[0.05em] text-vn-muted sm:text-[11.5px]">
                  {t('landing.day.meterTotal')}
                </dt>
                <dd
                  data-route-total="true"
                  className="mt-0.5 whitespace-nowrap text-[13px] font-extrabold leading-tight text-vn-lacquer-deep tabular-nums sm:mt-1 sm:text-[19px]"
                >
                  {formatLandingVnd(currentStop.cumTotal, lang)}
                </dd>
              </div>
            </dl>

            <p className="mt-2.5 hidden flex-wrap gap-x-4 gap-y-1 px-1 text-[13px] text-vn-muted sm:flex">
              <span className="inline-flex items-center gap-1.5">
                <span aria-hidden="true" className="inline-block h-2 w-2 rounded-full bg-vn-dot-food" />
                {t('landing.day.legendFood')}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span aria-hidden="true" className="inline-block h-2 w-2 rounded-full bg-vn-dot-other" />
                {t('landing.day.legendOther')}
              </span>
              <span className="tabular-nums">
                {t('landing.day.legendCount', {
                  inside: mapData.insideCount,
                  total: formattedCatalogTotal
                })}
              </span>
            </p>
          </div>
        </aside>

        {/* Danh sách 5 thẻ điểm dừng cuộn bên cạnh bản đồ */}
        <ol className="m-0 list-none space-y-5 p-0 lg:col-start-1 lg:row-start-2 lg:space-y-0 lg:pb-[10vh]">
          {dayRoute.stops.map((stop, idx) => {
            const isActive = activeIdx === idx;
            const name = lang === 'vi' ? stop.nameVi : stop.nameEn;
            const district = lang === 'vi' ? stop.districtVi : stop.districtEn;
            const hours = lang === 'vi' ? stop.hoursVi : stop.hoursEn;
            const isLast = idx === dayRoute.stops.length - 1;

            return (
              <li
                key={stop.time}
                data-stop={idx}
                data-stop-active={isActive ? 'true' : 'false'}
                className="flex items-start py-2 lg:min-h-[48vh] lg:items-center lg:py-4"
              >
                <article
                  className={cn(
                    'w-full rounded-[18px] border bg-white/[0.95] p-5 shadow-[0_20px_44px_-22px_rgba(29,25,21,0.55)] transition-[border-color,box-shadow] duration-200 sm:p-6',
                    isActive ? 'border-vn-lacquer shadow-lift' : 'border-vn-rule/90'
                  )}
                >
                  <p className="m-0 flex items-baseline gap-3">
                    <time className="font-serif text-[32px] font-normal leading-none tracking-tight text-vn-ink tabular-nums sm:text-[40px]">
                      {stop.time}
                    </time>
                    <span className="text-[14px] font-semibold uppercase tracking-[0.1em] text-vn-muted">
                      {t(`landing.day.part.${stop.dayPart}`)}
                    </span>
                  </p>

                  <h3 className="editorial-h3 mt-2.5 text-[22px] text-vn-ink sm:text-[26px]">
                    {name}
                  </h3>
                  <p className="mt-1 text-[15px] text-vn-muted tabular-nums">
                    {district} · {hours}
                  </p>

                  {stop.photoUrl && (
                    <img
                      src={stop.photoUrl}
                      alt={t('landing.day.stop2PhotoAlt')}
                      width={stop.photoWidth}
                      height={stop.photoHeight}
                      loading="lazy"
                      decoding="async"
                      className="mt-3.5 aspect-[16/10] w-full max-w-[360px] rounded-xl object-cover"
                    />
                  )}

                  <dl className="mt-4 grid grid-cols-[6.5rem_1fr] gap-x-3.5 gap-y-2 border-t border-dashed border-vn-rule pt-3.5 text-[15px] sm:grid-cols-[7.25rem_1fr]">
                    <dt className="text-vn-muted">{t('landing.day.foodLabel')}</dt>
                    <dd className="m-0 font-semibold text-vn-ink tabular-nums">
                      {formatLandingVnd(stop.foodCost, lang)}
                    </dd>

                    <dt className="leading-snug text-vn-muted tabular-nums">
                      {idx === 0
                        ? t('landing.day.startLeg')
                        : t('landing.day.legLabel', { km: formatLandingKm(stop.legKm, lang) })}
                    </dt>
                    <dd className="m-0">
                      {idx === 0 ? (
                        <span className="font-semibold text-vn-ink">{t('landing.day.startPoint')}</span>
                      ) : (
                        <span className="flex flex-wrap gap-1.5">
                          {stop.fares.map((fare, fIdx) => (
                            <span
                              key={fare.key}
                              className={cn(
                                'whitespace-nowrap rounded-lg px-2.5 py-0.5 text-[13.5px] font-semibold tabular-nums',
                                fIdx === 0
                                  ? 'bg-[#FBEDEB] text-vn-lacquer-deep'
                                  : 'bg-vn-paper text-vn-ink-2'
                              )}
                            >
                              {fare.label} {formatLandingVnd(fare.fareVnd, lang)}
                            </span>
                          ))}
                        </span>
                      )}
                    </dd>
                  </dl>

                  {isLast && (
                    <div className="mt-5 border-t-[3px] border-double border-vn-ink pt-4">
                      <div className="grid gap-2.5 text-[15px]">
                        <div className="flex items-baseline justify-between gap-3 border-b border-vn-rule pb-2">
                          <span className="text-vn-ink-2">{t('landing.day.sumFood')}</span>
                          <strong className="font-bold text-vn-ink tabular-nums">
                            {formatLandingVnd(dayRoute.foodTotal, lang, { roundTo: 1 })}
                          </strong>
                        </div>
                        <div className="flex items-baseline justify-between gap-3 border-b border-vn-rule pb-2">
                          <span className="text-vn-ink-2">{t('landing.day.sumBike')}</span>
                          <strong className="font-bold text-vn-ink tabular-nums">{roundedBikeTotal}</strong>
                        </div>
                        <div className="flex items-baseline justify-between gap-3 pt-0.5">
                          <span className="font-semibold text-vn-ink">{t('landing.day.sumAll')}</span>
                          <strong className="font-serif text-[26px] font-bold leading-none text-vn-lacquer-deep tabular-nums sm:text-[30px]">
                            {approxDayTotal}
                          </strong>
                        </div>
                      </div>
                      <p className="mt-3 text-[13.5px] leading-relaxed text-vn-muted">
                        {t('landing.day.finePrint')}
                      </p>
                    </div>
                  )}
                </article>
              </li>
            );
          })}
        </ol>

        <p className="m-0 flex flex-wrap gap-x-4 gap-y-1 rounded-xl border border-vn-rule/90 bg-vn-paper-hi/[0.95] px-3.5 py-2.5 text-[13px] text-vn-ink-2 shadow-[0_14px_30px_-18px_rgba(29,25,21,0.5)] sm:hidden">
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden="true" className="inline-block h-2 w-2 rounded-full bg-vn-dot-food" />
            {t('landing.day.legendFood')}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden="true" className="inline-block h-2 w-2 rounded-full bg-vn-dot-other" />
            {t('landing.day.legendOther')}
          </span>
          <span className="tabular-nums">
            {t('landing.day.legendCount', {
              inside: mapData.insideCount,
              total: formattedCatalogTotal
            })}
          </span>
        </p>
      </div>
    </section>
  );
}
