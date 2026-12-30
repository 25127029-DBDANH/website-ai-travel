import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { AlertTriangle, ChevronDown, ChevronUp, Map as MapIcon, Maximize2 } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { usePreferences } from '../../context/PreferencesContext.jsx';
import { translateKey, useI18n } from '../../i18n/I18nContext.jsx';
import {
  computeMidpointBearingDeg,
  computePolylinePixelLength,
  getLegVisualStyle,
  getStopPinTone,
  legBadgeLabel,
  resolveDayLegStatuses,
  ROUTE_STATE_COLORS,
  STOP_PIN_TONES
} from '../../lib/tripMapRouteStyle.js';
import { layoutPins, PIN_BOXES, pinsExtent } from '../../lib/tripMapPinLayout.js';
import { buildFollowTrack, tripMapMode } from '../../lib/tripMapFollow.js';
import { readVehiclePreference, resolveTripVehicle } from '../landing/dayRouteMapLogic.js';
import { FOLLOW_ZOOM, useTripFollowCamera } from './useTripFollowCamera.js';
import { cn } from '../../lib/cn.js';
import { isSameAnchorCoords } from '../../lib/dayAnchors.js';
import { cleanAnchorLabel } from '../../lib/anchorLabels.js';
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
const LEADER_PANE = 'tripLeaders';
const FIT_MARGIN = 10;
const FIT_MAX_ZOOM = 15;

// World pixels at the given zoom: panning never changes the result, only zooming does.
function computePinLayout(map, entries, zoom) {
  const pins = entries.map(({ latlng, box }) => {
    const { x, y } = map.project(latlng, zoom);
    return { x, y, box };
  });
  return { pins, offsets: layoutPins(pins) };
}

function shiftPin({ marker }, { dx, dy }) {
  const el = marker.getElement();
  if (!el) return;
  // `translate` adds to the `transform` Leaflet owns. Browsers without it (Chrome < 104) use margins.
  if ('translate' in el.style) {
    el.style.translate = dx || dy ? `${dx}px ${dy}px` : '';
  } else {
    const [ax, ay] = marker.options.icon.options.iconAnchor;
    el.style.marginLeft = `${dx - ax}px`;
    el.style.marginTop = `${dy - ay}px`;
  }
}

// Thin line from the real coordinate to a pin that had to move. Its own pane sits under every pin.
function addLeader(map, latlng, color) {
  const leader = L.marker(latlng, {
    pane: LEADER_PANE,
    interactive: false,
    keyboard: false,
    icon: L.divIcon({
      className: 'trip-map-leader',
      html: `<span class="trip-map-leader-line" style="background-color:${color}"></span><span class="trip-map-leader-dot" style="background-color:${color}"></span>`,
      iconSize: [0, 0]
    })
  }).addTo(map);
  leader.getElement()?.setAttribute('aria-hidden', 'true');
  return leader;
}

function updateLeader(leader, { dx, dy }) {
  const el = leader.getElement();
  if (!el) return;
  const moved = Boolean(dx || dy);
  el.classList.toggle('trip-map-leader--on', moved);
  if (moved) {
    el.firstElementChild.style.transform = `rotate(${Math.atan2(dy, dx)}rad) scaleX(${Math.hypot(dx, dy)})`;
  }
}

function fitRoute(map, bounds, entries, animate) {
  const topZoom = Math.min(FIT_MAX_ZOOM, map.getBoundsZoom(bounds, false, L.point(72, 72)));
  const size = map.getSize();
  let first = null;
  // Moved pins can reach past the usual padding: re-centre on them, zooming out two steps at most.
  for (let zoom = topZoom; zoom >= topZoom - 2 && zoom >= 0; zoom -= 1) {
    const { pins, offsets } = computePinLayout(map, entries, zoom);
    if (!first && offsets.every(({ dx, dy }) => !dx && !dy)) break;
    const extent = pinsExtent(pins, offsets);
    const nw = map.project(bounds.getNorthWest(), zoom);
    const se = map.project(bounds.getSouthEast(), zoom);
    const box = L.bounds(
      [Math.min(extent.l, nw.x), Math.min(extent.t, nw.y)],
      [Math.max(extent.r, se.x), Math.max(extent.b, se.y)]
    );
    const view = { center: map.unproject(box.getCenter(), zoom), zoom };
    first ??= view;
    const need = box.getSize();
    if (need.x + FIT_MARGIN * 2 <= size.x && need.y + FIT_MARGIN * 2 <= size.y) {
      map.setView(view.center, view.zoom, { animate });
      return;
    }
  }
  if (first) map.setView(first.center, first.zoom, { animate });
  else map.fitBounds(bounds, { padding: [36, 36], maxZoom: FIT_MAX_ZOOM, animate });
}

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
  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine !== false : true
  );
  const reduced = useMediaMatch('(prefers-reduced-motion: reduce)');

  useEffect(() => {
    const syncOnline = () => setIsOnline(navigator.onLine !== false);
    window.addEventListener('online', syncOnline);
    window.addEventListener('offline', syncOnline);
    return () => {
      window.removeEventListener('online', syncOnline);
      window.removeEventListener('offline', syncOnline);
    };
  }, []);
  const sectionRef = useRef(null);
  const containerRef = useRef(null);
  const mapRef = useRef(null);
  const markersRef = useRef([]);
  const polylineRef = useRef(null);
  const legLines = useRef([]);
  const legBadgesRef = useRef([]);
  const hoveredLegRef = useRef(null);
  const highlightedLegRef = useRef(highlightedLeg);
  const syncBadgesRef = useRef(null);
  const placePinsRef = useRef(null);
  const reducedRef = useRef(reduced);
  const boundsRef = useRef(null);
  const focusHandledRef = useRef(null);
  const onOpenDetailRef = useRef(onOpenDetail);

  useEffect(() => {
    onOpenDetailRef.current = onOpenDetail;
  }, [onOpenDetail]);

  useEffect(() => {
    highlightedLegRef.current = highlightedLeg;
  }, [highlightedLeg]);

  useEffect(() => {
    reducedRef.current = reduced;
  }, [reduced]);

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
  const mobile = useMediaMatch('(width < 48em)');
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
      zoomControl: true,
      zoomAnimation: !reducedRef.current
    }).setView(HCMC_CENTER, 13);
    map.createPane(LEADER_PANE).style.zIndex = 450; // above the route (400), below the pins (600)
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

    if (!isOnline) {
      setTilesUnavailable(true);
    } else {
      mountProvider(0);
    }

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
  }, [collapsed, hasPoints, preferredTileProvider, isOnline]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || collapsed) return;

    // A late route response replaces the pins. Restore a requested popup only if it was still open.
    if (focusHandledRef.current?.marker.isPopupOpen()) focusHandledRef.current = null;
    for (const entry of markersRef.current) {
      entry.marker.remove();
      entry.leader.remove();
    }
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
    const cleanups = [];
    for (const [ptIdx, { stop, latlng, index }] of points.entries()) {
      bounds.extend(latlng);
      const order = resolveStopOrder(stop.order_index, index);
      const safeOrder = Number(order);
      const isVisited = Boolean(stop.visited);
      const isNextStop = !isVisited && ptIdx === nextStopIdx;
      const stopStatus = isVisited ? 'visited' : isNextStop ? 'next' : 'upcoming';
      const stopColor = getStopPinTone(stopStatus);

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

      const icon = L.divIcon({
        className: 'trip-map-marker',
        html: `<span class="${pinClasses}"><span class="trip-map-pin-body" style="background-color:${stopColor}"><span class="trip-map-pin-label">${safeOrder}</span></span>${checkBadge}</span>`,
        iconSize: [30, 38],
        iconAnchor: [15, 34]
      });
      const marker = L.marker(latlng, {
        icon,
        zIndexOffset: isNextStop ? 250 : 50 + safeOrder,
        title: `${safeOrder}. ${stop.place_name}`,
        alt: stop.place_name
      }).addTo(map);

      // Popup thông tin nhanh khi click marker; bấm nút trong popup mới mở drawer chi tiết
      const costStr =
        stop.estimated_cost > 0
          ? formatVnd(stop.estimated_cost, lang)
          : translateKey(lang, 'itinerary.free');
      const visitedBadge = isVisited
        ? `<span class="trip-map-popup-visited" style="background:${ROUTE_STATE_COLORS.completed}">${escapeHtml(translateKey(lang, 'itinerary.card.visited'))}</span>`
        : '';
      const safeName = escapeHtml(stop.place_name);
      const safeDistrict = escapeHtml(stop.district || 'TP.HCM');
      const safeSlot = escapeHtml(stop.time_slot || '');
      const safeStopOrder = escapeHtml(translateKey(lang, 'itinerary.map.stopOrder', { order }));
      const safeViewDetail = escapeHtml(translateKey(lang, 'itinerary.map.viewDetail'));
      const popupHtml = `
        <div class="trip-map-popup">
          <div class="trip-map-popup-meta"><span style="display:inline-block;width:8px;height:8px;border-radius:9999px;background:${stopColor};"></span>${safeStopOrder} · ${safeSlot} ${visitedBadge}</div>
          <div class="trip-map-popup-name">${safeName}</div>
          <div>${safeDistrict} · <strong class="trip-map-popup-cost">${escapeHtml(costStr)}</strong></div>
          <button type="button" class="trip-map-popup-detail" data-open-detail="true">${safeViewDetail}</button>
        </div>
      `;
      marker.bindPopup(popupHtml);

      let cleanupDetailBtn = null;
      marker.on('popupopen', (event) => {
        cleanupDetailBtn?.();
        cleanupDetailBtn = null;
        const btn = event.popup?.getElement()?.querySelector('[data-open-detail]');
        if (!btn) return;
        const onDetailClick = () => {
          marker.closePopup();
          onOpenDetailRef.current?.(stop);
        };
        btn.addEventListener('click', onDetailClick);
        cleanupDetailBtn = () => btn.removeEventListener('click', onDetailClick);
      });
      marker.on('popupclose', () => {
        cleanupDetailBtn?.();
        cleanupDetailBtn = null;
      });
      cleanups.push(() => {
        cleanupDetailBtn?.();
        cleanupDetailBtn = null;
      });

      marker.on('click', () => {
        document
          .getElementById(`stop-${activeDay}-${order}`)
          ?.scrollIntoView({ behavior: reducedRef.current ? 'instant' : 'smooth', block: 'center' });
      });

      markersRef.current.push({
        key: `${stop.day_number ?? activeDay}-${order}`,
        marker,
        latlng,
        box: PIN_BOXES[stopStatus],
        leader: addLeader(map, latlng, stopColor)
      });
    }

    boundsRef.current = bounds;

    legLines.current = [];
    legBadgesRef.current = [];
    hoveredLegRef.current = null;
    const names = points.map(({ stop }) => stop.place_name);
    const coordinates = points.map(({ latlng }) => latlng);
    const sameStartEnd = Boolean(start && end && isSameAnchorCoords(start, end));
    if (start) {
      const latlng = [start.lat, start.lng];
      const startLabel = cleanAnchorLabel(start.label);
      const startBaseTitle = translateKey(lang, sameStartEnd ? 'trip.route.startAndEnd' : 'trip.route.start');
      const startTooltip = startLabel ? `${startBaseTitle}: ${startLabel}` : startBaseTitle;
      names.unshift(startLabel || startBaseTitle);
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
      // First in the list: pins that share this spot move, the start marker does not.
      markersRef.current.unshift({
        marker, latlng, box: PIN_BOXES.anchor, leader: addLeader(map, latlng, STOP_PIN_TONES.upcoming)
      });
    }
    if (end && points.length > 0) {
      const latlng = [end.lat, end.lng];
      const endLabel = cleanAnchorLabel(end.label);
      const endBaseTitle = translateKey(lang, 'trip.route.end');
      const endTooltip = endLabel ? `${endBaseTitle}: ${endLabel}` : endBaseTitle;
      names.push(endLabel || endBaseTitle);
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
        markersRef.current.unshift({
          key: `${activeDay}-end`,
          marker,
          latlng,
          box: PIN_BOXES.anchor,
          leader: addLeader(map, latlng, STOP_PIN_TONES.visited)
        });
      }
    }
    const placePins = (zoom) => {
      if (!map._mapPane) return;
      const { offsets } = computePinLayout(map, markersRef.current, zoom);
      markersRef.current.forEach((entry, i) => {
        const offset = offsets[i];
        entry.offset = offset;
        shiftPin(entry, offset);
        updateLeader(entry.leader, offset);
        // Popup and tooltip point at the pin where it is drawn.
        const { options } = entry.marker.options.icon;
        options.popupAnchor = [offset.dx, offset.dy];
        options.tooltipAnchor = [offset.dx, offset.dy];
        if (entry.marker.isPopupOpen()) entry.marker.getPopup()._updatePosition();
      });
    };
    placePinsRef.current = placePins;
    placePins(map.getZoom());

    const syncBadges = () => {
      if (!map._mapPane) return;
      const activeIdx = highlightedLegRef.current ?? hoveredLegRef.current;
      const hasActive = activeIdx !== null;
      // Screen box of a marker from its own icon size/anchor; a badge that touches any pin hides.
      const boxOf = (m, { dx, dy } = { dx: 0, dy: 0 }) => {
        const p = map.latLngToContainerPoint(m.getLatLng()).add([dx, dy]);
        const { iconSize: [w, h] = [0, 0], iconAnchor: [ax, ay] = [0, 0] } = m.options.icon?.options || {};
        return { l: p.x - ax - 2, t: p.y - ay - 2, r: p.x - ax + w + 2, b: p.y - ay + h + 2 };
      };
      const pinBoxes = markersRef.current.map(({ marker, offset }) => boxOf(marker, offset));
      legBadgesRef.current.forEach(({ badge, geometry, status }, idx) => {
        const screenPts = geometry.map((pt) => map.latLngToContainerPoint(pt));
        const pixelLen = computePolylinePixelLength(screenPts);
        const bb = boxOf(badge);
        const tooShort = pixelLen < 64 || pinBoxes.some((p) => bb.l < p.r && bb.r > p.l && bb.t < p.b && bb.b > p.t);
        const isHighlighted = hasActive && activeIdx === idx;
        const shouldShow = !tooShort && (status === 'next' || isHighlighted);
        const el = badge.getElement();
        if (!el) return;
        el.classList.toggle('trip-leg-marker--hidden', !shouldShow);
        el.style.opacity = shouldShow ? (hasActive && !isHighlighted ? '0.3' : '1') : '';
        badge.setZIndexOffset(isHighlighted ? 2100 : status === 'next' ? 2000 : 1500);
      });
    };
    syncBadgesRef.current = syncBadges;

    if (coordinates.length > 1) {
      const geometries = route?.legs.map(leg => leg.geometry) ||
        coordinates.slice(1).map((endPt, index) => [coordinates[index], endPt]);
      polylineRef.current = L.layerGroup().addTo(map);
      if (trafficMode) {
        for (const [i, geometry] of geometries.entries()) {
          const status = legStatuses[i] || 'upcoming';
          if (status === 'completed') continue;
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
        const badgeGlyph = legBadgeLabel(status, i + 1);
        const dirHtml = status === 'completed'
          ? ''
          : `<span class="trip-leg-dir" style="transform:rotate(${bearing}deg)"><span class="trip-leg-dir-arrow" style="color:${style.color}">▸</span></span>`;
        const icon = L.divIcon({
          className: 'trip-leg-marker',
          html: `<span class="trip-leg-badge-wrap"><span class="trip-leg-badge" style="background-color:${style.color}">${badgeGlyph}</span>${dirHtml}</span>`,
          iconSize: [36, 22],
          iconAnchor: [18, 11]
        });
        const badge = L.marker(line.getCenter(), {
          icon,
          interactive: false,
          keyboard: false,
          zIndexOffset: status === 'next' ? 2000 : 1500
        }).addTo(polylineRef.current);
        const badgeEl = badge.getElement();
        if (badgeEl) {
          badgeEl.setAttribute('aria-hidden', 'true');
          badgeEl.setAttribute('data-leg-badge-index', String(i));
          badgeEl.setAttribute('data-leg-status', status);
          const onBadgeEnter = () => {
            hoveredLegRef.current = i;
            syncBadges();
          };
          const onBadgeLeave = () => {
            if (hoveredLegRef.current === i) {
              hoveredLegRef.current = null;
              syncBadges();
            }
          };
          badgeEl.addEventListener('mouseenter', onBadgeEnter);
          badgeEl.addEventListener('mouseleave', onBadgeLeave);
          cleanups.push(() => {
            badgeEl.removeEventListener('mouseenter', onBadgeEnter);
            badgeEl.removeEventListener('mouseleave', onBadgeLeave);
          });
        }
        line.on('mouseover', () => {
          hoveredLegRef.current = i;
          syncBadges();
        });
        line.on('mouseout', () => {
          if (hoveredLegRef.current === i) {
            hoveredLegRef.current = null;
            syncBadges();
          }
        });
        legBadgesRef.current.push({ badge, geometry, status });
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

    // Hide a leg badge when its total rendered polyline is too short (< 64px) on screen.
    syncBadges();
    // zoomanim fires as the zoom starts, so pins glide to their new spots together with the map.
    // zoomend covers zooms without animation (first fit, flyTo, reduced motion).
    const onZoomAnim = ({ zoom }) => placePins(zoom);
    const onZoomEnd = () => {
      placePins(map.getZoom());
      syncBadges();
    };
    map.on('zoomanim', onZoomAnim);
    map.on('zoomend', onZoomEnd);
    return () => {
      map.off('zoomanim', onZoomAnim);
      map.off('zoomend', onZoomEnd);
      placePinsRef.current = null;
      syncBadgesRef.current = null;
      for (const fn of cleanups) fn();
    };
  }, [points, start, end, route, legStatuses, activeDay, collapsed, hasPoints, lang, trafficMode, preferredTileProvider]);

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
    syncBadgesRef.current?.();
  }, [highlightedLeg, points, start, end, route, legStatuses, activeDay, collapsed, lang, trafficMode, preferredTileProvider]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !boundsRef.current || following) return;
    map.invalidateSize({ pan: false });
    fitRoute(map, boundsRef.current, markersRef.current, mobile || reduced ? false : undefined);
    syncBadgesRef.current?.();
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
    const focusZoom = Math.max(map.getZoom(), 15);
    if (reduced) {
      map.setView(entry.latlng, focusZoom, { animate: false });
    } else {
      placePinsRef.current?.(focusZoom); // flyTo sends no zoomanim: move the pins now, not after landing
      map.flyTo(entry.latlng, focusZoom, { duration: 0.6 });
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
      fitRoute(mapRef.current, boundsRef.current, markersRef.current, reduced ? false : undefined);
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
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-vn-rule bg-vn-paper px-3.5 py-2.5 max-[19em]:flex-wrap">
        <div className="flex items-center gap-2">
          <MapIcon className="h-4 w-4 text-vn-lacquer" aria-hidden="true" />
          <span className="text-xs font-semibold text-vn-ink">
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

      {/* Dải chú thích & chip giờ cao điểm ngoài canvas Leaflet */}
      {!collapsed && points.length > 0 && (trafficMode || (!following && legStatuses.length > 0)) && (
        <div
          data-map-legend="true"
          className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-vn-rule bg-vn-paper-hi px-3.5 py-1.5 text-xs font-medium text-vn-ink"
        >
          {!following && legStatuses.length > 0 && (
            <>
              {hasCompletedLeg && (
                <span className="inline-flex items-center gap-1.5">
                  <svg width="24" height="6" viewBox="0 0 24 6" className="shrink-0" aria-hidden="true">
                    <line
                      x1="1"
                      y1="3"
                      x2="23"
                      y2="3"
                      stroke={ROUTE_STATE_COLORS.completed}
                      strokeWidth="3.5"
                      strokeLinecap="round"
                    />
                  </svg>
                  <span>{t('itinerary.map.legendVisited')}</span>
                </span>
              )}
              {hasNextLeg && (
                <span className="inline-flex items-center gap-1.5">
                  <svg width="26" height="6" viewBox="0 0 26 6" className="shrink-0" aria-hidden="true">
                    <line
                      x1="0"
                      y1="3"
                      x2="26"
                      y2="3"
                      stroke={ROUTE_STATE_COLORS.next}
                      strokeWidth="3"
                      strokeDasharray="6 4"
                      strokeLinecap="butt"
                    />
                  </svg>
                  <span>{t('itinerary.map.legendNext')}</span>
                </span>
              )}
              {hasUpcomingLeg && (
                <span className="inline-flex items-center gap-1.5">
                  <svg width="26" height="6" viewBox="0 0 26 6" className="shrink-0" aria-hidden="true">
                    <line
                      x1="0"
                      y1="3"
                      x2="26"
                      y2="3"
                      stroke={ROUTE_STATE_COLORS.upcoming}
                      strokeWidth="2.5"
                      strokeDasharray="4 4"
                      strokeLinecap="butt"
                      strokeOpacity="0.85"
                    />
                  </svg>
                  <span>{t('itinerary.map.legendUpcoming')}</span>
                </span>
              )}
            </>
          )}
          {trafficMode && (
            <span
              data-map-rush-chip="true"
              className="ml-auto inline-flex items-center gap-1 rounded-full bg-amber-800 px-2.5 py-0.5 text-xs font-semibold text-white"
            >
              <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span>{t('itinerary.map.rushBadge')}</span>
            </span>
          )}
        </div>
      )}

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
            <div
              inert={following ? '' : undefined}
              ref={containerRef}
              className="trip-map-leaflet h-full w-full"
            />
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
                className="pointer-events-none absolute right-2 top-2 z-[1000] max-w-[calc(100%-3.5rem)]"
              >
                <div className="inline-flex items-center gap-1.5 rounded-xl border border-vn-rule bg-vn-paper-hi/95 px-2.5 py-1.5 text-xs font-medium text-vn-ink-2 shadow-sm backdrop-blur-sm">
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
