import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  mergePlace,
  normalizePlace,
  photoCreditText,
  resolvePlacePhotos
} from '../src/lib/placeDetail.js';
import {
  resolvePlaceVisualKind,
  resolvePlaceVisualSpec
} from '../src/lib/placePhotoFallback.js';
import { SUPPORTED_LANGUAGES } from '../src/i18n/localeTag.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src');

test('resolvePlaceVisualKind & resolvePlaceVisualSpec: distinguishes dishes and venue types across all 5 locales', () => {
  const samples = [
    [{ place_name: 'Phở Hòa Pasteur', category: 'food' }, 'pho'],
    [{ place_name: 'Bánh Mì Hòa Mã', category: 'food' }, 'banh_mi'],
    [{ place_name: 'Cơm tấm Ba Ghiền', category: 'food' }, 'com'],
    [{ place_name: 'Hủ tiếu Sườn Sụn Liên', category: 'food' }, 'hu_tieu_mi'],
    [{ place_name: 'Bánh canh cua Út Lệ', category: 'food' }, 'bun'],
    [{ place_name: 'Ốc Đào Quận 1', category: 'food' }, 'oc_hai_san'],
    [{ place_name: 'Lẩu Dê Trương Định', category: 'food' }, 'lau_nuong'],
    [{ place_name: 'Tiến Phát - Điểm tâm Hồng Kông', category: 'food' }, 'dim_sum'],
    [{ place_name: 'Kem Bạch Đằng', category: 'food' }, 'che_kem'],
    [{ place_name: 'Quán Chay Giác Ngộ', category: 'food' }, 'chay'],
    [{ place_name: 'Là Việt Coffee Saigon', category: 'cafe' }, 'cafe'],
    [{ place_name: 'Phê La Trà Ô Long', type_code: 'tea_milk', category: 'cafe' }, 'tea_milk'],
    [{ place_name: 'Chùa Bà Thiên Hậu', type_code: 'religious', category: 'culture' }, 'religious'],
    [{ place_name: 'Bảo tàng Mỹ thuật TP.HCM', type_code: 'museum', category: 'culture' }, 'museum'],
    [{ place_name: 'Dinh Độc Lập', type_code: 'heritage', category: 'culture' }, 'heritage'],
    [{ place_name: 'Công viên Tao Đàn', type_code: 'park', category: 'park' }, 'park'],
    [{ place_name: 'Chợ Bến Thành', type_code: 'market', category: 'shopping' }, 'market'],
    [{ place_name: 'Nhà sách FAHASA Nguyễn Huệ', type_code: 'bookstore', category: 'shopping' }, 'bookstore'],
    [{ place_name: 'CGV Vincom Đồng Khởi', type_code: 'cinema', category: 'entertainment' }, 'cinema'],
    [{ place_name: 'Karaoke Rome', type_code: 'karaoke', category: 'entertainment' }, 'karaoke'],
    [{ place_name: 'Acoustic Bar', type_code: 'live_music', category: 'entertainment' }, 'nightlife']
  ];

  for (const [place, expectedKind] of samples) {
    assert.equal(resolvePlaceVisualKind(place), expectedKind, `Wrong visual kind for ${place.place_name}`);
    for (const lang of SUPPORTED_LANGUAGES) {
      const spec = resolvePlaceVisualSpec(place, lang);
      assert.equal(spec.kind, expectedKind);
      assert.ok(spec.label && spec.label.length > 0);
      assert.ok(spec.motif && spec.tone);
      if (lang !== 'vi') {
        assert.doesNotMatch(
          spec.label,
          /[ăâđêôơưáàảãạấầẩẫậắằẳẵặếềểễệốồổỗộớờởỡợứừửữự]/i,
          `Vietnamese diacritics leaked into ${lang} fallback label: ${spec.label}`
        );
      }
    }
  }
});

test('resolvePlaceVisualKind: the venue name decides the label, with Vietnamese accents respected', () => {
  const samples = [
    // Bỏ dấu thì "của" = "cua", "lâu" = "lẩu", "Phố" = "Phở", "Chạy" = "chay".
    ['Quán của Ngoại', 'food'],
    ['Tiệm ăn lâu đời', 'food'],
    ['Phố Nướng JOKUL', 'lau_nuong'],
    ['Bánh Mì Chim Chạy Minh Khai', 'banh_mi'],
    ['Pho Le', 'pho'],
    ['HITO SUSHI', 'japanese'],
    // Món đứng trước trong tên là món chính.
    ['Bún Thịt Nướng 74', 'bun'],
    ['Lẩu Bò Kho Xương Ống', 'lau_nuong'],
    ['Lẩu chay Tịnh Ý', 'chay']
  ];
  for (const [name, expected] of samples) {
    assert.equal(resolvePlaceVisualKind({ place_name: name, category: 'food' }), expected, name);
  }

  // Thực đơn có phở nhưng tên là quán cơm tấm / bún bò: nhãn theo tên.
  assert.equal(resolvePlaceVisualKind({ name_vi: 'Cơm Tấm Mười', category: 'food', dishes: ['pho', 'com'] }), 'com');
  assert.equal(resolvePlaceVisualKind({ name_vi: 'Bún Bò Gánh', category: 'food', dishes: ['pho'] }), 'bun');
  // Nhiều món mà tên không nói rõ thì không đoán.
  assert.equal(
    resolvePlaceVisualKind({ name_vi: 'Quán Tư Phê', category: 'food', type_code: 'eatery', dishes: ['pho', 'com'] }),
    'food'
  );
  // Thẻ chuyến đi chỉ có tên điểm bìa, không có category.
  assert.equal(resolvePlaceVisualKind({ place_name: 'Hủ tiếu mì Chợ Lớn' }), 'hu_tieu_mi');
  assert.equal(resolvePlaceVisualKind({ place_name: 'Nhà thờ Chợ Quán' }), 'religious');
});

test('old trips: companion and recap recover dead links from the catalog, stock dish photos never stand in for a venue', () => {
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
  assert.match(read('components/companion/LiveCompanionView.jsx'), /useStopPhoto\(/);
  assert.match(read('components/companion/TripRecapModal.jsx'), /loadCatalogPlace\(/);
  assert.match(read('components/itinerary/useStopPhoto.js'), /!isGenericPhoto\(candidate\)/);
});

test('placeDetail: Wikimedia Commons author, license, licenseUrl and sourceUrl round-trip cleanly', () => {
  const raw = {
    id: 'p-dinh',
    name: 'Reunification Palace',
    name_vi: 'Dinh Độc Lập',
    category: 'culture',
    type_code: 'heritage',
    dishes: [],
    photo_url: '/images/places/dinh-doc-lap-1.jpg',
    photo: {
      url: '/images/places/dinh-doc-lap-1.jpg',
      source: 'Wikimedia Commons',
      author: 'Diego Delso',
      license: 'CC BY-SA 4.0',
      license_url: 'https://creativecommons.org/licenses/by-sa/4.0/',
      source_url: 'https://commons.wikimedia.org/wiki/File:Palacio_de_la_Reunificaci%C3%B3n.jpg'
    },
    photos: [
      {
        url: '/images/places/dinh-doc-lap-1.jpg',
        source: 'Wikimedia Commons',
        author: 'Diego Delso',
        license: 'CC BY-SA 4.0',
        license_url: 'https://creativecommons.org/licenses/by-sa/4.0/',
        source_url: 'https://commons.wikimedia.org/wiki/File:Palacio_de_la_Reunificaci%C3%B3n.jpg'
      }
    ]
  };

  const normalized = normalizePlace(raw);
  assert.equal(normalized.typeCode, 'heritage');
  assert.equal(normalized.photo.source, 'Wikimedia Commons');
  assert.equal(normalized.photo.author, 'Diego Delso');
  assert.equal(normalized.photo.license, 'CC BY-SA 4.0');
  assert.equal(normalized.photo.licenseUrl, 'https://creativecommons.org/licenses/by-sa/4.0/');

  const creditVi = photoCreditText(normalized.photo, 'vi');
  const creditEn = photoCreditText(normalized.photo, 'en');
  assert.equal(creditVi, 'Ảnh: Diego Delso · Wikimedia Commons');
  assert.equal(creditEn, 'Photo: Diego Delso · Wikimedia Commons');
  assert.doesNotMatch(creditVi, /Google Maps/);

  const gallery = resolvePlacePhotos(normalized);
  assert.equal(gallery.length, 1);
  assert.equal(gallery[0].author, 'Diego Delso');
  assert.equal(gallery[0].license, 'CC BY-SA 4.0');
  assert.equal(gallery[0].licenseUrl, 'https://creativecommons.org/licenses/by-sa/4.0/');

  const merged = mergePlace({ place_name: 'Dinh Độc Lập', photo_url: 'https://lh3.googleusercontent.com/dead' }, raw);
  assert.equal(merged.photo.author, 'Diego Delso');
  assert.equal(merged.typeCode, 'heritage');
});

test('CI guard (T-254): landingData has no hardcoded Google photo URLs and all dynamic place <img> tags handle onError', () => {
  const landingDataSrc = fs.readFileSync(path.join(ROOT, 'lib/landingData.js'), 'utf8');
  assert.doesNotMatch(
    landingDataSrc,
    /googleusercontent\.com/,
    'landingData.js must not hardcode perishable googleusercontent.com URLs'
  );

  const fallbackSrc = fs.readFileSync(path.join(ROOT, 'components/place/PlacePhotoFallback.jsx'), 'utf8');
  assert.doesNotMatch(
    fallbackSrc,
    /bg-gradient-|pho\.jpg|banh-mi\.jpg|cafe\.jpg|coffee\.jpg/,
    'PlacePhotoFallback must follow DESIGN.md (no decorative gradients, no generic stock food photos)'
  );

  const dynamicPhotoComponents = [
    'components/landing/DayStopSummary.jsx',
    'components/landing/HeroSignboard.jsx',
    'components/landing/PhotoMarquee.jsx',
    'components/place/PlaceDrawer.jsx',
    'components/place/PlaceGallery.jsx',
    'components/place/NearbyPlaces.jsx',
    'components/itinerary/TimelineItem.jsx',
    'components/itinerary/StopSwapModal.jsx',
    'components/itinerary/SwapPlaceModal.jsx',
    'components/tripForm/AiWaitingPanel.jsx',
    'components/companion/LiveCompanionView.jsx',
    'components/companion/TripRecapModal.jsx',
    'components/companion/CheckinModal.jsx',
    'components/CuratedTripCard.jsx',
    'pages/MyTripsPage.jsx'
  ];

  for (const rel of dynamicPhotoComponents) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.match(src, /\bonError=/, `${rel} must handle image load errors via onError`);
  }
});
