// T-125 CI guard: ko + ja must stay aligned with the Vietnamese source (vi)
// and keep the glossary chosen in the contextual translation review.
import assert from 'node:assert/strict';
import test from 'node:test';
import { translations } from '../src/i18n/translations.js';
import ko from '../src/i18n/locales/ko.js';
import ja from '../src/i18n/locales/ja.js';

const PLACEHOLDER_RE = /\{([a-zA-Z0-9_]+)\}/g;
const placeholders = (text) => [...text.matchAll(PLACEHOLDER_RE)].map((m) => m[1]).sort();

const vi = translations.vi;
const locales = { ko, ja };
const keysWhere = (dict, predicate) => Object.entries(dict).filter(([, v]) => predicate(v)).map(([k]) => k);

test('ko and ja have exactly the same keys as vi', () => {
  const viKeys = Object.keys(vi).sort();
  for (const [code, dict] of Object.entries(locales)) {
    const missing = viKeys.filter((k) => !(k in dict));
    const extra = Object.keys(dict).filter((k) => !(k in vi));
    assert.deepEqual(missing, [], `${code} is missing keys: ${missing.slice(0, 20).join(', ')}`);
    assert.deepEqual(extra, [], `${code} has keys not in vi: ${extra.slice(0, 20).join(', ')}`);
  }
});

test('every ko and ja string is non-empty and keeps the same {placeholders} as vi', () => {
  for (const [code, dict] of Object.entries(locales)) {
    const mismatches = [];
    for (const key of Object.keys(vi)) {
      const value = dict[key];
      assert.equal(typeof value, 'string', `${code}["${key}"] must be a string`);
      assert.ok(value.trim().length > 0, `${code}["${key}"] must not be empty`);
      if (placeholders(value).join() !== placeholders(vi[key]).join()) {
        mismatches.push(`${key}: vi [${placeholders(vi[key])}] vs ${code} [${placeholders(value)}]`);
      }
    }
    assert.deepEqual(mismatches, [], `${code} placeholder mismatch:\n${mismatches.join('\n')}`);
  }
});

test('ko glossary: 호찌민 spelling and Google 지도', () => {
  assert.deepEqual(keysWhere(ko, (v) => v.includes('호치민')), [], 'ko spells the city 호찌민');
  assert.deepEqual(keysWhere(ko, (v) => v.includes('Google Maps')), [], 'ko writes Google 지도, not Google Maps');
});

test('ja glossary: Google マップ, ブラウザー, and no 代替プラン (プラン means a billing plan)', () => {
  assert.deepEqual(keysWhere(ja, (v) => v.includes('Google Maps')), [], 'ja writes Google マップ, not Google Maps');
  assert.deepEqual(keysWhere(ja, (v) => /ブラウザ(?!ー)/.test(v)), [], 'ja writes ブラウザー consistently');
  assert.deepEqual(keysWhere(ja, (v) => v.includes('代替プラン')), [], 'ja uses 予備の方法 / 代替の旅程, not 代替プラン');
});

test('short unit suffixes rendered after "/" stay a bare unit', () => {
  // TimelineItem and PlaceFacts render "{price}/{suffix}", so "1인당" would read "50,000đ/1인당".
  for (const key of ['itinerary.card.perPersonShort', 'place.fact.perPersonShort']) {
    assert.equal(ko[key], '인', `ko["${key}"]`);
    assert.equal(ja[key], '人', `ja["${key}"]`);
  }
});

test('chat placeholder means "save money", not "save a file"', () => {
  assert.doesNotMatch(ko['chat.placeholder'], /저장/);
  assert.doesNotMatch(ja['chat.placeholder'], /保存/);
});
