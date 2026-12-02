import { BookmarkPlus, X } from 'lucide-react';
import { useState } from 'react';
import { useAuth } from '../context/AuthContext.jsx';
import { useI18n } from '../i18n/I18nContext.jsx';
import { isSkipped, skipForNow, skipForever } from '../lib/skip.js';

const SKIP_KEY = 'trip-save-prompt';

export default function SaveTripPrompt({ hasItinerary }) {
  const { t } = useI18n();
  const { user, openAuth } = useAuth();
  const [visible, setVisible] = useState(() => !isSkipped(SKIP_KEY));

  if (user || !visible || !hasItinerary) return null;

  return (
    <section className="mb-2.5 flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-2xl border border-vn-lacquer-soft bg-vn-paper-hi px-3 py-2 lg:mb-3">
      <div className="flex min-w-0 items-start gap-2">
        <span className="mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-vn-lacquer/10 text-vn-lacquer-deep">
          <BookmarkPlus className="h-4 w-4" />
        </span>
        <div className="min-w-0">
          <p className="text-xs font-bold text-vn-ink">{t('savePrompt.title')}</p>
          <p className="text-[11px] font-medium leading-snug text-vn-ink-2">
            {t('savePrompt.body')}
          </p>
        </div>
      </div>
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => openAuth('register')}
          className="rounded-full bg-vn-lacquer px-3 py-1.5 text-[11px] font-bold text-white transition-[transform,background-color] duration-200 ease-out-strong hover:bg-vn-lacquer-hover active:scale-[0.97]"
        >
          {t('savePrompt.cta')}
        </button>
        <button
          type="button"
          onClick={() => {
            skipForNow(SKIP_KEY, 7);
            setVisible(false);
          }}
          className="rounded-full border border-vn-rule bg-vn-paper px-3 py-1.5 text-[11px] font-bold text-vn-ink-2 transition-[transform,background-color] duration-200 ease-out-strong hover:bg-vn-paper-2 active:scale-[0.97]"
        >
          {t('savePrompt.later')}
        </button>
        <button
          type="button"
          onClick={() => {
            skipForever(SKIP_KEY);
            setVisible(false);
          }}
          className="rounded-full px-2 py-1.5 text-[10.5px] font-semibold text-vn-muted underline-offset-2 transition-[transform,color] duration-200 ease-out-strong hover:text-vn-ink hover:underline active:scale-[0.97]"
        >
          {t('savePrompt.never')}
        </button>
        <button
          type="button"
          onClick={() => setVisible(false)}
          aria-label={t('skip.close')}
          className="rounded-full p-1.5 text-vn-muted transition-[transform,background-color,color] duration-200 ease-out-strong hover:bg-vn-paper-2 hover:text-vn-ink active:scale-90"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </section>
  );
}
