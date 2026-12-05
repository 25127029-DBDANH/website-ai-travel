// T-124 CI guard: en + zh must stay aligned with the Vietnamese source (vi) and
// keep a consistent glossary after the contextual translation review.
import assert from 'node:assert/strict';
import test from 'node:test';
import { translations } from '../src/i18n/translations.js';
import zh from '../src/i18n/locales/zh.js';

const PLACEHOLDER_RE = /\{([a-zA-Z0-9_]+)\}/g;
const placeholders = (text) => [...text.matchAll(PLACEHOLDER_RE)].map((m) => m[1]).sort();

const vi = translations.vi;
const locales = { en: translations.en, zh };

test('en and zh have exactly the same keys as vi', () => {
  const viKeys = Object.keys(vi).sort();
  for (const [code, dict] of Object.entries(locales)) {
    const missing = viKeys.filter((k) => !(k in dict));
    const extra = Object.keys(dict).filter((k) => !(k in vi));
    assert.deepEqual(missing, [], `${code} is missing keys: ${missing.slice(0, 20).join(', ')}`);
    assert.deepEqual(extra, [], `${code} has keys not in vi: ${extra.slice(0, 20).join(', ')}`);
  }
});

test('every en and zh string keeps the same {placeholders} as vi', () => {
  for (const [code, dict] of Object.entries(locales)) {
    const mismatches = Object.keys(vi)
      .filter((key) => typeof dict[key] === 'string')
      .filter((key) => placeholders(dict[key]).join() !== placeholders(vi[key]).join())
      .map((key) => `${key}: vi [${placeholders(vi[key])}] vs ${code} [${placeholders(dict[key])}]`);
    assert.deepEqual(mismatches, [], `${code} placeholder mismatch:\n${mismatches.join('\n')}`);
  }
});

test('en and zh strings are non-empty and never left in Vietnamese', () => {
  // Vietnamese-only letters; place names are written without diacritics in en/zh copy.
  const VI_ONLY = /[ăâđêôơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/i;
  // Keys that intentionally show Vietnamese (brand, language switch, sample alt text with proper names).
  const allowVietnamese = new Set([
    'brand.name',
    'chat.title',
    'chat.initialMessageVi',
    'landing.footer.switchLang',
    'hero.photo4Alt',
    'billing.pricing.eyebrow'
  ]);
  for (const [code, dict] of Object.entries(locales)) {
    const leaked = [];
    for (const key of Object.keys(vi)) {
      const value = dict[key];
      assert.equal(typeof value, 'string', `${code}["${key}"] must be a string`);
      assert.ok(value.trim().length > 0, `${code}["${key}"] must not be empty`);
      // "14,000đ" is the dong currency sign, not untranslated text.
      const text = value.replace(/(\d)đ/g, '$1');
      if (!allowVietnamese.has(key) && VI_ONLY.test(text)) leaked.push(`${key}: ${value}`);
    }
    assert.deepEqual(leaked, [], `${code} still contains Vietnamese text:\n${leaked.join('\n')}`);
  }
});

test('zh glossary stays consistent (formal 您, 打卡 for check-in, Google 地图)', () => {
  const informalYou = Object.entries(zh).filter(([, v]) => v.includes('你'));
  assert.deepEqual(informalYou.map(([k]) => k), [], 'zh should address the user as 您, not 你');

  const signIn = Object.entries(zh).filter(([, v]) => v.includes('签到'));
  assert.deepEqual(signIn.map(([k]) => k), [], 'zh uses 打卡 for check-in, not 签到');

  const englishMaps = Object.entries(zh).filter(([, v]) => v.includes('Google Maps'));
  assert.deepEqual(englishMaps.map(([k]) => k), [], 'zh writes Google 地图, not Google Maps');
});

test('en and zh write time ranges with an en dash, not a hyphen', () => {
  const HYPHEN_RANGE = /\d{1,2}:\d{2}\s?-\s?\d{1,2}:\d{2}|\b\d{1,2}-\d{1,2} (?:seconds|minutes)\b/;
  for (const [code, dict] of Object.entries(locales)) {
    const bad = Object.entries(dict).filter(([, v]) => HYPHEN_RANGE.test(v)).map(([k, v]) => `${k}: ${v}`);
    assert.deepEqual(bad, [], `${code} uses a hyphen in a range:\n${bad.join('\n')}`);
  }
});
