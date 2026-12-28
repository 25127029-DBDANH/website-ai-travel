import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { heroPhotoPool as pool } from '../src/data/heroPhotoPool.js';
import { drawHeroPhotos } from '../src/lib/heroPhotoRotation.js';
import { normalizePlace, resolvePlacePhotos } from '../src/lib/placeDetail.js';

function seededRandom(seed) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

test('review numbers, hero URLs and drawer seeds correspond to 50 distinct catalog places', () => {
  const catalog = JSON.parse(readFileSync(new URL('../../server/app/db/places_catalog.json', import.meta.url)));
  assert.equal(pool.length, 50);
  assert.ok(JSON.stringify(pool).length <= 30_000);
  assert.equal(new Set(pool.map(photo => photo.name_vi)).size, 50);
  assert.equal(new Set(pool.map(photo => photo.photo_url)).size, 50);
  const counts = new Map();
  for (const [i, photo] of pool.entries()) {
    const original = catalog.find(place => place.name_vi === photo.name_vi && place.district === photo.district);
    assert.equal(photo.no, i + 1);
    assert.match(photo.photo_url, /^(?:https:\/\/|\/images\/places\/)/);
    assert.ok(original.photo_urls.includes(photo.photo_url));
    const place = normalizePlace({ ...photo, name: photo.name_en });
    assert.equal(resolvePlacePhotos(place)[0].url, photo.photo_url);
    assert.equal(place.address, original.address);
    assert.equal(place.nameVi, original.name_vi);
    assert.equal(resolvePlacePhotos(place).length, 1);
    assert.ok(!Object.hasOwn(photo, 'source_url'));
    counts.set(photo.group, (counts.get(photo.group) || 0) + 1);
  }
  assert.deepEqual([...counts.values()], [10, 10, 10, 10, 10]);
});

test('each round covers all usable photos once even when a batch crosses the boundary', () => {
  for (let seed = 1; seed <= 50; seed++) {
    const random = seededRandom(seed);
    const failed = new Set(seed % 2 ? [] : [4, 6, 8]);
    let seen = new Set();
    let active = [];
    const sequence = [];
    const roundSize = pool.length - failed.size;
    for (let turn = 0; turn < 40; turn++) {
      const result = drawHeroPhotos(pool, { seen, failed, active, random });
      const numbers = result.photos.map(photo => photo.no);
      assert.equal(new Set(numbers).size, 4);
      assert.ok(numbers.every(no => !failed.has(no) && !active.some(photo => photo.no === no)));
      if (turn === 0) assert.equal(new Set(result.photos.map(photo => photo.group)).size, 4);
      sequence.push(...numbers);
      seen = result.seen;
      active = result.photos;
    }
    for (let i = 0; i < sequence.length; i += roundSize) {
      const round = sequence.slice(i, i + roundSize);
      assert.equal(new Set(round).size, round.length);
    }
  }
});

test('replace a failed preload with a new group and finish when no alternatives work', () => {
  const random = seededRandom(122);
  const initial = drawHeroPhotos(pool, { random });
  const [broken, ...ready] = initial.photos;
  const { photos } = drawHeroPhotos(pool, { seen: initial.seen, ready, failed: new Set([broken.no]), random });
  assert.equal(photos.length, 1);
  assert.notEqual(photos[0].no, broken.no);
  assert.equal(new Set([...ready, ...photos].map(photo => photo.group)).size, 4);
  assert.deepEqual(drawHeroPhotos(pool, { failed: new Set(pool.map(photo => photo.no)) }).photos, []);
  assert.deepEqual(drawHeroPhotos(ready, { active: ready }).photos, []);
});
