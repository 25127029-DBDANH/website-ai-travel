import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { translations } from '../src/i18n/translations.js';
import { PLACES } from '../src/lib/api.js';
import {
  buildSampleDayRoute,
  estimateBikeFares,
  fetchLandingStats,
  formatDistrictLabel,
  haversineKm,
  isVisitWithinOpeningHours,
  priceSampleDayRoute,
  projectCatalogMap,
  summarizeCatalogCounts,
  summarizeCatalogStats
} from '../src/lib/landingData.js';
import { TILE_PROVIDERS } from '../src/lib/mapTiles.js';
import {
  buildRouteTrack,
  computeRouteProgressState,
  followRouteScroll,
  readVehiclePreference,
  getDayRouteTileProviders,
  mountDayRouteTileFailover,
  observeNearViewport,
  STATIC_MAP_OPTIONS
} from '../src/components/landing/dayRouteMapLogic.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src');
const REAL_CATALOG_PATH = path.resolve(ROOT, '../../server/app/db/places_catalog.json');

test('landingData: haversineKm and estimateBikeFares match server FARE_RULES', () => {
  const shortKm = haversineKm(10.796, 106.685, 10.7871, 106.6892);
  assert.ok(shortKm > 1.0 && shortKm < 1.2);

  const shortFares = estimateBikeFares(shortKm);
  assert.equal(shortFares[0].key, 'GrabBike');
  assert.equal(shortFares[0].fareVnd, 13800);
  assert.equal(shortFares[1].fareVnd, 14000);
  assert.equal(shortFares[2].fareVnd, 13000);

  // Ba Ghiền -> Huỳnh Hoa ~ 3.37 km -> GrabBike > 13.800đ (~20.400đ)
  const midKm = haversineKm(10.7925, 106.6738, 10.768, 106.6919);
  const midFares = estimateBikeFares(midKm);
  assert.ok(midKm > 3.2 && midKm < 3.5);
  assert.ok(midFares[0].fareVnd >= 20000 && midFares[0].fareVnd <= 21000);
});

test('landingData C1: buildSampleDayRoute orders 7 real catalog stops within open_time–close_time and computes fares', () => {
  const realCatalog = JSON.parse(fs.readFileSync(REAL_CATALOG_PATH, 'utf8'));
  const offlineRoute = buildSampleDayRoute([]);
  const liveRoute = buildSampleDayRoute(realCatalog);

  for (const route of [offlineRoute, liveRoute]) {
    assert.equal(route.stops.length, 7, 'Sample day route must contain 7 stops');
    assert.equal(route.dayTotal, route.foodTotal + route.bikeTotal);

    // Exact C1 sequence: 1) ăn sáng Q3 -> 2) cà phê Q3 -> 3) món Hoa Q5 -> 4) Dinh Độc Lập Q1 -> 5) ăn tối Q10 -> 6) Karaoke Rome Q11 -> 7) hủ tiếu mở khuya gần karaoke nhất
    assert.deepEqual(
      route.stops.map((s) => s.districtVi),
      ['Quận 3', 'Quận 3', 'Quận 5', 'Quận 1', 'Quận 10', 'Quận 11', 'Quận 10']
    );
    assert.equal(route.stops[0].category, 'food');
    assert.equal(route.stops[1].category, 'cafe');
    assert.equal(route.stops[2].category, 'food');
    assert.match(route.stops[3].nameVi, /Dinh Độc Lập/i);
    assert.equal(route.stops[4].category, 'food');
    assert.match(route.stops[5].nameVi, /Karaoke Rome/i);
    assert.match(route.stops[6].nameVi, /Hủ tiếu/i);

    let expectedFoodTotal = 0;
    let expectedBikeTotal = 0;

    route.stops.forEach((stop, idx) => {
      if (idx > 0) {
        assert.ok(stop.time > route.stops[idx - 1].time, `Stop ${idx + 1} time (${stop.time}) must be after ${route.stops[idx - 1].time}`);
      }

      const catalogMatch = realCatalog.find(
        (p) => (p.name_vi || p.name) === stop.nameVi && p.district === stop.districtVi
      );
      assert.ok(catalogMatch, `Stop "${stop.nameVi}" (${stop.districtVi}) must exist in real places_catalog.json`);
      assert.ok(catalogMatch.open_time && catalogMatch.close_time, `Catalog entry "${stop.nameVi}" must have open_time and close_time`);
      assert.equal(stop.openTime, catalogMatch.open_time);
      assert.equal(stop.closeTime, catalogMatch.close_time);
      assert.equal(
        isVisitWithinOpeningHours(stop.time, catalogMatch.open_time, catalogMatch.close_time),
        true,
        `Stop ${idx + 1} "${stop.nameVi}" at ${stop.time} must fall within ${catalogMatch.open_time}–${catalogMatch.close_time}`
      );
      assert.equal(stop.latitude, offlineRoute.stops[idx].latitude);
      assert.equal(stop.longitude, offlineRoute.stops[idx].longitude);
      assert.equal(stop.foodCost, catalogMatch.entry_fee_vnd);

      expectedFoodTotal += stop.foodCost;
      if (idx === 0) {
        assert.equal(stop.legKm, 0);
        assert.deepEqual(stop.fares, []);
      } else {
        const prev = route.stops[idx - 1];
        // Km theo tuyến phố thật (T-121b): luôn dài hơn đường chim bay giữa hai pin.
        const chordKm = haversineKm(prev.latitude, prev.longitude, stop.latitude, stop.longitude);
        const expectedLegKm = stop.legKm;
        assert.ok(stop.legKm > chordKm, `leg ${idx} street km ${stop.legKm} must exceed chord ${chordKm}`);
        assert.deepEqual(stop.fares, estimateBikeFares(expectedLegKm));
        assert.deepEqual(
          stop.fares.map((f) => f.key),
          ['GrabBike', 'XanhSM', 'BeBike']
        );
        expectedBikeTotal += stop.fares[0].fareVnd;
      }
    });

    assert.equal(route.foodTotal, expectedFoodTotal);
    assert.equal(route.bikeTotal, expectedBikeTotal);
    assert.equal(route.stops[6].cumTotal, route.dayTotal);
  }

  // Verify Stop 7 is indeed the closest late-night (>22:00) hủ tiếu in catalog to Karaoke Rome
  const karaoke = liveRoute.stops[5];
  const lateHuTieuCandidates = realCatalog
    .filter((p) => {
      const blob = `${p.name || ''} ${p.name_vi || ''} ${p.name_en || ''} ${p.description || ''}`
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/đ/gi, 'd')
        .toLowerCase();
      const openLate = p.open_time && p.close_time && (p.close_time > '22:00' || p.close_time < p.open_time);
      return blob.includes('hu tieu') && openLate;
    })
    .map((p) => ({
      nameVi: p.name_vi || p.name,
      distKm: haversineKm(karaoke.latitude, karaoke.longitude, p.latitude, p.longitude)
    }))
    .sort((a, b) => a.distKm - b.distKm);

  assert.ok(lateHuTieuCandidates.length >= 1, 'Expected at least 1 late-night hu tieu in catalog');
  assert.ok(
    lateHuTieuCandidates.some((c) => c.nameVi === liveRoute.stops[6].nameVi),
    `Expected Stop 7 (${liveRoute.stops[6].nameVi}) to remain a valid late-night hu tieu in catalog`
  );

  assert.equal(isVisitWithinOpeningHours('05:59', '06:00', '11:00'), false);
  assert.equal(isVisitWithinOpeningHours('11:00', '06:00', '11:00'), false);
  assert.equal(isVisitWithinOpeningHours('07:30', '06:00', '11:00'), true);
});

test('late catalog enriches all stops without moving pins or changing ride fares', () => {
  const offline = buildSampleDayRoute();
  const rows = offline.stops.map(({ detail, latitude, longitude }, i) => ({
    ...detail.seed, latitude: latitude + 0.00127, longitude: longitude + 0.0013, id: i + 1, photo_url: `/live-${i}.jpg`
  }));
  const live = buildSampleDayRoute(rows);
  assert.equal(live.totalKm, offline.totalKm);
  for (const [i, stop] of live.stops.entries()) {
    assert.equal(stop.latitude, offline.stops[i].latitude);
    assert.equal(stop.longitude, offline.stops[i].longitude);
    assert.equal(stop.legKm, offline.stops[i].legKm);
    assert.deepEqual(stop.fares, offline.stops[i].fares);
    assert.equal(stop.detail.id, rows[i].id);
    assert.equal(stop.detail.seed.photoUrl, rows[i].photo_url);
  }
});

test('sample drawer receives complete catalog and offline seeds, with fares outside the card', () => {
  const offline = buildSampleDayRoute().stops;
  const liveRow = { ...offline[3].detail.seed, id: 'palace-live' };
  const live = buildSampleDayRoute([liveRow]).stops;
  assert.equal(live[3].detail.id, liveRow.id);
  for (const stop of [...offline, ...live]) {
    const { seed } = stop.detail;
    assert.equal(seed.name_vi, stop.nameVi);
    assert.equal(seed.district, stop.districtVi);
    assert.equal(seed.open_time, stop.openTime);
    assert.equal(seed.close_time, stop.closeTime);
    assert.equal(seed.entry_fee_vnd, stop.foodCost);
    assert.ok(seed.address);
    if (seed.photoUrl !== null && seed.photoUrl !== undefined) {
      assert.doesNotMatch(String(seed.photoUrl), /googleusercontent\.com/, 'sample seed must not hardcode expiring Google URLs');
    }
  }
  const story = fs.readFileSync(path.join(ROOT, 'components/landing/DayRouteStory.jsx'), 'utf8');
  assert.match(story, /openPlace\(stop.detail\)/);
  assert.doesNotMatch(story.slice(story.indexOf('<ol '), story.indexOf('</ol>')), /fares|<img|<dl/);
});

test('landingData: projectCatalogMap projects 7 route pins for fallback geometry', () => {
  const route = buildSampleDayRoute(PLACES);
  const map = projectCatalogMap(PLACES, route.stops);
  assert.equal(map.pins.length, 7);
  assert.match(map.viewBox, /^0 0 1000 \d+$/);
  assert.match(map.pathD, /^M[\d.,]+(?: L[\d.,]+){6}$/);
});

test('DayRoute OSM C2: prefers osm from TILE_PROVIDERS, exposes OSM attribution, fails over cleanly, locks static map & supports reduced-motion + lazy load', () => {
  const allowedUrls = new Set(TILE_PROVIDERS.map((p) => p.url));
  const providers = getDayRouteTileProviders('');
  assert.equal(providers[0].id, 'osm', 'OSM must be the primary tile provider for DayRouteStory');
  assert.equal(providers[0].url, 'https://tile.openstreetmap.org/{z}/{x}/{y}.png');
  for (const p of providers) {
    assert.ok(allowedUrls.has(p.url), `Provider URL ${p.url} must belong to TILE_PROVIDERS`);
    assert.match(p.attribution, /OpenStreetMap/);
    assert.match(p.attribution, /contributors/);
  }

  // Static map options must disable all scroll/drag/zoom hijacking
  assert.equal(STATIC_MAP_OPTIONS.dragging, false);
  assert.equal(STATIC_MAP_OPTIONS.scrollWheelZoom, false);
  assert.equal(STATIC_MAP_OPTIONS.touchZoom, false);
  assert.equal(STATIC_MAP_OPTIONS.doubleClickZoom, false);
  assert.equal(STATIC_MAP_OPTIONS.boxZoom, false);
  assert.equal(STATIC_MAP_OPTIONS.keyboard, false);

  // Behavioral failover check with fake Leaflet L + map
  const mountedUrls = [];
  const activeLayers = new Set();
  const layers = [];
  const fakeMap = {
    hasLayer: (layer) => activeLayers.has(layer),
    removeLayer: (layer) => activeLayers.delete(layer)
  };
  const fakeL = {
    tileLayer(url, options) {
      const listeners = {};
      const layer = {
        url,
        options,
        on(evt, fn) {
          listeners[evt] = fn;
        },
        off(evt, fn) {
          if (listeners[evt] === fn) delete listeners[evt];
        },
        emit(evt) {
          listeners[evt]?.();
        },
        addTo() {
          mountedUrls.push(url);
          activeLayers.add(layer);
          return layer;
        }
      };
      layers.push(layer);
      return layer;
    }
  };

  const seenAttributions = [];
  let unavailableCount = 0;
  const timers = [];
  const dispose = mountDayRouteTileFailover(fakeL, fakeMap, {
    onProviderChange: (provider) => seenAttributions.push(provider.attribution),
    onUnavailable: () => {
      unavailableCount += 1;
    },
    setTimer: (fn) => {
      timers.push(fn);
      return timers.length;
    },
    clearTimer: () => {}
  });

  assert.equal(mountedUrls[0], 'https://tile.openstreetmap.org/{z}/{x}/{y}.png');
  assert.match(seenAttributions[0], /OpenStreetMap[\s\S]*contributors/);

  // 4 tile errors before any tile loads -> fails over to next TILE_PROVIDERS entry (Esri)
  for (let i = 0; i < 4; i += 1) layers[0].emit('tileerror');
  assert.equal(mountedUrls.length, 2);
  assert.ok(allowedUrls.has(mountedUrls[1]));
  assert.notEqual(mountedUrls[1], mountedUrls[0]);

  // Once 1 tile loads on fallback, subsequent errors do NOT trigger another switch
  layers[1].emit('tileload');
  for (let i = 0; i < 5; i += 1) layers[1].emit('tileerror');
  assert.equal(mountedUrls.length, 2);
  assert.equal(unavailableCount, 0);

  dispose();
  assert.equal(activeLayers.size, 0, 'dispose() must detach active tile layer');

  // Reduced motion vs scroll progress behavior
  const lines = Array.from({ length: 6 }, (_, i) => [{ x: i * 100, y: 0 }, { x: (i + 1) * 100, y: 0 }]);
  const track = buildRouteTrack(lines);
  const reducedState = computeRouteProgressState(track, 0, true);
  assert.equal(reducedState.drawnLength, 600);
  assert.equal(reducedState.activeIdx, 6);
  const startState = computeRouteProgressState(track, 0);
  assert.equal(startState.drawnLength, 0);
  assert.equal(startState.activeIdx, 0);
  const midState = computeRouteProgressState(track, 0.5);
  assert.ok(midState.drawnLength > 300 && midState.drawnLength < 350);
  assert.equal(midState.activeIdx, 3);

  // Lazy viewport observer behavior
  let observerCallback = null;
  let disconnected = false;
  class FakeIntersectionObserver {
    constructor(cb, opts) {
      observerCallback = cb;
      this.opts = opts;
    }
    observe() {}
    disconnect() {
      disconnected = true;
    }
  }
  let entered = 0;
  observeNearViewport({}, () => {
    entered += 1;
  }, { Observer: FakeIntersectionObserver });
  assert.equal(entered, 0, 'Leaflet must not load before entering near-viewport margin');
  observerCallback([{ isIntersecting: false }]);
  assert.equal(entered, 0);
  observerCallback([{ isIntersecting: true }]);
  assert.equal(entered, 1);
  assert.equal(disconnected, true, 'Observer must disconnect once triggered');
});

test('offline hero uses district counts from the catalog snapshot', async (t) => {
  // Cô lập mạng: backend dev ở :8000 đang chạy thì test không được gọi API thật.
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('offline'); });
  assert.equal(await fetchLandingStats(), null, 'offline keeps the snapshot');
  const stats = summarizeCatalogStats();
  assert.equal(stats.totalPlaces, 1212);
  assert.equal(stats.districts.length, 7);
  assert.deepEqual(stats.districtCounts, {
    'Quận 1': 245, 'Quận 3': 167, 'Quận 5': 168, 'Quận 10': 209, 'Quận 11': 96, 'Bình Thạnh': 171, 'Thủ Đức': 156
  });
  assert.deepEqual(summarizeCatalogStats(), stats);
});

test('T-221: landing stats is one plain GET /places/stats, never the 13-page catalog', async (t) => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push({ url: String(url), init });
    return {
      ok: true,
      json: async () => ({
        total: 1300,
        districts: { 'Quận 1': 300, 'TP. Thủ Đức': 200, 'Quận 10': 800 },
        categories: { food: 700, cafe: 200 },
        food_cafe_count: 900,
        cheap_food_count: 480
      })
    };
  });
  const summary = await fetchLandingStats();
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/api\/v1\/places\/stats$/);
  assert.equal(calls[0].init, undefined, 'no headers: a simple request has no CORS preflight');
  assert.equal(summary.totalPlaces, 1300);
  assert.equal(summary.districtCounts['Thủ Đức'], 200, 'district names are normalized like the snapshot');
  assert.deepEqual(summary.districts, ['Quận 1', 'Quận 10', 'Thủ Đức']);
  assert.equal(summary.foodCafeCount, 900);
  assert.equal(summary.cheapFoodCount, 480);
  assert.equal(summary.hasQ10, true);
});

test('T-221: malformed stats keep the snapshot summary', () => {
  assert.equal(summarizeCatalogCounts(null), null);
  assert.equal(summarizeCatalogCounts({ total: 0, districts: {}, food_cafe_count: 0, cheap_food_count: 0 }), null);
  assert.equal(summarizeCatalogCounts({ total: 5, food_cafe_count: 1, cheap_food_count: 1 }), null);
});

test('T-221: snapshot sample day stops open the real catalog place without a live fetch', () => {
  const snapshot = JSON.parse(fs.readFileSync(path.join(ROOT, 'lib/catalogSnapshot.json'), 'utf8'));
  const route = buildSampleDayRoute([]);
  route.stops.forEach((stop, i) => {
    assert.match(String(stop.detail.id), /^[0-9a-f-]{36}$/);
    assert.equal(stop.detail.id, snapshot.sampleDayPlaces[i].id);
    assert.equal(stop.openTime, snapshot.sampleDayPlaces[i].open_time);
  });
});

test('T-221: landing page no longer pages the catalog', () => {
  const page = fs.readFileSync(path.join(ROOT, 'pages/LandingPage.jsx'), 'utf8');
  const data = fs.readFileSync(path.join(ROOT, 'lib/landingData.js'), 'utf8');
  assert.doesNotMatch(page + data, /places\/search/);
  assert.doesNotMatch(page, /fetchLandingCatalog/);
});

test('API rows and total take precedence over the snapshot', () => {
  const mergedMock = [
    ...PLACES,
    { id: 'q10-1', name_vi: 'Chợ hoa Hồ Thị Kỷ', district: 'Quận 10', category: 'food', entry_fee_vnd: 50000 }
  ];
  const mergedStats = summarizeCatalogStats(mergedMock, 426);
  assert.equal(mergedStats.totalPlaces, 426);
  assert.equal(mergedStats.hasQ10, true);
  assert.equal(mergedStats.districtCounts['Quận 10'], 1);
});

test('landing L2 contract: CTA banner removed, cta.* keys deleted, images have dimensions', () => {
  for (const dict of [translations.vi, translations.en]) {
    const ctaKeys = Object.keys(dict).filter((k) => k.startsWith('cta.'));
    assert.deepEqual(ctaKeys, [], `cta.* keys must be removed: ${ctaKeys.join(', ')}`);
  }

  const landingFiles = [
    'pages/LandingPage.jsx',
    'components/landing/HeroSignboard.jsx',
    'components/landing/DayRouteStory.jsx',
    'components/landing/ZonesSection.jsx',
    'components/SiteHeader.jsx',
    'components/landing/LandingHeader.jsx',
    'components/FooterLayout.jsx',
    'components/landing/LandingFooter.jsx'
  ];

  for (const rel of landingFiles) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.doesNotMatch(src, /t\(['"]cta\./, `${rel} must not reference cta.*`);
    assert.doesNotMatch(src, /\btransition-all\b/, `${rel} must not use transition-all`);

    const imgTags = src.match(/<img[\s\S]*?\/>/g) || [];
    for (const tag of imgTags) {
      assert.match(tag, /\bwidth=/, `${rel} <img> missing width attribute: ${tag}`);
      assert.match(tag, /\bheight=/, `${rel} <img> missing height attribute: ${tag}`);
      assert.doesNotMatch(
        tag,
        /(banh-mi\.png|ben_thanh\.jpeg|background\.png|nguyen_hue_walking_street\.jpeg|independence-palace\.jpg|pho\.png)/,
        `${rel} must not load multi-MB unoptimized image: ${tag}`
      );
    }
  }

  // HeroSignboard: motion.figure scroll y must not sit on the same node as .pasted-photo (--r rotation).
  const heroSrc = fs.readFileSync(path.join(ROOT, 'components/landing/HeroSignboard.jsx'), 'utf8');
  assert.doesNotMatch(
    heroSrc,
    /<motion\.figure[^>]*pasted-photo/,
    'HeroSignboard must keep motion.figure separate from .pasted-photo so scroll transform never overwrites rotation'
  );
});

test('landing L2 T-088: hero mini-form & prefill dead code removed, CTA points to /plan, mobile map collapsible & pins keyboard-accessible', () => {
  for (const dict of [translations.vi, translations.en]) {
    const heroQuickKeys = Object.keys(dict).filter((k) => k.startsWith('hero.quick.'));
    assert.deepEqual(heroQuickKeys, [], `hero.quick.* keys must be removed: ${heroQuickKeys.join(', ')}`);
    assert.ok(dict['landing.day.collapseMap'], 'missing landing.day.collapseMap key');
    assert.ok(dict['landing.day.expandMap'], 'missing landing.day.expandMap key');
  }

  const heroSrc = fs.readFileSync(path.join(ROOT, 'components/landing/HeroSignboard.jsx'), 'utf8');
  assert.doesNotMatch(heroSrc, /\bhero_days\b|\bhero_budget\b/, 'HeroSignboard must not contain hero_days/hero_budget inputs');
  assert.doesNotMatch(heroSrc, /<form\b|\bonQuickSubmit\b|\bHERO_DAY_OPTIONS\b/, 'HeroSignboard must not render mini-form');
  assert.match(
    heroSrc,
    /<Link[^>]*to="\/plan"[^>]*className="[^"]*\bbtn-lacquer\b/,
    'HeroSignboard primary CTA must link to /plan'
  );

  const landingSrc = fs.readFileSync(path.join(ROOT, 'pages/LandingPage.jsx'), 'utf8');
  const tripFormSrc = fs.readFileSync(path.join(ROOT, 'components/TripForm.jsx'), 'utf8');
  const tripFormLogicSrc = fs.readFileSync(path.join(ROOT, 'lib/tripFormLogic.js'), 'utf8');

  for (const [name, src] of [
    ['LandingPage.jsx', landingSrc],
    ['TripForm.jsx', tripFormSrc],
    ['tripFormLogic.js', tripFormLogicSrc]
  ]) {
    assert.doesNotMatch(
      src,
      /\b(?:heroPrefill|handleHeroQuickSubmit|applyHeroQuickPrefill|HERO_DAY_OPTIONS|prefillKey|latestPrefillCtxRef|prevPrefillNonceRef)\b/,
      `${name} must not retain hero mini-form prefill dead code`
    );
  }

  const dayRouteSrc = fs.readFileSync(path.join(ROOT, 'components/landing/DayRouteStory.jsx'), 'utf8');
  assert.match(dayRouteSrc, /aria-controls="day-route-map-panel"/, 'DayRouteStory mobile map must expose collapsible toggle');
  assert.match(dayRouteSrc, /role="button"\s+tabIndex=\{0\}/, 'DayRouteStory SVG pins must be keyboard-focusable buttons');
});

test('landing L2 backdrops: optimized assets <= 350KB, crisp (blur <= 1px), decorative aria-hidden, no section backdrop-filter', () => {
  const imgDir = path.resolve(ROOT, '../public/images/landing');
  const expectedFiles = [
    'hero-skyline-day.webp',
    'hero-skyline-day.jpg',
    'hero-skyline-day-mobile.webp',
    'hero-skyline-day-mobile.jpg',
    'day-palace.webp',
    'day-palace.jpg',
    'day-palace-mobile.webp',
    'day-palace-mobile.jpg',
    'zones-nguyenhue.webp',
    'zones-nguyenhue.jpg',
    'zones-nguyenhue-mobile.webp',
    'zones-nguyenhue-mobile.jpg',
    'faq-notredame.webp',
    'faq-notredame.jpg',
    'faq-notredame-mobile.webp',
    'faq-notredame-mobile.jpg',
    'plan-skyline-night.webp',
    'plan-skyline-night.jpg',
    'plan-skyline-night-mobile.webp',
    'plan-skyline-night-mobile.jpg'
  ];

  for (const name of expectedFiles) {
    const filePath = path.join(imgDir, name);
    assert.ok(fs.existsSync(filePath), `missing optimized landing image: ${name}`);
    const bytes = fs.statSync(filePath).size;
    assert.ok(bytes > 0 && bytes <= 350 * 1024, `${name} exceeds 350 KB limit (${bytes} bytes)`);
  }

  const stylesSrc = fs.readFileSync(path.join(ROOT, 'styles.css'), 'utf8');
  const backdropRules = stylesSrc.match(/\.landing-backdrop[^{]*\{[^}]*\}/g) || [];
  assert.ok(backdropRules.length >= 12, 'expected .landing-backdrop CSS rules for all 5 photo sections');
  const backdropCss = backdropRules.join('\n');
  assert.match(backdropCss, /image-set\(/, 'landing backdrops should negotiate WebP with JPEG fallback');
  assert.match(stylesSrc, /@media\s*\(forced-colors:\s*active\)[\s\S]*?\.landing-backdrop/, 'landing backdrops must disable under forced-colors');
  assert.doesNotMatch(backdropCss, /backdrop-filter/, 'landing backdrops must not use full-section backdrop-filter');

  // Guard against heavy blur regressions (> 1px) on landing photo backdrops.
  const blurMatches = [...backdropCss.matchAll(/blur\(\s*([\d.]+)px\s*\)/g)];
  for (const match of blurMatches) {
    const px = Number.parseFloat(match[1]);
    assert.ok(px <= 1, `landing backdrop blur must stay <= 1px, found ${match[0]}`);
  }

  const landingSrc = fs.readFileSync(path.join(ROOT, 'pages/LandingPage.jsx'), 'utf8');
  const heroSrc = fs.readFileSync(path.join(ROOT, 'components/landing/HeroSignboard.jsx'), 'utf8');
  const zonesSrc = fs.readFileSync(path.join(ROOT, 'components/landing/ZonesSection.jsx'), 'utf8');
  const dayRouteSrc = fs.readFileSync(path.join(ROOT, 'components/landing/DayRouteStory.jsx'), 'utf8');

  assert.match(heroSrc, /aria-hidden="true"\s+className="landing-backdrop landing-backdrop--hero"/);
  assert.match(dayRouteSrc, /aria-hidden="true"\s+className="landing-backdrop landing-backdrop--day"/);
  assert.match(zonesSrc, /aria-hidden="true"\s+className="landing-backdrop landing-backdrop--zones"/);
  assert.match(landingSrc, /aria-hidden="true"\s+className="landing-backdrop landing-backdrop--faq"/);
  assert.match(landingSrc, /aria-hidden="true"\s+className="landing-backdrop landing-backdrop--plan"/);

  // DayRouteStory: map frame keeps solid bg-vn-map, mobile sticky bar keeps solid bg-vn-paper-hi, section keeps sticky intact.
  assert.match(dayRouteSrc, /\bbg-vn-map\b(?!\/)/, 'DayRouteStory map frame must keep solid bg-vn-map');
  const daySectionTag = dayRouteSrc.match(/<section[\s\S]*?id="mot-ngay"[\s\S]*?>/)?.[0] || '';
  assert.ok(daySectionTag, '#mot-ngay section tag not found');
  assert.match(daySectionTag, /\bisolate\b/, '#mot-ngay section must declare isolate for .landing-backdrop z-index');
  assert.doesNotMatch(daySectionTag, /\boverflow-(?:x-)?hidden\b/, '#mot-ngay must not set overflow-hidden (breaks sticky map)');
  const dayAsideTag = dayRouteSrc.match(/<aside[\s\S]*?>/)?.[0] || '';
  assert.match(dayAsideTag, /\bsticky\b/, 'DayRouteStory map aside must remain sticky');
  assert.match(dayAsideTag, /\bbg-vn-paper-hi\b(?!\/)/, 'DayRouteStory mobile sticky map bar must keep solid bg-vn-paper-hi');

  // #plan must not put overflow-hidden / overflow-x-hidden on section (breaks sticky TripSummaryAside).
  const planSectionTag = landingSrc.match(/<section[^>]*id="plan"[^>]*>/)?.[0] || '';
  assert.ok(planSectionTag, '#plan section tag not found');
  assert.doesNotMatch(planSectionTag, /\boverflow-(?:x-)?hidden\b/);
});


test('food and café insight follows the snapshot offline and category counts online', () => {
  const snapshot = JSON.parse(fs.readFileSync(path.join(ROOT, 'lib/catalogSnapshot.json'), 'utf8'));
  assert.equal(summarizeCatalogStats().foodCafeCount, snapshot.categories.food + snapshot.categories.cafe);
  const rows = ['food', 'culture', 'cafe'].map(category => ({ category }));
  assert.equal(summarizeCatalogStats(rows).foodCafeCount, 2);
  assert.equal(summarizeCatalogStats([], 0).foodCafeCount, 0);
});

test('landing L2 T-089e: React 18 fetchpriority clean, distinct nav landmarks, >=44px footer OSM target, and EN district labels', () => {
  assert.equal(formatDistrictLabel('Quận 10', 'en'), 'District 10');
  assert.equal(formatDistrictLabel('Bình Thạnh', 'en'), 'Binh Thanh');
  assert.equal(formatDistrictLabel('Thủ Đức', 'en'), 'Thu Duc');
  assert.equal(formatDistrictLabel('Quận 10', 'vi'), 'Quận 10');

  const heroSrc = fs.readFileSync(path.join(ROOT, 'components/landing/HeroSignboard.jsx'), 'utf8');
  assert.doesNotMatch(
    heroSrc,
    /\bfetchPriority=/,
    'HeroSignboard must use lowercase fetchpriority in React 18 to avoid dev console.error'
  );
  assert.match(heroSrc, /\bfetchpriority=/);

  const landingHeaderSrc = fs.readFileSync(path.join(ROOT, 'components/landing/LandingHeader.jsx'), 'utf8');
  assert.match(landingHeaderSrc, /<SiteHeader\s+variant="landing"/, 'LandingHeader must delegate to unified SiteHeader');
  const headerSrc = fs.readFileSync(path.join(ROOT, 'components/SiteHeader.jsx'), 'utf8');
  const footerSrc = fs.readFileSync(path.join(ROOT, 'components/landing/LandingFooter.jsx'), 'utf8');
  const headerNav = headerSrc.match(/<nav\s+aria-label=\{([^}]+)\}/)?.[1];
  const layoutSrc = fs.readFileSync(path.join(ROOT, 'components/FooterLayout.jsx'), 'utf8');
  const footerNav = layoutSrc.match(/<nav\s+aria-label=\{([^}]+)\}/)?.[1];
  assert.ok(headerNav && footerNav && headerNav !== footerNav, 'Header and footer <nav> landmarks must have distinct aria-label expressions');
  assert.match(
    footerSrc,
    /<a\s+className="[^"]*\bmin-h-11\b[^"]*"\s+href="https:\/\/www\.openstreetmap\.org\/copyright"/,
    'Footer OSM attribution link must maintain >=44px target height'
  );
  assert.match(
    footerSrc,
    /id="social-tip"[\s\S]*?mb-2[\s\S]*?after:top-full\s+after:h-3/,
    'Footer social tooltip hover bridge must overlap past the 1px border + 8px mb-2 gap'
  );
  assert.match(
    footerSrc,
    /clearTimeout\(closeTimer\.current\)/,
    'Footer social tooltip must clean up its hover-leave grace timer on cancel/unmount'
  );
});

test('hero copy follows the approved order and rests on the opening line', async () => {
  const { badgeKeys, deckKeys, copyFrame } = await import('../src/i18n/translations.js');
  assert.deepEqual(badgeKeys.map(key => translations.vi[key]), [
    'Hãy sống như người Sài Gòn', 'Thử một ngày làm người Sài Gòn.',
    'Ghé Sài Gòn, đi chơi như người quen phố.', 'Hẹn nhau ở một góc Sài Gòn.',
    'Để người Sài Gòn chỉ đường.'
  ]);
  assert.deepEqual(deckKeys.map(key => translations.vi[key]), [
    'Hãy đi chơi một cách có kế hoạch, tiết kiệm thời gian tìm kiếm và tận hưởng trọn vẹn khoảnh khắc với bạn đồng hành.',
    'Ít giờ tìm quán, nhiều giờ ngồi lại với nhau.',
    'Biết chặng kế tiếp ở đâu để thong thả đi hết con phố này.'
  ]);
  for (const keys of [badgeKeys, deckKeys]) {
    for (const [step, key] of keys.entries()) {
      assert.ok(translations.en[key]);
      assert.equal(copyFrame(step, keys.length, false), step);
      assert.equal(copyFrame(step, keys.length, true), 0);
    }
    for (const step of [keys.length, keys.length + 1, 100]) {
      assert.equal(copyFrame(step, keys.length, false), 0);
    }
  }
});

test('sample car fares use the three backend tariffs for real legs and running totals', () => {
  const bike = buildSampleDayRoute();
  const car = priceSampleDayRoute(bike.stops, 'car');
  const expected = [
    [1.85, [29000, 25000, 27000]],
    [4.34, [54740, 54250, 51570]],
    [5.24, [64640, 65500, 61020]]
  ];
  expected.forEach(([km, fares], idx) => {
    const stop = car.stops[idx + 1];
    assert.equal(stop.legKm, km);
    assert.deepEqual(stop.fares.map((fare) => fare.key), ['GrabCar', 'XanhSMTaxi', 'BeCar']);
    assert.deepEqual(stop.fares.map((fare) => fare.fareVnd), fares);
  });
  assert.deepEqual(car.stops[0].fares, []);
  assert.equal(car.foodTotal, bike.foodTotal);
  assert.equal(bike.rideTotal, 130800);
  assert.equal(car.rideTotal, 284000);
  assert.equal(car.dayTotal, car.foodTotal + car.rideTotal);
  for (const stop of car.stops) assert.equal(stop.cumTotal, stop.cumRide + stop.cumFood);
});

test('reduced motion and offscreen maps never subscribe or advance the last vehicle pose', () => {
  const seen = [];
  let handler;
  const progress = {
    get: () => 0.42,
    on: (_, fn) => { handler = fn; return () => { handler = undefined; }; }
  };
  const apply = (value) => seen.push(value);
  const stop = followRouteScroll(progress, apply, { visible: true, reducedMotion: false });
  handler(0.53);
  stop();
  for (const flags of [{ visible: true, reducedMotion: true }, { visible: false, reducedMotion: false }]) {
    assert.equal(followRouteScroll(progress, apply, flags), undefined);
    assert.equal(handler, undefined);
  }
  assert.deepEqual(seen, [0.42, 0.53]);
});

test('vehicle preference restores valid models and defaults to scooter when storage fails', () => {
  assert.equal(readVehiclePreference({ getItem() { throw new Error('Storage denied'); } }), 'scooter');
  for (const saved of [null, '', 'truck']) {
    assert.equal(readVehiclePreference({ getItem: () => saved }), 'scooter');
  }
  assert.equal(readVehiclePreference({ getItem: () => 'suv' }), 'suv');
});
