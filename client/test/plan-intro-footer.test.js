// T-249: Bước đầu trang /plan đặt khung mô tả trước, hai nút bắt đầu nằm trong thanh dính đáy ở cuối form.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import ja from '../src/i18n/locales/ja.js';
import ko from '../src/i18n/locales/ko.js';
import zh from '../src/i18n/locales/zh.js';
import { translations } from '../src/i18n/translations.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readSrc = (rel) => fs.readFileSync(path.join(ROOT, 'src', rel), 'utf8');

test('TripIntro renders sentence quick-fill before TripIntroFooter and keeps sticky footer at all widths', () => {
  const introSrc = readSrc('components/tripForm/TripIntro.jsx');
  const formSrc = readSrc('components/TripForm.jsx');
  const controlsSrc = readSrc('components/tripForm/controls.jsx');

  // Order inside TripIntro.jsx: StepHeader -> #trip-quickfill -> SAMPLE_KEYS -> TripIntroFooter (quickCreate -> manual)
  const headerIdx = introSrc.indexOf('<StepHeader');
  const quickFillIdx = introSrc.indexOf('id="trip-quickfill"');
  const samplesIdx = introSrc.indexOf('SAMPLE_KEYS.map');
  const footerIdx = introSrc.indexOf('export function TripIntroFooter');
  const quickIdx = introSrc.indexOf("t('form.intro.quickCreate')");
  const manualIdx = introSrc.indexOf("t('form.intro.manual')");

  assert.ok(headerIdx > 0 && quickFillIdx > headerIdx, 'StepHeader must precede #trip-quickfill');
  assert.ok(samplesIdx > quickFillIdx, 'sample prompts must follow #trip-quickfill');
  assert.ok(footerIdx > samplesIdx, 'TripIntroFooter must follow sample prompts');
  assert.ok(quickIdx > footerIdx && manualIdx > quickIdx, 'quickCreate precedes manual inside TripIntroFooter');

  // TripIntroFooter uses WizardFooterBar with alwaysSticky, secondary quickCreate (left) and primary manual (right)
  const footerBody = introSrc.slice(footerIdx);
  assert.match(footerBody, /<WizardFooterBar\s+alwaysSticky\b/);
  assert.match(footerBody, /btn-secondary[\s\S]*?form\.intro\.quickCreate/);
  assert.match(footerBody, /btn-primary[\s\S]*?form\.intro\.manual/);
  assert.match(footerBody, /grid-cols-2/);
  assert.match(footerBody, /sm:justify-between/);

  // Focusable controls in TripIntro reserve bottom scroll margin for the sticky footer (WCAG 2.4.11)
  assert.match(introSrc, /scroll-mb-24/);

  // TripForm renders TripIntroFooter at the end of the intro step and keeps WizardFooter for subsequent steps
  assert.match(formSrc, /import TripIntro,\s*\{\s*TripIntroFooter\s*\}\s*from '\.\/tripForm\/TripIntro\.jsx'/);
  assert.match(formSrc, /isIntro\s*\?\s*\(\s*<TripIntroFooter\b/);
  assert.match(formSrc, /:\s*\(\s*<WizardFooter\b/);

  // WizardFooterBar stays sticky at all widths when alwaysSticky=true, and keeps lg:static for standard WizardFooter
  const barIdx = controlsSrc.indexOf('export function WizardFooterBar(');
  const wizardFooterIdx = controlsSrc.indexOf('export function WizardFooter(');
  assert.ok(barIdx > 0 && wizardFooterIdx > barIdx);
  const barSrc = controlsSrc.slice(barIdx, wizardFooterIdx);
  assert.match(barSrc, /sticky bottom-0/);
  assert.match(barSrc, /alwaysSticky/);
  assert.match(barSrc, /lg:static/);
  assert.match(controlsSrc.slice(wizardFooterIdx), /<WizardFooterBar>/);
});

test('T-249 i18n copy drops leading "Or/Hoặc", marks sentence input optional, and keeps start hint concise in 5 locales', () => {
  const specs = [
    { lang: 'vi', dict: translations.vi, forbidden: /^Hoặc\b/i, optional: /không bắt buộc/i },
    { lang: 'en', dict: translations.en, forbidden: /^Or\b/i, optional: /optional/i },
    { lang: 'zh', dict: zh, forbidden: /^或者/, optional: /选填/ },
    { lang: 'ja', dict: ja, forbidden: /^または/, optional: /任意/ },
    { lang: 'ko', dict: ko, forbidden: /^또는/, optional: /선택/ }
  ];

  for (const { lang, dict, forbidden, optional } of specs) {
    const label = dict['form.intro.sentenceLabel'];
    const hint = dict['form.step.start.hint'];
    assert.equal(typeof label, 'string', `${lang} missing form.intro.sentenceLabel`);
    assert.equal(typeof hint, 'string', `${lang} missing form.step.start.hint`);
    assert.doesNotMatch(label, forbidden, `${lang} sentenceLabel must not start with "Or/Hoặc"`);
    assert.match(label, optional, `${lang} sentenceLabel must indicate optional`);
    assert.ok(hint.trim().length > 0 && hint.trim().length <= 120, `${lang} start.hint should be concise`);
  }
});
