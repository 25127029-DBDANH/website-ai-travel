// Mô tả địa điểm theo ngôn ngữ đang dùng (T-278).
// Máy chủ gửi `description_i18n` đủ 5 ngôn ngữ; `description` có thể là ghi chú AI viết riêng cho chuyến.

const SUPPORTED_LANGS = ['vi', 'en', 'zh', 'ko', 'ja'];
const VI_MARK_RE = /[đ\u0300\u0301\u0303\u0309\u0323\u0302\u0306\u031B]/;
// Từ chức năng chỉ có trong tiếng Anh ("to", "in" cũng là chữ tiếng Việt nên không dùng).
const EN_WORDS = new Set(
  ('a an the and or for with at from by on near is are was this that its it your you here ' +
    'where while before after into around try enjoy visit').split(' ')
);

export function normalizeDescriptionI18n(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out = {};
  for (const lang of SUPPORTED_LANGS) {
    if (typeof raw[lang] === 'string' && raw[lang].trim()) out[lang] = raw[lang].trim();
  }
  return Object.keys(out).length > 0 ? out : null;
}

const count = (text, re) => (text.match(re) || []).length;

/** 'vi' | 'en' | 'zh' | 'ko' | 'ja' | 'han' (Trung hoặc Nhật) | 'label' (nhãn như "Coffee shop") | null khi không chắc. */
export function detectDescriptionLanguage(text) {
  const value = String(text || '').normalize('NFC').trim();
  const hangul = count(value, /\p{Script=Hangul}/gu);
  const kana = count(value, /[\p{Script=Hiragana}\p{Script=Katakana}]/gu);
  const han = count(value, /\p{Script=Han}/gu);
  const words = value.match(/\p{Script=Latin}[\p{Script=Latin}\p{M}'’]*/gu) || [];

  // Một chữ Hán, Hàn, Nhật nặng cỡ một từ Latin; tên quán chen giữa câu không đổi ngôn ngữ của câu.
  if (hangul + kana + han > words.length) {
    if (hangul >= kana + han) return 'ko';
    if (kana > 0) return 'ja';
    return han < 12 ? 'han' : 'zh'; // cụm chữ Hán ngắn có thể là tiếng Trung hoặc tiếng Nhật
  }
  if (words.length === 0) return null;

  // Bỏ từ viết hoa giữa câu: thường là tên riêng ("Phở Hòa" trong câu tiếng Anh).
  const isLower = (word) => word !== undefined && word[0] === word[0].toLowerCase();
  const common = words.filter((word, i) => isLower(word) || (i === 0 && (words.length === 1 || isLower(words[1]))));
  const marked = common.filter((word) => VI_MARK_RE.test(word.normalize('NFD').toLowerCase())).length;
  const english = common.filter((word) => EN_WORDS.has(word.toLowerCase())).length;
  if (marked === 0) {
    if (words.some((word) => VI_MARK_RE.test(word.normalize('NFD').toLowerCase())) && !english) return null;
    return words.length <= 6 && !english && !/[.,!?;:·–—]/.test(value) ? 'label' : 'en';
  }
  if (english > 0 && marked < common.length * 0.75) return 'en';
  return marked >= common.length / 3 ? 'vi' : null;
}

/** Mô tả để hiện hoặc xuất, theo ngôn ngữ giao diện. Hàm thuần. */
export function placeDescription(place, lang = 'vi') {
  const raw = typeof place?.description === 'string' ? place.description.trim() : '';
  const i18n = normalizeDescriptionI18n(place?.description_i18n ?? place?.descriptionI18n);
  if (!i18n) return raw;

  const target = String(lang || 'vi').toLowerCase().split(/[-_]/)[0];
  const localized = i18n[target] || i18n.en || i18n.vi || '';
  if (!raw || Object.values(i18n).includes(raw)) return localized || raw;

  const written = detectDescriptionLanguage(raw);
  const keep = !written || written === target || (written === 'han' && (target === 'zh' || target === 'ja'));
  return keep ? raw : localized || raw;
}
