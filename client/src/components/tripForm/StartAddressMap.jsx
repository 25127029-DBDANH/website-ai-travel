import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { useEffect, useRef } from 'react';
import { usePreferences } from '../../context/PreferencesContext.jsx';
import {
  FAILOVER_TIMEOUT_MS,
  getTileProviders,
  nextProviderIndex,
  readSavedTileProvider,
  saveTileProvider,
  shouldFailover
} from '../../lib/mapTiles.js';

function createStartPinIcon() {
  return L.divIcon({
    className: 'trip-map-marker',
    html: '<span class="grid h-8 w-8 place-items-center rounded-full border-2 border-white bg-[#C0392B] text-white shadow-md"><span class="h-2.5 w-2.5 rounded-full bg-white"></span></span>',
    iconSize: [32, 32],
    iconAnchor: [16, 16]
  });
}

export default function StartAddressMap({ lat, lng, onMovePin, ariaLabel, dragHint }) {
  const prefCtx = usePreferences();
  const preferredTileProvider = prefCtx?.prefs?.mapTileProvider || 'auto';
  const containerRef = useRef(null);
  const mapRef = useRef(null);
  const markerRef = useRef(null);
  const onMovePinRef = useRef(onMovePin);
  onMovePinRef.current = onMovePin;

  useEffect(() => {
    if (!containerRef.current) return undefined;

    const map = L.map(containerRef.current, {
      scrollWheelZoom: false,
      zoomControl: true
    }).setView([lat, lng], 16);

    const preferredId =
      preferredTileProvider !== 'auto' ? preferredTileProvider : readSavedTileProvider();
    const providers = getTileProviders(import.meta.env.VITE_MAP_TILE_URL, preferredId);

    let disposed = false;
    let currentLayer = null;
    let currentListeners = null;
    let failoverTimer = null;

    const clearTimer = () => {
      if (failoverTimer !== null) {
        window.clearTimeout(failoverTimer);
        failoverTimer = null;
      }
    };

    const detachLayer = () => {
      clearTimer();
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

    const attachProvider = (index) => {
      if (disposed) return;
      const provider = providers[index];
      if (!provider) return;
      detachLayer();

      const startedAt = Date.now();
      let loaded = 0;
      let errors = 0;
      let switched = false;

      const options = { maxZoom: provider.maxZoom ?? 19, attribution: provider.attribution };
      if (provider.subdomains) options.subdomains = provider.subdomains;
      const layer = L.tileLayer(provider.url, options);

      const triggerFailover = () => {
        if (disposed || switched) return;
        const nextIdx = nextProviderIndex(index, providers.length);
        if (nextIdx >= 0) {
          switched = true;
          attachProvider(nextIdx);
        }
      };

      const onTileLoad = () => {
        if (disposed || switched) return;
        loaded += 1;
        if (loaded === 1) {
          clearTimer();
          if (provider.id && provider.id !== 'custom') saveTileProvider(provider.id);
        }
      };

      const onTileError = () => {
        if (disposed || switched) return;
        errors += 1;
        if (shouldFailover({ errors, loaded, elapsedMs: Date.now() - startedAt })) {
          triggerFailover();
        }
      };

      currentLayer = layer;
      currentListeners = { onTileLoad, onTileError };
      layer.on('tileload', onTileLoad);
      layer.on('tileerror', onTileError);
      layer.addTo(map);

      failoverTimer = window.setTimeout(() => {
        if (shouldFailover({ errors, loaded, elapsedMs: Date.now() - startedAt })) {
          triggerFailover();
        }
      }, FAILOVER_TIMEOUT_MS);
    };

    attachProvider(0);

    const marker = L.marker([lat, lng], {
      draggable: true,
      icon: createStartPinIcon()
    }).addTo(map);

    const commitPosition = (nextLat, nextLng) => {
      onMovePinRef.current?.(
        Math.round(nextLat * 1e6) / 1e6,
        Math.round(nextLng * 1e6) / 1e6
      );
    };

    marker.on('dragend', () => {
      const pos = marker.getLatLng();
      commitPosition(pos.lat, pos.lng);
    });

    // Single-pointer tap/click alternative to dragging (WCAG 2.2 SC 2.5.7).
    map.on('click', (event) => {
      const { lat: nextLat, lng: nextLng } = event.latlng;
      marker.setLatLng([nextLat, nextLng]);
      commitPosition(nextLat, nextLng);
    });

    mapRef.current = map;
    markerRef.current = marker;

    return () => {
      disposed = true;
      detachLayer();
      map.remove();
      mapRef.current = null;
      markerRef.current = null;
    };
  }, [preferredTileProvider]);

  useEffect(() => {
    const map = mapRef.current;
    const marker = markerRef.current;
    if (!map || !marker) return;
    const current = marker.getLatLng();
    if (Math.abs(current.lat - lat) > 1e-6 || Math.abs(current.lng - lng) > 1e-6) {
      marker.setLatLng([lat, lng]);
      map.setView([lat, lng], Math.max(map.getZoom(), 16));
    }
  }, [lat, lng]);

  return (
    <div className="mt-3 space-y-1.5" data-start-address-map="true">
      <div
        ref={containerRef}
        role="region"
        aria-label={ariaLabel}
        className="isolate h-52 w-full overflow-hidden rounded-2xl border border-vn-rule bg-vn-paper-2 sm:h-56"
      />
      <p className="text-xs leading-relaxed text-vn-ink-2">{dragHint}</p>
    </div>
  );
}
