import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  detectBrowserLanguage,
  getDictionary,
  getInitialLanguage,
  hasLoadedLocale,
  htmlLangTag,
  interpolateTranslation,
  isSupportedLanguage,
  LANGUAGE_OPTIONS,
  loadLocaleDictionary,
  localeTag,
  lookupTranslation,
  STORAGE_KEY,
  SUPPORTED_LANGUAGES,
  translateKey
} from './localeTag.js';

export {
  detectBrowserLanguage,
  getDictionary,
  getInitialLanguage,
  hasLoadedLocale,
  htmlLangTag,
  interpolateTranslation,
  isSupportedLanguage,
  LANGUAGE_OPTIONS,
  loadLocaleDictionary,
  localeTag,
  lookupTranslation,
  STORAGE_KEY,
  SUPPORTED_LANGUAGES,
  translateKey
};

const I18nContext = createContext(null);

export function I18nProvider({ children }) {
  const [targetLang, setTargetLangState] = useState(() => getInitialLanguage());
  const [activeLang, setActiveLang] = useState(() => (hasLoadedLocale(targetLang) ? targetLang : 'en'));
  const targetRef = useRef(targetLang);
  targetRef.current = targetLang;

  const setLang = useCallback((nextRaw) => {
    const next = typeof nextRaw === 'function' ? nextRaw(targetRef.current) : nextRaw;
    if (!isSupportedLanguage(next)) return;
    targetRef.current = next;
    setTargetLangState(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Ignore storage failures.
    }
    if (hasLoadedLocale(next)) {
      setActiveLang(next);
    }
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, targetLang);
    } catch {
      // Ignore storage failures.
    }
    if (hasLoadedLocale(targetLang)) {
      setActiveLang(targetLang);
      return undefined;
    }
    let cancelled = false;
    loadLocaleDictionary(targetLang)
      .catch(() => null)
      .finally(() => {
        if (!cancelled && targetRef.current === targetLang) {
          setActiveLang(targetLang);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [targetLang]);

  useEffect(() => {
    document.documentElement.lang = htmlLangTag(activeLang);
  }, [activeLang]);

  const t = useCallback(
    (key, values = {}) => translateKey(activeLang, key, values),
    [activeLang]
  );

  const value = useMemo(
    () => ({
      lang: activeLang,
      setLang,
      t,
      toggleLanguage: () => setLang((current) => (current === 'en' ? 'vi' : 'en'))
    }),
    [activeLang, setLang, t]
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n() {
  const context = useContext(I18nContext);
  if (!context) throw new Error('useI18n must be used inside I18nProvider');
  return context;
}
