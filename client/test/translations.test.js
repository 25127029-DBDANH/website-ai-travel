import test from 'node:test';
import assert from 'node:assert/strict';
import { interpolateTranslation, loadLocaleDictionary, translateKey } from '../src/i18n/localeTag.js';
import { translations } from '../src/i18n/translations.js';
import { makeFallbackConcept } from '../src/lib/tripFormLogic.js';

test('i18n: translations has matching keys between vi and en', () => {
  const viKeys = Object.keys(translations.vi).sort();
  const enKeys = Object.keys(translations.en).sort();

  const missingInEn = viKeys.filter((k) => !(k in translations.en));
  const missingInVi = enKeys.filter((k) => !(k in translations.vi));

  assert.deepEqual(missingInEn, [], `Keys in VI but missing in EN: ${missingInEn.join(', ')}`);
  assert.deepEqual(missingInVi, [], `Keys in EN but missing in VI: ${missingInVi.join(', ')}`);
});

test('i18n: interpolation placeholders match between vi and en', () => {
  const placeholderRegex = /\{([a-zA-Z0-9_]+)\}/g;

  for (const key of Object.keys(translations.vi)) {
    const viText = translations.vi[key];
    const enText = translations.en[key];

    const viMatches = [...viText.matchAll(placeholderRegex)].map((m) => m[1]).sort();
    const enMatches = [...enText.matchAll(placeholderRegex)].map((m) => m[1]).sort();

    assert.deepEqual(
      viMatches,
      enMatches,
      `Placeholder mismatch in key "${key}": VI has [${viMatches.join(', ')}], EN has [${enMatches.join(', ')}]`
    );
  }
});

test('i18n: eliminates robotic/AI clichés and adheres to natural human tone', () => {
  const vi = translations.vi;

  const roboticPhrases = [
    'Trợ lý lịch trình AI',
    'Trợ lý du lịch AI',
    'AI sẽ tìm địa điểm thật',
    'tôn trọng giờ mở cửa',
    'Vận hành bởi Gemini',
    'hỏi một câu thông minh',
    'tìm địa điểm đã xác thực',
    'ngôn ngữ đời thường',
    'Chúng tôi hiểu được',
    'Điểm biên tập',
    'không làm bạn bất ngờ'
  ];

  for (const phrase of roboticPhrases) {
    const foundIn = Object.entries(vi).filter(([, val]) => typeof val === 'string' && val.includes(phrase));
    assert.equal(
      foundIn.length,
      0,
      `Robotic phrase "${phrase}" still exists in keys: ${foundIn.map(([k]) => k).join(', ')}`
    );
  }

  // Verify key humanized phrases are present
  assert.match(vi['brand.tagline'], /bạn đồng hành/i);
  assert.match(vi['form.sentence.parsed'], /tụi mình|nắm được/i);
  assert.match(vi['itinerary.card.editorScore'], /chọn lọc|yêu thích/i);
});

test('CI guard (T-161): no hardcoded Gemini in UI translations and dynamic {model} keys work across all 5 locales', async () => {
  const dynamicKeys = [
    'notifications.ai.label',
    'notifications.ai.ok',
    'notifications.ai.degraded',
    'notifications.ai.quota',
    'settings.subtitle',
    'form.concept.fallbackConfirm',
    'form.concept.badgeAi',
    'form.concept.fallbackUnreachable',
    'form.concept.fallbackNoReply',
    'trip.toast.createdFallback'
  ];

  const dicts = {
    vi: translations.vi,
    en: translations.en,
    zh: await loadLocaleDictionary('zh'),
    ko: await loadLocaleDictionary('ko'),
    ja: await loadLocaleDictionary('ja')
  };

  for (const [lang, dict] of Object.entries(dicts)) {
    assert.equal(typeof dict['ai.defaultName'], 'string', `${lang} missing ai.defaultName`);
    assert.ok(dict['ai.defaultName'].trim().length > 0, `${lang} empty ai.defaultName`);
    assert.equal('form.concept.badgeGemini' in dict, false, `${lang} must not keep form.concept.badgeGemini`);

    const hardcoded = Object.entries(dict)
      .filter(([, value]) => typeof value === 'string' && /gemini/i.test(value))
      .map(([key]) => key);
    assert.deepEqual(hardcoded, [], `${lang} has hardcoded Gemini copy in: ${hardcoded.join(', ')}`);

    for (const key of dynamicKeys) {
      assert.ok(dict[key]?.includes('{model}'), `${lang}["${key}"] must interpolate {model}`);
      for (const model of ['GPT', dict['ai.defaultName']]) {
        const rendered = interpolateTranslation(dict[key], { model });
        assert.ok(rendered.includes(model), `${lang}["${key}"] failed to render ${model}`);
        assert.equal(rendered.includes('{model}'), false, `${lang}["${key}"] left raw placeholder`);
      }
    }
  }

  // makeFallbackConcept uses supplied model name and falls back to ai.defaultName when omitted.
  const req = { days: 2, preferences: ['food'], districts: ['District 1'], budget: 2_000_000 };
  const fmt = (amount) => `${amount} VND`;
  const withGpt = makeFallbackConcept(req, new Error('timeout'), fmt, 'en', 'GPT');
  assert.ok(withGpt.confirmation_question.includes('GPT'));
  const withDefault = makeFallbackConcept(req, new Error('timeout'), fmt, 'vi');
  assert.ok(withDefault.confirmation_question.includes(translateKey('vi', 'ai.defaultName')));
  assert.equal(withDefault.confirmation_question.includes('{model}'), false);
});

test('i18n (T-229): essential cookie notice keys exist across all 5 locales with expected vi/en copy', async () => {
  const dicts = {
    vi: translations.vi,
    en: translations.en,
    zh: await loadLocaleDictionary('zh'),
    ko: await loadLocaleDictionary('ko'),
    ja: await loadLocaleDictionary('ja')
  };

  for (const [lang, dict] of Object.entries(dicts)) {
    for (const key of ['settings.privacy.cookies', 'quick.privacyCookies']) {
      assert.equal(typeof dict[key], 'string', `${lang} missing ${key}`);
      assert.ok(dict[key].trim().length > 0, `${lang} empty ${key}`);
    }
  }

  assert.equal(
    dicts.vi['settings.privacy.cookies'],
    'Trang chỉ dùng 1 cookie bắt buộc để giữ bạn đăng nhập. Không dùng cookie quảng cáo hay theo dõi.'
  );
  assert.equal(
    dicts.en['settings.privacy.cookies'],
    'This site uses one essential cookie to keep you signed in. No advertising or tracking cookies.'
  );
  assert.equal(
    dicts.vi['quick.privacyCookies'],
    'Chỉ dùng 1 cookie bắt buộc để giữ đăng nhập; không có cookie quảng cáo hay theo dõi.'
  );
});

