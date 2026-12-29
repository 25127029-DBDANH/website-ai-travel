import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import {
  detectBrowserLanguage,
  getInitialLanguage,
  htmlLangTag,
  LANGUAGE_OPTIONS,
  loadLocaleDictionary,
  localeTag,
  lookupTranslation,
  stepLanguageListboxKey,
  STORAGE_KEY,
  SUPPORTED_LANGUAGES
} from '../src/i18n/localeTag.js';
import { translations } from '../src/i18n/translations.js';
import { formatDistrictLabel } from '../src/lib/landingData.js';
import { formatBillingDate, formatPlanPriceVnd, getPlanDisplayName } from '../src/lib/billing.js';
import { formatDayLabel, formatRelativeTime, formatVnd } from '../src/lib/format.js';
import { formatRelativeTime as formatNotificationTime } from '../src/lib/notifications.js';

const PLACEHOLDER_RE = /\{([a-zA-Z0-9_]+)\}/g;

test('localeTag, htmlLangTag, and LANGUAGE_OPTIONS cover all 5 languages', () => {
  assert.deepEqual(SUPPORTED_LANGUAGES, ['vi', 'en', 'zh', 'ko', 'ja']);
  assert.equal(LANGUAGE_OPTIONS.length, 5);
  assert.deepEqual(
    LANGUAGE_OPTIONS.map((item) => [item.code, item.label]),
    [
      ['vi', 'Tiếng Việt'],
      ['en', 'English'],
      ['zh', '简体中文'],
      ['ko', '한국어'],
      ['ja', '日本語']
    ]
  );

  assert.equal(localeTag('vi'), 'vi-VN');
  assert.equal(localeTag('en'), 'en-US');
  assert.equal(localeTag('zh'), 'zh-CN');
  assert.equal(localeTag('ko'), 'ko-KR');
  assert.equal(localeTag('ja'), 'ja-JP');
  assert.equal(localeTag('fr'), 'en-US');
  assert.equal(localeTag(undefined), 'en-US');

  assert.equal(htmlLangTag('vi'), 'vi');
  assert.equal(htmlLangTag('en'), 'en');
  assert.equal(htmlLangTag('zh'), 'zh-Hans');
  assert.equal(htmlLangTag('ko'), 'ko');
  assert.equal(htmlLangTag('ja'), 'ja');
  assert.equal(htmlLangTag('unknown'), 'en');
});

test('detectBrowserLanguage and getInitialLanguage negotiate navigator.languages with en fallback', () => {
  assert.equal(detectBrowserLanguage({ languages: ['ja-JP', 'en-US'] }), 'ja');
  assert.equal(detectBrowserLanguage({ languages: ['ko-KR'] }), 'ko');
  assert.equal(detectBrowserLanguage({ languages: ['zh-Hans-CN', 'en'] }), 'zh');
  assert.equal(detectBrowserLanguage({ languages: ['vi-VN'] }), 'vi');
  assert.equal(detectBrowserLanguage({ languages: ['fr-FR', 'de-DE'] }), 'en');
  assert.equal(detectBrowserLanguage({ languages: ['fr-FR', 'ko'] }), 'ko');
  assert.equal(detectBrowserLanguage({ language: 'ja' }), 'ja');
  assert.equal(detectBrowserLanguage(null), 'en');

  const emptyStore = { getItem: () => null };
  assert.equal(getInitialLanguage(emptyStore, { languages: ['ko-KR'] }), 'ko');

  const validStore = { getItem: (k) => (k === STORAGE_KEY ? 'ja' : null) };
  assert.equal(getInitialLanguage(validStore, { languages: ['vi-VN'] }), 'ja');

  const invalidStore = { getItem: () => 'es' };
  assert.equal(getInitialLanguage(invalidStore, { languages: ['zh-TW'] }), 'zh');
});

test('CI guard: zh, ko, ja locales exist, load dynamically, match 100% of en keys and {placeholders}', async () => {
  const enKeys = Object.keys(translations.en).sort();
  assert.ok(enKeys.length > 900, 'Expected full English dictionary');

  for (const code of ['zh', 'ko', 'ja']) {
    const relUrl = new URL(`../src/i18n/locales/${code}.js`, import.meta.url);
    assert.equal(existsSync(relUrl), true, `Missing locale file locales/${code}.js`);

    const mod = await import(relUrl.href);
    const dict = mod.default ?? mod[code];
    assert.ok(dict && typeof dict === 'object', `locales/${code}.js must export a dictionary object`);

    const localeKeys = Object.keys(dict).sort();
    const missing = enKeys.filter((k) => !(k in dict));
    const extra = localeKeys.filter((k) => !(k in translations.en));

    assert.deepEqual(missing, [], `Keys missing in ${code}: ${missing.slice(0, 20).join(', ')}`);
    assert.deepEqual(extra, [], `Unexpected extra keys in ${code}: ${extra.slice(0, 20).join(', ')}`);

    for (const key of enKeys) {
      const val = dict[key];
      assert.equal(typeof val, 'string', `${code}["${key}"] must be a string`);
      assert.ok(val.trim().length > 0, `${code}["${key}"] must not be empty`);

      const enPlaceholders = [...translations.en[key].matchAll(PLACEHOLDER_RE)].map((m) => m[1]).sort();
      const locPlaceholders = [...val.matchAll(PLACEHOLDER_RE)].map((m) => m[1]).sort();
      assert.deepEqual(
        locPlaceholders,
        enPlaceholders,
        `Placeholder mismatch in ${code}["${key}"]: got [${locPlaceholders.join(', ')}], expected [${enPlaceholders.join(', ')}]`
      );
    }

    assert.equal(
      dict['landing.footer.switchLang'],
      'English',
      `${code} footer switchLang must offer English, not Vietnamese`
    );

    const loaded = await loadLocaleDictionary(code);
    assert.equal(loaded['quick.title'], dict['quick.title']);
    assert.equal(lookupTranslation(code, 'quick.title'), dict['quick.title']);
  }

  // Fallback chain: lang -> en -> key
  assert.equal(lookupTranslation('ja', '__nonexistent_key__'), '__nonexistent_key__');
  assert.equal(lookupTranslation('unknown', 'quick.title'), translations.en['quick.title']);
});

test('LanguageSelect keyboard state machine and inline SVG flags meet a11y rules', () => {
  // Closed state
  assert.deepEqual(
    stepLanguageListboxKey('ArrowDown', { open: false, activeIndex: 0, selectedIndex: 2, count: 5 }),
    { action: 'open', nextIndex: 2, preventDefault: true }
  );
  assert.deepEqual(
    stepLanguageListboxKey('Home', { open: false, activeIndex: 2, selectedIndex: 2, count: 5 }),
    { action: 'open', nextIndex: 0, preventDefault: true }
  );
  assert.deepEqual(
    stepLanguageListboxKey('End', { open: false, activeIndex: 2, selectedIndex: 2, count: 5 }),
    { action: 'open', nextIndex: 4, preventDefault: true }
  );

  // Open state navigation & wrap-around
  assert.deepEqual(
    stepLanguageListboxKey('ArrowDown', { open: true, activeIndex: 4, selectedIndex: 1, count: 5 }),
    { action: 'move', nextIndex: 0, preventDefault: true }
  );
  assert.deepEqual(
    stepLanguageListboxKey('ArrowUp', { open: true, activeIndex: 0, selectedIndex: 1, count: 5 }),
    { action: 'move', nextIndex: 4, preventDefault: true }
  );
  assert.deepEqual(
    stepLanguageListboxKey('Home', { open: true, activeIndex: 3, selectedIndex: 1, count: 5 }),
    { action: 'move', nextIndex: 0, preventDefault: true }
  );
  assert.deepEqual(
    stepLanguageListboxKey('End', { open: true, activeIndex: 1, selectedIndex: 1, count: 5 }),
    { action: 'move', nextIndex: 4, preventDefault: true }
  );
  assert.deepEqual(
    stepLanguageListboxKey('Enter', { open: true, activeIndex: 3, selectedIndex: 1, count: 5 }),
    { action: 'select', nextIndex: 3, preventDefault: true }
  );
  assert.deepEqual(
    stepLanguageListboxKey('Escape', { open: true, activeIndex: 3, selectedIndex: 1, count: 5 }),
    { action: 'close', nextIndex: 1, preventDefault: true }
  );

  const selectSrc = readFileSync(new URL('../src/components/LanguageSelect.jsx', import.meta.url), 'utf8');
  for (const code of SUPPORTED_LANGUAGES) {
    assert.match(
      selectSrc,
      new RegExp(`case '${code}':[\\s\\S]*?<svg[^>]*aria-hidden="true"`),
      `FlagIcon(${code}) must render aria-hidden inline <svg>`
    );
  }
  assert.ok(selectSrc.includes('aria-haspopup="listbox"'));
  assert.ok(selectSrc.includes('role="listbox"'));
  assert.ok(selectSrc.includes('role="option"'));
  assert.doesNotMatch(selectSrc, /[\u{1F1E6}-\u{1F1FF}]/u, 'LanguageSelect must not use flag emojis');
});

test('formatting helpers use localeTag and avoid leaking Vietnamese in zh/ko/ja', async () => {
  await Promise.all(['zh', 'ko', 'ja'].map((code) => loadLocaleDictionary(code)));

  assert.equal(formatDistrictLabel('Quận 1', 'vi'), 'Quận 1');
  assert.equal(formatDistrictLabel('Bình Thạnh', 'vi'), 'Bình Thạnh');
  assert.equal(formatDistrictLabel('Thủ Đức', 'vi'), 'Thủ Đức');
  assert.deepEqual(
    ['en', 'zh', 'ko', 'ja'].map((code) => [
      formatDistrictLabel('Bình Thạnh', code),
      formatDistrictLabel('Thủ Đức', code),
      formatDistrictLabel('TP. Thủ Đức', code)
    ]),
    [
      ['Binh Thanh', 'Thu Duc', 'Thu Duc'],
      ['平盛郡', '守德市', '守德市'],
      ['빈탄군', '투득시', '투득시'],
      ['ビンタイン区', 'トゥドゥック市', 'トゥドゥック市']
    ]
  );
  for (const code of ['en', 'zh', 'ko', 'ja']) {
    const d1 = formatDistrictLabel('Quận 1', code);
    const bt = formatDistrictLabel('Bình Thạnh', code);
    const td = formatDistrictLabel('Thủ Đức', code);
    assert.doesNotMatch(d1, /Quận/i, `formatDistrictLabel leaked Quận in ${code}: ${d1}`);
    assert.doesNotMatch(bt, /[ăâđêôơưáàảãạ]/i, `formatDistrictLabel leaked Vietnamese diacritics in ${code}: ${bt}`);
    assert.doesNotMatch(td, /[ăâđêôơưáàảãạ]/i, `formatDistrictLabel leaked Vietnamese diacritics in ${code}: ${td}`);
  }

  for (const code of ['zh', 'ko', 'ja']) {
    const dayLabel = formatDayLabel(code, 2);
    assert.doesNotMatch(dayLabel, /Ngày/i, `formatDayLabel leaked Vietnamese in ${code}: ${dayLabel}`);
    assert.ok(dayLabel.includes('2'));

    const rel = formatRelativeTime(code, Date.now() - 5 * 60_000, Date.now());
    assert.doesNotMatch(rel, /phút|trước/i, `formatRelativeTime leaked Vietnamese in ${code}: ${rel}`);

    const notifRel = formatNotificationTime(new Date(Date.now() - 5 * 60_000).toISOString(), Date.now(), code, 'now');
    assert.doesNotMatch(notifRel, /phút|trước/i, `notifications formatRelativeTime leaked Vietnamese in ${code}: ${notifRel}`);

    const freeName = getPlanDisplayName('free', code, { plan_name_vi: 'Đại Trà', plan_name_en: 'Standard' });
    assert.doesNotMatch(freeName, /Đại Trà/i, `getPlanDisplayName leaked Vietnamese in ${code}: ${freeName}`);

    assert.ok(formatVnd(150_000, code).includes('150,000'));
    assert.ok(formatPlanPriceVnd(99_000, code).includes('99,000'));
    assert.ok(formatBillingDate('2026-12-03T10:00:00Z', code).includes('2026'));
  }
});

test('each East Asian language starts from its own system fonts, without webfont fetches', () => {
  const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
  const tailwindSrc = readFileSync(new URL('../tailwind.config.js', import.meta.url), 'utf8');
  assert.ok(tailwindSrc.includes('var(--font-cjk)'));
  const fontsFor = (lang) => css.match(new RegExp(`:lang\\(${lang}\\) \\{\\s*--font-cjk: ([^;]+);`))?.[1] || '';
  // One font per system: macOS/iOS, Windows, Android/Linux.
  for (const [lang, fonts] of Object.entries({
    ja: ['Hiragino Sans', 'Yu Gothic', 'Noto Sans CJK JP'],
    ko: ['Apple SD Gothic Neo', 'Malgun Gothic', 'Noto Sans CJK KR'],
    'zh-Hans': ['PingFang SC', 'Microsoft YaHei', 'Noto Sans CJK SC']
  })) {
    for (const font of fonts) assert.ok(fontsFor(lang).includes(font), `${lang} is missing "${font}"`);
  }
  // Chinese shapes in Japanese text was the bug: 直, 骨, 角 are drawn differently.
  assert.equal(/PingFang|YaHei|CJK SC/.test(fontsFor('ja')), false);
});
