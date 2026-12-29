import { translateKey } from '../i18n/localeTag.js';
import { formatVnd } from './format.js';
import { formatDistrictLabel } from './landingData.js';

export const TRIP_WARNING_FIELDS = Object.freeze([
  'budget_warning',
  'district_warning',
  'meal_warning'
]);

const INTERNAL_CODE_TAG_RE = /\[([A-Z][A-Z0-9_]*)\]\s*/g;
const ANY_UPPER_TAG_RE = /\[[A-Z][A-Z0-9_]*\]\s*/g;
const VI_DIACRITIC_RE = /[àáãâăđèéêìíĩòóõôơùúũưýạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/i;

const SESSION_MAP = Object.freeze({
  sáng: 'morning',
  chiều: 'afternoon',
  tối: 'evening'
});

const MEAL_MAP = Object.freeze({
  sáng: 'breakfast',
  trưa: 'lunch',
  tối: 'dinner'
});

const KIND_MAP = Object.freeze({
  'tự chọn': 'any',
  'ẩm thực': 'food',
  'tham quan': 'sightseeing',
  'cà phê': 'cafe',
  'ăn vặt, tráng miệng': 'dessert',
  'xem phim': 'cinema',
  'mua sắm': 'shopping',
  'công viên': 'park',
  'vui chơi': 'fun',
  'về đêm': 'night'
});

export function stripInternalWarningCodes(text) {
  if (typeof text !== 'string') return '';
  return text
    .replace(ANY_UPPER_TAG_RE, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/ *\n */g, '\n')
    .trim();
}

export function extractTripWarnings(source) {
  if (!source || typeof source !== 'object') return null;
  const out = {};
  let hasAny = false;
  for (const key of TRIP_WARNING_FIELDS) {
    const raw = typeof source[key] === 'string' ? source[key].trim() : '';
    if (raw) {
      out[key] = raw;
      hasAny = true;
    }
  }
  return hasAny ? out : null;
}

function parseVndDigits(rawAmount) {
  const digits = String(rawAmount || '').replace(/[^\d]/g, '');
  const num = Number(digits);
  return Number.isFinite(num) && num > 0 ? num : 0;
}

function formatDistrictCsv(rawCsv, lang) {
  const sep = lang === 'zh' || lang === 'ja' ? '、' : ', ';
  return String(rawCsv || '')
    .split(/\s*,\s*/)
    .map((item) => item.replace(/\.$/, '').trim())
    .filter(Boolean)
    .map((district) => formatDistrictLabel(district, lang))
    .join(sep);
}

// Unknown words give '' so the caller uses the general sentence for that code. Guessing
// ("afternoon", "lunch") would tell the traveller something that is not true.
function translateWord(map, group, raw, lang) {
  const key = map[String(raw || '').trim().toLowerCase()];
  return key ? translateKey(lang, `trip.warning.${group}.${key}`) : '';
}

const translateSessionLabel = (raw, lang) => translateWord(SESSION_MAP, 'session', raw, lang);
const translateMealLabel = (raw, lang) => translateWord(MEAL_MAP, 'meal', raw, lang);
const translateKindLabel = (raw, lang) => translateWord(KIND_MAP, 'kind', raw, lang);

function splitTaggedSegments(rawText) {
  const input = String(rawText || '').trim();
  if (!input) return [];
  const segments = [];
  let lastIndex = 0;
  let currentCode = null;
  INTERNAL_CODE_TAG_RE.lastIndex = 0;
  let match = INTERNAL_CODE_TAG_RE.exec(input);
  while (match) {
    const before = input.slice(lastIndex, match.index).trim();
    if (before || currentCode) {
      segments.push({ code: currentCode, text: before });
    }
    currentCode = match[1];
    lastIndex = INTERNAL_CODE_TAG_RE.lastIndex;
    match = INTERNAL_CODE_TAG_RE.exec(input);
  }
  const tail = input.slice(lastIndex).trim();
  if (tail || currentCode) {
    segments.push({ code: currentCode, text: tail });
  }
  return segments;
}

function splitSentences(text) {
  return String(text || '')
    .split(/\.\s+/)
    .map((part) => part.replace(/\.$/, '').trim())
    .filter(Boolean);
}

// One line per day or meal. No lookbehind: Safari before 16.4 cannot parse it.
// A meal slot has no session, so the server writes "buổi :" with nothing in it.
function viSentences(clean) {
  return clean
    .replace(/,\s*buổi\s*:/g, ':')
    .replace(/\.\s+(?=Ngày \d|Bữa )/g, '.\n')
    .split('\n');
}

function translateBudgetSegment(text, lang) {
  const clean = stripInternalWarningCodes(text);
  if (!clean) return '';
  if (lang === 'vi') return clean;
  const match = /vượt ngân sách nhóm\s+([\d.,]+)\s*(?:₫|đ|vnd)?/i.exec(clean);
  if (match) {
    const amount = parseVndDigits(match[1]);
    if (amount > 0) {
      return translateKey(lang, 'trip.warning.budgetExceeded', {
        amount: formatVnd(amount, lang)
      });
    }
  }
  return translateKey(lang, 'trip.warning.budgetFallback');
}

function inferCodeFromViText(clean) {
  if (/Đã mở rộng sang\s+.+?\s+vì các quận đã chọn/i.test(clean)) return 'DISTRICT_EXPANDED';
  if (/Đã bỏ\s+.+?\s+để giữ trong ngân sách/i.test(clean)) return 'DISTRICT_BUDGET';
  if (/Chưa xếp được điểm ở\s+.+?\s+vì thiếu điểm mở cửa/i.test(clean)) return 'DISTRICT_COVERAGE';
  if (/bỏ hoạt động|bỏ một khung vì không có điểm mở cửa|bỏ khung ẩm thực/i.test(clean)) return 'SLOT_SKIPPED';
  if (/nên chọn hoạt động khác|không còn điểm phù hợp nên chuyển sang/i.test(clean)) return 'SLOT_FALLBACK';
  if (/dùng quán khác loại món đã chọn/i.test(clean)) return 'MEAL_CUISINE';
  if (/chuyển sang quán gần lộ trình vì đã bỏ/i.test(clean)) return 'MEAL_AREA';
  return null;
}

function translateTaggedSegment(code, text, field, lang) {
  const clean = stripInternalWarningCodes(text);
  const effectiveCode = code || inferCodeFromViText(clean);
  if (lang === 'vi') {
    if (clean) return viSentences(clean);
    return [translateKey('vi', fallbackKeyForCodeOrField(effectiveCode, field))];
  }

  switch (effectiveCode) {
    case 'DISTRICT_EXPANDED': {
      const m = /Đã mở rộng sang\s+(.+?)\s+vì các quận đã chọn/i.exec(clean);
      if (m) {
        return [
          translateKey(lang, 'trip.warning.districtExpanded', {
            districts: formatDistrictCsv(m[1], lang)
          })
        ];
      }
      return [translateKey(lang, 'trip.warning.districtExpandedFallback')];
    }

    case 'DISTRICT_BUDGET': {
      const m = /Đã bỏ\s+(.+?)\s+để giữ trong ngân sách\s+([\d.,]+)/i.exec(clean);
      if (m) {
        const amount = parseVndDigits(m[2]);
        return [
          translateKey(lang, 'trip.warning.districtBudget', {
            districts: formatDistrictCsv(m[1], lang),
            amount: formatVnd(amount, lang)
          })
        ];
      }
      return [translateKey(lang, 'trip.warning.districtBudgetFallback')];
    }

    case 'DISTRICT_COVERAGE': {
      const m = /Chưa xếp được điểm ở\s+(.+?)\s+vì thiếu điểm mở cửa/i.exec(clean);
      if (m) {
        return [
          translateKey(lang, 'trip.warning.districtCoverage', {
            districts: formatDistrictCsv(m[1], lang)
          })
        ];
      }
      return [translateKey(lang, 'trip.warning.districtCoverageFallback')];
    }

    case 'SLOT_SKIPPED': {
      const sentences = splitSentences(clean);
      if (sentences.length === 0) return [translateKey(lang, 'trip.warning.slotSkippedFallback')];
      const out = [];
      let usedFallback = false;
      for (const sentence of sentences) {
        const mHours = /^Ngày\s+(\d+),\s*buổi\s+([^:]+?):\s*bỏ hoạt động\s+(.+?)\s+vì ngoài khung giờ/i.exec(sentence);
        if (mHours && translateSessionLabel(mHours[2], lang) && translateKindLabel(mHours[3], lang)) {
          out.push(
            translateKey(lang, 'trip.warning.slotSkippedHours', {
              day: mHours[1],
              session: translateSessionLabel(mHours[2], lang),
              kind: translateKindLabel(mHours[3], lang)
            })
          );
          continue;
        }
        const mClosed = /^Ngày\s+(\d+),\s*buổi\s*([^:]*):\s*bỏ một khung vì không có điểm mở cửa/i.exec(sentence);
        if (mClosed && translateSessionLabel(mClosed[2], lang)) {
          out.push(
            translateKey(lang, 'trip.warning.slotSkippedClosed', {
              day: mClosed[1],
              session: translateSessionLabel(mClosed[2], lang)
            })
          );
          continue;
        }
        const mFood = /^Ngày\s+(\d+),\s*buổi\s+([^:]+?):\s*bỏ khung ẩm thực/i.exec(sentence);
        if (mFood && translateSessionLabel(mFood[2], lang)) {
          out.push(
            translateKey(lang, 'trip.warning.slotSkippedFood', {
              day: mFood[1],
              session: translateSessionLabel(mFood[2], lang)
            })
          );
          continue;
        }
        if (!usedFallback) {
          usedFallback = true;
          out.push(translateKey(lang, 'trip.warning.slotSkippedFallback'));
        }
      }
      return out;
    }

    case 'SLOT_FALLBACK': {
      const sentences = splitSentences(clean);
      if (sentences.length === 0) return [translateKey(lang, 'trip.warning.slotFallbackGeneric')];
      const out = [];
      let usedFallback = false;
      for (const sentence of sentences) {
        const mKind = /^Ngày\s+(\d+),\s*buổi\s+([^:]+?):\s*không có điểm\s+(.+?)\s+phù hợp nên chọn hoạt động khác/i.exec(
          sentence
        );
        if (mKind && translateSessionLabel(mKind[2], lang) && translateKindLabel(mKind[3], lang)) {
          out.push(
            translateKey(lang, 'trip.warning.slotFallbackKind', {
              day: mKind[1],
              session: translateSessionLabel(mKind[2], lang),
              kind: translateKindLabel(mKind[3], lang)
            })
          );
          continue;
        }
        const mMoved = /^Ngày\s+(\d+),\s*buổi\s+([^:]+?):\s*(.+?)\s+không còn điểm phù hợp nên chuyển sang\s+(.+)$/i.exec(
          sentence
        );
        if (mMoved && translateSessionLabel(mMoved[2], lang)) {
          out.push(
            translateKey(lang, 'trip.warning.slotFallbackMoved', {
              day: mMoved[1],
              session: translateSessionLabel(mMoved[2], lang),
              fromDistrict: formatDistrictLabel(mMoved[3], lang),
              toDistrict: formatDistrictLabel(mMoved[4], lang)
            })
          );
          continue;
        }
        if (!usedFallback) {
          usedFallback = true;
          out.push(translateKey(lang, 'trip.warning.slotFallbackGeneric'));
        }
      }
      return out;
    }

    case 'MEAL_CUISINE': {
      const sentences = splitSentences(clean);
      if (sentences.length === 0) return [translateKey(lang, 'trip.warning.mealCuisineFallback')];
      const out = [];
      let usedFallback = false;
      for (const sentence of sentences) {
        const m = /^Ngày\s+(\d+),\s*bữa\s+(\S+?)\s+tại\s+(.+?)\s+dùng quán khác loại món đã chọn/i.exec(sentence);
        if (m && translateMealLabel(m[2], lang)) {
          out.push(
            translateKey(lang, 'trip.warning.mealCuisine', {
              day: m[1],
              meal: translateMealLabel(m[2], lang),
              district: formatDistrictLabel(m[3], lang)
            })
          );
          continue;
        }
        if (!usedFallback) {
          usedFallback = true;
          out.push(translateKey(lang, 'trip.warning.mealCuisineFallback'));
        }
      }
      return out;
    }

    case 'MEAL_AREA': {
      const sentences = splitSentences(clean);
      if (sentences.length === 0) return [translateKey(lang, 'trip.warning.mealAreaFallback')];
      const out = [];
      let usedFallback = false;
      for (const sentence of sentences) {
        const m = /^Bữa\s+(\S+?)\s+chuyển sang quán gần lộ trình vì đã bỏ\s+(.+?)\s+để giữ ngân sách/i.exec(
          sentence
        );
        if (m && translateMealLabel(m[1], lang)) {
          out.push(
            translateKey(lang, 'trip.warning.mealArea', {
              meal: translateMealLabel(m[1], lang),
              district: formatDistrictLabel(m[2], lang)
            })
          );
          continue;
        }
        if (!usedFallback) {
          usedFallback = true;
          out.push(translateKey(lang, 'trip.warning.mealAreaFallback'));
        }
      }
      return out;
    }

    default: {
      if (field === 'budget_warning') {
        const budgetLine = translateBudgetSegment(clean, lang);
        return budgetLine ? [budgetLine] : [translateKey(lang, 'trip.warning.budgetFallback')];
      }
      // The server only writes Vietnamese, so an unknown sentence is never shown as it is.
      return [translateKey(lang, fallbackKeyForCodeOrField(code, field))];
    }
  }
}

function fallbackKeyForCodeOrField(code, field) {
  if (code === 'DISTRICT_EXPANDED') return 'trip.warning.districtExpandedFallback';
  if (code === 'DISTRICT_BUDGET') return 'trip.warning.districtBudgetFallback';
  if (code === 'DISTRICT_COVERAGE') return 'trip.warning.districtCoverageFallback';
  if (code === 'SLOT_SKIPPED') return 'trip.warning.slotSkippedFallback';
  if (code === 'SLOT_FALLBACK') return 'trip.warning.slotFallbackGeneric';
  if (code === 'MEAL_CUISINE') return 'trip.warning.mealCuisineFallback';
  if (code === 'MEAL_AREA') return 'trip.warning.mealAreaFallback';
  if (field === 'budget_warning') return 'trip.warning.budgetFallback';
  return 'trip.warning.genericFallback';
}

function warningLines(rawText, lang, field) {
  if (typeof rawText !== 'string' || !rawText.trim()) return [];
  const segments = splitTaggedSegments(rawText);
  const pieces = [];
  for (const seg of segments) {
    for (const line of translateTaggedSegment(seg.code, seg.text, field, lang)) {
      const cleaned = stripInternalWarningCodes(line);
      if (cleaned && !pieces.includes(cleaned)) {
        pieces.push(cleaned);
      }
    }
  }
  return pieces;
}

export function formatSingleWarning(rawText, lang = 'vi', field = '') {
  return warningLines(rawText, lang, field).join(' ');
}

export function formatTripWarnings(tripOrWarnings, lang = 'vi') {
  const warnings = extractTripWarnings(tripOrWarnings);
  if (!warnings) return null;

  const lines = [];
  for (const field of TRIP_WARNING_FIELDS) {
    for (const line of warningLines(warnings[field], lang, field)) {
      if (!lines.includes(line)) lines.push(line);
    }
  }
  if (lines.length === 0) return null;

  const rawTitle = typeof tripOrWarnings?.title === 'string' ? tripOrWarnings.title.trim() : '';
  const cleanTitle = stripInternalWarningCodes(rawTitle);
  const title =
    cleanTitle && (lang === 'vi' || !VI_DIACRITIC_RE.test(cleanTitle))
      ? translateKey(lang, 'notifications.tripWarning.titleNamed', { title: cleanTitle })
      : translateKey(lang, 'notifications.tripWarning.title');

  return {
    title,
    body: lines.length > 1 ? lines.map((line) => `• ${line}`).join('\n') : lines[0],
    lines
  };
}
