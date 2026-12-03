// T-102b + T-112: Unified SiteHeader + LandingHeader contract with LanguageSelect dropdown.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { translations } from '../src/i18n/translations.js';

const readSrc = (rel) => readFileSync(new URL(`../src/${rel}`, import.meta.url), 'utf8');

test('header and QuickSettingsMenu share LanguageSelect while legacy LanguageToggle is removed', () => {
  const siteHeader = readSrc('components/SiteHeader.jsx');
  const landingHeader = readSrc('components/landing/LandingHeader.jsx');
  const quickSettings = readSrc('components/QuickSettingsMenu.jsx');

  assert.equal(
    existsSync(new URL('../src/components/LanguageToggle.jsx', import.meta.url)),
    false,
    'Legacy LanguageToggle.jsx must stay removed'
  );
  assert.doesNotMatch(siteHeader, /\btoggleLanguage\b/, 'SiteHeader must not call toggleLanguage');
  assert.doesNotMatch(landingHeader, /\btoggleLanguage\b/, 'LandingHeader must not call toggleLanguage');
  assert.doesNotMatch(siteHeader, /EN\s*—\s*English|VI\s*—\s*Tiếng Việt/, 'SiteHeader must not render EN/VI toggle');
  assert.match(landingHeader, /<SiteHeader\s+variant="landing"/, 'LandingHeader must wrap unified SiteHeader');
  assert.match(siteHeader, /<LanguageSelect\b/, 'SiteHeader must render LanguageSelect');
  assert.match(quickSettings, /<LanguageSelect\b/, 'QuickSettingsMenu must render LanguageSelect');
});

test('SiteHeader keeps unified desktop hierarchy, aria-current, WCAG 2.5.3, and mobile drawer a11y', () => {
  const src = readSrc('components/SiteHeader.jsx');

  // Unified z-index & no transition-all
  assert.match(src, /\bz-40\b/);
  assert.equal(src.includes('transition-all'), false, 'SiteHeader must not use transition-all');

  // Desktop order: Logo -> nav(/trips, /pricing) -> CTA(#plan) -> LanguageSelect -> NotificationBell -> QuickSettingsMenu -> Account(/settings + planBadge)
  const idxNav = src.indexOf('<nav');
  const idxTrips = src.indexOf('to="/trips"');
  const idxPricing = src.indexOf('to="/pricing"');
  const idxCta = src.indexOf('to="/#plan"');
  const idxLang = src.indexOf('<LanguageSelect');
  const idxBell = src.indexOf('<NotificationBell />');
  const idxQuick = src.indexOf('<QuickSettingsMenu');
  const idxSettings = src.indexOf('to="/settings"');

  assert.ok(idxNav > 0 && idxTrips > idxNav && idxPricing > idxTrips, 'Nav must list /trips then /pricing');
  assert.ok(idxCta > idxPricing, 'Primary CTA must follow left nav');
  assert.ok(idxLang > idxCta && idxBell > idxLang && idxQuick > idxBell, 'Utility controls must order LanguageSelect -> NotificationBell -> QuickSettingsMenu');
  assert.ok(idxSettings > idxQuick, 'Account settings link must sit outermost right on desktop');

  // Active page semantics
  assert.match(src, /aria-current=\{isMyTrips \? 'page' : undefined\}/);
  assert.match(src, /aria-current=\{isPricing \? 'page' : undefined\}/);
  assert.match(src, /aria-current=\{isSettings \? 'page' : undefined\}/);

  // WCAG 2.5.3: Account link must not use aria-label to override visible username
  const accountLinkBlock = src.slice(idxSettings, src.indexOf('</Link>', idxSettings));
  assert.doesNotMatch(accountLinkBlock, /\baria-label=/, 'Account link must not override visible name with aria-label');
  assert.match(accountLinkBlock, /planBadge/, 'Signed-in account link must display plan badge');

  // Mobile drawer contract: aria-expanded, aria-controls, Escape, data-lenis-prevent
  assert.match(src, /aria-expanded=\{mobileMenuOpen\}/);
  assert.match(src, /aria-controls=\{mobileMenuId\}/);
  assert.match(src, /event\.key === 'Escape'/);
  assert.match(src, /data-lenis-prevent/);
});

test('header i18n keys exist in both vi and en with expected labels', () => {
  const requiredKeys = [
    'nav.myTrips',
    'nav.pricing',
    'nav.plan',
    'nav.planMobile',
    'nav.menuTitle',
    'nav.menuOpen',
    'nav.menuClose'
  ];
  for (const key of requiredKeys) {
    assert.ok(translations.vi[key], `Missing VI translation for ${key}`);
    assert.ok(translations.en[key], `Missing EN translation for ${key}`);
  }
  assert.equal(translations.vi['nav.myTrips'], 'Chuyến đi của tôi');
  assert.equal(translations.vi['nav.pricing'], 'Bảng giá');
  assert.equal(translations.en['nav.myTrips'], 'My Trips');
  assert.equal(translations.en['nav.pricing'], 'Pricing');
});
