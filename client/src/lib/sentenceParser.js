import { preferenceOptions } from '../i18n/translations.js';
import {
  addDateDays,
  AI_TRANSPORT_MODE,
  clampGroupSize,
  COMPANION_ALIAS,
  DISTRICTS,
  hcmcDate,
  validateDayHours
} from './tripOptions.js';

function normalize(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase();
}

function normalizeWithMap(raw) {
  const chars = Array.from(String(raw || '').normalize('NFC'));
  let norm = '';
  const normToRaw = [];
  for (let i = 0; i < chars.length; i += 1) {
    const piece = chars[i]
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd')
      .replace(/Đ/g, 'D')
      .toLowerCase();
    for (let j = 0; j < piece.length; j += 1) {
      norm += piece[j];
      normToRaw.push(i);
    }
  }
  return { chars, norm, normToRaw };
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const PREFERENCE_KEYWORDS = {
  food: [
    'street food',
    'local food',
    'food',
    'eat',
    'noodle',
    'banh mi',
    'am thuc',
    'do an',
    'an uong',
    'mon an',
    'an vat',
    'quan an',
    'pho bo',
    'pho ga',
    'com tam',
    'hai san'
  ],
  culture: [
    'culture',
    'history',
    'historic',
    'museum',
    'landmark',
    'temple',
    'pagoda',
    'architecture',
    'van hoa',
    'lich su',
    'bao tang',
    'dia danh',
    'kien truc',
    'di tich',
    'di chua',
    'tham quan'
  ],
  cafe: ['cafe', 'cà phê', 'ca phe', 'coffee', 'espresso', 'caphe', 'brunch', 'tra sua'],
  shopping: [
    'shopping',
    'market',
    'mall',
    'boutique',
    'souvenir',
    'mua sam',
    'trung tam thuong mai',
    'quan ao',
    'di cho',
    'cho dem',
    'cho ben thanh',
    'cho binh tay'
  ],
  nature: [
    'nature',
    'park',
    'garden',
    'river',
    'outdoor',
    'green',
    'cong vien',
    'thien nhien',
    'cay xanh',
    'ngoai troi',
    'bo song',
    'ven song'
  ],
  nightlife: [
    'nightlife',
    'night life',
    'bar',
    'pub',
    'rooftop',
    'cocktail',
    'club',
    'beer',
    've dem',
    'quan bar',
    'hop dem',
    'bia'
  ]
};

// Diacritic-sensitive Vietnamese words that collide with common words once stripped
// (chợ/cho, chùa/chưa, phở/phố, sông/sống).
const DIACRITIC_PREFERENCE_PATTERNS = {
  food: /(^|[^\p{L}])phở(?=[^\p{L}]|$)/giu,
  culture: /(^|[^\p{L}])chùa(?=[^\p{L}]|$)/giu,
  shopping: /(^|[^\p{L}])chợ(?=[^\p{L}]|$)/giu,
  nature: /(^|[^\p{L}])sông(?=[^\p{L}]|$)/giu
};

const NORMALIZED_KEYWORDS = Object.fromEntries(
  Object.entries(PREFERENCE_KEYWORDS).map(([preference, keywords]) => [
    preference,
    keywords.map(normalize).sort((a, b) => b.length - a.length)
  ])
);

const NORMALIZED_KEYWORD_REGEXES = Object.fromEntries(
  Object.entries(NORMALIZED_KEYWORDS).map(([preference, keywords]) => [
    preference,
    keywords.map((keyword) => {
      const body = escapeRegExp(keyword);
      return keyword.includes(' ')
        ? new RegExp(`(?:^|[^a-z0-9])(${body})(?=$|[^a-z0-9])`, 'gi')
        : new RegExp(`(?:^|[^a-z0-9])(${body}s?)(?=$|[^a-z0-9])`, 'gi');
    })
  ])
);

const CLAUSE_SPLIT_PATTERN = /[.,;!?\n]+|\b(?:nhung|tuy\s+nhien|but|however)\b/gi;
const VN_NEGATION_PATTERN =
  /\b(?:(?:khong|ko)\s+(?:thich|muon|can|di|an)|tranh|bo\s+qua)\b/i;
// Keep diacritics when matching English "no" so Vietnamese "nó/nở/nợ" never falsely negate.
// No lookbehind here: Safari below 16.4 throws on it and the whole page chunk fails to load.
const EN_NEGATION_PATTERN = /(?:^|[^\p{L}])(?:no|not|avoid|without)(?=[^\p{L}]|$)/iu;
const AN_NO_PATTERN = /ăn\sno(?=[^\p{L}]|$)/giu; // "ăn no" = eat until full, not a negation

function isNegatedPrefix(prefixNorm, prefixRaw) {
  return VN_NEGATION_PATTERN.test(prefixNorm) || EN_NEGATION_PATTERN.test(prefixRaw.replace(AN_NO_PATTERN, 'ăn'));
}

function splitClauseSpans(text) {
  const spans = [];
  let start = 0;
  CLAUSE_SPLIT_PATTERN.lastIndex = 0;
  let match;
  while ((match = CLAUSE_SPLIT_PATTERN.exec(text)) !== null) {
    if (match.index > start) spans.push([start, match.index]);
    start = match.index + match[0].length;
  }
  if (start < text.length) spans.push([start, text.length]);
  return spans;
}

function maskNormSpans(rawChars, norm, normToRaw, spans) {
  if (!spans.length) {
    return { maskedRawChars: rawChars, maskedNorm: norm };
  }
  const maskedRawChars = [...rawChars];
  const normChars = norm.split('');
  for (const [start, end] of spans) {
    for (let i = start; i < end && i < normChars.length; i += 1) {
      normChars[i] = ' ';
      const rawIdx = normToRaw[i];
      if (rawIdx !== undefined) maskedRawChars[rawIdx] = ' ';
    }
  }
  return { maskedRawChars, maskedNorm: normChars.join('') };
}

function parsePreferences(rawChars, norm, normToRaw, areaSpans) {
  const { maskedRawChars, maskedNorm } = maskNormSpans(rawChars, norm, normToRaw, areaSpans);
  const clauseSpans = splitClauseSpans(maskedNorm);

  return preferenceOptions.filter((preference) => {
    const regexes = NORMALIZED_KEYWORD_REGEXES[preference] || [];
    const diacriticPattern = DIACRITIC_PREFERENCE_PATTERNS[preference];

    for (const [cStart, cEnd] of clauseSpans) {
      const clauseNorm = maskedNorm.slice(cStart, cEnd);
      const rawStart = normToRaw[cStart] ?? 0;
      const rawEnd = (normToRaw[cEnd - 1] ?? rawStart) + 1;
      const clauseRaw = maskedRawChars.slice(rawStart, rawEnd).join('');

      for (const regex of regexes) {
        regex.lastIndex = 0;
        let match;
        while ((match = regex.exec(clauseNorm)) !== null) {
          const leadLen = match[0].length - match[1].length;
          const kwIdx = match.index + leadLen;
          const prefixNorm = clauseNorm.slice(0, kwIdx);
          const prefixRawEnd = kwIdx > 0 ? (normToRaw[cStart + kwIdx - 1] ?? rawStart) + 1 : rawStart;
          const prefixRaw = maskedRawChars.slice(rawStart, prefixRawEnd).join('');
          if (!isNegatedPrefix(prefixNorm, prefixRaw)) return true;
        }
      }

      if (diacriticPattern) {
        diacriticPattern.lastIndex = 0;
        let match;
        while ((match = diacriticPattern.exec(clauseRaw)) !== null) {
          const leadLen = match[1]?.length || 0;
          const kwRawIdx = match.index + leadLen;
          const prefixRaw = clauseRaw.slice(0, kwRawIdx);
          const prefixNorm = normalize(prefixRaw);
          if (!isNegatedPrefix(prefixNorm, prefixRaw)) return true;
        }
      }
    }
    return false;
  });
}

const WORD_NUMBERS = { một: 1, mot: 1, one: 1, hai: 2, two: 2, ba: 3, three: 3, bốn: 4, bon: 4, four: 4, năm: 5, five: 5, sáu: 6, bảy: 7, tám: 8, chín: 9, mười: 10 };
// Accented text only: "sau/nam ngày" is ambiguous, and "thứ hai ngày 21/12" is a weekday, not a duration.
const WORD_DAYS_PATTERN =
  /(?:^|[^\p{L}\d])(thứ\s+|thu\s+|mười\s+|muoi\s+)?(một|mot|one|hai|two|ba|three|bốn|bon|four|năm|five|sáu|bảy|tám|chín|mười)[\s-]+(?:ngày|ngay|days?)(?!\p{L}|\s*\d{1,2}\s*[/-]\s*\d)/giu;

function parseDays(text, raw, range = null) {
  const dayMatch =
    text.match(/(?:^|[^/\w])(\d{1,2})\s*(?:(?!(?:mot|hai|ba|bon|nam|sau|bay|tam|chin|muoi|one|two|three|four|five|moi|per|each|a)\s)[a-z]+\s+){0,2}?(?:day|days|ngay)\b/i) ||
    text.match(/\b(?:day|days|ngay)\s*(\d{1,2})(?!\s*[/.:-]\s*\d|\s*(?:gio|thang)\b)\b/i);
  if (dayMatch) {
    const value = Number(dayMatch[1]);
    if (value >= 1 && value <= 14) return value;
    if (range && !/^(?:day|days|ngay)\b/.test(dayMatch[0])) return null;
  }

  const nightMatch =
    text.match(/(\d{1,2})\s*[- ]?\s*(?:night|nights|dem)\b/i) ||
    text.match(/\b(?:night|nights|dem)\s*(\d{1,2})\b/i);
  if (nightMatch) {
    const value = Math.min(14, Number(nightMatch[1]) + 1);
    if (value >= 1) return value;
  }

  for (const [, prefix, word] of raw.normalize('NFC').matchAll(WORD_DAYS_PATTERN)) {
    if (!prefix) return WORD_NUMBERS[word.toLowerCase()];
  }

  if (range) return range.days;
  if (/\b(weekend|cuoi tuan)\b/i.test(text)) return 2;
  return null;
}

function findBudgetMatch(text) {
  // Shorthand Vietnamese millions such as "2tr5", "1 triệu 5", "2tr500".
  const splitMillions = text.match(/(\d{1,3})\s*(?:tr|trieu)\s*(\d{1,3})\b/);
  if (splitMillions) {
    const value = Math.round(Number(`${splitMillions[1]}.${splitMillions[2]}`) * 1_000_000);
    if (value > 0 && value <= 1_000_000_000) {
      return { value, start: splitMillions.index, end: splitMillions.index + splitMillions[0].length };
    }
  }

  const millions = text.match(
    /(\d{1,3}(?:[.,]\d{1,2})?)\s*(?:tr\b|trieu\b|million\b|mil\b|m\b)/
  );
  if (millions) {
    const value = Math.round(Number(millions[1].replace(',', '.')) * 1_000_000);
    if (value > 0 && value <= 1_000_000_000) {
      return { value, start: millions.index, end: millions.index + millions[0].length };
    }
  }

  const thousands = text.match(/(\d{1,4}(?:[.,]\d{1,2})?)\s*(?:k\b|nghin\b|ngan\b|thousand\b)/);
  if (thousands) {
    const value = Math.round(Number(thousands[1].replace(',', '.')) * 1_000);
    if (value >= 100_000 && value <= 1_000_000_000) {
      return { value, start: thousands.index, end: thousands.index + thousands[0].length };
    }
  }

  const grouped = text.match(/\b(\d{1,3}(?:[.,]\d{3})+)(?=(?:d|dong|vnd)?\b)(?![.,]\d)/);
  if (grouped) {
    const value = Number(grouped[1].replace(/[.,]/g, ''));
    if (value > 0 && value <= 1_000_000_000) {
      return { value, start: grouped.index, end: grouped.index + grouped[0].length };
    }
  }

  const plain = text.match(/\b(\d{6,9})(?=(?:d|dong|vnd)?\b)/);
  if (plain) {
    const value = Number(plain[1]);
    if (value > 0 && value <= 1_000_000_000) {
      return { value, start: plain.index, end: plain.index + plain[0].length };
    }
  }

  return null;
}

const PER_PERSON_BEFORE_PATTERN =
  /\b(?:moi\s+nguoi|1\s+nguoi|mot\s+nguoi|per\s+person|each)\s*(?:khoang|tam|la|du\s+kien|ngan\s+sach|budget|[:,-])?\s*$/;
const PER_PERSON_AFTER_PATTERN =
  /^\s*(?:vnd|dong|d\b)?\s*(?:\/\s*(?:1\s+)?(?:nguoi|person|pax)\b|(?:moi|1|mot)\s+nguoi\b|per\s+person\b|each\b)/;

function parseBudgetWithMeta(text) {
  const match = findBudgetMatch(text);
  if (!match) return null;

  let clauseStart = 0;
  for (let i = match.start - 1; i >= 0; i -= 1) {
    if (/[.,;!?\n]/.test(text[i])) {
      clauseStart = i + 1;
      break;
    }
  }
  const beforeClause = text.slice(clauseStart, match.start);
  const beforeMatch = beforeClause.match(PER_PERSON_BEFORE_PATTERN);
  const afterMatch = text.slice(match.end).match(PER_PERSON_AFTER_PATTERN);

  const isPerPerson = Boolean(beforeMatch || afterMatch);
  const fullStart = beforeMatch ? clauseStart + beforeMatch.index : match.start;
  const fullEnd = afterMatch ? match.end + afterMatch[0].length : match.end;

  return {
    value: match.value,
    isPerPerson,
    fullStart,
    fullEnd
  };
}

const COMPANION_PATTERNS = {
  solo: /\b(one person|solo|alone|by myself|mot minh|1 minh)\b/,
  couple: /\b(couple|partner|girlfriend|boyfriend|wife|husband|cap doi|ban gai|ban trai|vo chong|nguoi yeu|romantic|lang man)\b/,
  family: /\b(family|kids?|children|gia dinh|tre em|con nho|em be|bo me|ba me|ong ba)\b/,
  colleagues: /\b(colleagues?|coworkers?|company|dong nghiep|cong ty|team building)\b/,
  friends: /\b(friends?|squad|ban be|nhom ban|hoi ban|ban than)\b/
};

const HAS_CHILDREN_PATTERN =
  /\b(co con nho|con nho|em be|tre em|tre nho|be nho|with kids?|with children|young kids?|toddler|baby|babies)\b/;
const NO_CHILDREN_PATTERN =
  /\b(khong co|khong|no|without)\s+(con nho|em be|tre em|tre nho|kids?|children)\b/;
const HAS_ELDERLY_PATTERN =
  /\b(ong ba|bo me lon tuoi|ba me lon tuoi|cha me lon tuoi|nguoi gia|nguoi lon tuoi|elderly|senior citizens?|grandparents?)\b/;
const NO_ELDERLY_PATTERN =
  /\b(khong co|khong|no|without)\s+(ong ba|nguoi gia|nguoi lon tuoi|elderly|grandparents?)\b/;

// Check grab_car before grab_bike so "grab car" / "grabcar" does not fall through to "grab".
const TRANSPORT_PATTERNS = {
  grab_car: /\b(grab\s*car|taxi|car|driving|o to|oto|xe hoi)\b/,
  public: /\b(metro|tau dien|bus|buses|xe buyt|cong cong)\b/,
  walk: /\b(walking|walk|on foot|di bo)\b/,
  grab_bike: /\b(grab\s*bike|motorbike|motorcycle|scooter|xe may|xe om|grab)\b/
};

const PACE_PATTERNS = {
  relaxed: /\b(relaxed|slow|chill|thong tha|thu gian|nhe nhang|cham rai)\b/,
  packed: /\b(packed|intense|busy|day dac|kham pha toi da|di nhieu|kin lich)\b/,
  moderate: /\b(moderate|balanced|can bang|vua phai)\b/
};

const DIETARY_PATTERNS = {
  vegan: /\b(vegan|thuan chay)\b/,
  vegetarian: /\b(vegetarian|an chay)\b/,
  no_seafood: /\b(no seafood|without seafood|khong (?:an )?hai san|kieng hai san)\b/,
  no_spicy: /\b(no spicy|not spicy|khong (?:an )?cay|kieng cay|it cay)\b/,
  halal: /\bhalal\b/,
  nut_allergy: /\b(nut allergy|allergic to (?:nuts|peanuts)|di ung (?:dau phong|lac|hat))\b/
};

const MAX_PARSED_DISTRICTS = 5;

// Verified against server/app/db/places_catalog.json and catalogSnapshot.json (7 active districts).
const ALL_CATALOG_DISTRICT_MATCHERS = [
  {
    name: 'Quận 10',
    startLabel: 'Quận 10, TP. Hồ Chí Minh',
    pattern: /\b(?:quan\s*10|q\.?\s*10|district\s*10|hoa hung|ho thi ky|bac hai)\b/g
  },
  {
    name: 'Quận 11',
    startLabel: 'Quận 11, TP. Hồ Chí Minh',
    pattern: /\b(?:quan\s*11|q\.?\s*11|district\s*11|dam sen|phu tho|binh thoi)\b/g
  },
  {
    name: 'Quận 5',
    startLabel: 'Quận 5, TP. Hồ Chí Minh',
    pattern: /\b(?:quan\s*5|q\.?\s*5|district\s*5|cho lon|an dong)\b/g
  },
  {
    name: 'Quận 3',
    startLabel: 'Quận 3, TP. Hồ Chí Minh',
    pattern: /\b(?:quan\s*3|q\.?\s*3|district\s*3|ho con rua|tan dinh|ban co|nhieu loc)\b/g
  },
  {
    name: 'Quận 1',
    startLabel: 'Quận 1, TP. Hồ Chí Minh',
    pattern: /\b(?:quan\s*1|q\.?\s*1|district\s*1|ben thanh|nguyen hue|bui vien|dong khoi)\b/g
  },
  {
    name: 'Bình Thạnh',
    startLabel: 'Bình Thạnh, TP. Hồ Chí Minh',
    pattern: /\b(?:(?:quan|q\.?)\s*binh thanh|binh thanh|landmark\s*81|ba chieu|thanh da)\b/g
  },
  {
    name: 'Thủ Đức',
    startLabel: 'Thủ Đức, TP. Hồ Chí Minh',
    pattern: /\b(?:(?:tp\.?|thanh pho)\s*thu duc|thu duc(?:\s+city)?|thao dien|thu thiem|quan\s*2|q\.?\s*2|district\s*2|quan\s*9|q\.?\s*9|district\s*9)\b/g
  }
];

const CATALOG_DISTRICT_MATCHERS = ALL_CATALOG_DISTRICT_MATCHERS.filter((matcher) =>
  DISTRICTS.includes(matcher.name)
);

const UNSUPPORTED_DISTRICT_MATCHERS = [
  {
    name: 'Phú Nhuận',
    pattern: /\b(?:phu nhuan|phan xich long)\b/g
  },
  {
    name: 'Quận 7',
    pattern: /\b(?:quan\s*7|q\.?\s*7|district\s*7|phu my hung)\b/g
  },
  {
    name: 'Quận 4',
    pattern: /\b(?:quan\s*4|q\.?\s*4|district\s*4|vinh khanh)\b/g
  },
  { name: 'Quận 6', pattern: /\b(?:quan\s*6|q\.?\s*6|district\s*6)\b/g },
  { name: 'Quận 8', pattern: /\b(?:quan\s*8|q\.?\s*8|district\s*8)\b/g },
  { name: 'Quận 12', pattern: /\b(?:quan\s*12|q\.?\s*12|district\s*12)\b/g },
  { name: 'Tân Bình', pattern: /\btan binh\b/g },
  { name: 'Tân Phú', pattern: /\btan phu\b/g },
  { name: 'Gò Vấp', pattern: /\bgo vap\b/g },
  { name: 'Bình Tân', pattern: /\bbinh tan\b/g }
];

const ALL_DISTRICT_MATCHERS = [...CATALOG_DISTRICT_MATCHERS, ...UNSUPPORTED_DISTRICT_MATCHERS];

const AVOID_CLAUSE_PATTERN =
  /\b(?:tranh|khong\s+(?:muon\s+)?(?:di|den|ghe)|bo\s+qua|avoid|skip)\s+([^.,;!?\n]+)/g;

function firstMatching(text, patterns) {
  return Object.entries(patterns).find(([, pattern]) => pattern.test(text))?.[0] ?? null;
}

function parseGroupSize(text) {
  const match =
    text.match(
      /\b(\d{1,2})\s*(?:people|persons?|travelers?|travellers?|guests?|members?|friends?|nguoi|thanh vien|dong nghiep|khach)\b/
    ) || text.match(/\bnhom\s*(\d{1,2})\b/);
  if (!match) return null;
  const size = Number(match[1]);
  return size >= 1 && size <= 20 ? size : null;
}

function collectMatcherHits(text, matchers) {
  const hits = [];
  for (const matcher of matchers) {
    matcher.pattern.lastIndex = 0;
    let hit;
    while ((hit = matcher.pattern.exec(text)) !== null) {
      hits.push({
        index: hit.index,
        end: hit.index + hit[0].length,
        name: matcher.name,
        startLabel: matcher.startLabel || null
      });
    }
  }
  return hits.sort((a, b) => a.index - b.index);
}

function startsWithDistrict(segment) {
  const trimmed = segment.replace(/^\s*(?:va|hoac|and|or)\s+/i, '').trimStart();
  if (!trimmed) return false;
  return ALL_DISTRICT_MATCHERS.some((matcher) => {
    matcher.pattern.lastIndex = 0;
    const hit = matcher.pattern.exec(trimmed);
    return Boolean(hit && hit.index === 0);
  });
}

function parseDistricts(sentence) {
  // "tham quan 10 điểm" must not read as "quận 10" once diacritics are stripped.
  const text = sentence.replace(/\btham quan(?=\s*\d)/g, (words) => ' '.repeat(words.length));
  const areaSpans = collectMatcherHits(text, ALL_DISTRICT_MATCHERS).map((hit) => [hit.index, hit.end]);
  const avoidDistricts = [];
  const remainingChars = text.split('');

  for (const match of text.matchAll(AVOID_CLAUSE_PATTERN)) {
    let clauseEnd = match.index + match[0].length;
    while (text[clauseEnd] === ',') {
      let nextEnd = text.length;
      for (let i = clauseEnd + 1; i < text.length; i += 1) {
        if (/[.,;!?\n]/.test(text[i])) {
          nextEnd = i;
          break;
        }
      }
      const nextSegment = text.slice(clauseEnd + 1, nextEnd);
      if (!startsWithDistrict(nextSegment)) break;
      clauseEnd = nextEnd;
    }

    const fullClause = text.slice(match.index + match[0].length - match[1].length, clauseEnd);
    const catalogHits = collectMatcherHits(fullClause, CATALOG_DISTRICT_MATCHERS);
    const unsupportedHits = collectMatcherHits(fullClause, UNSUPPORTED_DISTRICT_MATCHERS);
    for (const hit of catalogHits) {
      if (!avoidDistricts.includes(hit.name)) avoidDistricts.push(hit.name);
    }
    if (catalogHits.length > 0 || unsupportedHits.length > 0) {
      for (let i = match.index; i < clauseEnd; i += 1) {
        remainingChars[i] = ' ';
      }
    }
  }
  const remaining = remainingChars.join('');

  const wantedHits = collectMatcherHits(remaining, CATALOG_DISTRICT_MATCHERS);
  const districts = [];
  let start_location = null;
  for (const hit of wantedHits) {
    if (!districts.includes(hit.name)) {
      if (districts.length === 0) start_location = hit.startLabel;
      districts.push(hit.name);
      if (districts.length >= MAX_PARSED_DISTRICTS) break;
    }
  }

  const unsupportedHits = collectMatcherHits(remaining, UNSUPPORTED_DISTRICT_MATCHERS);
  const unsupported_districts = [];
  for (const hit of unsupportedHits) {
    if (!unsupported_districts.includes(hit.name)) {
      unsupported_districts.push(hit.name);
    }
  }

  return {
    district: districts[0] ?? null,
    districts,
    start_location,
    avoid_districts: avoidDistricts.slice(0, 3),
    unsupported_districts,
    areaSpans
  };
}

function formatCalendarDate(year, month, day) {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const candidate = new Date(Date.UTC(year, month - 1, day));
  if (
    candidate.getUTCFullYear() !== year ||
    candidate.getUTCMonth() + 1 !== month ||
    candidate.getUTCDate() !== day
  ) {
    return null;
  }
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function nextWeekdayDate(todayStr, targetDow) {
  const base = new Date(`${todayStr}T00:00:00Z`);
  const diff = (targetDow - base.getUTCDay() + 7) % 7;
  return addDateDays(todayStr, diff);
}

const THIS_WEEKDAY_PATTERNS = [
  [/\b(cuoi tuan nay|this weekend)\b/, 6],
  [/\b(thu\s*7\s*nay|thu\s*bay\s*nay|t7\s*nay|this saturday)\b/, 6],
  [/\b(chu nhat nay|cn\s*nay|this sunday)\b/, 0],
  [/\b(thu\s*2\s*nay|thu\s*hai\s*nay|this monday)\b/, 1],
  [/\b(thu\s*3\s*nay|thu\s*ba\s*nay|this tuesday)\b/, 2],
  [/\b(thu\s*4\s*nay|thu\s*tu\s*nay|this wednesday)\b/, 3],
  [/\b(thu\s*5\s*nay|thu\s*nam\s*nay|this thursday)\b/, 4],
  [/\b(thu\s*6\s*nay|thu\s*sau\s*nay|this friday)\b/, 5]
];

const MONTH_NAMES = 'january february march april may june july august september october november december'.split(' ');
const monthWord = MONTH_NAMES.map(name => name.length === 3 ? name : name.slice(0, 3) + '(?:' + name.slice(3) + ')?').join('|');
const englishDate = new RegExp('\\b(?:(' + monthWord + ')\\s+(\\d{1,2})|(\\d{1,2})\\s+(' + monthWord + '))(?:,?\\s+(\\d{4}))?\\b(?!\\s*(?:days?|nights?|people|persons?|adults?|kids|hours?)\\b)');

function calendarDate(today, day, month, year) {
  if (year) return formatCalendarDate(Number(year), Number(month), Number(day));
  const currentYear = Number(today.slice(0, 4));
  const candidate = formatCalendarDate(currentYear, Number(month), Number(day));
  return candidate && candidate >= today ? candidate : formatCalendarDate(currentYear + 1, Number(month), Number(day));
}

function dateRange(text, today) {
  const range = text.match(/\b(\d{1,2})(?:\/(\d{1,2}))?\s*(?:-|den|ve|toi)\s*(\d{1,2})\/(\d{1,2})\b(?!\/)/);
  if (!range) return null;
  const startMonth = Number(range[2] || range[4]);
  const endMonth = Number(range[4]);
  const start = calendarDate(today, range[1], startMonth);
  const endYear = Number(start?.slice(0, 4)) + Number(endMonth < startMonth);
  const end = formatCalendarDate(endYear, endMonth, Number(range[3]));
  const length = start && end ? (Date.parse(end) - Date.parse(start)) / 86400000 + 1 : 0;
  return { start, days: length >= 1 && length <= 14 ? length : null, match: range[0] };
}

// Require a clock marker so dates, prices and bare counts cannot become hours.
const clockToken = /\b(\d{1,2})(?::(\d{2})|\s*(?:gio|h)(?:\s*(?:(\d{1,2})|(ruoi)))?|(?=\s*(?:am|pm)\b))(?:\s*(sang|trua|chieu|toi(?!\s+\d)|dem|am|pm)\b)?\b/g;

function clockMinutes(hit) {
  let hour = Number(hit[1]);
  const minute = Number(hit[2] || hit[3] || (hit[4] ? 30 : 0));
  const period = hit[5];
  if (hour > 23 || minute > 59 || (period && (hour < 1 || hour > 12))) return NaN;
  if (period) {
    hour %= 12;
    if (['pm','chieu','toi','trua','dem'].includes(period) && !(period === 'dem' && Number(hit[1]) === 12)) hour += 12;
  }
  return hour * 60 + minute;
}

function parseHours(text) {
  const hits = [...text.matchAll(clockToken)];
  for (const [i, hit] of hits.entries()) {
    const prefix = text.slice(0, hit.index);
    if (/\b(?:trong|choi|mo cua|for)\s*$/.test(prefix)) continue;
    const next = hits[i + 1];
    const gap = next && text.slice(hit.index + hit[0].length, next.index).trim();
    let start = 8 * 60 + 30;
    let end = 21 * 60;
    if (next && /^(?:-|–|den|toi|to|until|ket thuc)$/.test(gap)) {
      start = clockMinutes(hit);
      end = clockMinutes(next);
      if (!next[5] && end <= start && end + 720 < 1440) end += 720;
    } else if (/\b(?:den|toi|ket thuc|until)\s*$/.test(prefix)) {
      end = clockMinutes(hit);
    } else if (hit[4] || /\b(?:tu|luc|bat dau|from|at)\s*$/.test(prefix)) {
      start = clockMinutes(hit);
    } else continue;
    const format = mins => [Math.floor(mins / 60), mins % 60].map(n => String(n).padStart(2, '0')).join(':');
    const day_start = format(start);
    const day_end = format(end);
    return Object.keys(validateDayHours(day_start, day_end)).length ? {} : { day_start, day_end };
  }
  return {};
}

function parseTravelDate(sentence, todayStr) {
  const text = sentence.replace(/\b(mo|mo cua|open|phuc vu)\s+24\/7\b/g, '$1');
  const iso = text.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (iso) {
    return formatCalendarDate(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  }

  const localFull = text.match(/\b(\d{1,2})([/.-])(\d{1,2})\2(\d{4})\b/);
  if (localFull) {
    return formatCalendarDate(Number(localFull[4]), Number(localFull[3]), Number(localFull[1]));
  }

  const vietnamese = text.match(/\b(\d{1,2})\s+thang\s+(\d{1,2})(?:\s+nam\s+(\d{4}))?\b/);
  if (vietnamese) return calendarDate(todayStr, vietnamese[1], vietnamese[2], vietnamese[3]);
  const english = text.match(englishDate);
  if (english) {
    const month = MONTH_NAMES.findIndex(name => name.startsWith(english[1] || english[4])) + 1;
    return calendarDate(todayStr, english[2] || english[3], month, english[5]);
  }

  const localShort = text.match(/(?:^|[^0-9/])(?:ngay\s*)?(\d{1,2})\/(\d{1,2})(?!\s*\/\s*\d)\b(\s*,?\s*(?:nam\s+(?:sau|toi)|next\s+year)\b)?/);
  if (localShort) {
    const year = localShort[3] ? Number(todayStr.slice(0, 4)) + 1 : undefined;
    return calendarDate(todayStr, localShort[1], localShort[2], year);
  }

  for (const [pattern, dow] of THIS_WEEKDAY_PATTERNS) {
    if (pattern.test(text)) return nextWeekdayDate(todayStr, dow);
  }

  if (/\bthu\s*(?:7|bay)\s+tuan sau\b/.test(text)) {
    const dow = new Date(todayStr).getUTCDay() || 7;
    return addDateDays(todayStr, 13 - dow);
  }
  if (/\b(ngay mot|ngay kia|day after tomorrow)\b/.test(text)) return addDateDays(todayStr, 2);
  if (/\b(tomorrow|ngay mai)\b/.test(text)) return addDateDays(todayStr, 1);
  if (/\b(today|hom nay)\b/.test(text)) return todayStr;
  return null;
}

export function parseTripSentence(sentence, now = new Date()) {
  const raw = String(sentence || '');
  const { chars: rawChars, norm: normalized, normToRaw } = normalizeWithMap(raw);

  const {
    district,
    districts,
    start_location,
    avoid_districts,
    unsupported_districts,
    areaSpans
  } = parseDistricts(normalized);

  const preferences = parsePreferences(rawChars, normalized, normToRaw, areaSpans);
  const rawCompanion = firstMatching(normalized, COMPANION_PATTERNS);
  const companions = rawCompanion ? COMPANION_ALIAS[rawCompanion] || 'friends' : null;
  const rawTransport = firstMatching(normalized, TRANSPORT_PATTERNS);
  const transportation = rawTransport ? AI_TRANSPORT_MODE[rawTransport] || rawTransport : null;
  const has_children = HAS_CHILDREN_PATTERN.test(normalized) && !NO_CHILDREN_PATTERN.test(normalized);
  const has_elderly = HAS_ELDERLY_PATTERN.test(normalized) && !NO_ELDERLY_PATTERN.test(normalized);

  const budgetInfo = parseBudgetWithMeta(normalized);
  const textForGroupSize = budgetInfo?.isPerPerson
    ? `${normalized.slice(0, budgetInfo.fullStart)}${' '.repeat(budgetInfo.fullEnd - budgetInfo.fullStart)}${normalized.slice(budgetInfo.fullEnd)}`
    : normalized;
  const group_size = parseGroupSize(textForGroupSize);

  let budget = null;
  const budget_is_per_person = Boolean(budgetInfo?.isPerPerson);
  const budget_per_person = budget_is_per_person ? budgetInfo.value : null;
  if (budgetInfo) {
    if (budgetInfo.isPerPerson) {
      const headcount = group_size
        ? companions === 'couple'
          ? clampGroupSize('couple')
          : group_size
        : companions
          ? clampGroupSize(companions)
          : 1;
      const total = budgetInfo.value * headcount;
      budget = total <= 1_000_000_000 ? total : budgetInfo.value;
    } else {
      budget = budgetInfo.value;
    }
  }

  const today = hcmcDate(now);
  const range = dateRange(normalized, today);
  return {
    ...parseHours(normalized),
    days: parseDays(range ? normalized.replace(range.match, ' ') : normalized, raw, range),
    budget,
    budget_is_per_person,
    budget_per_person,
    preferences,
    companions,
    transportation,
    pace: firstMatching(normalized, PACE_PATTERNS),
    travel_date: range ? range.start : parseTravelDate(normalized, today),
    has_children,
    has_elderly,
    group_size,
    dietary: Object.entries(DIETARY_PATTERNS)
      .filter(([, pattern]) => pattern.test(normalized))
      .map(([key]) => key),
    district,
    districts,
    start_location,
    avoid_districts,
    unsupported_districts
  };
}
