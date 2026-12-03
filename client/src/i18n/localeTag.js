import { translations } from './translations.js';

export const STORAGE_KEY = 'hcmc_lang';
export const SUPPORTED_LANGUAGES = Object.freeze(['vi', 'en', 'zh', 'ko', 'ja']);

export const LANGUAGE_OPTIONS = Object.freeze([
  Object.freeze({ code: 'vi', label: 'Tiếng Việt', htmlLang: 'vi', locale: 'vi-VN' }),
  Object.freeze({ code: 'en', label: 'English', htmlLang: 'en', locale: 'en-US' }),
  Object.freeze({ code: 'zh', label: '简体中文', htmlLang: 'zh-Hans', locale: 'zh-CN' }),
  Object.freeze({ code: 'ko', label: '한국어', htmlLang: 'ko', locale: 'ko-KR' }),
  Object.freeze({ code: 'ja', label: '日本語', htmlLang: 'ja', locale: 'ja-JP' })
]);

const LOCALE_TAGS = Object.freeze({
  vi: 'vi-VN',
  en: 'en-US',
  zh: 'zh-CN',
  ko: 'ko-KR',
  ja: 'ja-JP'
});

const HTML_LANG_TAGS = Object.freeze({
  vi: 'vi',
  en: 'en',
  zh: 'zh-Hans',
  ko: 'ko',
  ja: 'ja'
});

export function isSupportedLanguage(code) {
  return typeof code === 'string' && SUPPORTED_LANGUAGES.includes(code);
}

export function localeTag(lang) {
  return LOCALE_TAGS[lang] || 'en-US';
}

export function htmlLangTag(lang) {
  return HTML_LANG_TAGS[lang] || 'en';
}

export function matchNavigatorLanguage(tag) {
  if (typeof tag !== 'string') return null;
  const normalized = tag.trim().toLowerCase();
  if (!normalized) return null;
  const primary = normalized.split(/[-_]/)[0];
  return SUPPORTED_LANGUAGES.includes(primary) ? primary : null;
}

export function detectBrowserLanguage(navigatorLike = globalThis.navigator) {
  if (!navigatorLike) return 'en';
  const candidates =
    Array.isArray(navigatorLike.languages) && navigatorLike.languages.length > 0
      ? navigatorLike.languages
      : navigatorLike.language
        ? [navigatorLike.language]
        : [];
  for (const candidate of candidates) {
    const matched = matchNavigatorLanguage(candidate);
    if (matched) return matched;
  }
  return 'en';
}

export function getInitialLanguage(storage = globalThis.localStorage, navigatorLike = globalThis.navigator) {
  try {
    const stored = storage?.getItem?.(STORAGE_KEY);
    if (isSupportedLanguage(stored)) return stored;
  } catch {
    // localStorage can be unavailable in private contexts.
  }
  return detectBrowserLanguage(navigatorLike);
}

const loadedDictionaries = {
  en: translations.en,
  vi: translations.vi
};

const inflightLoads = new Map();

function importLocaleChunk(code) {
  switch (code) {
    case 'zh':
      return import('./locales/zh.js');
    case 'ko':
      return import('./locales/ko.js');
    case 'ja':
      return import('./locales/ja.js');
    default:
      return Promise.resolve(null);
  }
}

export function hasLoadedLocale(code) {
  return Boolean(loadedDictionaries[code]);
}

export function getDictionary(code) {
  return loadedDictionaries[code] ?? translations.en;
}

export function lookupTranslation(lang, key) {
  return loadedDictionaries[lang]?.[key] ?? translations.en[key] ?? key;
}

export function interpolateTranslation(template, values = {}) {
  return String(template).replace(/\{(\w+)\}/g, (match, key) =>
    values[key] === undefined ? match : String(values[key])
  );
}

export function translateKey(lang, key, values = {}) {
  return interpolateTranslation(lookupTranslation(lang, key), values);
}

export function loadLocaleDictionary(code) {
  if (loadedDictionaries[code]) {
    return Promise.resolve(loadedDictionaries[code]);
  }
  if (inflightLoads.has(code)) {
    return inflightLoads.get(code);
  }
  const promise = importLocaleChunk(code)
    .then((mod) => {
      const dict = mod?.default ?? mod?.[code] ?? null;
      if (dict && typeof dict === 'object') {
        loadedDictionaries[code] = dict;
      }
      return loadedDictionaries[code] ?? translations.en;
    })
    .finally(() => {
      inflightLoads.delete(code);
    });
  inflightLoads.set(code, promise);
  return promise;
}

export function stepLanguageListboxKey(key, { open, activeIndex, selectedIndex, count }) {
  const safeCount = Math.max(1, Number(count) || 1);
  const safeSelected = Math.max(0, Math.min(safeCount - 1, Number(selectedIndex) || 0));
  const safeActive = Math.max(0, Math.min(safeCount - 1, Number(activeIndex) || 0));

  if (!open) {
    switch (key) {
      case 'ArrowDown':
      case 'ArrowUp':
      case 'Enter':
      case ' ':
        return { action: 'open', nextIndex: safeSelected, preventDefault: true };
      case 'Home':
        return { action: 'open', nextIndex: 0, preventDefault: true };
      case 'End':
        return { action: 'open', nextIndex: safeCount - 1, preventDefault: true };
      default:
        return { action: 'none', nextIndex: safeSelected, preventDefault: false };
    }
  }

  switch (key) {
    case 'ArrowDown':
      return { action: 'move', nextIndex: (safeActive + 1) % safeCount, preventDefault: true };
    case 'ArrowUp':
      return { action: 'move', nextIndex: (safeActive - 1 + safeCount) % safeCount, preventDefault: true };
    case 'Home':
      return { action: 'move', nextIndex: 0, preventDefault: true };
    case 'End':
      return { action: 'move', nextIndex: safeCount - 1, preventDefault: true };
    case 'Enter':
    case ' ':
      return { action: 'select', nextIndex: safeActive, preventDefault: true };
    case 'Escape':
      return { action: 'close', nextIndex: safeSelected, preventDefault: true };
    case 'Tab':
      return { action: 'dismiss', nextIndex: safeSelected, preventDefault: false };
    default:
      return { action: 'none', nextIndex: safeActive, preventDefault: false };
  }
}
