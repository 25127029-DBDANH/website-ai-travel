import { useCallback } from 'react';
import { feedbackTranslations } from '../../i18n/feedbackTranslations.js';
import { useI18n } from '../../i18n/I18nContext.jsx';
import { interpolateTranslation } from '../../i18n/localeTag.js';

export function translateFeedback(lang, key, values = {}) {
  const dict = feedbackTranslations[lang] ?? feedbackTranslations.en;
  return interpolateTranslation(dict[key] ?? feedbackTranslations.en[key] ?? key, values);
}

export function useFeedbackText() {
  const { lang } = useI18n();
  const tf = useCallback((key, values) => translateFeedback(lang, key, values), [lang]);
  return { lang, tf };
}
