export const ROUTE_STATE_COLORS = Object.freeze({
  completed: '#047857',
  next: '#C0392B',
  upcoming: '#2563EB',
  casing: '#FFFFFF'
});

export const STOP_PIN_TONES = Object.freeze({
  visited: '#1F5E4D',
  next: '#C0392B',
  upcoming: '#1D1915'
});

export function getStopPinTone(status = 'upcoming') {
  if (status === 'visited') return STOP_PIN_TONES.visited;
  if (status === 'next') return STOP_PIN_TONES.next;
  return STOP_PIN_TONES.upcoming;
}

// One label for a leg everywhere (map badge and itinerary list): "2", or "✓2" once done.
export function legBadgeLabel(status, position) {
  return status === 'completed' ? `✓${position}` : String(position);
}

export function computePolylinePixelLength(points = []) {
  if (!Array.isArray(points) || points.length < 2) return 0;
  let total = 0;
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1];
    const b = points[i];
    if (!a || !b) continue;
    const dx = Number(b.x) - Number(a.x);
    const dy = Number(b.y) - Number(a.y);
    if (Number.isFinite(dx) && Number.isFinite(dy)) {
      total += Math.hypot(dx, dy);
    }
  }
  return total;
}

export function resolveDayLegStatuses({ stops = [], hasStart = false, end = null } = {}) {
  const stopList = Array.isArray(stops) ? stops : [];
  if (stopList.length === 0) return [];

  const startLegs = hasStart ? 1 : 0;
  const betweenLegs = Math.max(0, stopList.length - 1);
  const endLegs = end ? 1 : 0;
  const totalLegs = startLegs + betweenLegs + endLegs;
  if (totalLegs === 0) return [];

  const visitedFlags = [];
  for (let i = 0; i < totalLegs; i += 1) {
    if (endLegs === 1 && i === totalLegs - 1) {
      visitedFlags.push(Boolean(end?.visited));
    } else {
      const destIndex = hasStart ? i : i + 1;
      visitedFlags.push(Boolean(stopList[destIndex]?.visited));
    }
  }

  const firstUnvisited = visitedFlags.indexOf(false);
  return visitedFlags.map((isVisited, idx) => {
    if (isVisited) return 'completed';
    if (idx === firstUnvisited) return 'next';
    return 'upcoming';
  });
}

export function getLegVisualStyle(
  status = 'upcoming',
  { isHighlighted = false, hasOtherHighlight = false } = {}
) {
  const dimmed = Boolean(hasOtherHighlight && !isHighlighted);
  if (status === 'completed') {
    return {
      color: ROUTE_STATE_COLORS.completed,
      casingColor: ROUTE_STATE_COLORS.casing,
      weight: isHighlighted ? 7 : 5.5,
      casingWeight: isHighlighted ? 12 : 10,
      opacity: dimmed ? 0.25 : 1,
      casingOpacity: dimmed ? 0.35 : 0.96,
      dashArray: null,
      className: 'trip-leg-line trip-leg-line--completed'
    };
  }
  if (status === 'next') {
    return {
      color: ROUTE_STATE_COLORS.next,
      casingColor: ROUTE_STATE_COLORS.casing,
      weight: isHighlighted ? 7 : 5.5,
      casingWeight: isHighlighted ? 12 : 10,
      opacity: dimmed ? 0.25 : 1,
      casingOpacity: dimmed ? 0.35 : 0.96,
      dashArray: '11 7',
      className: 'trip-leg-line trip-leg-line--animated trip-leg-line--next'
    };
  }
  return {
    color: ROUTE_STATE_COLORS.upcoming,
    casingColor: ROUTE_STATE_COLORS.casing,
    weight: isHighlighted ? 5 : 4,
    casingWeight: isHighlighted ? 9 : 7.5,
    opacity: dimmed ? 0.18 : 0.85,
    casingOpacity: dimmed ? 0.25 : 0.8,
    dashArray: '6 8',
    className: 'trip-leg-line trip-leg-line--upcoming'
  };
}

export function computeMidpointBearingDeg(geometry = []) {
  if (!Array.isArray(geometry) || geometry.length < 2) return 0;
  const midIdx = Math.min(geometry.length - 2, Math.floor((geometry.length - 1) / 2));
  const a = geometry[midIdx];
  const b = geometry[midIdx + 1];
  if (!Array.isArray(a) || !Array.isArray(b)) return 0;
  const dLat = Number(b[0]) - Number(a[0]);
  const dLng = Number(b[1]) - Number(a[1]);
  if (!Number.isFinite(dLat) || !Number.isFinite(dLng) || (dLat === 0 && dLng === 0)) return 0;
  const rad = Math.atan2(-dLat, dLng * 0.982);
  return Math.round(((rad * 180) / Math.PI + 360) % 360);
}
