import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { useLayoutEffect, useRef } from 'react';
import { mountDayRouteTileFailover, projectRoute, STATIC_MAP_OPTIONS } from './dayRouteMapLogic.js';

export default function DayRouteOsmMap({
  lines,
  followVehicle,
  sceneRef,
  viewportRef,
  compactMap,
  onProjectPins,
  onProviderChange,
  onUnavailable
}) {
  const containerRef = useRef(null);
  const onProjectPinsRef = useRef(onProjectPins);
  const onProviderChangeRef = useRef(onProviderChange);
  const onUnavailableRef = useRef(onUnavailable);

  useLayoutEffect(() => {
    onProjectPinsRef.current = onProjectPins;
    onProviderChangeRef.current = onProviderChange;
    onUnavailableRef.current = onUnavailable;
  }, [onProjectPins, onProviderChange, onUnavailable]);

  useLayoutEffect(() => {
    const el = containerRef.current;
    const scene = sceneRef.current;
    const viewport = viewportRef.current;
    if (!el || !scene || !viewport || !lines.length) return undefined;

    const map = L.map(el, STATIC_MAP_OPTIONS);
    const bounds = L.latLngBounds(lines.flat().map(([lng, lat]) => [lat, lng]));
    const zoom = 16;
    const nw = map.project(bounds.getNorthWest(), zoom);
    const se = map.project(bounds.getSouthEast(), zoom);
    const center = map.unproject(nw.add(se).divideBy(2), zoom);

    const syncBoundsAndPins = () => {
      const width = viewport.clientWidth, height = viewport.clientHeight;
      if (width < 40 || height < 40) return;
      // At z16 preload the street corridor plus half a viewport beyond both ends.
      // Leaflet's view stays fixed as the camera translates this shared tile/SVG plane.
      scene.style.width = followVehicle ? `${Math.ceil(se.x - nw.x) + width + 2}px` : '100%';
      scene.style.height = followVehicle ? `${Math.ceil(se.y - nw.y) + height + 2}px` : '100%';
      map.invalidateSize({ animate: false });
      if (followVehicle) map.setView(center, zoom, { animate: false });
      else map.fitBounds(bounds, { padding: compactMap ? [26, 28] : [38, 44], maxZoom: 15, animate: false });

      const origin = map.getPixelOrigin();
      const projected = projectRoute(lines, (lat, lng) => {
        const pt = map.layerPointToContainerPoint(map.project([lat, lng]).subtract(origin));
        return { x: pt.x, y: pt.y };
      });
      onProjectPinsRef.current?.({
        source: lines, followVehicle, width: map.getSize().x, height: map.getSize().y,
        viewportWidth: width, viewportHeight: height, lines: projected
      });
    };

    syncBoundsAndPins();

    const disposeTiles = mountDayRouteTileFailover(L, map, {
      customTileUrl: import.meta.env?.VITE_MAP_TILE_URL || '',
      onProviderChange: (provider) => onProviderChangeRef.current?.(provider),
      onUnavailable: () => onUnavailableRef.current?.()
    });

    const resizeObserver =
      typeof ResizeObserver === 'function'
        ? new ResizeObserver(() => {
            syncBoundsAndPins();
          })
        : null;
    resizeObserver?.observe(viewport);

    return () => {
      resizeObserver?.disconnect();
      disposeTiles();
      map.remove();
      scene.style.removeProperty('width');
      scene.style.removeProperty('height');
    };
  }, [lines, compactMap, followVehicle, sceneRef, viewportRef]);

  return (
    <div
      ref={containerRef}
      aria-hidden="true"
      className="day-route-leaflet pointer-events-none absolute inset-0 z-0 h-full w-full"
    />
  );
}
