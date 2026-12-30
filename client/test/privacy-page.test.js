import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { privacy } from '../src/i18n/privacyTranslations.js';
import { excludesWelcome } from '../src/lib/welcomeAuth.js';

const source = path => readFileSync(new URL('../src/' + path, import.meta.url), 'utf8');
test('all five policy translations cover the same subjects and narrow Calendar permission', () => {
  assert.deepEqual(Object.keys(privacy).sort(), ['en','ja','ko','vi','zh']);
  for (const copy of Object.values(privacy)) {
    assert.deepEqual(Object.keys(copy), Object.keys(privacy.en));
    assert.deepEqual(Object.keys(copy.sections), Object.keys(privacy.en.sections));
    assert.match(copy.sections.calendar[1], /calendar\.app\.created/);
    assert.match(copy.sections.calendar[1], /Limited Use/);
  }
});
test('privacy is public and linked once through both footer layouts', () => {
  assert.match(source('App.jsx'), /path="\/privacy" element={<PrivacyPage/);
  assert.equal(excludesWelcome('/privacy/'), true);
  for (const path of ['components/SiteFooter.jsx','components/landing/LandingFooter.jsx'])
    assert.match(source(path), /<FooterLayout/);
  assert.equal(source('components/FooterLayout.jsx').split("'/privacy'").length, 2);
});
