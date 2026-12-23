// Hit box of each pin kind, in px from the marker's anchor point (the tip of a stop pin,
// the centre of a start/end marker). Sizes include the 1.1 scale of the next stop and the ✓ chip.
export const PIN_BOXES = Object.freeze({
  upcoming: Object.freeze({ l: 15, t: 34, r: 15, b: 4 }),
  next: Object.freeze({ l: 17, t: 38, r: 17, b: 5 }),
  visited: Object.freeze({ l: 15, t: 37, r: 19, b: 4 }),
  anchor: Object.freeze({ l: 14, t: 14, r: 14, b: 14 })
});

export const PIN_GAP = 3;

// Leaflet rounds each marker to whole pixels, so touching boxes need a small tolerance.
const EPSILON = 0.01;

function overlaps(a, b, gap) {
  return (
    a.x - a.box.l < b.x + b.box.r + gap - EPSILON &&
    a.x + a.box.r + gap - EPSILON > b.x - b.box.l &&
    a.y - a.box.t < b.y + b.box.b + gap - EPSILON &&
    a.y + a.box.b + gap - EPSILON > b.y - b.box.t
  );
}

// The closest free spot always lies on the edge of one or two obstacles, so checking those
// edges (plus the pin's own row and column) finds the smallest move without iterating.
function nearestFreeSpot(pin, placed, gap) {
  const xs = [pin.x];
  const ys = [pin.y];
  for (const other of placed) {
    xs.push(other.x + other.box.r + gap + pin.box.l, other.x - other.box.l - gap - pin.box.r);
    ys.push(other.y - other.box.t - gap - pin.box.b, other.y + other.box.b + gap + pin.box.t);
  }
  let best = null;
  let bestDistance = Infinity;
  for (const x of xs) {
    for (const y of ys) {
      const distance = Math.hypot(x - pin.x, y - pin.y);
      if (distance >= bestDistance - EPSILON) continue;
      const spot = { x, y, box: pin.box };
      if (placed.some((other) => overlaps(spot, other, gap))) continue;
      best = spot;
      bestDistance = distance;
    }
  }
  return best;
}

/**
 * Moves pins that would cover each other to the nearest free spot. Pins that touch nothing stay
 * exactly on their coordinate; in a group, earlier entries keep their place and later ones move.
 * Same input, same output: no randomness, so pins do not jump between renders.
 * @param {{x: number, y: number, box: {l: number, t: number, r: number, b: number}}[]} pins
 * @returns {{dx: number, dy: number}[]} whole-pixel offsets, in the same order as `pins`
 */
export function layoutPins(pins = [], gap = PIN_GAP) {
  const offsets = pins.map(() => ({ dx: 0, dy: 0 }));
  const crowded = pins.map((pin, i) => pins.some((other, j) => i !== j && overlaps(pin, other, gap)));
  const placed = pins.filter((_, i) => !crowded[i]);
  pins.forEach((pin, i) => {
    if (!crowded[i]) return;
    const spot = nearestFreeSpot(pin, placed, gap);
    // Round away from the true point, so rounding never eats into the gap.
    const away = (value) => Math.sign(value) * Math.ceil(Math.abs(value) - EPSILON) || 0;
    offsets[i] = { dx: away(spot.x - pin.x), dy: away(spot.y - pin.y) };
    placed.push({ x: pin.x + offsets[i].dx, y: pin.y + offsets[i].dy, box: pin.box });
  });
  return offsets;
}

/** Pixel rectangle that holds every pin after its move; null when there are no pins. */
export function pinsExtent(pins = [], offsets = []) {
  if (pins.length === 0) return null;
  const extent = { l: Infinity, t: Infinity, r: -Infinity, b: -Infinity };
  pins.forEach((pin, i) => {
    const { dx = 0, dy = 0 } = offsets[i] || {};
    extent.l = Math.min(extent.l, pin.x + dx - pin.box.l);
    extent.t = Math.min(extent.t, pin.y + dy - pin.box.t);
    extent.r = Math.max(extent.r, pin.x + dx + pin.box.r);
    extent.b = Math.max(extent.b, pin.y + dy + pin.box.b);
  });
  return extent;
}
