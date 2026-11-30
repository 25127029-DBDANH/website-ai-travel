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
  haversineKm,
  projectCatalogMap,
  summarizeCatalogStats
} from '../src/lib/landingData.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src');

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

test('landingData: buildSampleDayRoute computes real curated-street-food costs and legs', () => {
  const seedRoute = buildSampleDayRoute([]);
  assert.equal(seedRoute.stops.length, 5);
  assert.equal(seedRoute.foodTotal, 458000);
  assert.ok(seedRoute.bikeTotal >= 60000 && seedRoute.bikeTotal <= 65000);
  assert.equal(seedRoute.dayTotal, seedRoute.foodTotal + seedRoute.bikeTotal);

  const localRoute = buildSampleDayRoute(PLACES);
  assert.equal(localRoute.stops.length, 5);
  assert.equal(localRoute.foodTotal, 458000);
  assert.ok(localRoute.bikeTotal >= 58000 && localRoute.bikeTotal <= 65000);
  assert.equal(localRoute.dayTotal, localRoute.foodTotal + localRoute.bikeTotal);
  assert.equal(localRoute.stops[0].legKm, 0);
  assert.equal(localRoute.stops[0].cumTotal, 25000);
  assert.equal(localRoute.stops[4].cumTotal, localRoute.dayTotal);
});

test('landingData: projectCatalogMap projects real catalog dots and 5 route pins', () => {
  const route = buildSampleDayRoute(PLACES);
  const map = projectCatalogMap(PLACES, route.stops);
  assert.equal(map.pins.length, 5);
  assert.ok(map.dots.length >= 25, `expected >=25 real dots in frame, got ${map.dots.length}`);
  assert.match(map.viewBox, /^0 0 1000 \d+$/);
  assert.match(map.pathD, /^M[\d.,]+ L[\d.,]+/);
});

test('landingData: summarizeCatalogStats reflects current 8 districts and detects post-#59 Q.10', () => {
  const offlineStats = summarizeCatalogStats(PLACES, 330);
  assert.equal(offlineStats.totalPlaces, 330);
  assert.equal(offlineStats.hasQ10, false);
  assert.ok(offlineStats.cheapFoodCount > 0 && offlineStats.cheapFoodCount <= offlineStats.foodCafeCount);
  assert.match(offlineStats.signDistrictsVi, /Q\.1 · Q\.3 · Q\.4 · Q\.5/);

  const mergedMock = [
    ...PLACES,
    { id: 'q10-1', name_vi: 'Chợ hoa Hồ Thị Kỷ', district: 'Quận 10', category: 'food', entry_fee_vnd: 50000 }
  ];
  const mergedStats = summarizeCatalogStats(mergedMock, 426);
  assert.equal(mergedStats.totalPlaces, 426);
  assert.equal(mergedStats.hasQ10, true);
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
    'components/landing/LandingHeader.jsx',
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

  // TripForm: heroPrefill effect must not depend on form (which would cancel smooth scroll/focus on setForm).
  const tripFormSrc = fs.readFileSync(path.join(ROOT, 'components/TripForm.jsx'), 'utf8');
  assert.match(tripFormSrc, /\[\s*heroPrefill\s*,\s*reducedMotion\s*,\s*focusPlanAfterScroll\s*\]/);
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
    'how-benthanh.webp',
    'how-benthanh.jpg',
    'how-benthanh-mobile.webp',
    'how-benthanh-mobile.jpg',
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
  assert.ok(backdropRules.length >= 12, 'expected .landing-backdrop CSS rules for all 6 photo sections');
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
  assert.match(landingSrc, /aria-hidden="true"\s+className="landing-backdrop landing-backdrop--how"/);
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
