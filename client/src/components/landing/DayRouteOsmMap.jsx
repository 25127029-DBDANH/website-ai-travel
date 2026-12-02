import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { useEffect, useRef } from 'react';
import { mountDayRouteTileFailover, STATIC_MAP_OPTIONS } from './dayRouteMapLogic.js';

export default function DayRouteOsmMap({
  stops,
  compactMap,
  onProjectPins,
  onProviderChange,
  onUnavailable
}) {
  const containerRef = useRef(null);
  const onProjectPinsRef = useRef(onProjectPins);
  const onProviderChangeRef = useRef(onProviderChange);
  const onUnavailableRef = useRef(onUnavailable);

  useEffect(() => {
    onProjectPinsRef.current = onProjectPins;
    onProviderChangeRef.current = onProviderChange;
    onUnavailableRef.current = onUnavailable;
  }, [onProjectPins, onProviderChange, onUnavailable]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || !Array.isArray(stops) || stops.length === 0) return undefined;

    const map = L.map(el, STATIC_MAP_OPTIONS);

    const syncBoundsAndPins = () => {
      map.invalidateSize({ animate: false });
      const size = map.getSize();
      if (!size || size.x < 40 || size.y < 40) return;

      const latLngs = stops.map((stop) => [stop.latitude, stop.longitude]);
      const bounds = L.latLngBounds(latLngs);
      map.fitBounds(bounds, {
        padding: compactMap ? [26, 28] : [38, 44],
        maxZoom: 15,
        animate: false
      });

      const pins = stops.map((stop, index) => {
        const pt = map.latLngToContainerPoint([stop.latitude, stop.longitude]);
        return {
          index,
          x: Math.round(pt.x * 10) / 10,
          y: Math.round(pt.y * 10) / 10
        };
      });

      onProjectPinsRef.current?.({
        width: size.x,
        height: size.y,
        pins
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
    resizeObserver?.observe(el);

    return () => {
      resizeObserver?.disconnect();
      disposeTiles();
      map.remove();
    };
  }, [stops, compactMap]);

  return (
    <div
      ref={containerRef}
      aria-hidden="true"
      className="day-route-leaflet pointer-events-none absolute inset-0 z-0 h-full w-full"
    />
  );
}
