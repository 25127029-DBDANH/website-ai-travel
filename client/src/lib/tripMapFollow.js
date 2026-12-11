import { buildRouteTrack } from '../components/landing/dayRouteMapLogic.js';

// A request for overview belongs to the selected day only.
export function tripMapMode(mobile, track, activeDay, overviewDay) {
  if (!mobile || !track) return null;
  return activeDay === overviewDay ? 'overview' : 'follow';
}

export function buildFollowTrack(route, coordinates, project) {
  if (!Array.isArray(route?.legs) || coordinates.length < 2 ||
      route.legs.length !== coordinates.length - 1 || coordinates.some(point => !point)) return null;

  if (route.legs.some(leg => !Array.isArray(leg?.geometry) || leg.geometry.length < 2)) return null;

  // fetchDayRoute validates street geometry. Connect the snapped street ends to the actual pins.
  const lines = route.legs.map(({ geometry }, i) =>
    [coordinates[i], ...geometry, coordinates[i + 1]].map(project));
  const track = buildRouteTrack(lines);
  if (!track.totalLength) return null;

  // Turns take time in the demo's vehicle model. Anchor each stop to its phase time, not distance.
  const cursors = [0];
  let phaseIndex = 0;
  for (let leg = 0; leg < lines.length; leg++) {
    while (phaseIndex < track.phases.length && track.phases[phaseIndex].segment.legIndex === leg) {
      phaseIndex++;
    }
    cursors.push(track.phases[phaseIndex]?.begin ?? track.duration);
  }
  return { track, cursors };
}

// Offsets are card centres in scroll coordinates. The first and last positions stay reachable
// even when a card cannot be centred at the edges of the timeline.
export function timelineCursor(offsets, cursors, scrollTop, reduced) {
  if (!offsets.length || scrollTop <= 0) return cursors[0];
  const lastCursor = cursors[cursors.length - 1];
  if (scrollTop >= offsets[offsets.length - 1]) return lastCursor;
  const next = offsets.findIndex(offset => offset >= scrollTop);
  if (next === -1) return lastCursor;
  if (next === 0) return cursors[0];
  const fraction = (scrollTop - offsets[next - 1]) / (offsets[next] - offsets[next - 1]);
  if (reduced) return cursors[fraction < 0.5 ? next - 1 : next];
  return cursors[next - 1] + fraction * (cursors[next] - cursors[next - 1]);
}
