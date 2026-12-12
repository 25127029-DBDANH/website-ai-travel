import { useCallback } from 'react';
import { useI18n } from '../../i18n/I18nContext.jsx';
import { adminTranslations, translateAdminKey } from '../adminTranslations.js';

export function useAdminI18n() {
  const { lang, setLang, t } = useI18n();
  const ta = useCallback(
    (key, values = {}) => {
      const dict = lang === 'vi' ? adminTranslations.vi : adminTranslations.en;
      if (key in dict || key in adminTranslations.en) {
        return translateAdminKey(lang, key, values);
      }
      return t(key, values);
    },
    [lang, t]
  );
  return { lang, setLang, t, ta };
}
