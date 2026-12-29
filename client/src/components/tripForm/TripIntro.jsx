import { ArrowRight, Wand2, Zap } from 'lucide-react';
import { cn } from '../../lib/cn.js';
import { isImeComposing } from '../../lib/tripWizardLogic.js';
import { FieldError, StepHeader, WizardFooterBar } from './controls.jsx';

const SAMPLE_KEYS = ['form.sentence.sample1', 'form.sentence.sample2', 'form.sentence.sample3'];

export default function TripIntro({
  t,
  headingRef,
  sentence,
  onSentenceChange,
  quickFillError,
  onQuickFill,
  sentenceRef
}) {
  return (
    <div className="space-y-3.5 sm:space-y-4">
      <StepHeader
        headingRef={headingRef}
        title={t('form.step.start.title')}
        hint={t('form.step.start.hint')}
      />

      <div className="rounded-2xl border border-vn-rule bg-vn-paper p-3.5 sm:p-4">
        <label htmlFor="trip-quickfill" className="mb-2 flex items-center gap-1.5 text-sm font-semibold text-vn-ink">
          <Wand2 className="h-4 w-4 shrink-0 text-vn-lacquer-deep" aria-hidden="true" />
          {t('form.intro.sentenceLabel')}
        </label>
        <div className="flex flex-col gap-2.5 sm:flex-row">
          <input
            ref={sentenceRef}
            id="trip-quickfill"
            type="text"
            enterKeyHint="go"
            data-skip-enter="true"
            maxLength={500}
            value={sentence}
            onChange={(event) => onSentenceChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || isImeComposing(event)) return;
              event.preventDefault();
              event.stopPropagation();
              onQuickFill();
            }}
            placeholder={t('form.quickFill.placeholder')}
            aria-invalid={Boolean(quickFillError) || undefined}
            aria-describedby={quickFillError ? 'trip-quickfill-error' : 'trip-quickfill-hint'}
            className={cn(
              'input min-w-0 flex-1 scroll-mb-24 bg-vn-paper-hi py-2.5 text-base sm:text-sm',
              quickFillError && 'border-rose-400 focus:border-rose-500 focus:ring-rose-100'
            )}
          />
          <button
            type="button"
            onClick={() => onQuickFill()}
            className="btn-secondary min-h-11 shrink-0 scroll-mb-24 border-vn-lacquer-soft bg-vn-paper-hi px-4 py-2.5 text-sm font-semibold text-vn-lacquer-deep hover:border-vn-lacquer"
          >
            {t('form.intro.sentenceApply')}
          </button>
        </div>
        <FieldError id="trip-quickfill-error" message={quickFillError} />
        {!quickFillError && (
          <p id="trip-quickfill-hint" className="mt-2 text-sm leading-relaxed text-vn-ink-2">
            {t('form.quickFill.hint')}
          </p>
        )}

        <div className="mt-3.5 border-t border-vn-rule/70 pt-3">
          <p className="text-xs font-medium text-vn-ink-2">{t('form.intro.samplesLabel')}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {SAMPLE_KEYS.map((key) => {
              const sample = t(key);
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => {
                    onSentenceChange(sample);
                    onQuickFill(sample);
                  }}
                  className="min-h-10 scroll-mb-24 rounded-xl border border-vn-rule bg-vn-paper-hi px-3 py-1.5 text-left text-xs font-medium text-vn-ink-2 transition-colors hover:border-vn-lacquer-soft hover:text-vn-lacquer-deep"
                >
                  “{sample}”
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

export function TripIntroFooter({ t, onQuickSample, onManual }) {
  return (
    <WizardFooterBar alwaysSticky>
      <div className="grid grid-cols-2 gap-2.5 max-[19em]:grid-cols-1 sm:flex sm:flex-wrap sm:items-center sm:justify-between sm:gap-3">
        <button
          type="button"
          onClick={onQuickSample}
          className="btn-secondary min-h-11 w-full min-w-0 gap-1.5 px-3 py-2.5 text-center text-sm font-semibold leading-snug text-vn-lacquer-deep sm:w-auto sm:gap-2 sm:px-5"
        >
          <Zap className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-words">{t('form.intro.quickCreate')}</span>
        </button>
        <button
          type="button"
          onClick={onManual}
          className="btn-primary min-h-11 w-full min-w-0 gap-1.5 px-3 py-2.5 text-center text-sm font-semibold leading-snug sm:w-auto sm:gap-2 sm:px-5"
        >
          <span className="min-w-0 break-words">{t('form.intro.manual')}</span>
          <ArrowRight className="h-4 w-4 shrink-0" aria-hidden="true" />
        </button>
      </div>
    </WizardFooterBar>
  );
}
