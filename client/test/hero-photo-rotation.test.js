import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { heroPhotoPool as pool } from '../src/data/heroPhotoPool.js';
import { drawHeroPhotos } from '../src/lib/heroPhotoRotation.js';
import { normalizePlace, resolvePlacePhotos } from '../src/lib/placeDetail.js';

const publicDir = new URL('../public/', import.meta.url);

export function assertValidHeroPool(entries, catalog) {
  assert.equal(entries.length, 50);
  assert.ok(JSON.stringify(entries).length <= 30_000);
  assert.equal(new Set(entries.map(photo => photo.name_vi)).size, 50);
  assert.equal(new Set(entries.map(photo => photo.photo_url)).size, 50);

  const counts = new Map();
  for (const [i, photo] of entries.entries()) {
    const original = catalog.find(place => place.name_vi === photo.name_vi && place.district === photo.district);
    assert.ok(original, `missing catalog place for ${photo.name_vi}`);
    assert.equal(photo.no, i + 1);
    assert.match(photo.photo_url, /^(?:https:\/\/lh3\.googleusercontent\.com\/|\/images\/places\/)/);
    if (original.photo_urls.length > 0) {
      assert.ok(original.photo_urls.includes(photo.photo_url));
    } else {
      // Vòng 2 mục 4: never substitute another place's self-hosted photo next to this place's name;
      // keep the place's own previous Google link and let UI onError rotate away if broken.
      assert.match(photo.photo_url, /^https:\/\/lh3\.googleusercontent\.com\//);
    }
    if (photo.photo_url.startsWith('/images/places/')) {
      assert.ok(existsSync(new URL(photo.photo_url.slice(1), publicDir)));
    }
    const place = normalizePlace({ ...photo, name: photo.name_en });
    assert.equal(resolvePlacePhotos(place)[0].url, photo.photo_url);
    assert.equal(place.address, original.address);
    assert.equal(place.nameVi, original.name_vi);
    assert.equal(resolvePlacePhotos(place).length, 1);
    assert.ok(!Object.hasOwn(photo, 'source_url'));
    counts.set(photo.group, (counts.get(photo.group) || 0) + 1);
  }
  assert.deepEqual([...counts.values()], [10, 10, 10, 10, 10]);
}

function seededRandom(seed) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

test('review numbers, hero URLs and drawer seeds correspond to 50 distinct catalog places', () => {
  const catalog = JSON.parse(readFileSync(new URL('../../server/app/db/places_catalog.json', import.meta.url)));
  assertValidHeroPool(pool, catalog);
  const simulatedCatalog = structuredClone(catalog);
  const simulatedPool = structuredClone(pool);
  const firstHero = simulatedCatalog.find(
    place => place.name_vi === simulatedPool[0].name_vi && place.district === simulatedPool[0].district
  );
  firstHero.photo_urls = [];
  // Keeping the place's own old Google link is valid:
  assertValidHeroPool(simulatedPool, simulatedCatalog);
  // Borrowing another place's self-hosted photo must be rejected:
  simulatedPool[0].photo_url = simulatedPool[20].photo_url;
  assert.throws(() => assertValidHeroPool(simulatedPool, simulatedCatalog));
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
