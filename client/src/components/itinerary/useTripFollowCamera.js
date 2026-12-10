import { useEffect } from 'react';
import { routeVehiclePose } from '../landing/dayRouteMapLogic.js';
import { timelineCursor } from '../../lib/tripMapFollow.js';

export const FOLLOW_ZOOM = 16;

export function useTripFollowCamera({ follow, mapRef, timelineRef, vehicleRef, reduced, tileProvider }) {
  useEffect(() => {
    const map = mapRef.current;
    const list = timelineRef?.current;
    if (!follow || !map || !list) return;
    const cards = [...list.querySelectorAll('[data-map-stop]')];
    const hasOrigin = cards.length + 1 === follow.cursors.length;
    let offsets = [];
    let frame = 0;
    let previousCursor;

    function paint() {
      frame = 0;
      if (!offsets.length || offsets.length !== follow.cursors.length) return;
      const cursor = timelineCursor(offsets, follow.cursors, list.scrollTop, reduced);
      if (cursor === previousCursor) return;
      previousCursor = cursor;
      const pose = routeVehiclePose(follow.track, cursor);
      const center = map.unproject([pose.x, pose.y], FOLLOW_ZOOM);
      map.setView(center, FOLLOW_ZOOM, { animate: false });
      if (vehicleRef.current) vehicleRef.current.style.transform = `rotate(${pose.angle}deg)`;
    }

    function onScroll() {
      if (!frame) frame = requestAnimationFrame(paint);
    }

    function measure() {
      const mid = list.getBoundingClientRect().top + list.clientHeight / 2;
      const max = list.scrollHeight - list.clientHeight;
      offsets = cards.map(card => {
        const rect = card.getBoundingClientRect();
        return Math.max(0, Math.min(max, list.scrollTop + rect.top + rect.height / 2 - mid));
      });
      if (hasOrigin) offsets.unshift(0);
      offsets[0] = 0;
      previousCursor = undefined;
      if (frame) cancelAnimationFrame(frame);
      paint();
    }

    map.stop();
    map.closePopup();
    map.invalidateSize({ pan: false });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    cards.forEach(card => observer.observe(card));
    list.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      observer.disconnect();
      list.removeEventListener('scroll', onScroll);
      cancelAnimationFrame(frame);
    };
  }, [follow, mapRef, timelineRef, vehicleRef, reduced, tileProvider]);
}
