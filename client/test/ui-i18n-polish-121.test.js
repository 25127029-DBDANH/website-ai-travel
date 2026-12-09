import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { resolveTripVehicle } from '../src/components/landing/dayRouteMapLogic.js';
import ja from '../src/i18n/locales/ja.js';
import ko from '../src/i18n/locales/ko.js';
import zh from '../src/i18n/locales/zh.js';
import { translations } from '../src/i18n/translations.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readSrc = (relPath) => fs.readFileSync(path.join(ROOT, relPath), 'utf8');

test('all 5 locales define generic 404 copy, 5-step form subtitle, and matching quick-fill hint', () => {
  const dicts = { en: translations.en, vi: translations.vi, ja, ko, zh };
  for (const [lang, dict] of Object.entries(dicts)) {
    assert.ok(dict['notFound.title']?.trim(), `${lang} missing notFound.title`);
    assert.ok(dict['notFound.body']?.trim(), `${lang} missing notFound.body`);
    assert.notEqual(
      dict['notFound.title'],
      dict['itinerary.notFound.title'],
      `${lang} notFound.title must stay distinct from itinerary.notFound.title`
    );
    assert.ok(
      dict['form.quickFill.hint'].includes(dict['form.intro.sentenceApply']),
      `${lang} form.quickFill.hint should reference form.intro.sentenceApply`
    );
  }
  assert.doesNotMatch(translations.vi['form.subtitle'], /4 câu/);
  assert.doesNotMatch(translations.en['form.subtitle'], /four questions/i);
  assert.doesNotMatch(ja['form.subtitle'], /4つの質問/);
  assert.doesNotMatch(ko['form.subtitle'], /질문 네 가지/);
  assert.doesNotMatch(zh['form.subtitle'], /四个问题/);
});

test('ja and ko locales contain no raw Quận or Chợ Lớn leaks', () => {
  for (const [lang, dict] of Object.entries({ ja, ko })) {
    const leaks = Object.entries(dict)
      .filter(([, value]) => /Quận|Chợ Lớn/.test(value))
      .map(([key]) => key);
    assert.deepEqual(leaks, [], `${lang} still contains untranslated district names: ${leaks.join(', ')}`);
  }
});

test('resolveTripVehicle picks bike/car assets matching trip transportMode', () => {
  assert.equal(resolveTripVehicle('grab_bike', 'sedan'), 'scooter');
  assert.equal(resolveTripVehicle('grab_bike', 'ebike'), 'ebike');
  assert.equal(resolveTripVehicle('grab_car', 'scooter'), 'sedan');
  assert.equal(resolveTripVehicle('grab_car', 'suv'), 'suv');
});

test('UI and a11y polish invariants hold across components', () => {
  const notFound = readSrc('src/pages/NotFoundPage.jsx');
  assert.match(notFound, /notFound\.title/);
  assert.match(notFound, /notFound\.body/);

  const authModal = readSrc('src/components/AuthModal.jsx');
  assert.match(authModal, /id="auth-form"[\s\S]*?noValidate/);

  const landingFooter = readSrc('src/components/landing/LandingFooter.jsx');
  assert.match(landingFooter, /formatDistrictLabel/);

  const gallery = readSrc('src/components/place/PlaceGallery.jsx');
  assert.match(gallery, /hasFailed \|\| !String\(photo\?\.url \|\| ''\)\.trim\(\)/);

  const drawer = readSrc('src/components/place/PlaceDrawer.jsx');
  assert.doesNotMatch(drawer, /className="truncate">\{t\('place\.directions'\)\}/);
  assert.match(drawer, /className="whitespace-nowrap">\{t\('place\.directions'\)\}/);

  const tripPage = readSrc('src/pages/TripPage.jsx');
  assert.match(tripPage, /role="tablist"[\s\S]*?min-w-0 flex-1/);

  const zonesSection = readSrc('src/components/landing/ZonesSection.jsx');
  assert.match(zonesSection, /<h2[\s\S]*?<span className="sr-only">\{heading\}<\/span>/);

  for (const rel of ['src/components/FooterLayout.jsx', 'src/components/SiteHeader.jsx']) {
    const src = readSrc(rel);
    assert.match(src, /aria-label=\{t\('brand\.name'\)\}/, `${rel} missing brand aria-label`);
  }
});
