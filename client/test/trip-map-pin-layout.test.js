import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { layoutPins, PIN_BOXES, PIN_GAP, pinsExtent } from '../src/lib/tripMapPinLayout.js';
import { legBadgeLabel } from '../src/lib/tripMapRouteStyle.js';

const pin = (x, y, kind = 'upcoming') => ({ x, y, box: PIN_BOXES[kind] });
const STILL = { dx: 0, dy: 0 };

// Independent check: gap between two drawn boxes on the axis that separates them.
function gapBetween(a, b) {
  const horizontal = Math.max(b.x - b.box.l - (a.x + a.box.r), a.x - a.box.l - (b.x + b.box.r));
  const vertical = Math.max(b.y - b.box.t - (a.y + a.box.b), a.y - a.box.t - (b.y + b.box.b));
  return Math.max(horizontal, vertical);
}

function assertSeparated(pins) {
  const offsets = layoutPins(pins);
  const drawn = pins.map((p, i) => ({ ...p, x: p.x + offsets[i].dx, y: p.y + offsets[i].dy }));
  for (let i = 0; i < drawn.length; i += 1) {
    for (let j = i + 1; j < drawn.length; j += 1) {
      const gap = gapBetween(drawn[i], drawn[j]);
      // Offsets are whole pixels, so one may round up to 1px into the 3px gap.
      assert.ok(gap >= PIN_GAP - 1.02, `pins ${i} and ${j} are only ${gap.toFixed(2)}px apart`);
    }
  }
  return offsets;
}

test('pins with room around them stay exactly on their coordinate', () => {
  assert.deepEqual(layoutPins([pin(0, 0), pin(100, 0), pin(0, 90)]), [STILL, STILL, STILL]);
  assert.deepEqual(layoutPins([pin(5, 5)]), [STILL]);
  assert.deepEqual(layoutPins([]), []);
});

test('two stops on the same coordinate sit side by side and only the second one moves', () => {
  assert.deepEqual(assertSeparated([pin(50, 50), pin(50, 50)]), [STILL, { dx: 33, dy: 0 }]);
});

test('three stops on one coordinate keep the first in the middle', () => {
  assert.deepEqual(assertSeparated([pin(0, 0), pin(0, 0), pin(0, 0)]), [STILL, { dx: 33, dy: 0 }, { dx: -33, dy: 0 }]);
});

test('a stop at the start point moves and the start marker does not', () => {
  const [start, stop] = assertSeparated([pin(0, 0, 'anchor'), pin(0, 0, 'next')]);
  assert.deepEqual(start, STILL);
  assert.ok(stop.dx || stop.dy);
});

test('a pin outside the crowd is never pushed by it', () => {
  // The free pin is where the second twin would otherwise go.
  const offsets = assertSeparated([pin(0, 0), pin(0, 0), pin(45, 0)]);
  assert.deepEqual(offsets[2], STILL);
});

test('every mix of kinds and distances is separated, and the result is stable', () => {
  const kinds = Object.keys(PIN_BOXES);
  let seed = 7;
  const random = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  for (let round = 0; round < 300; round += 1) {
    const spread = [0, 8, 40, 160][round % 4];
    const pins = Array.from({ length: 2 + (round % 11) }, () =>
      pin(random() * spread, random() * spread, kinds[Math.floor(random() * kinds.length)]));
    const offsets = assertSeparated(pins);
    assert.deepEqual(layoutPins(pins), offsets);
  }
});

test('pinsExtent covers moved pins, so the first view does not cut them off', () => {
  const pins = [pin(0, 0), pin(0, 0)];
  assert.deepEqual(pinsExtent(pins, layoutPins(pins)), { l: -15, t: -34, r: 48, b: 4 });
  assert.equal(pinsExtent([], []), null);
});

test('leg label is the same text on the map and in the itinerary list', () => {
  assert.equal(legBadgeLabel('completed', 2), '✓2');
  assert.equal(legBadgeLabel('next', 2), '2');
  assert.equal(legBadgeLabel('upcoming', 3), '3');
  const read = (name) => readFileSync(new URL(`../src/components/itinerary/${name}`, import.meta.url), 'utf8');
  assert.equal(read('ItineraryPanel.jsx').match(/legBadgeLabel\(/g).length, 2);
  assert.match(read('TripMap.jsx'), /legBadgeLabel\(/);
  assert.doesNotMatch(read('ItineraryPanel.jsx'), /`[→✓]\$\{/, 'leg labels must come from legBadgeLabel');
});

test('moved pins only glide when the user allows motion', () => {
  const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
  const outside = css.replace(/@media \(prefers-reduced-motion: no-preference\) \{[\s\S]*?\n\}/g, '');
  assert.doesNotMatch(outside, /transition:[^;]*\btranslate\b/);
  assert.match(css, /\.trip-map-leaflet \.trip-map-marker \{\s*transition: translate 250ms/);
});
