import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { translations } from '../src/i18n/translations.js';
import { flapSequence, formatCatalogHeading } from '../src/components/landing/catalogBoard.js';

test('catalog heading follows the supplied total, district count and locale', () => {
  const translate = lang => (key, values = {}) =>
    translations[lang][key].replace(/\{(\w+)\}/g, (_, name) => values[name]);
  for (const [totalPlaces, districts, expected] of [
    [0, [], '0 verified places across 0 districts'],
    [1, ['A'], '1 verified place across 1 district'],
    [37, ['A', 'B'], '37 verified places across 2 districts']
  ]) {
    assert.equal(formatCatalogHeading(translate('en'), { totalPlaces, districts }), expected);
  }
  assert.equal(formatCatalogHeading(translate('vi'), { totalPlaces: 11, districts: ['A'] }),
    '11 địa điểm đã kiểm chứng ở 1 quận');
});

test('flap frames preserve width and settle on the supplied digits', () => {
  assert.deepEqual(flapSequence(102), ['091', '102']);
  assert.deepEqual(flapSequence(0), ['9', '0']);
});

test('catalog board has no baked-in snapshot count', () => {
  for (const file of ['ZonesSection.jsx', 'catalogBoard.js']) {
    const source = readFileSync(new URL('../src/components/landing/' + file, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /443/);
  }
  for (const locale of Object.values(translations)) assert.doesNotMatch(locale['landing.zones.summary'], /443/);
});
