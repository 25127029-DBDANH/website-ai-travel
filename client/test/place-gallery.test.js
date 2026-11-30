import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildSlideMeta,
  clampSlideIndex,
  mergePlace,
  nextSlideIndex,
  normalizePhotos,
  normalizePlace,
  prevSlideIndex,
  resolveGalleryKeyAction,
  resolvePlacePhotos
} from '../src/lib/placeDetail.js';
import { translations } from '../src/i18n/translations.js';

function makeT(lang) {
  return (key, values = {}) => {
    const template = translations[lang]?.[key] ?? translations.en[key] ?? key;
    return template.replace(/\{(\w+)\}/g, (match, name) =>
      values[name] === undefined ? match : String(values[name])
    );
  };
}

test('normalizePhotos & normalizePlace: normalizes 3-4 photos, filters invalid/generic, dedupes by url', () => {
  const empty = normalizePlace(null);
  assert.deepEqual(empty.photos, []);

  const place = normalizePlace({
    id: 'p-cbt',
    name: 'Ben Thanh Market',
    name_vi: 'Chợ Bến Thành',
    photo: {
      url: '/images/places/cbt-1.webp',
      source: 'Google Maps',
      source_url: 'https://www.google.com/maps/place/Ben+Thanh+Market'
    },
    photos: [
      {
        url: '/images/places/cbt-1.webp',
        source: 'Google Maps',
        source_url: 'https://www.google.com/maps/place/Ben+Thanh+Market'
      },
      {
        url: '/images/places/cbt-1.webp',
        source: 'Duplicate Source'
      },
      { url: '' },
      null,
      { url: 'https://images.unsplash.com/photo-1583417319070?w=800', source: 'Unsplash' },
      { url: '/images/pho.png', source: 'Generic' },
      {
        url: '/images/places/cbt-2.webp',
        sourceUrl: 'https://www.google.com/maps/place/Ben+Thanh+Market/2'
      },
      {
        url: '/images/places/cbt-3.webp',
        source: 'Wikimedia',
        source_url: 'https://commons.wikimedia.org/wiki/File:CBT.jpg'
      },
      {
        url: '/images/places/cbt-4.webp'
      }
    ]
  });

  assert.equal(place.photos.length, 4);
  assert.deepEqual(place.photos, [
    {
      url: '/images/places/cbt-1.webp',
      source: 'Google Maps',
      sourceUrl: 'https://www.google.com/maps/place/Ben+Thanh+Market'
    },
    {
      url: '/images/places/cbt-2.webp',
      source: 'Google Maps',
      sourceUrl: 'https://www.google.com/maps/place/Ben+Thanh+Market/2'
    },
    {
      url: '/images/places/cbt-3.webp',
      source: 'Wikimedia',
      sourceUrl: 'https://commons.wikimedia.org/wiki/File:CBT.jpg'
    },
    {
      url: '/images/places/cbt-4.webp',
      source: 'Google Maps',
      sourceUrl: null
    }
  ]);

  // Falls back to single valid photo when raw.photos is missing/empty
  const legacy = normalizePlace({
    name: 'Nhà thờ Đức Bà',
    photo: {
      url: '/images/places/ntdb.webp',
      source: 'Google Maps',
      source_url: 'https://www.google.com/maps/place/Notre+Dame'
    }
  });
  assert.deepEqual(legacy.photos, [
    {
      url: '/images/places/ntdb.webp',
      source: 'Google Maps',
      sourceUrl: 'https://www.google.com/maps/place/Notre+Dame'
    }
  ]);

  // Rejects generic fallback photo
  const genericFallback = normalizePlace({
    name: 'Generic Spot',
    photo: { url: 'https://images.unsplash.com/photo-123' },
    photos: []
  });
  assert.deepEqual(genericFallback.photos, []);

  // Handles JSON-stringified photos array safely
  const parsed = normalizePhotos(
    JSON.stringify([{ url: '/images/places/a.webp' }, { url: '/images/cafe.jpg' }])
  );
  assert.deepEqual(parsed, [{ url: '/images/places/a.webp', source: 'Google Maps', sourceUrl: null }]);
});

test('mergePlace: updates photos from detail, preserves seed photos when detail has none, syncs updated single photo', () => {
  const seed = {
    id: 'p-1',
    name: 'Dinh Độc Lập',
    photo: {
      url: '/images/places/dinh-1.webp',
      source: 'Google Maps',
      source_url: 'https://maps.google.com/seed'
    },
    photos: [
      {
        url: '/images/places/dinh-1.webp',
        source: 'Google Maps',
        source_url: 'https://maps.google.com/seed'
      }
    ]
  };

  // Detail brings 3 gallery photos -> overrides seed
  const enriched = mergePlace(seed, {
    id: 'p-1',
    photos: [
      { url: '/images/places/dinh-1.webp', source_url: 'https://maps.google.com/1' },
      { url: '/images/places/dinh-2.webp', source_url: 'https://maps.google.com/2' },
      { url: '/images/places/dinh-3.webp', source_url: 'https://maps.google.com/3' }
    ]
  });
  assert.equal(enriched.photos.length, 3);
  assert.equal(enriched.photos[2].url, '/images/places/dinh-3.webp');

  // Detail omits photos and photo is null -> preserves seed photos
  const preserved = mergePlace(enriched, {
    id: 'p-1',
    photo: null,
    photos: []
  });
  assert.equal(preserved.photos.length, 3);
  assert.equal(preserved.photos[0].url, '/images/places/dinh-1.webp');

  // Detail updates single photo while photos is empty -> syncs photos to [next.photo]
  const syncedSingle = mergePlace(seed, {
    id: 'p-1',
    photo: {
      url: '/images/places/dinh-new.webp',
      source: 'Google Maps',
      source_url: 'https://maps.google.com/new'
    },
    photos: []
  });
  assert.deepEqual(syncedSingle.photos, [
    {
      url: '/images/places/dinh-new.webp',
      source: 'Google Maps',
      sourceUrl: 'https://maps.google.com/new'
    }
  ]);
});

test('resolvePlacePhotos: returns gallery items with credit, falls back to single photo/photoUrl, filters generic', () => {
  // Multi-photo gallery
  const multi = normalizePlace({
    name: 'Bưu điện Trung tâm',
    photos: [
      { url: '/images/places/bd-1.webp', source: 'Google Maps', source_url: 'https://maps.google.com/bd' },
      { url: '/images/places/bd-2.webp', source: 'Google Maps', source_url: 'https://maps.google.com/bd' },
      { url: '/images/places/bd-3.webp', source: 'Google Maps', source_url: 'https://maps.google.com/bd' }
    ]
  });
  assert.deepEqual(resolvePlacePhotos(multi), [
    { url: '/images/places/bd-1.webp', source: 'Google Maps', sourceUrl: 'https://maps.google.com/bd', credit: true },
    { url: '/images/places/bd-2.webp', source: 'Google Maps', sourceUrl: 'https://maps.google.com/bd', credit: true },
    { url: '/images/places/bd-3.webp', source: 'Google Maps', sourceUrl: 'https://maps.google.com/bd', credit: true }
  ]);

  // Legacy single verified photo object without photos array
  const legacyVerified = {
    name: 'Chợ Lớn',
    photo: {
      url: '/images/places/cholon.webp',
      source: 'Wikimedia',
      source_url: 'https://commons.wikimedia.org/cholon'
    }
  };
  assert.deepEqual(resolvePlacePhotos(legacyVerified), [
    {
      url: '/images/places/cholon.webp',
      source: 'Wikimedia',
      sourceUrl: 'https://commons.wikimedia.org/cholon',
      credit: true
    }
  ]);

  // Legacy local non-generic photo_url without photo object
  const legacyUrlOnly = normalizePlace({
    name: 'Local Café',
    photo_url: '/images/places/local-cafe.webp'
  });
  assert.deepEqual(resolvePlacePhotos(legacyUrlOnly), [
    {
      url: '/images/places/local-cafe.webp',
      source: null,
      sourceUrl: null,
      credit: false
    }
  ]);

  // Generic / Unsplash URLs and empty places return []
  assert.deepEqual(
    resolvePlacePhotos({ photo: { url: 'https://images.unsplash.com/photo-123' } }),
    []
  );
  assert.deepEqual(
    resolvePlacePhotos(normalizePlace({ photo_url: '/images/banh-mi.png' })),
    []
  );
  assert.deepEqual(resolvePlacePhotos(null), []);
  assert.deepEqual(resolvePlacePhotos({}), []);
});

test('PlaceGallery helpers: clampSlideIndex, nextSlideIndex, prevSlideIndex handle bounds and wrapping', () => {
  assert.equal(clampSlideIndex(-2, 4), 0);
  assert.equal(clampSlideIndex(0, 4), 0);
  assert.equal(clampSlideIndex(2.9, 4), 2);
  assert.equal(clampSlideIndex(9, 4), 3);
  assert.equal(clampSlideIndex(Number.NaN, 4), 0);
  assert.equal(clampSlideIndex(1, 0), 0);

  assert.equal(nextSlideIndex(0, 4), 1);
  assert.equal(nextSlideIndex(3, 4), 0);
  assert.equal(nextSlideIndex(3, 4, { wrap: false }), 3);
  assert.equal(nextSlideIndex(0, 1), 0);

  assert.equal(prevSlideIndex(2, 4), 1);
  assert.equal(prevSlideIndex(0, 4), 3);
  assert.equal(prevSlideIndex(0, 4, { wrap: false }), 0);
  assert.equal(prevSlideIndex(0, 1), 0);
});

test('PlaceGallery keyboard helper: handles ArrowLeft/ArrowRight/Home/End and ignores IME or modifier keys', () => {
  assert.deepEqual(resolveGalleryKeyAction({ key: 'ArrowRight' }, 0, 4), { type: 'go', index: 1 });
  assert.deepEqual(resolveGalleryKeyAction({ key: 'ArrowRight' }, 3, 4), { type: 'go', index: 0 });
  assert.deepEqual(resolveGalleryKeyAction({ key: 'ArrowLeft' }, 0, 4), { type: 'go', index: 3 });
  assert.deepEqual(resolveGalleryKeyAction({ key: 'ArrowLeft' }, 2, 4), { type: 'go', index: 1 });
  assert.deepEqual(resolveGalleryKeyAction({ key: 'Home' }, 2, 4), { type: 'go', index: 0 });
  assert.deepEqual(resolveGalleryKeyAction({ key: 'End' }, 1, 4), { type: 'go', index: 3 });

  // IME composing and modifier keys must be ignored
  assert.equal(resolveGalleryKeyAction({ key: 'ArrowRight', isComposing: true }, 0, 4), null);
  assert.equal(resolveGalleryKeyAction({ key: 'ArrowRight', keyCode: 229 }, 0, 4), null);
  assert.equal(resolveGalleryKeyAction({ key: 'ArrowRight', ctrlKey: true }, 0, 4), null);
  assert.equal(resolveGalleryKeyAction({ key: 'ArrowLeft', metaKey: true }, 1, 4), null);
  assert.equal(resolveGalleryKeyAction({ key: 'ArrowLeft', altKey: true }, 1, 4), null);
  assert.equal(resolveGalleryKeyAction({ key: 'Enter' }, 0, 4), null);
  assert.equal(resolveGalleryKeyAction({ key: 'ArrowRight' }, 0, 1), null);
});

test('buildSlideMeta: formats localized labels and alt text cleanly in vi and en', () => {
  const viMeta = buildSlideMeta({
    index: 0,
    total: 4,
    placeName: 'Chợ Bến Thành',
    t: makeT('vi')
  });
  assert.deepEqual(viMeta, {
    current: 1,
    total: 4,
    slideLabel: 'Ảnh 1 / 4',
    alt: 'Chợ Bến Thành - Ảnh 1/4',
    counter: '1 / 4'
  });

  const enMeta = buildSlideMeta({
    index: 2,
    total: 4,
    placeName: 'Ben Thanh Market',
    t: makeT('en')
  });
  assert.deepEqual(enMeta, {
    current: 3,
    total: 4,
    slideLabel: 'Photo 3 of 4',
    alt: 'Ben Thanh Market - Photo 3/4',
    counter: '3 / 4'
  });

  // Fallback alt when placeName is empty
  const unnamed = buildSlideMeta({ index: 1, total: 3, placeName: '', t: makeT('vi') });
  assert.equal(unnamed.alt, 'Ảnh 2 / 3');
});

test('PlaceGallery.jsx & PlaceDrawer.jsx: WCAG 2.2 AA, scroll-snap, per-image fallback, reduced motion, minimal drawer integration', () => {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const gallerySrc = fs.readFileSync(
    path.resolve(__dirname, '../src/components/place/PlaceGallery.jsx'),
    'utf8'
  );
  const drawerSrc = fs.readFileSync(
    path.resolve(__dirname, '../src/components/place/PlaceDrawer.jsx'),
    'utf8'
  );

  // Carousel semantics, keyboard, reduced-motion, scroll-snap, passive listener cleanup
  assert.match(gallerySrc, /role="region"/);
  assert.match(gallerySrc, /aria-roledescription="carousel"/);
  assert.match(gallerySrc, /role="group"/);
  assert.match(gallerySrc, /aria-roledescription="slide"/);
  assert.match(gallerySrc, /tabIndex=\{0\}/);
  assert.match(gallerySrc, /aria-current=\{isActive \? 'true' : undefined\}/);
  assert.match(gallerySrc, /aria-live="polite"/);
  assert.match(gallerySrc, /snap-x snap-mandatory overflow-x-auto/);
  assert.match(gallerySrc, /snap-start snap-always/);
  assert.match(gallerySrc, /loading="lazy"/);
  assert.match(gallerySrc, /decoding="async"/);
  assert.match(gallerySrc, /useReducedMotion/);
  assert.match(gallerySrc, /reduced \? 'auto' : 'smooth'/);
  assert.match(gallerySrc, /\{ passive: true \}/);
  assert.match(gallerySrc, /scrollend/);
  assert.match(gallerySrc, /cancelAnimationFrame/);
  assert.match(gallerySrc, /clearTimeout\(programmaticTimerRef\.current\)/);
  assert.doesNotMatch(gallerySrc, /transition-\[width/);
  assert.match(gallerySrc, /hasNavigated \? currentMeta\.slideLabel : ''/);

  // Per-image failure fallback keeps sibling slides intact
  assert.match(gallerySrc, /failedUrls\.has\(photo\.url\)/);
  assert.match(gallerySrc, /<CategoryTile/);
  assert.match(gallerySrc, /t\('place\.noPhoto'\)/);

  // Credit bar with safe external link
  assert.match(gallerySrc, /photoCreditText\(currentPhoto, lang\)/);
  assert.match(gallerySrc, /rel="noopener noreferrer"/);

  // PlaceDrawer minimal integration: uses PlaceGallery only when !checkin_photo && > 1 photo
  assert.match(drawerSrc, /import PlaceGallery from '\.\/PlaceGallery\.jsx';/);
  assert.match(drawerSrc, /const showGallery = Boolean\(!stop\?\.checkin_photo && galleryPhotos\.length > 1\);/);
  assert.match(drawerSrc, /<PlaceGallery/);
});
