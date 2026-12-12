import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  computePolylinePixelLength,
  getLegVisualStyle,
  getStopPinTone,
  ROUTE_STATE_COLORS,
  STOP_PIN_TONES
} from '../src/lib/tripMapRouteStyle.js';
import { translations } from '../src/i18n/translations.js';
import ja from '../src/i18n/locales/ja.js';
import ko from '../src/i18n/locales/ko.js';
import zh from '../src/i18n/locales/zh.js';

const readText = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');

function hexToRgb(hex) {
  const clean = hex.replace('#', '');
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16)
  ];
}

function relativeLuminance([r, g, b]) {
  const linear = (channel) => {
    const s = channel / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

function contrastRatio(hexA, hexB) {
  const lumA = relativeLuminance(hexToRgb(hexA));
  const lumB = relativeLuminance(hexToRgb(hexB));
  const [hi, lo] = lumA >= lumB ? [lumA, lumB] : [lumB, lumA];
  return (hi + 0.05) / (lo + 0.05);
}

test('all stop pin tones, route leg badge backgrounds, check badge, and rush chip achieve >= 4.5:1 contrast with white text', () => {
  const white = '#FFFFFF';
  const surfaces = [
    ...Object.entries(STOP_PIN_TONES).map(([k, hex]) => [`pin:${k}`, hex]),
    ['route:completed', ROUTE_STATE_COLORS.completed],
    ['route:next', ROUTE_STATE_COLORS.next],
    ['route:upcoming', ROUTE_STATE_COLORS.upcoming],
    ['rushChip:bg-amber-800', '#92400E']
  ];

  for (const [label, hex] of surfaces) {
    const ratio = contrastRatio(hex, white);
    assert.ok(
      ratio >= 4.5,
      `${label} (${hex}) contrast against white is ${ratio.toFixed(2)}:1 (< 4.5:1 WCAG AA)`
    );
  }

  assert.equal(getStopPinTone('visited'), '#1F5E4D');
  assert.equal(getStopPinTone('next'), '#C0392B');
  assert.equal(getStopPinTone('upcoming'), '#1D1915');
});

test('trip-dash-flow stroke-dashoffset divides cleanly into every animated leg dash cycle and only animates next under no-preference', () => {
  const css = readText('../src/styles.css');
  const keyframeMatch = css.match(
    /@keyframes\s+trip-dash-flow\s*\{[\s\S]*?from\s*\{[\s\S]*?stroke-dashoffset:\s*(\d+)/
  );
  assert.ok(keyframeMatch, 'trip-dash-flow keyframe must declare a numeric from stroke-dashoffset');
  const offset = Number(keyframeMatch[1]);
  assert.ok(offset > 0, 'trip-dash-flow stroke-dashoffset must be positive');

  const statuses = ['completed', 'next', 'upcoming'];
  const animated = statuses
    .map((status) => ({ status, style: getLegVisualStyle(status) }))
    .filter(({ style }) => style.className.includes('trip-leg-line--animated'));

  assert.deepEqual(
    animated.map(({ status }) => status),
    ['next'],
    'only the active next leg may animate'
  );

  for (const { status, style } of animated) {
    assert.ok(style.dashArray, `animated leg ${status} must define dashArray`);
    const cycle = style.dashArray
      .trim()
      .split(/[\s,]+/)
      .map(Number)
      .reduce((sum, n) => sum + n, 0);
    assert.equal(
      offset % cycle,
      0,
      `trip-dash-flow offset (${offset}) must be a multiple of ${status} dash cycle (${cycle})`
    );
  }

  assert.match(
    css,
    /@media\s*\(prefers-reduced-motion:\s*no-preference\)\s*\{[\s\S]*?trip-leg-line--animated[\s\S]*?animation:\s*trip-dash-flow/,
    'trip-dash-flow animation must be guarded by @media (prefers-reduced-motion: no-preference)'
  );
});

test('TripMap has no hardcoded Vietnamese pin strings, wires popup detail via popupopen, and keeps no duplicate region role', () => {
  const mapSrc = readText('../src/components/itinerary/TripMap.jsx');
  assert.equal(mapSrc.includes("'Chặng '"), false, 'hardcoded Vietnamese "Chặng " found in TripMap.jsx');
  assert.equal(mapSrc.includes('`Chặng '), false, 'hardcoded Vietnamese template "Chặng " found in TripMap.jsx');
  assert.equal(mapSrc.includes('Đã đi qua'), false, 'hardcoded Vietnamese "Đã đi qua" found in TripMap.jsx');
  assert.equal(/\bonclick\s*=/.test(mapSrc), false, 'inline onclick attribute forbidden in TripMap.jsx');
  assert.match(mapSrc, /marker\.on\('popupopen'/);
  assert.doesNotMatch(
    mapSrc,
    /<div[^>]*ref=\{containerRef\}[^>]*role="region"/,
    'inner Leaflet container must not duplicate role="region"'
  );
  assert.doesNotMatch(mapSrc, /#059669/, 'legacy low-contrast #059669 must not remain in TripMap.jsx');
});

test('computePolylinePixelLength measures total rendered polyline length for H8 loopback legs', () => {
  // Endpoints only 9px apart, but U-turn road loop is 180px long on screen
  const uTurn = [
    { x: 100, y: 100 },
    { x: 100, y: 185 },
    { x: 109, y: 185 },
    { x: 109, y: 100 }
  ];
  const len = computePolylinePixelLength(uTurn);
  assert.ok(len >= 170, `expected U-turn length >= 170px, got ${len}`);

  const tiny = [
    { x: 10, y: 10 },
    { x: 24, y: 10 }
  ];
  assert.equal(computePolylinePixelLength(tiny), 14);
});

test('all 5 locales satisfy WCAG 2.5.3 on map fit button, translate viewDetail, and fix VI legendUpcoming', () => {
  const dicts = {
    en: translations.en,
    vi: translations.vi,
    ja,
    ko,
    zh
  };

  assert.equal(translations.vi['itinerary.map.legendUpcoming'], 'Chặng sắp tới');
  for (const [locale, dict] of Object.entries(dicts)) {
    const shortLabel = dict['itinerary.map.fitShort'];
    const ariaLabel = dict['itinerary.map.fitAllAria'];
    assert.ok(shortLabel, `${locale}: missing itinerary.map.fitShort`);
    assert.ok(ariaLabel, `${locale}: missing itinerary.map.fitAllAria`);
    assert.ok(
      ariaLabel.toLowerCase().includes(shortLabel.toLowerCase()),
      `${locale}: fitAllAria ("${ariaLabel}") must include visible fitShort ("${shortLabel}") per WCAG 2.5.3`
    );
    assert.ok(
      dict['itinerary.map.viewDetail'] && dict['itinerary.map.viewDetail'].trim().length > 0,
      `${locale}: missing itinerary.map.viewDetail`
    );
  }
});
