import { isDayLocked } from './billing.js';
import { isValidSouthVnCoord } from './geoApi.js';
import { knownStartCoords } from './startLocation.js';
import { sanitizeActivitySlots, sanitizeSessionDistricts, suggestedActivitySlots, validateActivitySlots } from './activityKinds.js';
import {
  defaultTripForm,
  FORM_DIETARY,
  isValidTravelDate,
  MAX_AVOID_DISTRICTS,
  MAX_MUST_VISIT,
  migrateLegacyForm,
  normalizeDaySchedules,
  rawSpecialNotes,
  validateDistricts,
  validateMeals,
  validateDayHours,
  validateDaySchedules
} from './tripFormLogic.js';
import {
  DISTRICTS,
  suggestTransport,
  TRIP_OPTION_VALUES
} from './tripOptions.js';

export const DRAFT_STORAGE_KEY = 'saigon_guide_trip_draft_v1';
// v7: split budget & options into separate steps (6 steps total) and review quick-fill step-by-step.
// v6 (T-207): bước "Lịch từng buổi" (activity_slots) thay sở thích + nhịp độ.
// v5 adds per-day windows to the v4 wizard.
// v4 (T-113): 4 trang tinh gọn (start, when_where, who, vibe), bỏ budget_preset, thêm start_lat/start_lng & self_drive.
export const DRAFT_VERSION = 7;
const LEGACY_DRAFT_VERSIONS = [1, 2, 3, 4, 5, 6];

// Trang 1 (mô tả bằng 1 câu) nay là bước đầu tiên của wizard 6 bước.
export const INTRO_STEP = 'start';

// Thứ tự = thứ tự hiển thị, để focus đúng ô lỗi đầu tiên.
export const ERROR_ELEMENT_IDS = [
  ['days', 'trip-days'],
  ['travel_date', 'trip-travel-date'],
  ['day_start', 'trip-day-start'],
  ['day_end', 'trip-day-end'],
  ['day_schedules', 'trip-day-1-start'],
  ['start_location', 'trip-start'],
  ['districts', 'trip-districts'],
  ['meals', 'trip-day-plan'],
  ['activity_slots', 'trip-day-plan'],
  ['companions', 'trip-companions'],
  ['group_size', 'trip-group-size'],
  ['budget', 'trip-budget'],
  ['must_visit', 'trip-must-visit'],
  ['avoid_districts', 'trip-avoid-districts'],
  ['special_notes', 'trip-special-notes']
];

export const WIZARD_STEPS = [
  { id: 'start', optional: true, fields: [] },
  { id: 'when_where', fields: ['days', 'travel_date', 'day_start', 'day_end', 'day_schedules', 'start_location', 'districts'] },
  { id: 'day_plan', fields: ['meals', 'activity_slots'] },
  { id: 'who', fields: ['companions', 'group_size', 'transport_mode'] },
  { id: 'budget', fields: ['budget'] },
  {
    id: 'options',
    optional: true,
    fields: [
      'must_visit',
      'avoid_districts',
      'dietary',
      'prefer_indoor',
      'custom_notes',
      'special_notes'
    ]
  }
];

export const WIZARD_STEP_IDS = WIZARD_STEPS.map((step) => step.id);

// Bước có nút "Tạo lịch trình ngay".
export const SUBMIT_STEP_IDS = ['options'];

// T-213: câu mô tả chỉ điền sẵn. Sau đó người dùng vẫn đi lần lượt từng trang, bắt đầu từ trang này,
// để xem và bổ sung phần còn thiếu (không nhảy cóc tới bước cuối, không tự gửi).
export const QUICK_FILL_STEP = 'when_where';

export const LEGACY_STEP_MAP = {
  start: 'start',
  trip: 'when_where',
  when_where: 'when_where',
  meals: 'day_plan',
  day_plan: 'day_plan',
  group: 'who',
  who: 'who',
  budget: 'budget',
  style: 'budget',
  vibe: 'budget',
  review: 'options',
  constraints: 'options',
  finetune: 'options',
  options: 'options'
};

export function stepIndexOf(stepId) {
  const index = WIZARD_STEP_IDS.indexOf(stepId);
  return index === -1 ? 0 : index;
}

// Enter trong lúc gõ tiếng Việt (Telex/VNI qua IME) chỉ là xác nhận ký tự, không phải submit.
export function isImeComposing(event) {
  if (!event) return false;
  return Boolean(
    event.isComposing || event.nativeEvent?.isComposing || event.keyCode === 229 || event.which === 229
  );
}

export function normalizePlaceResult(place) {
  if (!place || typeof place !== 'object') return null;
  const id = place.id ?? place.place_id;
  const name = place.name_vi || place.place_name || place.name;
  if (!id || !name) return null;
  return {
    id: String(id),
    name: String(name),
    district: String(place.district || '')
  };
}

function budgetError(form, budgetDraft) {
  const budgetValue = budgetDraft !== null ? Number(String(budgetDraft).trim()) : form.budget;
  return (
    (budgetDraft !== null && !String(budgetDraft).trim()) ||
    !Number.isFinite(budgetValue) ||
    budgetValue <= 0 ||
    budgetValue > 1_000_000_000
  );
}

export function validateStep(stepId, form, { budgetDraft = null, now = new Date(), districtRows, maxDays = null } = {}) {
  const errors = {};
  if (!form || typeof form !== 'object') return errors;

  switch (stepId) {
    case 'start':
      break;

    case 'day_plan':
      return { ...validateMeals(form, districtRows), ...validateActivitySlots(form) };

    case 'when_where': {
      Object.assign(errors, validateDistricts(form));
      if (!Number.isInteger(form.days) || form.days < 1 || form.days > 14) {
        errors.days = 'days';
      } else if (isDayLocked(form.days, maxDays)) {
        errors.days = 'days_locked';
      }
      if (!isValidTravelDate(form.travel_date, now)) {
        errors.travel_date = 'travel_date';
      }
      Object.assign(errors, validateDayHours(form.day_start, form.day_end));
      Object.assign(errors, validateDaySchedules(form.day_schedules, form.days));
      const start = String(form.start_location || '').trim();
      if (!start || start.length > 200) {
        errors.start_location = 'start';
      } else if (
        form.start_lat === null ||
        form.start_lat === undefined ||
        form.start_lng === null ||
        form.start_lng === undefined ||
        !isValidSouthVnCoord(form.start_lat, form.start_lng)
      ) {
        // T-218 #9: warn here, before the next page, instead of saving a plan with no first leg.
        errors.start_location = 'start_coords';
      }
      break;
    }

    case 'who': {
      if (!TRIP_OPTION_VALUES.companions.includes(form.companions)) {
        errors.companions = 'companions';
      }
      const isGroupType = form.companions === 'friends' || form.companions === 'family';
      if (
        !Number.isInteger(form.group_size) ||
        form.group_size < 1 ||
        form.group_size > 20 ||
        (isGroupType && form.group_size < 2)
      ) {
        errors.group_size = 'group_size';
      }
      break;
    }

    case 'budget': {
      if (budgetError(form, budgetDraft)) {
        errors.budget = 'budget';
      }
      break;
    }

    case 'options': {
      if (Array.isArray(form.must_visit) && form.must_visit.length > MAX_MUST_VISIT) {
        errors.must_visit = 'must_visit';
      }
      if (Array.isArray(form.avoid_districts) && form.avoid_districts.length > MAX_AVOID_DISTRICTS) {
        errors.avoid_districts = 'avoid_districts';
      }
      if (rawSpecialNotes(form.custom_notes).length > 500) {
        errors.special_notes = 'special_notes';
      }
      break;
    }

    default:
      break;
  }

  return errors;
}

export function stepStatus(form, options = {}) {
  const status = {};
  for (const step of WIZARD_STEPS) {
    const valid = Object.keys(validateStep(step.id, form, options)).length === 0;
    status[step.id] = valid ? 'complete' : 'incomplete';
  }
  return status;
}

export function findStepForErrors(errors) {
  if (!errors || typeof errors !== 'object') return null;
  const errorKeys = Object.keys(errors);
  if (errorKeys.length === 0) return null;

  for (const step of WIZARD_STEPS) {
    if (step.fields.some((field) => errorKeys.includes(field))) return step.id;
  }
  return 'when_where';
}

export function autoAdjustments(prev, next) {
  const adjusted = { ...next };
  const notices = [];

  // T-207: nhịp độ không còn chọn tay (suy ra từ "Lịch từng buổi") nên không tự hạ nhịp nữa.
  if (adjusted.mobility === 'limited' && adjusted.transport_mode === 'walk') {
    adjusted.transport_mode = 'grab_car';
    notices.push('form.notice.transportGrabCar');
  } else if (!adjusted.transport_manual) {
    const groupChanged =
      prev?.mobility !== adjusted.mobility ||
      Boolean(prev?.has_elderly) !== Boolean(adjusted.has_elderly) ||
      prev?.companions !== adjusted.companions;
    const suggested = suggestTransport(adjusted);
    if (groupChanged && suggested && suggested !== adjusted.transport_mode) {
      adjusted.transport_mode = suggested;
      notices.push('form.notice.transportSuggested');
    }
  }

  return { form: adjusted, notices };
}

export function serializeDraft({ form, step, sentence = '' }) {
  return JSON.stringify({
    version: DRAFT_VERSION,
    form,
    step: WIZARD_STEP_IDS.includes(step) || step === INTRO_STEP ? step : INTRO_STEP,
    sentence: String(sentence || '')
  });
}

export function parseDraft(raw, fallbackStartLocation) {
  if (typeof raw !== 'string' || !raw.trim()) return null;

  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }

  if (!data || typeof data !== 'object') return null;
  if (data.version !== DRAFT_VERSION && !LEGACY_DRAFT_VERSIONS.includes(data.version)) return null;
  if (!data.form || typeof data.form !== 'object' || Array.isArray(data.form)) return null;

  const base = defaultTripForm(fallbackStartLocation);
  // v5 adds per-day windows. Older drafts receive an empty list during normalization.
  const f = LEGACY_DRAFT_VERSIONS.includes(data.version) ? migrateLegacyForm(data.form) : data.form;
  const rawStep = typeof data.step === 'string' ? LEGACY_STEP_MAP[data.step] ?? data.step : INTRO_STEP;
  const step = WIZARD_STEP_IDS.includes(rawStep) ? rawStep : INTRO_STEP;

  const mustVisit = Array.isArray(f.must_visit)
    ? f.must_visit
        .map(normalizePlaceResult)
        .filter(Boolean)
        .filter((item, idx, list) => list.findIndex((other) => other.id === item.id) === idx)
        .slice(0, MAX_MUST_VISIT)
    : [];

  const days = Number.isInteger(f.days) && f.days >= 1 && f.days <= 14 ? f.days : base.days;
  const activitySlots = sanitizeActivitySlots(f.activity_slots, days);
  const hasValidCoords =
    f.start_lat !== null &&
    f.start_lat !== undefined &&
    f.start_lng !== null &&
    f.start_lng !== undefined &&
    isValidSouthVnCoord(f.start_lat, f.start_lng);

  const fallbackCoords = hasValidCoords
    ? null
    : knownStartCoords(typeof f.start_location === 'string' ? f.start_location : base.start_location);
  const form = {
    ...base,
    districts: Array.isArray(f.districts) ? [...new Set(f.districts.filter(d => typeof d === 'string' && d.trim() && d.length <= 40))] : null,
    meals: Array.isArray(f.meals) ? f.meals.filter(entry => entry && typeof entry === 'object').slice(0, 3) : [],
    start_location: typeof f.start_location === 'string' ? f.start_location : base.start_location,
    start_lat: hasValidCoords ? Number(f.start_lat) : (fallbackCoords?.lat ?? null),
    start_lng: hasValidCoords ? Number(f.start_lng) : (fallbackCoords?.lng ?? null),
    days: Number.isInteger(f.days) && f.days >= 1 && f.days <= 14 ? f.days : base.days,
    travel_date: typeof f.travel_date === 'string' ? f.travel_date : '',
    companions: TRIP_OPTION_VALUES.companions.includes(f.companions) ? f.companions : base.companions,
    group_size:
      Number.isInteger(f.group_size) && f.group_size >= 1 && f.group_size <= 20
        ? f.group_size
        : base.group_size,
    has_children: Boolean(f.has_children),
    has_elderly: Boolean(f.has_elderly),
    mobility: f.mobility === 'limited' ? 'limited' : 'normal',
    budget:
      Number.isFinite(Number(f.budget)) && Number(f.budget) >= 0
        ? Math.round(Number(f.budget))
        : base.budget,
    activity_slots: activitySlots ?? suggestedActivitySlots(),
    activity_slots_custom: Boolean(activitySlots && f.activity_slots_custom),
    session_districts: sanitizeSessionDistricts(f.session_districts, days),
    day_start: typeof f.day_start === 'string' ? f.day_start : '',
    day_end: typeof f.day_end === 'string' ? f.day_end : '',
    day_schedules: normalizeDaySchedules(f.day_schedules, Number.isInteger(f.days) ? f.days : base.days),
    prefer_indoor: Boolean(f.prefer_indoor),
    transport_mode: TRIP_OPTION_VALUES.transport_mode.includes(f.transport_mode)
      ? f.transport_mode
      : base.transport_mode,
    transport_manual: Boolean(f.transport_manual),
    dietary: Array.isArray(f.dietary)
      ? f.dietary.filter((item) => FORM_DIETARY.includes(item))
      : [],
    avoid_districts: Array.isArray(f.avoid_districts)
      ? f.avoid_districts.filter((d) => DISTRICTS.includes(d)).slice(0, MAX_AVOID_DISTRICTS)
      : [],
    must_visit: mustVisit,
    custom_notes: typeof f.custom_notes === 'string' ? f.custom_notes : ''
  };

  return {
    version: DRAFT_VERSION,
    form,
    step,
    sentence: typeof data.sentence === 'string' ? data.sentence : ''
  };
}

export function readSessionDraft(fallbackStartLocation) {
  try {
    return parseDraft(window.sessionStorage.getItem(DRAFT_STORAGE_KEY), fallbackStartLocation);
  } catch {
    return null;
  }
}

export function writeSessionDraft(draft) {
  try {
    window.sessionStorage.setItem(DRAFT_STORAGE_KEY, serializeDraft(draft));
  } catch {
    // Ignore storage quota or private-mode errors.
  }
}

export function clearSessionDraft() {
  try {
    window.sessionStorage.removeItem(DRAFT_STORAGE_KEY);
  } catch {
    // Ignore storage errors in private browsing.
  }
}

export function focusFirstErrorField(errors) {
  const match = ERROR_ELEMENT_IDS.find(([key]) => errors?.[key]);
  if (match && typeof document !== 'undefined') {
    requestAnimationFrame(() => {
      if (match[0] === 'day_schedules') {
        const invalidEl =
          document.querySelector('[id^="trip-day-"][aria-invalid="true"]') ||
          document.getElementById(match[1]);
        invalidEl?.focus();
        return;
      }
      document.getElementById(match[1])?.focus();
    });
  }
}

function findNextEnabledOption(options, startIndex, delta) {
  const count = options.length;
  if (count === 0) return -1;
  for (let step = 0; step < count; step += 1) {
    const idx = (startIndex + delta * step + count * count) % count;
    if (!options[idx]?.disabled) return idx;
  }
  return -1;
}

export function stepOptionSelectKey(key, { open, activeIndex, selectedIndex, options = [] }) {
  const count = options.length;
  if (count === 0) return { action: 'none', nextIndex: -1, preventDefault: false };

  const firstEnabled = options.findIndex((opt) => !opt?.disabled);
  let lastEnabled = -1;
  for (let i = count - 1; i >= 0; i -= 1) {
    if (!options[i]?.disabled) {
      lastEnabled = i;
      break;
    }
  }
  const fallbackIndex =
    selectedIndex >= 0 && selectedIndex < count && !options[selectedIndex]?.disabled
      ? selectedIndex
      : firstEnabled;
  const safeActive =
    activeIndex >= 0 && activeIndex < count && !options[activeIndex]?.disabled
      ? activeIndex
      : fallbackIndex;

  if (!open) {
    switch (key) {
      case 'ArrowDown':
      case 'ArrowUp':
      case 'Enter':
      case ' ':
        return { action: 'open', nextIndex: fallbackIndex, preventDefault: true };
      case 'Home':
        return { action: 'open', nextIndex: firstEnabled, preventDefault: true };
      case 'End':
        return { action: 'open', nextIndex: lastEnabled, preventDefault: true };
      default:
        return { action: 'none', nextIndex: fallbackIndex, preventDefault: false };
    }
  }

  switch (key) {
    case 'ArrowDown': {
      const next = findNextEnabledOption(options, (safeActive + 1) % count, 1);
      return { action: 'move', nextIndex: next >= 0 ? next : safeActive, preventDefault: true };
    }
    case 'ArrowUp': {
      const next = findNextEnabledOption(options, (safeActive - 1 + count) % count, -1);
      return { action: 'move', nextIndex: next >= 0 ? next : safeActive, preventDefault: true };
    }
    case 'Home':
      return { action: 'move', nextIndex: firstEnabled, preventDefault: true };
    case 'End':
      return { action: 'move', nextIndex: lastEnabled, preventDefault: true };
    case 'Enter':
    case ' ':
      if (safeActive >= 0 && !options[safeActive]?.disabled) {
        return { action: 'select', nextIndex: safeActive, preventDefault: true };
      }
      return { action: 'none', nextIndex: safeActive, preventDefault: true };
    case 'Escape':
      return { action: 'close', nextIndex: fallbackIndex, preventDefault: true };
    case 'Tab':
      return { action: 'dismiss', nextIndex: fallbackIndex, preventDefault: false };
    default:
      return { action: 'none', nextIndex: safeActive, preventDefault: false };
  }
}

export function deriveAddressPopupState({
  listOpen = false,
  suggestions = [],
  searching = false,
  searchStatus = ''
} = {}) {
  if (!listOpen) return 'closed';
  if (Array.isArray(suggestions) && suggestions.length > 0) return 'suggestions';
  if (searching) return 'searching';
  if (searchStatus === 'rate_limited' || searchStatus === 'error' || searchStatus === 'empty') {
    return searchStatus;
  }
  return 'closed';
}

export function resolveBudgetDraftState({ formBudget = 0, budgetDraft = null, focused = false } = {}) {
  const trimmedDraft = budgetDraft !== null && budgetDraft !== undefined ? String(budgetDraft).trim() : null;
  if (trimmedDraft === null) {
    return { effectiveVnd: Math.max(0, Number(formBudget) || 0), inlineErrorKey: null };
  }
  if (trimmedDraft === '') {
    return { effectiveVnd: 0, inlineErrorKey: focused ? null : 'budget' };
  }
  const draftNumber = Number(trimmedDraft);
  if (!Number.isFinite(draftNumber) || draftNumber <= 0) {
    return { effectiveVnd: 0, inlineErrorKey: 'budget' };
  }
  if (draftNumber > 1_000_000_000) {
    return { effectiveVnd: Math.round(draftNumber), inlineErrorKey: 'budget_max' };
  }
  return { effectiveVnd: Math.round(draftNumber), inlineErrorKey: null };
}

export function isGroupCompanion(companions) {
  return companions === 'friends' || companions === 'family';
}

export function isLargeGroupWalk(form) {
  return form?.transport_mode === 'walk' && Number(form?.group_size) >= 6;
}

export function buildQuickSampleParsed(maxDays = 7) {
  const safeDays = Math.max(1, Math.min(2, Number(maxDays) || 2));
  return {
    days: safeDays,
    districts: ['Quận 1', 'Quận 3'],
    district: 'Quận 1',
    start_location: 'Quận 1, TP. Hồ Chí Minh',
    companions: 'couple',
    group_size: 2,
    budget: 3_000_000,
    preferences: ['culture', 'food', 'cafe'],
    pace: 'moderate',
    transportation: 'grab_bike'
  };
}
