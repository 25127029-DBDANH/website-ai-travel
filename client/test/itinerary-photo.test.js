import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearCatalogPhotoCache,
  hasRealPhoto,
  loadCatalogPlace,
  sizedPhotoUrl,
  stopPhotoCandidates,
  thumbnailSrcSet
} from '../src/lib/itineraryPhoto.js';

const LH3 = 'https://lh3.googleusercontent.com/gps-cs-s/ABC123=w800-h600-k-no';
const LH3_B = 'https://lh3.googleusercontent.com/grass-cs/XYZ789=w800-h600-k-no';

test('sizedPhotoUrl: rewrites the Google photo size suffix, leaves other hosts alone', () => {
  assert.equal(sizedPhotoUrl(LH3, 240, 180), 'https://lh3.googleusercontent.com/gps-cs-s/ABC123=w240-h180-k-no');
  assert.equal(
    sizedPhotoUrl('https://lh3.googleusercontent.com/p/AF1Qip=s1600-w800', 480, 360),
    'https://lh3.googleusercontent.com/p/AF1Qip=w480-h360-k-no'
  );
  assert.equal(
    sizedPhotoUrl('https://lh3.googleusercontent.com/p/AF1Qip', 240),
    'https://lh3.googleusercontent.com/p/AF1Qip=w240-h180-k-no'
  );
  assert.equal(sizedPhotoUrl('/images/pho.png', 240, 180), '/images/pho.png');
  assert.equal(sizedPhotoUrl('https://evil.example/lh3.googleusercontent.com/x=w800', 240, 180),
    'https://evil.example/lh3.googleusercontent.com/x=w800');
  assert.equal(sizedPhotoUrl('', 240, 180), null);
});

test('thumbnailSrcSet: 240/480/800 widths for Google photos, null otherwise', () => {
  assert.equal(
    thumbnailSrcSet(LH3),
    [
      'https://lh3.googleusercontent.com/gps-cs-s/ABC123=w240-h180-k-no 240w',
      'https://lh3.googleusercontent.com/gps-cs-s/ABC123=w480-h360-k-no 480w',
      'https://lh3.googleusercontent.com/gps-cs-s/ABC123=w800-h600-k-no 800w'
    ].join(', ')
  );
  assert.equal(thumbnailSrcSet('/images/cafe.jpg'), null);
});

test('stopPhotoCandidates: real photos first, catalog after the snapshot, generic placeholders last, de-duplicated by size', () => {
  const item = {
    photo_url: '/images/pho.png',
    photos: [{ url: LH3 }, { url: LH3.replace('w800-h600', 'w400-h300') }]
  };
  const catalog = { photos: [{ url: LH3_B }], photo_url: LH3_B };
  assert.deepEqual(stopPhotoCandidates(item, catalog), [LH3, LH3_B, '/images/pho.png']);
  assert.deepEqual(stopPhotoCandidates({ photo_url: '' }, null), []);
  assert.deepEqual(stopPhotoCandidates(null), []);
});

test('stopPhotoCandidates: never includes the check-in photo (callers keep that branch)', () => {
  const urls = stopPhotoCandidates({ photo_url: LH3, checkin_photo: 'data:image/png;base64,AAAA' });
  assert.deepEqual(urls, [LH3]);
});

test('regression T-144: broken snapshot photo_url falls through to the catalog photo', () => {
  const broken = 'https://images.unsplash.com/photo-1543652437-a594f1d2b7b6?w=800&q=80';
  const item = { place_id: 'p1', place_name: 'Chợ Bến Thành', photo_url: broken };
  const failed = new Set([broken]);
  // Snapshot failed and nothing else is known: the card must ask the catalog.
  assert.equal(hasRealPhoto(stopPhotoCandidates(item), failed), false);
  const withCatalog = stopPhotoCandidates(item, { photos: [{ url: LH3 }] });
  assert.equal(withCatalog.find((url) => !failed.has(url)), LH3);
});

test('loadCatalogPlace: one request per place, 404 by id falls back to exact name search', async () => {
  clearCatalogPhotoCache();
  const calls = [];
  const client = {
    getPlaceDetail: async (id) => {
      calls.push(['detail', id]);
      const error = new Error('not found');
      error.status = 404;
      throw error;
    },
    searchPlaces: async ({ q }) => {
      calls.push(['search', q]);
      return { results: [{ name_vi: 'Chợ Bình Tây' }, { name_vi: 'Chợ Bến Thành', photos: [{ url: LH3 }] }] };
    }
  };
  const item = { place_id: 'old-id', place_name: 'Cho Ben Thanh' };
  const [a, b] = await Promise.all([loadCatalogPlace(item, client), loadCatalogPlace(item, client)]);
  assert.equal(a, b);
  assert.equal(a.name_vi, 'Chợ Bến Thành');
  assert.deepEqual(calls, [['detail', 'old-id'], ['search', 'Cho Ben Thanh']]);
  await loadCatalogPlace(item, client);
  assert.equal(calls.length, 2);
});

test('loadCatalogPlace: network errors resolve null and are retried later', async () => {
  clearCatalogPhotoCache();
  let attempts = 0;
  const client = {
    getPlaceDetail: async () => {
      attempts += 1;
      throw new Error('offline');
    },
    searchPlaces: async () => ({ results: [] })
  };
  assert.equal(await loadCatalogPlace({ place_id: 'p9' }, client), null);
  assert.equal(await loadCatalogPlace({ place_id: 'p9' }, client), null);
  assert.equal(attempts, 2);
  assert.equal(await loadCatalogPlace({}, client), null);
});
