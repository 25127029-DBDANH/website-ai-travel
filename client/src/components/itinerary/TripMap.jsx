import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { AlertTriangle, ChevronDown, ChevronUp, Map as MapIcon, Maximize2 } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { usePreferences } from '../../context/PreferencesContext.jsx';
import { translateKey, useI18n } from '../../i18n/I18nContext.jsx';
import {
  computeMidpointBearingDeg,
  getLegVisualStyle,
  getStopPinColor,
  resolveDayLegStatuses,
  ROUTE_STATE_COLORS
} from '../../lib/tripMapRouteStyle.js';
import { buildFollowTrack, tripMapMode } from '../../lib/tripMapFollow.js';
import { readVehiclePreference, resolveTripVehicle } from '../landing/dayRouteMapLogic.js';
import { FOLLOW_ZOOM, useTripFollowCamera } from './useTripFollowCamera.js';
import { cn } from '../../lib/cn.js';
import { isSameAnchorCoords } from '../../lib/dayAnchors.js';
import { resolveCoords } from '../../lib/externalApps.js';
import { formatVnd } from '../../lib/format.js';
import {
  FAILOVER_TIMEOUT_MS,
  getTileProviders,
  nextProviderIndex,
  readSavedTileProvider,
  saveTileProvider,
  shouldFailover
} from '../../lib/mapTiles.js';

const HCMC_CENTER = [10.7769, 106.7009];

function useMediaMatch(query) {
  const [matches, setMatches] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches);
  useEffect(() => {
    const media = window.matchMedia(query);
    const sync = () => setMatches(media.matches);
    sync();
    media.addEventListener('change', sync);
    return () => media.removeEventListener('change', sync);
  }, [query]);
  return matches;
}

function toLatLng(stop) {
  const point = resolveCoords(stop.latitude, stop.longitude);
  return point ? [point.lat, point.lng] : null;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function resolveStopOrder(rawOrder, fallbackIndex) {
  if (
    rawOrder !== null &&
    rawOrder !== undefined &&
    rawOrder !== '' &&
    typeof rawOrder !== 'boolean'
  ) {
    const parsed = Number(rawOrder);
    if (Number.isFinite(parsed)) {
      return Math.trunc(parsed);
    }
  }
  return Math.trunc(Number(fallbackIndex)) + 1;
}

export default function TripMap({
  timelineRef,
  stops = [],
  route,
  start,
  end = null,
  activeDay = 1,
  focusRequest = null,
  onOpenDetail,
  trafficMode = false,
  highlightedLeg = null,
  transportMode = null,
  isPanelMode = false,
  className
}) {
  const { lang, t } = useI18n();
  const prefCtx = usePreferences();
  const preferredTileProvider = prefCtx?.prefs?.mapTileProvider || 'auto';
  const [collapsed, setCollapsed] = useState(false);
  const [tilesUnavailable, setTilesUnavailable] = useState(false);
  const reduced = useMediaMatch('(prefers-reduced-motion: reduce)');
  const sectionRef = useRef(null);
  const containerRef = useRef(null);
  const mapRef = useRef(null);
  const markersRef = useRef([]);
  const polylineRef = useRef(null);
  const legLines = useRef([]);
  const boundsRef = useRef(null);
  const focusHandledRef = useRef(null);
  const onOpenDetailRef = useRef(onOpenDetail);

  useEffect(() => {
    onOpenDetailRef.current = onOpenDetail;
  }, [onOpenDetail]);

  const points = useMemo(
    () =>
      stops
        .map((stop, index) => ({ stop, latlng: toLatLng(stop), index }))
        .filter((entry) => entry.latlng),
    [stops]
  );
  const hasPoints = points.length > 0;
  const legStatuses = useMemo(
    () =>
      resolveDayLegStatuses({
        stops: points.map(({ stop }) => stop),
        hasStart: Boolean(start),
        end: hasPoints ? end : null
      }),
    [points, start, end, hasPoints]
  );
  const hasNextLeg = legStatuses.includes('next');
  const hasCompletedLeg = legStatuses.includes('completed');
  const hasUpcomingLeg = legStatuses.includes('upcoming');
  const mapId = useId();
  const toggleRef = useRef(null);
  const vehicleRef = useRef(null);
  const [vehicle] = useState(readVehiclePreference);
  const activeVehicle = resolveTripVehicle(transportMode, vehicle);
  const [overviewDay, setOverviewDay] = useState(null);
  const mobile = useMediaMatch('(width < 768px)');
  const followTrack = useMemo(() => {
    if (!mobile || !timelineRef || points.length !== stops.length) return null;
    const coordinates = points.map(point => point.latlng);
    if (start) coordinates.unshift([start.lat, start.lng]);
    if (end && points.length > 0) coordinates.push([end.lat, end.lng]);
    return buildFollowTrack(route, coordinates, pair => L.CRS.EPSG3857.latLngToPoint(L.latLng(pair), FOLLOW_ZOOM));
  }, [mobile, timelineRef, points, stops.length, start, end, route]);
  const mode = tripMapMode(mobile, followTrack, activeDay, overviewDay);
  const following = mode === 'follow';

  useEffect(() => {
    setOverviewDay(null);
  }, [activeDay, mobile]);

  useEffect(() => {
    if (mode !== 'overview') return;
    const dismissOutside = event => {
      if (!sectionRef.current?.contains(event.target)) setOverviewDay(null);
    };
    const dismissEscape = event => {
      if (event.key !== 'Escape') return;
      setOverviewDay(null);
      toggleRef.current?.focus({ preventScroll: true });
    };
    document.addEventListener('pointerdown', dismissOutside, true);
    document.addEventListener('keydown', dismissEscape, true);
    return () => {
      document.removeEventListener('pointerdown', dismissOutside, true);
      document.removeEventListener('keydown', dismissEscape, true);
    };
  }, [mode]);

  useEffect(() => {
    if (focusRequest && focusRequest.key.startsWith(`${activeDay}-`)) {
      setCollapsed(false);
      setOverviewDay(activeDay);
    }
  }, [focusRequest, activeDay]);

  useEffect(() => {
    if (collapsed || !hasPoints || !containerRef.current) {
      setTilesUnavailable(false);
      return undefined;
    }

    const map = L.map(containerRef.current, {
      scrollWheelZoom: true,
      zoomControl: true
    }).setView(HCMC_CENTER, 13);
    map.attributionControl.setPrefix('<a href="https://leafletjs.com">Leaflet</a>');

    const preferredId =
      preferredTileProvider !== 'auto' ? preferredTileProvider : readSavedTileProvider();
    const providers = getTileProviders(import.meta.env.VITE_MAP_TILE_URL, preferredId);

    let disposed = false;
    let currentLayer = null;
    let currentListeners = null;
    let failoverTimer = null;

    setTilesUnavailable(false);

    const clearFailoverTimer = () => {
      if (failoverTimer !== null) {
        window.clearTimeout(failoverTimer);
        failoverTimer = null;
      }
    };

    const detachCurrentLayer = () => {
      clearFailoverTimer();
      if (currentLayer) {
        if (currentListeners) {
          currentLayer.off('tileload', currentListeners.onTileLoad);
          currentLayer.off('tileerror', currentListeners.onTileError);
          currentListeners = null;
        }
        if (map.hasLayer(currentLayer)) {
          map.removeLayer(currentLayer);
        }
        currentLayer = null;
      }
    };

    const mountProvider = (index) => {
      if (disposed) return;
      detachCurrentLayer();

      const provider = providers[index];
      if (!provider) {
        setTilesUnavailable(true);
        return;
      }

      let errors = 0;
      let loaded = 0;
      let switched = false;
      const startedAt = Date.now();

      const options = {
        maxZoom: provider.maxZoom ?? 19,
        attribution: provider.attribution
      };
      if (provider.subdomains) {
        options.subdomains = provider.subdomains;
      }

      const layer = L.tileLayer(provider.url, options);
      currentLayer = layer;

      const advanceProvider = () => {
        if (disposed || switched || currentLayer !== layer) return;
        switched = true;
        const nextIndex = nextProviderIndex(index, providers.length);
        if (nextIndex === -1) {
          detachCurrentLayer();
          setTilesUnavailable(true);
        } else {
          mountProvider(nextIndex);
        }
      };

      const onTileLoad = () => {
        if (disposed || currentLayer !== layer) return;
        loaded += 1;
        if (loaded === 1) {
          clearFailoverTimer();
          setTilesUnavailable(false);
          if (preferredTileProvider === 'auto') {
            saveTileProvider(provider.id);
          }
        }
      };

      const onTileError = () => {
        if (disposed || switched || currentLayer !== layer) return;
        errors += 1;
        const elapsedMs = Date.now() - startedAt;
        if (shouldFailover({ errors, loaded, elapsedMs })) {
          advanceProvider();
        }
      };

      currentListeners = { onTileLoad, onTileError };
      layer.on('tileload', onTileLoad);
      layer.on('tileerror', onTileError);
      layer.addTo(map);

      failoverTimer = window.setTimeout(() => {
        if (disposed || switched || currentLayer !== layer) return;
        const elapsedMs = Math.max(FAILOVER_TIMEOUT_MS, Date.now() - startedAt);
        if (shouldFailover({ errors, loaded, elapsedMs })) {
          advanceProvider();
        }
      }, FAILOVER_TIMEOUT_MS);
    };

    mountProvider(0);

    mapRef.current = map;
    const observer = new ResizeObserver(() => {
      if (mapRef.current && mapRef.current._mapPane) {
        mapRef.current.invalidateSize({ animate: false });
      }
    });
    observer.observe(containerRef.current);

    return () => {
      disposed = true;
      detachCurrentLayer();
      observer.disconnect();
      // Leaflet 1.9.4: _animateZoom đặt setTimeout(250ms) gọi _onZoomTransitionEnd
      // mà map.remove() không huỷ, gây đọc undefined._leaflet_pos khi đổi tab nhanh (T-215 #14).
      map.stop();
      map._animatingZoom = false;
      if (map._sizeTimer) {
        window.clearTimeout(map._sizeTimer);
        map._sizeTimer = null;
      }
      map.remove();
      mapRef.current = null;
      markersRef.current = [];
      polylineRef.current = null;
    };
  }, [collapsed, hasPoints, preferredTileProvider]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || collapsed) return;

    // A late route response replaces the pins. Restore a requested popup only if it was still open.
    if (focusHandledRef.current?.marker.isPopupOpen()) focusHandledRef.current = null;
    for (const entry of markersRef.current) entry.marker.remove();
    markersRef.current = [];
    if (polylineRef.current) {
      polylineRef.current.remove();
      polylineRef.current = null;
    }

    if (points.length === 0) {
      map.setView(HCMC_CENTER, 13);
      return undefined;
    }

    const nextStopIdx = points.findIndex(({ stop }) => !stop.visited);
    const bounds = L.latLngBounds([]);
    for (const [ptIdx, { stop, latlng, index }] of points.entries()) {
      bounds.extend(latlng);
      const order = resolveStopOrder(stop.order_index, index);
      const safeOrder = Number(order);
      const isVisited = Boolean(stop.visited);
      const isNextStop = !isVisited && ptIdx === nextStopIdx;
      const stopColor = getStopPinColor(safeOrder);

      const pinClasses = [
        'trip-map-pin',
        'trip-map-pin--stop',
        isNextStop ? 'trip-map-pin--next' : '',
        isVisited ? 'trip-map-pin--visited' : ''
      ]
        .filter(Boolean)
        .join(' ');
      const checkBadge = isVisited
        ? '<span class="trip-map-pin-check" aria-hidden="true">✓</span>'
        : '';

      const pinTitle = isVisited ? 'Đã đi qua chặng này ✓' : `Chặng ${safeOrder}`;
      const icon = L.divIcon({
        className: 'trip-map-marker',
        html: `<span class="${pinClasses}" title="${pinTitle}"><span class="trip-map-pin-body" style="background-color:${stopColor}"><span class="trip-map-pin-label">${safeOrder}</span></span>${checkBadge}</span>`,
        iconSize: [30, 38],
        iconAnchor: [15, 34]
      });
      const marker = L.marker(latlng, {
        icon,
        zIndexOffset: isNextStop ? 250 : 50 + safeOrder,
        title: `${safeOrder}. ${stop.place_name}`,
        alt: stop.place_name
      }).addTo(map);

      // Popup thông tin nhanh khi click marker
      const costStr =
        stop.estimated_cost > 0
          ? formatVnd(stop.estimated_cost, lang)
          : translateKey(lang, 'itinerary.free');
      const visitedBadge = isVisited
        ? `<span style="background:#059669;color:#fff;border-radius:4px;padding:1px 5px;font-size:9.5px;font-weight:700;margin-left:4px;">${escapeHtml(translateKey(lang, 'itinerary.card.visited'))}</span>`
        : '';
      const safeName = escapeHtml(stop.place_name);
      const safeDistrict = escapeHtml(stop.district || 'TP.HCM');
      const safeSlot = escapeHtml(stop.time_slot || '');
      const safeStopOrder = escapeHtml(translateKey(lang, 'itinerary.map.stopOrder', { order }));
      const popupHtml = `
        <div style="font-family: inherit; min-width: 170px; padding: 2px;">
          <div style="display:flex;align-items:center;gap:5px;font-size: 10px; font-weight: 700; color: #5C5046; text-transform: uppercase;"><span style="display:inline-block;width:8px;height:8px;border-radius:9999px;background:${stopColor};"></span>${safeStopOrder} · ${safeSlot} ${visitedBadge}</div>
          <div style="font-size: 13px; font-weight: 800; color: #1D1915; margin: 2px 0 4px;">${safeName}</div>
          <div style="font-size: 11px; color: #463C34;">${safeDistrict} · <strong style="color: #8E2A20;">${escapeHtml(costStr)}</strong></div>
        </div>
      `;
      marker.bindPopup(popupHtml);

      marker.on('click', () => {
        document
          .getElementById(`stop-${activeDay}-${order}`)
          ?.scrollIntoView({ behavior: reduced ? 'instant' : 'smooth', block: 'center' });
        
        if (onOpenDetailRef.current) {
          onOpenDetailRef.current(stop);
        }
      });

      markersRef.current.push({
        key: `${stop.day_number ?? activeDay}-${order}`,
        marker,
        latlng
      });
    }

    boundsRef.current = bounds;

    legLines.current = [];
    const legBadges = [];
    const names = points.map(({ stop }) => stop.place_name);
    const coordinates = points.map(({ latlng }) => latlng);
    const sameStartEnd = Boolean(start && end && isSameAnchorCoords(start, end));
    if (start) {
      const latlng = [start.lat, start.lng];
      const startBaseTitle = translateKey(lang, sameStartEnd ? 'trip.route.startAndEnd' : 'trip.route.start');
      const startTooltip = start.label ? `${startBaseTitle}: ${start.label}` : startBaseTitle;
      names.unshift(start.label || startBaseTitle);
      coordinates.unshift(latlng);
      bounds.extend(latlng);
      const marker = L.marker(latlng, { title: startTooltip, alt: startTooltip,
        icon: L.divIcon({
          className: 'trip-map-marker',
          html: `<span class="trip-map-pin trip-map-pin--anchor">${sameStartEnd ? '◆⚑' : '◆'}</span>`,
          iconSize: [28, 28],
          iconAnchor: [14, 14]
        })
      }).bindTooltip(escapeHtml(startTooltip)).addTo(map);
      markersRef.current.push({ marker });
    }
    if (end && points.length > 0) {
      const latlng = [end.lat, end.lng];
      const endBaseTitle = translateKey(lang, 'trip.route.end');
      const endTooltip = end.label ? `${endBaseTitle}: ${end.label}` : endBaseTitle;
      names.push(end.label || endBaseTitle);
      coordinates.push(latlng);
      if (!sameStartEnd) {
        bounds.extend(latlng);
        const marker = L.marker(latlng, {
          title: endTooltip,
          alt: endTooltip,
          icon: L.divIcon({
            className: 'trip-map-marker',
            html: '<span class="trip-map-pin trip-map-pin--anchor trip-map-pin--end">⚑</span>',
            iconSize: [28, 28],
            iconAnchor: [14, 14]
          })
        }).bindTooltip(escapeHtml(endTooltip)).addTo(map);
        markersRef.current.push({ key: `${activeDay}-end`, marker, latlng });
      }
    }
    if (coordinates.length > 1) {
      const geometries = route?.legs.map(leg => leg.geometry) ||
        coordinates.slice(1).map((endPt, index) => [coordinates[index], endPt]);
      polylineRef.current = L.layerGroup().addTo(map);
      if (trafficMode) {
        for (const geometry of geometries) {
          L.polyline(geometry, {
            color: '#ea580c',
            weight: 12,
            opacity: 0.45,
            lineCap: 'round',
            lineJoin: 'round',
            interactive: false
          }).addTo(polylineRef.current);
        }
      }
      for (const [i, geometry] of geometries.entries()) {
        const status = legStatuses[i] || 'upcoming';
        const style = getLegVisualStyle(status);
        const casing = L.polyline(geometry, {
          color: style.casingColor,
          weight: style.casingWeight,
          opacity: style.casingOpacity,
          lineCap: 'round',
          lineJoin: 'round',
          interactive: false
        }).addTo(polylineRef.current);
        const line = L.polyline(geometry, {
          color: style.color,
          weight: style.weight,
          opacity: style.opacity,
          dashArray: style.dashArray || undefined,
          lineCap: 'round',
          lineJoin: 'round',
          className: style.className
        }).addTo(polylineRef.current);
        line.getElement()?.setAttribute('data-leg-index', String(i));
        legLines.current.push({ casing, line, status });
        line.bindTooltip(escapeHtml(translateKey(lang, 'trip.route.legTooltip', {
          n: i + 1, from: names[i], to: names[i + 1]
        })));
        const bearing = computeMidpointBearingDeg(geometry);
        const badgeGlyph = status === 'completed' ? `✓${i + 1}` : `→${i + 1}`;
        const dirHtml = status === 'completed'
          ? ''
          : `<span class="trip-leg-dir" style="transform:rotate(${bearing}deg)"><span class="trip-leg-dir-arrow" style="color:${style.color}">▸</span></span>`;
        const icon = L.divIcon({
          className: 'trip-leg-marker',
          html: `<span class="trip-leg-badge-wrap"><span class="trip-leg-badge" style="background-color:${style.color}">${badgeGlyph}</span>${dirHtml}</span>`,
          iconSize: [36, 22],
          iconAnchor: [18, 11]
        });
        const badge = L.marker(line.getCenter(), { icon, interactive: false, keyboard: false,
          zIndexOffset: -1000 }).addTo(polylineRef.current);
        badge.getElement()?.setAttribute('aria-hidden', 'true');
        legBadges.push({ badge, geometry });
        bounds.extend(line.getBounds());
        if (trafficMode) line.bindPopup(escapeHtml(translateKey(lang, 'itinerary.map.rushPopupBody')));
      }
      // Keep completed and active legs visually above thinner upcoming legs.
      legLines.current
        .filter((entry) => entry.status === 'completed')
        .forEach(({ casing, line }) => {
          casing.bringToFront();
          line.bringToFront();
        });
      legLines.current
        .filter((entry) => entry.status === 'next')
        .forEach(({ casing, line }) => {
          casing.bringToFront();
          line.bringToFront();
        });
    }

    // A very short leg puts its mid-line badge on top of the stop pins, so hide it
    // until the leg is long enough on screen (pin 30px + badge 24px + gap).
    const syncBadges = () => {
      if (!map._mapPane) return;
      legBadges.forEach(({ badge, geometry }) => {
        const a = map.latLngToContainerPoint(geometry[0]);
        const b = map.latLngToContainerPoint(geometry[geometry.length - 1]);
        const el = badge.getElement();
        if (el) el.style.visibility = a.distanceTo(b) < 64 ? 'hidden' : '';
      });
    };
    syncBadges();
    map.on('zoomend', syncBadges);
    return () => map.off('zoomend', syncBadges);
  }, [points, start, end, route, legStatuses, activeDay, collapsed, hasPoints, lang, trafficMode, preferredTileProvider, reduced]);

  useEffect(() => {
    const hasHighlight = highlightedLeg !== null;
    legLines.current.forEach(({ casing, line, status }, index) => {
      const selected = index === highlightedLeg;
      const nextStyle = getLegVisualStyle(status, {
        isHighlighted: selected,
        hasOtherHighlight: hasHighlight && !selected
      });
      casing.setStyle({
        weight: nextStyle.casingWeight,
        opacity: nextStyle.casingOpacity
      });
      line.setStyle({
        weight: nextStyle.weight,
        opacity: nextStyle.opacity
      });
    });
  }, [highlightedLeg, points, start, end, route, legStatuses, activeDay, collapsed, lang, trafficMode, preferredTileProvider, reduced]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !boundsRef.current || following) return;
    map.invalidateSize({ pan: false });
    map.fitBounds(boundsRef.current, { padding: [36, 36], maxZoom: 15, animate: mobile || reduced ? false : undefined });
  }, [mobile, reduced, following, points, start, end, route, activeDay, collapsed, lang, trafficMode, preferredTileProvider]);

  useTripFollowCamera({
    follow: following ? followTrack : null, mapRef, timelineRef, vehicleRef, reduced,
    tileProvider: preferredTileProvider
  });

  useEffect(() => {
    const map = mapRef.current;
    if (!focusRequest || collapsed || following || !map) return undefined;
    if (focusHandledRef.current?.token === focusRequest.token) return undefined;

    const entry = markersRef.current.find(({ key }) => key === focusRequest.key);
    if (!entry) return undefined;

    map.invalidateSize();
    const size = map.getSize();
    if (size.x === 0 || size.y === 0) return undefined;

    focusHandledRef.current = { token: focusRequest.token, marker: entry.marker };
    sectionRef.current?.scrollIntoView({ behavior: reduced ? 'instant' : 'smooth', block: 'center' });
    if (reduced) {
      map.setView(entry.latlng, Math.max(map.getZoom(), 15), { animate: false });
    } else {
      map.flyTo(entry.latlng, Math.max(map.getZoom(), 15), { duration: 0.6 });
    }

    const pin = entry.marker.getElement()?.querySelector('.trip-map-pin');
    pin?.classList.add('trip-map-pin--active');
    entry.marker.openPopup();

    const timer = window.setTimeout(() => {
      pin?.classList.remove('trip-map-pin--active');
    }, 2000);
    return () => {
      window.clearTimeout(timer);
      pin?.classList.remove('trip-map-pin--active');
    };
  }, [focusRequest, collapsed, following, reduced, points, route, start, activeDay, lang, trafficMode, preferredTileProvider]);

  const handleResetZoom = () => {
    if (mapRef.current && boundsRef.current) {
      mapRef.current.fitBounds(boundsRef.current, { padding: [36, 36], maxZoom: 15, animate: reduced ? false : undefined });
    }
  };

  return (
    <section
      ref={sectionRef}
      data-map-mode={mode ?? undefined}
      className={cn(
        'isolate flex flex-col overflow-hidden bg-vn-map',
        isPanelMode ? 'h-full w-full' : 'rounded-2xl border border-vn-rule shadow-sm',
        className
      )}
      aria-label={t('itinerary.map.title')}
    >
      {points.length + Number(Boolean(start)) > 1 && route?.source !== 'osrm' &&
        <p className="bg-vn-paper px-3 py-1 text-xs text-vn-ink-2">{t('trip.route.estimated')}</p>}
      {/* Header bản đồ */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-vn-rule bg-vn-paper px-3.5 py-2.5">
        <div className="flex items-center gap-2">
          <MapIcon className="h-4 w-4 text-vn-lacquer" aria-hidden="true" />
          <span className="text-xs font-bold text-vn-ink">
            {t('itinerary.map.dayTitle', { day: activeDay })}
          </span>
          <span className="text-xs tabular-nums text-vn-muted">
            · {t('itinerary.stops', { count: points.length })}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {mode && (
            <button
              ref={toggleRef}
              type="button"
              aria-controls={mapId}
              aria-expanded={!following}
              onClick={() => setOverviewDay(following ? activeDay : null)}
              className="min-h-11 min-w-11 rounded-lg border border-vn-rule bg-vn-paper-hi px-2.5 text-xs font-semibold text-vn-ink focus-visible:outline"
            >
              {t(following ? 'itinerary.map.fullRoute' : 'itinerary.map.compact')}
            </button>
          )}
          {hasPoints && !following && (
            <button
              type="button"
              onClick={handleResetZoom}
              aria-label={t('itinerary.map.fitAllAria')}
              className={cn(
                'inline-flex items-center justify-center gap-1 rounded-lg border border-vn-rule bg-vn-paper-hi px-2.5 py-1 text-xs font-semibold text-vn-ink-2 hover:border-vn-ink-2 hover:text-vn-ink',
                mode ? 'min-h-11 min-w-11' : 'min-h-8'
              )}
              title={t('itinerary.map.fitAllAria')}
            >
              <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">{t('itinerary.map.fitShort')}</span>
            </button>
          )}

          {!isPanelMode && (
            <button
              type="button"
              onClick={() => setCollapsed((value) => !value)}
              aria-expanded={!collapsed}
              aria-label={collapsed ? t('itinerary.map.expand') : t('itinerary.map.collapse')}
              className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-vn-rule bg-vn-paper-hi px-2 py-1 text-xs font-semibold text-vn-ink-2 hover:text-vn-ink"
            >
              {collapsed ? <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" /> : <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />}
            </button>
          )}
        </div>
      </div>

      {/* Container Leaflet */}
      {!collapsed &&
        (points.length === 0 ? (
          <div className="grid flex-1 place-items-center p-6 text-center text-xs text-vn-muted">
            {t('itinerary.map.empty')}
          </div>
        ) : (
          <div
            id={mapId}
            className={cn('relative w-full', isPanelMode
              ? cn('h-full flex-1', mode ? 'min-h-0' : 'min-h-[340px]')
              : 'h-48 sm:h-60')}
          >
            {trafficMode && (
              <div className="pointer-events-none absolute left-2 top-2 z-[400] flex items-center gap-1.5 rounded-xl border border-amber-300 bg-amber-600 px-2.5 py-1 text-[11px] font-bold text-white shadow-sm">
                <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t('itinerary.map.rushBadge')}</span>
              </div>
            )}
            <div
              inert={following ? '' : undefined}
              ref={containerRef}
              role="region"
              aria-label={t('itinerary.map.title')}
              className="trip-map-leaflet h-full w-full"
            />
            {legStatuses.length > 0 && !following && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute bottom-2 left-2 z-[400] flex flex-wrap items-center gap-x-2.5 gap-y-1 rounded-xl border border-vn-rule bg-vn-paper-hi/95 px-2.5 py-1.5 text-[10px] font-semibold text-vn-ink shadow-sm"
              >
                {hasCompletedLeg && (
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      className="inline-block h-[4px] w-4 rounded-full"
                      style={{ backgroundColor: ROUTE_STATE_COLORS.completed }}
                    />
                    <span>{t('itinerary.map.legendVisited')}</span>
                  </span>
                )}
                {hasNextLeg && (
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      className="inline-block h-0 w-4 border-t-[4px] border-dashed"
                      style={{ borderColor: ROUTE_STATE_COLORS.next }}
                    />
                    <span>{t('itinerary.map.legendNext')}</span>
                  </span>
                )}
                {hasUpcomingLeg && (
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      className="inline-block h-0 w-4 border-t-[2px] border-dashed opacity-65"
                      style={{ borderColor: ROUTE_STATE_COLORS.upcoming }}
                    />
                    <span>{t('itinerary.map.legendUpcoming')}</span>
                  </span>
                )}
              </div>
            )}
            {following && (
              <div
                aria-hidden="true"
                className="absolute inset-0 z-[500] grid touch-pan-y touch-pinch-zoom cursor-pointer place-items-center"
                onClick={() => setOverviewDay(activeDay)}
              >
                <img ref={vehicleRef} alt="" draggable={false} width="46"
                  className="pointer-events-none drop-shadow-md"
                  src={`/images/landing/vehicles/${activeVehicle}@2x.webp`} />
              </div>
            )}
            {tilesUnavailable && (
              <div
                role="status"
                className="pointer-events-none absolute bottom-2 left-2 z-[1000] max-w-[calc(100%-1rem)]"
              >
                <div className="inline-flex items-center gap-1.5 rounded-xl border border-vn-rule bg-vn-paper-hi/95 px-2.5 py-1.5 text-[11px] font-medium text-vn-ink-2 shadow-sm backdrop-blur-sm">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-700" aria-hidden="true" />
                  <span>{t('itinerary.map.tilesUnavailable')}</span>
                </div>
              </div>
            )}
          </div>
        ))}
    </section>
  );
}
