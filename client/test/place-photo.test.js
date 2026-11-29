import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mergePlace,
  normalizePlace,
  photoCreditText,
  resolvePlacePhoto
} from '../src/lib/placeDetail.js';
import { translations } from '../src/i18n/translations.js';

test('normalizePlace: normalizes photo, sourceUrl, verifiedAt and defaults to null on empty input', () => {
  const empty = normalizePlace(null);
  assert.equal(empty.photo, null);
  assert.equal(empty.sourceUrl, null);
  assert.equal(empty.verifiedAt, null);

  const fromBackend = normalizePlace({
    id: 'p-cbt',
    name: 'Ben Thanh Market',
    name_vi: 'Chợ Bến Thành',
    photo_url: '/images/places/cho-ben-thanh.webp',
    photo: {
      url: '/images/places/cho-ben-thanh.webp',
      source: 'Google Maps',
      source_url: 'https://www.google.com/maps/place/Ben+Thanh+Market'
    },
    source_url: 'https://www.google.com/maps/place/Ben+Thanh+Market',
    verified_at: '2026-11-27'
  });

  assert.deepEqual(fromBackend.photo, {
    url: '/images/places/cho-ben-thanh.webp',
    source: 'Google Maps',
    sourceUrl: 'https://www.google.com/maps/place/Ben+Thanh+Market'
  });
  assert.equal(fromBackend.sourceUrl, 'https://www.google.com/maps/place/Ben+Thanh+Market');
  assert.equal(fromBackend.verifiedAt, '2026-11-27');

  // Round-trip already-normalized object and default photo.source when omitted
  const defaulted = normalizePlace({
    name: 'Test Place',
    photo: { url: '/images/places/test.webp' },
    sourceUrl: 'https://www.google.com/maps/place/Test',
    verifiedAt: '2026-11-27'
  });
  assert.deepEqual(defaulted.photo, {
    url: '/images/places/test.webp',
    source: 'Google Maps',
    sourceUrl: null
  });
  assert.equal(defaulted.sourceUrl, 'https://www.google.com/maps/place/Test');
  assert.equal(defaulted.verifiedAt, '2026-11-27');

  // Invalid photo object (missing url) normalizes to null
  const invalidPhoto = normalizePlace({ name: 'No Url', photo: { source: 'Google Maps' } });
  assert.equal(invalidPhoto.photo, null);
});

test('mergePlace: detail photo, sourceUrl, and verifiedAt override seed only when non-null', () => {
  const seed = {
    id: 'p-1',
    name: 'Chợ Bến Thành',
    photo: {
      url: '/images/places/seed.webp',
      source: 'Google Maps',
      source_url: 'https://www.google.com/maps/place/Seed'
    },
    source_url: 'https://www.google.com/maps/place/Seed',
    verified_at: '2026-11-20'
  };

  // Non-null fields in detail override seed
  const overridden = mergePlace(seed, {
    id: 'p-1',
    photo: {
      url: '/images/places/cho-ben-thanh.webp',
      source: 'Google Maps',
      source_url: 'https://www.google.com/maps/place/Detail'
    },
    source_url: 'https://www.google.com/maps/place/Detail',
    verified_at: '2026-11-27'
  });
  assert.deepEqual(overridden.photo, {
    url: '/images/places/cho-ben-thanh.webp',
    source: 'Google Maps',
    sourceUrl: 'https://www.google.com/maps/place/Detail'
  });
  assert.equal(overridden.sourceUrl, 'https://www.google.com/maps/place/Detail');
  assert.equal(overridden.verifiedAt, '2026-11-27');

  // Null / omitted fields in detail keep seed values
  const preserved = mergePlace(seed, {
    id: 'p-1',
    photo: null,
    source_url: null,
    verified_at: null
  });
  assert.deepEqual(preserved.photo, {
    url: '/images/places/seed.webp',
    source: 'Google Maps',
    sourceUrl: 'https://www.google.com/maps/place/Seed'
  });
  assert.equal(preserved.sourceUrl, 'https://www.google.com/maps/place/Seed');
  assert.equal(preserved.verifiedAt, '2026-11-20');
});

test('photoCreditText: formats credit for vi and en, uses custom source, returns empty for null', () => {
  const photo = {
    url: '/images/places/cho-ben-thanh.webp',
    source: 'Google Maps',
    sourceUrl: 'https://www.google.com/maps/place/Ben+Thanh+Market'
  };

  assert.equal(photoCreditText(photo, 'vi'), 'Ảnh: Google Maps');
  assert.equal(photoCreditText(photo, 'en'), 'Photo: Google Maps');
  assert.equal(photoCreditText({ url: '/images/places/x.webp' }, 'vi'), 'Ảnh: Google Maps');
  assert.equal(photoCreditText({ url: '/images/places/x.webp' }, 'en'), 'Photo: Google Maps');
  assert.equal(photoCreditText({ url: '/images/places/x.webp', source: 'Wikimedia' }, 'vi'), 'Ảnh: Wikimedia');
  assert.equal(photoCreditText({ url: '/images/places/x.webp', source: 'Wikimedia' }, 'en'), 'Photo: Wikimedia');
  assert.equal(photoCreditText(null, 'vi'), '');
  assert.equal(photoCreditText(undefined, 'en'), '');
});

test('resolvePlacePhoto: prefers photo.url, allows non-generic photoUrl without credit, rejects stock/generic', () => {
  // 1. Verified photo object takes priority
  const withPhoto = normalizePlace({
    name: 'Chợ Bến Thành',
    photo_url: 'https://images.unsplash.com/photo-1583417319070',
    photo: {
      url: '/images/places/cho-ben-thanh.webp',
      source: 'Google Maps',
      source_url: 'https://www.google.com/maps/place/Ben+Thanh+Market'
    }
  });
  assert.deepEqual(resolvePlacePhoto(withPhoto), {
    url: '/images/places/cho-ben-thanh.webp',
    credit: true
  });

  // 2. Unsplash URL without photo object -> null (never shows stock photo)
  const unsplashOnly = normalizePlace({
    name: 'Unsplash Spot',
    photo: null,
    photo_url: 'https://images.unsplash.com/photo-1583417319070?w=800'
  });
  assert.equal(resolvePlacePhoto(unsplashOnly), null);

  // 3. Generic illustration photo -> null
  for (const genericPath of [
    '/images/pho.png',
    '/images/banh-mi.png?v=1',
    '/images/cafe.jpg',
    '/images/coffee.jpg',
    '/images/saigon-river.jpg'
  ]) {
    const genericPlace = normalizePlace({ name: 'Generic', photo: null, photo_url: genericPath });
    assert.equal(resolvePlacePhoto(genericPlace), null);
  }

  // 4. Local non-generic photo without photo object -> { url, credit: false }
  const localPhoto = normalizePlace({
    name: 'Local Place',
    photo: null,
    photo_url: '/images/places/x.webp'
  });
  assert.deepEqual(resolvePlacePhoto(localPhoto), {
    url: '/images/places/x.webp',
    credit: false
  });

  // 5. Missing photo / null place -> null
  assert.equal(resolvePlacePhoto(normalizePlace({ name: 'No Photo' })), null);
  assert.equal(resolvePlacePhoto(null), null);
});

test('i18n: place.noPhoto and place.viewOnGoogleMaps exist with expected labels in vi and en', () => {
  assert.equal(translations.vi['place.noPhoto'], 'Chưa có ảnh');
  assert.equal(translations.en['place.noPhoto'], 'No photo yet');
  assert.equal(translations.vi['place.viewOnGoogleMaps'], 'Xem trên Google Maps');
  assert.equal(translations.en['place.viewOnGoogleMaps'], 'View on Google Maps');
});
