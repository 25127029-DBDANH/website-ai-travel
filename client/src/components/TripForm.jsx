import { motion, useReducedMotion } from 'motion/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';
import { useEntitlements } from '../context/EntitlementsContext.jsx';
import { useAiModelName } from '../context/NotificationContext.jsx';
import { DEMO } from '../demo.jsx';
import { useI18n } from '../i18n/I18nContext.jsx';
import { formActivitySlots, interestsFromSlots, suggestedActivitySlots } from '../lib/activityKinds.js';
import { api, assetUrl, snapshotDistricts, warmBackend } from '../lib/api.js';
import { isPlanLimitError } from '../lib/billing.js';
import { cn } from '../lib/cn.js';
import { translateApiError } from '../lib/errors.js';
import { formatVnd } from '../lib/format.js';
import { CURRENCY_STORAGE_KEY, geoApi, getInitialCurrency, saveCurrency } from '../lib/geoApi.js';
import { parseTripSentence } from '../lib/sentenceParser.js';
import {
  applyParsedToForm, buildAiRequest, createGenerationSession, defaultTripForm,
  describeFilledFields, selectedDistricts, executeApproveConcept, executeConceptRequest,
  makeFallbackConcept, missingParsedLabels, quickSampleTravelDate, validateTripForm
} from '../lib/tripFormLogic.js';
import { hasParsedTripContent, interestImage } from '../lib/tripOptions.js';
import {
  autoAdjustments, buildQuickSampleParsed, clearSessionDraft, findStepForErrors, focusFirstErrorField,
  INTRO_STEP, isImeComposing, QUICK_FILL_STEP, readSessionDraft, stepIndexOf, stepStatus, SUBMIT_STEP_IDS,
  validateStep, WIZARD_STEPS, writeSessionDraft
} from '../lib/tripWizardLogic.js';
import Toast from './Toast.jsx';
import { AiWaitingOverlay } from './tripForm/AiWaitingPanel.jsx';
import ConceptDialog from './tripForm/ConceptDialog.jsx';
import { WizardBanners, WizardFooter } from './tripForm/controls.jsx';
import StepDayPlan from './tripForm/StepDayPlan.jsx';
import StepFinetune from './tripForm/StepFinetune.jsx';
import StepVibe from './tripForm/StepVibe.jsx';
import StepWhenWhere from './tripForm/StepWhenWhere.jsx';
import StepWho from './tripForm/StepWho.jsx';
import TripIntro, { TripIntroFooter } from './tripForm/TripIntro.jsx';
import { TripSummaryAside, TripSummarySheet } from './tripForm/TripSummary.jsx';
import WizardProgress from './tripForm/WizardProgress.jsx';

export default function TripForm({ focusTrigger = 0 } = {}) {
  const { lang, t } = useI18n();
  const { loading } = useAuth();
  const { limits, refreshEntitlements } = useEntitlements();
  const maxDays = limits?.max_days ?? null;
  const aiModel = useAiModelName();
  const navigate = useNavigate();
  const reducedMotion = useReducedMotion();

  const [initialDraft] = useState(() => readSessionDraft());
  const [form, setForm] = useState(() => initialDraft?.form || defaultTripForm());
  const [step, setStep] = useState(() => initialDraft?.step || INTRO_STEP);
  const [maxStepIndex, setMaxStepIndex] = useState(() =>
    initialDraft?.step ? stepIndexOf(initialDraft.step) : 0
  );
  const [sentence, setSentence] = useState(() => initialDraft?.sentence || '');
  const [budgetDraft, setBudgetDraft] = useState(null);
  const [currency, setCurrency] = useState(() => getInitialCurrency(lang));
  const [fxData, setFxData] = useState(null);
  const [quickFillError, setQuickFillError] = useState('');
  const [lastParse, setLastParse] = useState(null);
  const [highlighted, setHighlighted] = useState(() => new Set());
  const [parseSummary, setParseSummary] = useState(null);
  const [notices, setNotices] = useState([]);
  const [fieldErrors, setFieldErrors] = useState({});
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submissionStage, setSubmissionStage] = useState('');
  const [concept, setConcept] = useState(null);
  const [pendingTrip, setPendingTrip] = useState(null);
  const [summaryOpen, setSummaryOpen] = useState(false);
  const [matchInfo, setMatchInfo] = useState(null);
  const [cancelToast, setCancelToast] = useState('');
  const [cancelFocusTick, setCancelFocusTick] = useState(0);
  const [generationSession] = useState(() => createGenerationSession());

  const sentenceRef = useRef(null);
  const stepHeadingRef = useRef(null);
  const submitButtonRef = useRef(null);
  const prevStepRef = useRef(step);
  const skipHeadingFocusRef = useRef(false);
  const prevFocusTriggerRef = useRef(focusTrigger);

  const isIntro = step === INTRO_STEP;
  const currentIndex = stepIndexOf(step);

  // Follow language default currency (vi -> VND, others -> USD) until user explicitly picks one.
  useEffect(() => {
    try {
      if (!window.localStorage.getItem(CURRENCY_STORAGE_KEY)) {
        setCurrency(lang === 'vi' ? 'VND' : 'USD');
      }
    } catch {
      setCurrency(lang === 'vi' ? 'VND' : 'USD');
    }
  }, [lang]);

  // Load FX rates lazily when entering budget step or when a foreign currency is active.
  useEffect(() => {
    if (fxData || (step !== 'budget' && currency === 'VND')) return undefined;
    let active = true;
    geoApi.getFxRates().then((rates) => {
      if (active) setFxData(rates);
    }).catch(() => {});
    return () => { active = false; };
  }, [step, currency, fxData]);

  useEffect(() => {
    const timer = setTimeout(() => writeSessionDraft({ form, step, sentence }), 400);
    return () => clearTimeout(timer);
  }, [form, step, sentence]);

  useEffect(() => () => {
    generationSession.cancel();
  }, [generationSession]);

  useEffect(() => {
    if (cancelFocusTick === 0 || submitting || concept) return;
    submitButtonRef.current?.focus();
  }, [cancelFocusTick, submitting, concept]);

  // Đổi bước thật sự → đưa focus về tiêu đề bước (không tự focus khi mount trong StrictMode).
  useEffect(() => {
    if (prevStepRef.current === step) return undefined;
    prevStepRef.current = step;
    if (skipHeadingFocusRef.current) { skipHeadingFocusRef.current = false; return undefined; }
    const raf = requestAnimationFrame(() => stepHeadingRef.current?.focus({ preventScroll: false }));
    return () => cancelAnimationFrame(raf);
  }, [step]);

  // Chờ cuộn mượt kết thúc (scrollend + idle fallback) rồi mới focus tiêu đề bước để không giật cuộn.
  const focusPlanAfterScroll = useCallback((isReduced) => {
    if (typeof window === 'undefined') return () => {};
    let done = false;
    let idleTimer = null;
    let capTimer = null;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(idleTimer);
      clearTimeout(capTimer);
      window.removeEventListener('scrollend', finish);
      window.removeEventListener('scroll', onScroll);
      const planEl = document.getElementById('plan');
      if (planEl) {
        const expectedTop = parseFloat(getComputedStyle(planEl).scrollMarginTop) || 68;
        if (Math.abs(planEl.getBoundingClientRect().top - expectedTop) > 16) {
          planEl.scrollIntoView({ behavior: 'auto', block: 'start' });
        }
      }
      stepHeadingRef.current?.focus({ preventScroll: true });
    };
    const onScroll = () => {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(finish, 140);
    };
    if (isReduced) {
      const immediate = setTimeout(finish, 20);
      return () => clearTimeout(immediate);
    }
    window.addEventListener('scrollend', finish, { once: true });
    window.addEventListener('scroll', onScroll, { passive: true });
    idleTimer = setTimeout(finish, 180);
    capTimer = setTimeout(finish, 1100);
    return () => {
      done = true;
      clearTimeout(idleTimer);
      clearTimeout(capTimer);
      window.removeEventListener('scrollend', finish);
      window.removeEventListener('scroll', onScroll);
    };
  }, []);

  // Chỉ focus tiêu đề khi người dùng chủ động nhảy tới #plan (hash #plan hoặc bấm nút nhảy).
  useEffect(() => {
    if (!focusTrigger || prevFocusTriggerRef.current === focusTrigger) return undefined;
    prevFocusTriggerRef.current = focusTrigger;
    return focusPlanAfterScroll(reducedMotion);
  }, [focusTrigger, reducedMotion, focusPlanAfterScroll]);

  const [districtRows, setDistrictRows] = useState(snapshotDistricts);
  useEffect(() => {
    let active = true;
    api.listDistricts().then(rows => { if (active) setDistrictRows(rows); });
    return () => { active = false; };
  }, []);

  // Bộ đếm "Có N địa điểm hợp gu" (T-045). Debounce 400 ms; null/404/lỗi → ẩn.
  // T-207: interests suy ra từ các loại hoạt động trong "Lịch từng buổi".
  const derivedInterests = interestsFromSlots(formActivitySlots(form));
  const interestsKey = derivedInterests.join(',');
  const districtsKey = selectedDistricts(form).join(',');

  // T-207: số điểm theo loại × buổi ở các quận đã chọn. Lỗi/404 → null (coi mọi loại là có, ẩn số đếm).
  const [availability, setAvailability] = useState(null);
  useEffect(() => {
    if (isIntro || !districtsKey) return undefined;
    let active = true;
    const timer = setTimeout(async () => {
      const result = await api.activityAvailability({ districts: districtsKey.split(',') });
      if (active) setAvailability(result);
    }, 300);
    return () => { active = false; clearTimeout(timer); };
  }, [isIntro, districtsKey]);

  // Buổi có quận riêng thì đếm theo đúng quận đó. Chưa tải xong → không có số, không hiện số cũ.
  const [districtAvailability, setDistrictAvailability] = useState({});
  const requestedAvailabilityRef = useRef(new Set());
  const sessionDistrictsKey = [...new Set((form.session_districts || []).map((row) => row?.district).filter(Boolean))].join(',');
  useEffect(() => {
    if (isIntro || !sessionDistrictsKey) return;
    for (const district of sessionDistrictsKey.split(',')) {
      if (requestedAvailabilityRef.current.has(district)) continue;
      requestedAvailabilityRef.current.add(district);
      api.activityAvailability({ districts: [district] }).then((result) => {
        // Lỗi mạng: quên lượt này để lần chọn sau hỏi lại.
        if (!result) requestedAvailabilityRef.current.delete(district);
        else setDistrictAvailability((prev) => ({ ...prev, [district]: result }));
      });
    }
  }, [isIntro, sessionDistrictsKey]);

  // Gợi ý điền sẵn chưa bị người dùng sửa: loại nào 0 điểm ở quận đã chọn thì đổi sang "Để AI chọn".
  useEffect(() => {
    if (!availability) return;
    setForm((prev) => {
      if (prev.activity_slots_custom) return prev;
      const next = suggestedActivitySlots(availability);
      return JSON.stringify(prev.activity_slots) === JSON.stringify(next) ? prev : { ...prev, activity_slots: next };
    });
  }, [availability]);
  useEffect(() => {
    if (isIntro || !interestsKey || !districtsKey) { setMatchInfo(null); return undefined; }
    let active = true;
    const timer = setTimeout(async () => {
      const result = await api.matchCount({ interests: interestsKey.split(','), districts: districtsKey.split(',') });
      if (active) setMatchInfo(result);
    }, 400);
    return () => { active = false; clearTimeout(timer); };
  }, [isIntro, interestsKey, districtsKey]);

  const waitingImages = useMemo(() => {
    const samples = (matchInfo?.samples || [])
      .filter((item) => item.photo_url)
      .map((item) => ({ src: assetUrl(item.photo_url), alt: item.name_vi }));
    if (samples.length >= 2) return samples.slice(0, 6);
    return interestsKey
      ? interestsKey.split(',').map((key) => ({ src: interestImage(key), alt: t(`form.interest.${key}`) }))
      : [];
  }, [matchInfo, interestsKey, t]);

  const update = (patch) => {
    const keys = Object.keys(patch);
    const adjusted = autoAdjustments(form, { ...form, ...patch });
    setForm(adjusted.form);
    if (adjusted.notices.length > 0) setNotices(adjusted.notices);

    setHighlighted((cur) => {
      if (!keys.some((k) => cur.has(k))) return cur;
      const next = new Set(cur);
      keys.forEach((k) => next.delete(k));
      return next;
    });
    setFieldErrors((cur) => {
      const clearTime = keys.includes('day_start') || keys.includes('day_end');
      const clearNotes = keys.includes('custom_notes');
      if (!keys.some((k) => k in cur) && !clearTime && !clearNotes) return cur;
      const next = { ...cur };
      keys.forEach((k) => delete next[k]);
      if (clearTime) { delete next.day_start; delete next.day_end; }
      if (clearNotes) delete next.special_notes;
      return next;
    });
    if (formError) setFormError('');
  };

  const goToStep = (nextStepId) => {
    setFieldErrors({});
    setFormError('');
    setStep(nextStepId);
    setMaxStepIndex((cur) => Math.max(cur, stepIndexOf(nextStepId)));
  };

  const showErrorsOn = (stepId, errors) => {
    if (stepId !== step) {
      skipHeadingFocusRef.current = true;
      goToStep(stepId);
    }
    setFieldErrors(errors);
    focusFirstErrorField(errors);
  };

  // T-213: câu mô tả / mẫu nhanh chỉ điền sẵn rồi mở trang đầu; người dùng tự bấm "Tiếp" qua từng trang,
  // không nhảy cóc, không tự gửi. Vẫn hiện banner nâng cấp nếu số ngày vượt gói (days_locked).
  const openQuickFillStep = (nextForm) => {
    const targetErrors = validateStep(QUICK_FILL_STEP, nextForm, { budgetDraft: null, districtRows, maxDays });
    goToStep(QUICK_FILL_STEP);
    if (targetErrors.days === 'days_locked') setFieldErrors({ days: 'days_locked' });
  };

  const handleQuickFill = (inputSentence = sentence) => {
    setQuickFillError('');
    setFormError('');
    const text = String(inputSentence || '').trim();
    if (text.length < 6) {
      setQuickFillError(t('form.sentence.tooShort'));
      requestAnimationFrame(() => sentenceRef.current?.focus());
      return;
    }
    const parsed = parseTripSentence(text);
    if (!hasParsedTripContent(parsed)) {
      setQuickFillError(
        parsed.unsupported_districts?.length
          ? `${t('form.sentence.unsupportedDistricts', { districts: parsed.unsupported_districts.join(', ') })}. ${t('form.sentence.parsedNone')}`
          : t('form.sentence.parsedNone')
      );
      requestAnimationFrame(() => sentenceRef.current?.focus());
      return;
    }
    const applied = applyParsedToForm(form, parsed, lastParse, districtRows);
    const adjusted = autoAdjustments(form, applied.form);
    setForm(adjusted.form);
    setLastParse(applied.parse);
    setBudgetDraft(null);
    setHighlighted(new Set(applied.parse.keys));
    setNotices(adjusted.notices);
    setParseSummary({
      count: applied.parse.keys.length,
      badges: describeFilledFields(applied.parse.keys, adjusted.form, t, formatVnd, lang, applied.parse),
      missing: missingParsedLabels(parsed, t)
    });
    openQuickFillStep(adjusted.form);
  };

  const handleQuickSample = () => {
    setQuickFillError('');
    setFormError('');
    const sampleParsed = {
      ...buildQuickSampleParsed(maxDays),
      travel_date: quickSampleTravelDate(form.travel_date)
    };
    const applied = applyParsedToForm(form, sampleParsed, lastParse, districtRows);
    const withDefaultHours = {
      ...applied.form,
      day_start: applied.form.day_start || '08:30',
      day_end: applied.form.day_end || '21:00'
    };
    const adjusted = autoAdjustments(form, withDefaultHours);
    setForm(adjusted.form);
    setLastParse(applied.parse);
    setBudgetDraft(null);
    setHighlighted(new Set(applied.parse.keys));
    setNotices(adjusted.notices);
    setParseSummary({
      count: applied.parse.keys.length,
      badges: describeFilledFields(applied.parse.keys, adjusted.form, t, formatVnd, lang, applied.parse),
      missing: []
    });
    openQuickFillStep(adjusted.form);
  };

  // Nhảy tới bước bất kỳ (thanh tiến độ, thẻ tóm tắt): đi tới thì phải qua được các bước giữa.
  const handleSelectStep = (targetId) => {
    if (submitting) return;
    if (targetId === step) {
      stepHeadingRef.current?.focus();
      return;
    }
    const targetIndex = stepIndexOf(targetId);
    if (targetIndex > currentIndex) {
      for (let i = Math.max(0, currentIndex); i < targetIndex; i += 1) {
        const id = WIZARD_STEPS[i].id;
        const errors = validateStep(id, form, { budgetDraft, districtRows, maxDays });
        if (Object.keys(errors).length > 0) {
          showErrorsOn(id, errors);
          return;
        }
      }
    }
    setNotices([]);
    goToStep(targetId);
  };

  const handleNext = () => {
    const nextStep = WIZARD_STEPS[currentIndex + 1];
    if (nextStep) handleSelectStep(nextStep.id);
  };

  const handleBack = () => {
    setNotices([]);
    const prevStep = WIZARD_STEPS[Math.max(0, currentIndex - 1)];
    if (prevStep) goToStep(prevStep.id);
  };

  const handleCurrencyChange = useCallback((nextCode) => {
    saveCurrency(nextCode);
    setCurrency(nextCode);
  }, []);

  const handleReset = () => {
    clearSessionDraft();
    setForm({ ...defaultTripForm(), activity_slots: suggestedActivitySlots(availability) });
    setStep(INTRO_STEP);
    setMaxStepIndex(0);
    setSentence('');
    setBudgetDraft(null);
    setQuickFillError('');
    setLastParse(null);
    setHighlighted(new Set());
    setParseSummary(null);
    setNotices([]);
    setFieldErrors({});
    setFormError('');
    setSummaryOpen(false);
  };

  const handleFormKeyDown = (event) => {
    if (event.key !== 'Enter' || isImeComposing(event)) return;
    const target = event.target;
    if (target?.tagName?.toLowerCase() !== 'input' || target.dataset?.skipEnter === 'true') return;
    // Enter trong ô nhập không tự gửi form; ở trang 2–3 thì sang trang kế.
    event.preventDefault();
    if (!SUBMIT_STEP_IDS.includes(step) && !isIntro) handleNext();
  };

  const formatRequestError = (requestError) => {
    const code = requestError?.code;
    if (code && (code === 'NETWORK_ERROR' || t(`error.${code}`) !== `error.${code}`)) {
      return translateApiError(t, requestError);
    }
    return requestError?.message || translateApiError(t, requestError);
  };

  const dismissCancelToast = useCallback(() => setCancelToast(''), []);

  const handleCancelGeneration = useCallback(() => {
    generationSession.cancel();
    setSubmitting(false);
    setSubmissionStage('');
    setConcept(null);
    setPendingTrip(null);
    setFormError('');
    setCancelToast(t('form.wait.cancelledToast'));
    setCancelFocusTick((cur) => cur + 1);
  }, [generationSession, t]);

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (submitting || isIntro) return;
    if (!SUBMIT_STEP_IDS.includes(step)) { handleNext(); return; }
    setFormError('');
    setQuickFillError('');
    setCancelToast('');

    const validation = validateTripForm(form, budgetDraft, undefined, districtRows, maxDays);
    if (!validation.valid) {
      showErrorsOn(findStepForErrors(validation.errors) || step, validation.errors);
      return;
    }
    setFieldErrors({});

    if (loading) return;

    setSubmitting(true);
    if (DEMO) { clearSessionDraft(); navigate('/trip/demo'); return; }

    const tripRequest = buildAiRequest(form, districtRows);
    setPendingTrip(tripRequest);
    setSubmissionStage('concept');
    await executeConceptRequest({
      session: generationSession,
      tripRequest,
      suggestTripConcept: api.suggestTripConcept,
      onFallbackConcept: (requestError) => makeFallbackConcept(tripRequest, requestError, formatVnd, lang, aiModel),
      onSuccess: (nextConcept) => {
        setPendingTrip(tripRequest);
        setConcept(nextConcept);
      },
      onError: (requestError) => {
        if (isPlanLimitError(requestError)) {
          setConcept(null);
          setPendingTrip(null);
          setFormError('');
        } else {
          setFormError(formatRequestError(requestError));
        }
      },
      onFinally: () => {
        setSubmitting(false);
        setSubmissionStage('');
      }
    });
  };

  const handleApproveConcept = async () => {
    if (!pendingTrip || !concept || submitting || loading) return;

    setFormError('');
    setCancelToast('');
    setSubmitting(true);
    setSubmissionStage('generate');
    await executeApproveConcept({
      session: generationSession,
      pendingTrip,
      concept,
      source: lastParse ? 'sentence' : 'form',
      generateAiItinerary: api.generateAiItinerary,
      createTrip: api.createTrip,
      onStageChange: setSubmissionStage,
      onSuccess: (trip, generated) => {
        clearSessionDraft();
        refreshEntitlements();
        navigate(`/trip/${trip.id}`, {
          state: { aiConceptSource: concept.source || 'gemini', aiGenerationSource: generated.source || 'gemini' }
        });
      },
      onError: (requestError) => {
        if (isPlanLimitError(requestError)) {
          setConcept(null);
          setPendingTrip(null);
          setFormError('');
        } else {
          setFormError(formatRequestError(requestError));
        }
      },
      onFinally: () => {
        setSubmitting(false);
        setSubmissionStage('');
      }
    });
  };

  const statuses = stepStatus(form, { budgetDraft, districtRows, maxDays });
  const searchPlaces = useCallback((params) => api.searchPlaces(params), []);
  const sharedStepProps = { form, onPatch: update, errors: fieldErrors, t, highlighted, headingRef: stepHeadingRef };
  const summaryProps = { form, t, lang, matchInfo, onEdit: handleSelectStep, currentStep: step, budgetDraft };

  return (
    <>
      <form onSubmit={handleSubmit} onKeyDown={handleFormKeyDown} onFocus={() => warmBackend()} noValidate aria-busy={submitting} aria-labelledby="plan-heading"
        className={cn('grid gap-4', !isIntro && 'lg:grid-cols-[minmax(0,1fr)_19rem] lg:items-start')}>
        <div className="min-w-0 rounded-3xl border border-vn-rule bg-vn-paper-hi shadow-card">
          <WizardProgress steps={WIZARD_STEPS} currentStep={step} maxStepIndex={maxStepIndex}
            statuses={statuses} onSelectStep={handleSelectStep} onReset={handleReset} t={t} />

          <fieldset disabled={submitting} className={cn('min-w-0 px-4 pt-4 sm:px-6 sm:pt-6', !isIntro && 'pb-4 sm:pb-6')}>
            {!isIntro && (
              <WizardBanners parseSummary={parseSummary} notices={notices}
                onDismissParse={() => setParseSummary(null)} onDismissNotices={() => setNotices([])} t={t} />
            )}

            <motion.div key={step} initial={reducedMotion ? false : { opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }}
              transition={reducedMotion ? { duration: 0 } : { duration: 0.16, ease: [0.23, 1, 0.32, 1] }}>
              {isIntro && (
                <TripIntro t={t} headingRef={stepHeadingRef}
                  sentence={sentence} quickFillError={quickFillError}
                  onSentenceChange={(val) => {
                    setSentence(val);
                    if (quickFillError) setQuickFillError('');
                  }}
                  onQuickFill={handleQuickFill} sentenceRef={sentenceRef} />
              )}
              {step === 'when_where' && <StepWhenWhere {...sharedStepProps} districtRows={districtRows} lang={lang} />}
              {step === 'day_plan' && (
                <StepDayPlan {...sharedStepProps} districtRows={districtRows} lang={lang} availability={availability} districtAvailability={districtAvailability} />
              )}
              {step === 'who' && <StepWho {...sharedStepProps} />}
              {step === 'budget' && (
                <StepVibe
                  {...sharedStepProps}
                  lang={lang}
                  budgetDraft={budgetDraft}
                  onBudgetDraftChange={setBudgetDraft}
                  currency={currency}
                  onCurrencyChange={handleCurrencyChange}
                  fxData={fxData}
                />
              )}
              {step === 'options' && (
                <StepFinetune
                  {...sharedStepProps}
                  lang={lang}
                  districtRows={districtRows}
                  onSearchPlaces={searchPlaces}
                />
              )}
            </motion.div>

            {formError && (
              <p id="trip-form-error" role="alert" className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-semibold text-rose-700">
                {formError}
              </p>
            )}

            {isIntro ? (
              <TripIntroFooter
                t={t}
                onQuickSample={handleQuickSample}
                onManual={() => goToStep('when_where')}
              />
            ) : (
              <WizardFooter submitting={submitting} submissionStage={submissionStage}
                canSubmit={SUBMIT_STEP_IDS.includes(step)} submitButtonRef={submitButtonRef}
                onBack={handleBack} onNext={handleNext} t={t}
                summarySlot={(
                  <TripSummarySheet {...summaryProps} open={summaryOpen}
                    onToggle={(value) => setSummaryOpen((cur) => (typeof value === 'boolean' ? value : !cur))} />
                )} />
            )}
          </fieldset>
        </div>

        {!isIntro && <TripSummaryAside {...summaryProps} />}
      </form>

      {submitting && submissionStage === 'concept' && !concept && (
        <AiWaitingOverlay stage="concept" images={waitingImages} t={t} onCancel={handleCancelGeneration} />
      )}

      {concept && (
        <ConceptDialog concept={concept} tripRequest={pendingTrip} submitting={submitting} submissionStage={submissionStage}
          error={formError} lang={lang} t={t} waitingImages={waitingImages}
          onClose={() => { setConcept(null); setPendingTrip(null); setFormError(''); }}
          onCancel={handleCancelGeneration}
          onApprove={handleApproveConcept} />
      )}

      <Toast message={cancelToast} tone="success" onClose={dismissCancelToast} />
    </>
  );
}
