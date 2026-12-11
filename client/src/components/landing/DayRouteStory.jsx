import { usePreferences } from '../../context/PreferencesContext.jsx';
import { formatClockTime } from '../../lib/preferences.js';
import RouteVehiclePicker from './RouteVehiclePicker.jsx';
import DayStopSummary from './DayStopSummary.jsx';
import { useOpenPlace, usePlaceDrawer } from '../../context/PlaceDrawerContext.jsx';
import { useScroll } from 'motion/react';
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useI18n } from '../../i18n/I18nContext.jsx';
import { cn } from '../../lib/cn.js';
import {
  buildSampleDayRoute,
  formatDistrictLabel,
  formatLandingKm,
  formatLandingVnd,
  priceSampleDayRoute,
  projectCatalogMap,
  roundThousandVnd
} from '../../lib/landingData.js';
import {
  buildRouteTrack, computeRouteProgressState, geographicRoute, projectRoute, followRouteScroll, observeNearViewport,
  readVehiclePreference, saveVehiclePreference, VEHICLE_CHANGE, VEHICLE_MODELS
} from './dayRouteMapLogic.js';

import routeSnapshot from '../../data/landingRouteGeometry.json';

const LazyDayRouteOsmMap = lazy(() => import('./DayRouteOsmMap.jsx'));

// Tight alpha bounds of the 2× artwork. Transparent padding differs by model.
const spriteViewBoxes = {
  scooter: '0 9 111 57', underbone: '0 9 111 57', ebike: '0 8 112 59', manual: '0 6 111 62',
  sedan: '0 3 234 121', ev: '0 2 233 122', hatchback: '3 3 224 121', suv: '0 2 232 122'
};

const snapshotStops = buildSampleDayRoute().stops;
const motionQuery = '(prefers-reduced-motion: reduce)';
function onMotionPreferenceChange(listener) {
  const media = window.matchMedia(motionQuery);
  media.addEventListener('change', listener);
  return () => media.removeEventListener('change', listener);
}

export default function DayRouteStory({ catalogPlaces }) {
  const { lang, t } = useI18n();
  const openPlace = useOpenPlace();
  const { isOpen } = usePlaceDrawer();
  const pinOpener = useRef(null);
  useEffect(() => {
    if (!isOpen && pinOpener.current) {
      pinOpener.current.focus({ preventScroll: true });
      pinOpener.current = null;
    }
  }, [isOpen]);
  const [preview, setPreview] = useState(null);
  const dismissPreview = useCallback((key) => {
    setPreview((current) => (typeof key === 'string' && current?.key !== key ? current : null));
  }, []);
  const previewKey = preview?.key ?? null;
  const dismissActivePreview = useCallback(() => {
    if (previewKey) dismissPreview(previewKey);
  }, [previewKey, dismissPreview]);
  const systemReduced = useSyncExternalStore(onMotionPreferenceChange,
    () => window.matchMedia(motionQuery).matches, () => true);
  const lowEnd = typeof navigator !== 'undefined' && navigator.hardwareConcurrency > 0 && navigator.hardwareConcurrency <= 4;
  const { prefs } = usePreferences();
  const reduced = systemReduced;
  const [model, setModel] = useState(readVehiclePreference);
  useEffect(() => {
    const syncVehicle = (event) => {
      if (typeof event.detail === 'string' && event.detail.length > 0) {
        setModel(event.detail);
      }
    };
    window.addEventListener(VEHICLE_CHANGE, syncVehicle);
    return () => window.removeEventListener(VEHICLE_CHANGE, syncVehicle);
  }, []);
  const group = VEHICLE_MODELS.car.includes(model) ? 'car' : 'bike';
  const selectVehicle = useCallback((nextModel) => {
    setModel(nextModel);
    saveVehiclePreference(nextModel);
  }, []);
  const sectionRef = useRef(null);
  const mapFrameRef = useRef(null);
  const [mapVisible, setMapVisible] = useState(false);
  const svgRef = useRef(null);
  const vehicleRef = useRef(null);
  const viewportRef = useRef(null);
  const sceneRef = useRef(null);
  const pinRefs = useRef([]);
  const roadRefs = useRef([]);
  const lineRefs = useRef([]);
  const lastProgress = useRef(reduced ? 1 : 0);
  const [unitsPerPixel, setUnitsPerPixel] = useState(1);

  const [compactMap, setCompactMap] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(max-width: 820px)').matches : false
  );
  const [narrowMap, setNarrowMap] = useState(() => typeof window !== 'undefined' && window.matchMedia('(width < 640px)').matches);
  const followVehicle = narrowMap && !reduced;
  const [desktopMap, setDesktopMap] = useState(() => typeof window !== 'undefined' && window.matchMedia('(min-width: 1024px)').matches);
  const [mapCollapsed, setMapCollapsed] = useState(false);
  const [shouldLoadMap, setShouldLoadMap] = useState(false);
  const [liveProjection, setLiveProjection] = useState(null);
  const [activeProviderId, setActiveProviderId] = useState('osm');
  const [tilesUnavailable, setTilesUnavailable] = useState(false);

  const bikeRoute = useMemo(() => buildSampleDayRoute(catalogPlaces), [catalogPlaces]);
  const dayRoute = useMemo(() => group === 'car' ? priceSampleDayRoute(bikeRoute.stops, group) : bikeRoute,
    [bikeRoute, group]);
  const lastStopIdx = Math.max(0, dayRoute.stops.length - 1);
  const [activeIdx, setActiveIdx] = useState(() => (reduced ? lastStopIdx : 0));
  const [nearPinIdx, setNearPinIdx] = useState(-1);

  // Keep Leaflet's projection mounted when only catalog details change.
  const mapStops = bikeRoute.stops.every((stop, i) =>
    stop.latitude === snapshotStops[i].latitude && stop.longitude === snapshotStops[i].longitude
  ) ? snapshotStops : bikeRoute.stops;

  const fallbackMap = useMemo(
    () => projectCatalogMap([], mapStops),
    [mapStops]
  );

  useEffect(() => {
    const el = sectionRef.current;
    if (!el) return undefined;
    return observeNearViewport(el, () => setShouldLoadMap(true), { rootMargin: '80px 0px' });
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const mq = window.matchMedia('(max-width: 820px)');
    const narrow = window.matchMedia('(width < 640px)');
    const desktop = window.matchMedia('(min-width: 1024px)');
    const onChange = () => {
      setNarrowMap(narrow.matches);
      setCompactMap(mq.matches);
      setDesktopMap(desktop.matches);
    };
    onChange();
    narrow.addEventListener('change', onChange);
    desktop.addEventListener('change', onChange);
    mq.addEventListener('change', onChange);
    return () => {
      mq.removeEventListener('change', onChange);
      narrow.removeEventListener('change', onChange);
      desktop.removeEventListener('change', onChange);
    };
  }, []);

  const lines = useMemo(() => geographicRoute(mapStops, routeSnapshot), [mapStops]);
  const projection = liveProjection?.source === lines && liveProjection.followVehicle === followVehicle ? liveProjection : null;
  const overlayGeometry = useMemo(() => {
    const projected = projection?.lines ?? projectRoute(lines, fallbackMap.project);
    const pins = [projected[0][0], ...projected.map(line => line[line.length - 1])].map((p, index) => ({ ...p, index }));
    return {
      isPixelSpace: Boolean(projection),
      viewBox: projection ? `0 0 ${projection.width} ${projection.height}` : compactMap ? fallbackMap.mobileViewBox : fallbackMap.viewBox,
      preserveAspectRatio: projection ? 'none' : compactMap ? 'xMidYMid meet' : 'xMidYMid slice',
      pins, track: buildRouteTrack(projected)
    };
  }, [projection, lines, compactMap, fallbackMap]);
  const { track } = overlayGeometry;
  const { scrollYProgress } = useScroll({ target: sectionRef, offset: ['start start', 'end end'] });

  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') {
      setMapVisible(true);
      return undefined;
    }
    const observer = new IntersectionObserver(([entry]) => setMapVisible(entry.isIntersecting));
    observer.observe(mapFrameRef.current);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const svg = svgRef.current;
    const measure = () => {
      const scale = svg.getScreenCTM()?.a;
      if (scale > 0) setUnitsPerPixel(1 / scale);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(svg);
    return () => observer.disconnect();
  }, [overlayGeometry.viewBox, mapCollapsed]);

  const paintProgress = useCallback((progress) => {
    const state = computeRouteProgressState(track, progress, reduced);
    setActiveIdx(state.activeIdx);
    setNearPinIdx(state.nearPinIdx);

    if (!mapVisible || (mapCollapsed && !desktopMap)) return;
    const { x, y, angle, drawnLength } = state;
    sceneRef.current.style.transform = projection?.followVehicle
      ? `translate3d(${projection.viewportWidth / 2 - x}px, ${projection.viewportHeight / 2 - y}px, 0)`
      : '';
    // Clipped pins have matching itinerary buttons. Keep every visible pin tabbable.
    overlayGeometry.pins.forEach((pin, i) => {
      const visible = !projection?.followVehicle || (
        Math.abs(pin.x - x) <= projection.viewportWidth / 2 - 14 &&
        Math.abs(pin.y - y) <= projection.viewportHeight / 2 - 14
      );
      const node = pinRefs.current[i];
      if (node && node.tabIndex !== (visible ? 0 : -1)) node.tabIndex = visible ? 0 : -1;
    });
    vehicleRef.current?.setAttribute('transform',
      `translate(${x} ${y}) rotate(${angle}) scale(${unitsPerPixel})`);
    track.legs.forEach(({ startDistance, arrival }, i) => {
      if (!arrival) return;
      roadRefs.current[i]?.setAttribute('stroke-dashoffset', Math.max(0, Math.min(arrival.distance - startDistance, arrival.distance - drawnLength)));
      const fraction = Math.max(0, Math.min(1, (drawnLength - arrival.distance) / arrival.length));
      lineRefs.current[i]?.setAttribute('transform', `scale(${fraction} 1)`);
    });
  }, [track, reduced, mapVisible, mapCollapsed, desktopMap, projection, unitsPerPixel, overlayGeometry.pins]);

  useLayoutEffect(() => {
    if (reduced) paintProgress(lastProgress.current);
    return followRouteScroll(scrollYProgress, (value) => {
      lastProgress.current = value;
      paintProgress(value);
    }, { visible: mapVisible, reducedMotion: reduced });
  }, [scrollYProgress, paintProgress, mapVisible, reduced]);

  const currentStop = dayRoute.stops[activeIdx] || dayRoute.stops[0];
  const roundedDayTotal = formatLandingVnd(roundThousandVnd(dayRoute.dayTotal), lang);
  function openStop(stop, trigger) {
    trigger.focus({ preventScroll: true });
    if (trigger instanceof SVGElement) pinOpener.current = trigger;
    dismissPreview();
    openPlace(stop.detail);
  }

  function triggerProps(stop, key) {
    const show = (event) => setPreview({ index: stop.index, key, anchor: event.currentTarget });
    return {
      'aria-haspopup': 'dialog',
      'aria-describedby': preview?.key === key ? 'day-stop-summary' : undefined,
      onPointerEnter: (event) => { if (event.pointerType === 'mouse') show(event); },
      onFocus: (event) => { if (event.currentTarget.matches(':focus-visible')) show(event); },
      onBlur: () => dismissPreview(key),
      onPointerLeave: (event) => {
        if (!document.getElementById('day-stop-summary')?.contains(event.relatedTarget instanceof Node ? event.relatedTarget : null)
            && !event.currentTarget.matches(':focus-visible')) dismissPreview(key);
      },
      onClick: (event) => openStop(stop, event.currentTarget)
    };
  }

  const handleProviderChange = useCallback((provider) => {
    setTilesUnavailable(false);
    if (provider?.id) setActiveProviderId(provider.id);
  }, []);

  const handleTilesUnavailable = useCallback(() => {
    setTilesUnavailable(true);
  }, []);

  const spriteWidth = group === 'car' ? (compactMap ? 50 : 63) : (compactMap ? 24 : 31);
  const spriteHeight = group === 'car' ? (compactMap ? 27 : 34) : (compactMap ? 15 : 19);
  const pinHitR = overlayGeometry.isPixelSpace ? 22 : 34;
  const pinFocusR = overlayGeometry.isPixelSpace ? (compactMap ? 16 : 18.5) : 21;
  const pinOuterR = overlayGeometry.isPixelSpace ? (compactMap ? 13.5 : 15.5) : 17;
  const pinInnerR = overlayGeometry.isPixelSpace ? (compactMap ? 11 : 12.8) : 14;
  const pinTextClass = overlayGeometry.isPixelSpace
    ? compactMap
      ? 'pointer-events-none text-[11.5px] font-extrabold select-none'
      : 'pointer-events-none text-[13px] font-extrabold select-none'
    : 'pointer-events-none text-[16px] font-extrabold select-none';
  const pinTextY = overlayGeometry.isPixelSpace ? (compactMap ? 4 : 4.5) : 5.5;
  const casingWidth = overlayGeometry.isPixelSpace ? (compactMap ? 7 : 8.5) : 9.5;
  const dashWidth = overlayGeometry.isPixelSpace ? (compactMap ? 2.6 : 3.2) : 3.5;
  const solidWidth = overlayGeometry.isPixelSpace ? (compactMap ? 4.6 : 5.6) : 6;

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
              <em className="not-italic text-vn-lacquer-deep tabular-nums">
                {t('landing.day.titleAccent', { amount: roundedDayTotal })}
              </em>
            </h2>
            <p className="mt-3.5 max-w-[46ch] text-[17px] leading-[1.6] text-vn-ink-2">
              {t('landing.day.lead')}
            </p>
          </div>
        </div>

        {/* Bản đồ OSM dính theo nhịp cuộn (mobile có nút thu gọn xuống dải 1 dòng) */}
        <aside
          ref={mapFrameRef}
          aria-label={t('landing.day.mapTitle')}
          className="sticky top-[60px] z-10 -mx-4 border-b border-vn-rule/80 bg-vn-paper-hi px-4 py-1.5 shadow-[0_10px_24px_-16px_rgba(29,25,21,0.45)] sm:top-[68px] lg:top-[88px] lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:mx-0 lg:self-start lg:border-b-0 lg:bg-transparent lg:p-0 lg:shadow-none"
        >
          <div className="rounded-2xl border border-vn-rule bg-vn-map p-2 shadow-[0_22px_48px_-24px_rgba(29,25,21,0.58)] sm:rounded-[20px] sm:p-4">
            <div className={cn('flex items-center justify-between gap-2 px-1', !mapCollapsed && 'pb-1.5 sm:pb-2.5')}>
              {mapCollapsed ? (
                <p className="m-0 flex min-w-0 items-center gap-1.5 text-[13px] font-bold text-vn-ink tabular-nums lg:hidden">
                  <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-vn-lacquer-deep text-[11px] font-extrabold text-white">
                    {activeIdx + 1}
                  </span>
                  <span className="truncate">{lang === 'vi' ? currentStop.nameVi : currentStop.nameEn}</span>
                  <span className="shrink-0 text-vn-lacquer-deep">· {formatLandingVnd(currentStop.cumTotal, lang)}</span>
                </p>
              ) : null}
              <strong className={cn('truncate text-[13.5px] font-bold text-vn-ink sm:text-[15px]', mapCollapsed && 'hidden lg:inline')}>
                {t('landing.day.mapTitle')}
              </strong>
              <span className="hidden text-[13.5px] font-medium text-vn-muted tabular-nums lg:inline">
                {t('landing.day.mapStats', {
                  count: dayRoute.stops.length,
                  km: formatLandingKm(dayRoute.totalKm, lang)
                })}
              </span>
              <div className={cn('ml-auto', mapCollapsed && 'hidden lg:block')}>
                <RouteVehiclePicker groups group={group} model={model} onSelect={selectVehicle} />
              </div>
              <button
                type="button"
                aria-expanded={!mapCollapsed}
                aria-controls="day-route-map-panel"
                onClick={() => setMapCollapsed((v) => !v)}
                className="-my-1 inline-flex min-h-[44px] min-w-[44px] shrink-0 touch-manipulation select-none items-center justify-center rounded-full border border-vn-rule bg-white px-3 text-[12px] font-bold text-vn-ink transition-[background-color,border-color,transform] duration-150 active:scale-[0.97] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-vn-lacquer lg:hidden"
              >
                {t(mapCollapsed ? 'landing.day.expandMap' : 'landing.day.collapseMap')}
              </button>
            </div>

            <div id="day-route-map-panel" className={cn(mapCollapsed && 'invisible h-0 overflow-hidden lg:visible lg:h-auto lg:overflow-visible')}>
              <div ref={viewportRef} className="day-route-viewport relative isolate aspect-[16/10] max-h-[21svh] w-full overflow-hidden rounded-xl border border-vn-rule/80 bg-vn-map sm:aspect-[4/3] sm:max-h-[30svh] lg:max-h-none">
                <div ref={sceneRef} className="day-route-scene absolute left-0 top-0 h-full w-full">
                  {shouldLoadMap ? (
                    <Suspense fallback={null}>
                      <LazyDayRouteOsmMap
                        key={prefs.mapTileProvider}
                        lines={lines}
                        followVehicle={followVehicle}
                        viewportRef={viewportRef}
                        sceneRef={sceneRef}
                        compactMap={compactMap}
                        onProjectPins={setLiveProjection}
                        onProviderChange={handleProviderChange}
                        onUnavailable={handleTilesUnavailable}
                      />
                    </Suspense>
                  ) : null}

                  <svg
                    ref={svgRef}
                    viewBox={overlayGeometry.viewBox}
                    preserveAspectRatio={overlayGeometry.preserveAspectRatio}
                    role="group"
                    aria-label={t('landing.day.mapAria')}
                    className="pointer-events-none relative z-10 block h-full w-full"
                  >
                    <path
                      aria-hidden="true"
                      d={track.path}
                      fill="none"
                      stroke="#FAF6EE"
                      strokeOpacity="0.92"
                      strokeWidth={casingWidth}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                    <path
                      aria-hidden="true"
                      d={track.path}
                      fill="none"
                      stroke="#C0392B"
                      strokeOpacity="0.52"
                      strokeWidth={dashWidth}
                      strokeDasharray="5 8"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                    <g id="route-draw" aria-hidden="true" stroke="#C0392B" strokeWidth={solidWidth} strokeLinecap="round">
                      {track.legs.map(({ road, arrival, startDistance }, idx) => arrival && (
                        <g key={idx}>
                          {arrival.distance > startDistance && <path ref={node => { roadRefs.current[idx] = node; }}
                            d={road} fill="none" strokeLinejoin="round"
                            strokeDasharray={arrival.distance - startDistance}
                            strokeDashoffset={reduced ? 0 : arrival.distance - startDistance} />}
                          <g transform={`translate(${arrival.start.x} ${arrival.start.y}) rotate(${arrival.heading})`}>
                            <line ref={node => { lineRefs.current[idx] = node; }}
                              x2={arrival.length} transform={reduced ? 'scale(1 1)' : 'scale(0 1)'} />
                          </g>
                        </g>
                      ))}
                    </g>
                    <g aria-hidden="true" fill="none" stroke="#8E2A20" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      {track.legs.map(({ arrow }, i) => arrow &&
                        <path key={i} d="M-3,-3 L1,0 -3,3" transform={`translate(${arrow.x} ${arrow.y}) rotate(${arrow.angle})`} />)}
                    </g>
                    <g>
                      {overlayGeometry.pins.map((pin, idx) => {
                        const isDone = idx <= activeIdx;
                        const isNear = idx === nearPinIdx;
                        const stop = dayRoute.stops[idx];
                        const pinLabel = stop
                          ? `${idx + 1}. ${lang === 'vi' ? stop.nameVi : stop.nameEn} (${formatClockTime(stop.time, prefs.timeFormat)})`
                          : `${idx + 1}`;
                        return (
                          <g
                            ref={node => { pinRefs.current[idx] = node; }}
                            key={pin.index}
                            role="button"
                            tabIndex={0}
                            aria-labelledby={`day-pin-${idx}`}
                            {...triggerProps(stop, `pin-${idx}`)}
                            transform={`translate(${pin.x} ${pin.y})`}
                            onKeyDown={(event) => {
                              if (event.key === 'Enter' || event.key === ' ') {
                                event.preventDefault();
                                openStop(stop, event.currentTarget);
                              }
                            }}
                            className="pointer-events-auto cursor-pointer focus:outline-none [&:focus-visible_.pin-focus-ring]:opacity-100"
                          >
                            <title id={`day-pin-${idx}`}>{pinLabel}</title>
                            <circle r={pinHitR} fill="transparent" />
                            <circle
                              r={pinFocusR}
                              fill="none"
                              stroke="#1D1915"
                              strokeWidth="2.8"
                              className="pin-focus-ring pointer-events-none opacity-0"
                            />
                            {isNear && mapVisible && !reduced && !lowEnd ? <circle r={pinFocusR} fill="#C0392B" className="pin-active-halo pointer-events-none" /> : null}
                            <circle r={pinOuterR} fill="#FFFFFF" className="pointer-events-none" />
                            <circle
                              r={pinInnerR}
                              fill={isDone ? '#C0392B' : '#FFFFFF'}
                              stroke="#C0392B"
                              strokeWidth="2.6"
                              className="pointer-events-none"
                            />
                            <text
                              aria-hidden="true"
                              y={pinTextY}
                              textAnchor="middle"
                              fill={isDone ? '#FFFFFF' : '#8E2A20'}
                              className={pinTextClass}
                            >
                              {idx + 1}
                            </text>
                          </g>
                        );
                      })}
                    </g>

                    <g ref={vehicleRef} id="route-vehicle" visibility={mapVisible ? undefined : 'hidden'} pointerEvents="none" aria-hidden="true">
                      <svg key={model} viewBox={spriteViewBoxes[model]}
                        width={spriteWidth} height={spriteHeight} x={-spriteWidth / 2} y={-spriteHeight / 2}
                        className={cn(mapVisible && !reduced && !lowEnd && 'route-vehicle-swap')}>
                        <image href={`/images/landing/vehicles/${model}@2x.webp`}
                          width={group === 'car' ? 234 : 114} height={group === 'car' ? 124 : 70} />
                      </svg>
                    </g>

                  </svg>
                </div>
              </div>

              <RouteVehiclePicker group={group} model={model} onSelect={selectVehicle} />

              <div className="mt-1 flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 px-1 text-[12px] text-vn-ink-2">
                <span className="hidden sm:inline">
                  {tilesUnavailable ? t('landing.day.tilesFallback') : t('landing.day.legendRoute')}
                </span>
                <a
                  href="https://www.openstreetmap.org/copyright"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="ml-auto inline-flex min-h-[26px] items-center font-medium text-vn-ink-2 underline decoration-vn-ink-2/40 underline-offset-2 hover:text-vn-lacquer-deep focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-vn-lacquer"
                >
                  {activeProviderId === 'esri'
                    ? 'Tiles © Esri · © OpenStreetMap contributors'
                    : activeProviderId === 'osmfr'
                      ? '© OpenStreetMap France · © OpenStreetMap contributors'
                      : '© OpenStreetMap contributors'}
                </a>
              </div>

              <dl className="mt-1 grid grid-cols-[0.72fr_0.94fr_1.06fr_1.28fr] gap-1.5 sm:mt-2 sm:grid-cols-4 sm:gap-2">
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
                    {formatLandingVnd(currentStop.cumRide, lang)}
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
            </div>
          </div>
        </aside>

        {/* Danh sách 7 thẻ điểm dừng cuộn bên cạnh bản đồ */}
        <ol className="m-0 list-none space-y-2 p-0 lg:col-start-1 lg:row-start-2 lg:space-y-0 lg:pb-[10vh]">
          {dayRoute.stops.map((stop, idx) => {
            const isActive = activeIdx === idx;
            const name = lang === 'vi' ? stop.nameVi : stop.nameEn;
            const district =
              lang === 'vi'
                ? stop.districtVi
                : lang === 'en'
                  ? stop.districtEn
                  : formatDistrictLabel(stop.districtVi, lang);
            return (
              <li
                key={`${stop.time}-${stop.nameVi}`}
                data-stop={idx}
                data-stop-active={isActive ? 'true' : 'false'}
                className={cn(
                  'flex items-start py-2 lg:min-h-[48vh] lg:items-center lg:py-4',
                  followVehicle && !mapCollapsed && 'max-sm:min-h-[max(400px,50svh)]'
                )}
              >
                <button
                  type="button"
                  aria-labelledby={`day-name-${idx}`}
                  {...triggerProps(stop, `card-${idx}`)}
                  className={cn(
                    'grid w-full grid-cols-[auto_1fr] items-center gap-x-4 rounded-xl border bg-white p-4 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-vn-lacquer',
                    isActive ? 'border-vn-lacquer' : 'border-vn-rule'
                  )}
                >
                  <time className="row-span-2 whitespace-nowrap text-xl font-bold tabular-nums sm:text-2xl">
                    {formatClockTime(stop.time, prefs.timeFormat)}
                  </time>
                  <span id={`day-name-${idx}`} className="text-xl font-bold leading-tight text-vn-ink">{name}</span>
                  <span className="text-sm text-vn-ink-2">{district} · {formatLandingVnd(stop.foodCost, lang)}</span>
                </button>
              </li>
            );
          })}
        </ol>
      </div>
      {preview && <DayStopSummary anchor={preview.anchor} stop={dayRoute.stops[preview.index]} onDismiss={dismissActivePreview} />}
    </section>
  );
}
