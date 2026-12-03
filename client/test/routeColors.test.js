import assert from 'node:assert/strict';
import test from 'node:test';
import { LEG_COLORS, legColor } from '../src/lib/routeColors.js';

function luminance(hex) {
  const channels = hex.slice(1).match(/../g).map(pair => parseInt(pair, 16) / 255)
    .map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
}

test('six distinct leg colors repeat in order', () => {
  assert.equal(LEG_COLORS.length, 6);
  assert.equal(new Set(LEG_COLORS.map(entry => entry.color)).size, 6);
  LEG_COLORS.forEach(({ color }, i) => {
    assert.equal(legColor(i), color);
    assert.equal(legColor(i + 6), color);
  });
});

test('leg colors contrast with map tiles and white badge text', () => {
  for (const { color } of LEG_COLORS) {
    const base = luminance(color) + 0.05;
    assert.ok((luminance('#f5f3ee') + 0.05) / base >= 3, color);
    assert.ok(1.05 / base >= 4.5, color);
  }
});
