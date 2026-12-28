// Phân loại hình ảnh thay thế theo món ăn / loại hình địa điểm (T-254).
// Phẳng, dùng đúng bảng màu vn trong DESIGN.md, không gradient, không giả làm ảnh chụp món ăn.

const LABELS = {
  pho: { vi: 'Phở', en: 'Pho', zh: '越南河粉', ko: '쌀국수', ja: 'フォー' },
  banh_mi: { vi: 'Bánh mì', en: 'Banh mi', zh: '越式法包', ko: '반미', ja: 'バインミー' },
  com: { vi: 'Cơm Sài Gòn', en: 'Rice dish', zh: '越式米饭', ko: '베트남 덮밥', ja: 'ベトナムご飯' },
  hu_tieu_mi: { vi: 'Hủ tiếu · Mì', en: 'Noodle soup', zh: '粿条面食', ko: '후띠우·면', ja: 'フーティウ・麺' },
  bun: { vi: 'Bún · Bánh canh', en: 'Vermicelli', zh: '越式米粉', ko: '분·반깐', ja: 'ブン・麺料理' },
  oc_hai_san: { vi: 'Ốc · Hải sản', en: 'Seafood & snails', zh: '海鲜螺类', ko: '해산물', ja: '海鮮・貝料理' },
  lau_nuong: { vi: 'Lẩu · Nướng', en: 'Hotpot & grill', zh: '火锅烧烤', ko: '전골·구이', ja: '鍋・焼肉' },
  japanese: { vi: 'Món Nhật', en: 'Japanese food', zh: '日本料理', ko: '일식', ja: '日本料理' },
  dim_sum: { vi: 'Điểm tâm Hoa', en: 'Dim sum', zh: '港式点心', ko: '딤섬', ja: '点心・飲茶' },
  che_kem: { vi: 'Chè · Kem', en: 'Sweet soup & ice', zh: '甜品冰饮', ko: '째·아이스크림', ja: 'チェー・甘味' },
  dessert: { vi: 'Bánh · Ngọt', en: 'Bakery & sweets', zh: '烘焙甜点', ko: '베이커리·디저트', ja: 'スイーツ' },
  chay: { vi: 'Ẩm thực chay', en: 'Vegetarian', zh: '素食料理', ko: '채식 요리', ja: '精進・ベジ' },
  street_food: { vi: 'Ăn vặt phố', en: 'Street snacks', zh: '街头小吃', ko: '길거리 간식', ja: '屋台おやつ' },
  restaurant: { vi: 'Nhà hàng', en: 'Restaurant', zh: '餐厅', ko: '레스토랑', ja: 'レストラン' },
  food: { vi: 'Quán ăn', en: 'Local eatery', zh: '地道食肆', ko: '로컬 식당', ja: 'ローカル食堂' },
  cafe: { vi: 'Cà phê', en: 'Saigon cafe', zh: '西贡咖啡', ko: '사이공 카페', ja: 'サイゴンカフェ' },
  tea_milk: { vi: 'Trà · Trà sữa', en: 'Tea house', zh: '茶饮奶茶', ko: '티·밀크티', ja: 'お茶・ミルクティー' },
  religious: { vi: 'Đền · Chùa · Nhà thờ', en: 'Temple & church', zh: '寺庙教堂', ko: '사원·성당', ja: '寺社・教会' },
  museum: { vi: 'Bảo tàng', en: 'Museum', zh: '博物馆', ko: '박물관', ja: '博物館・美術館' },
  heritage: { vi: 'Di tích Sài Gòn', en: 'Heritage site', zh: '历史古迹', ko: '역사 유적', ja: '歴史建築' },
  theater: { vi: 'Nhà hát · Kịch', en: 'Theater & stage', zh: '剧场舞台', ko: '극장·공연', ja: '劇場・舞台' },
  park: { vi: 'Công viên', en: 'City park', zh: '城市公园', ko: '도시 공원', ja: '公園・緑地' },
  market: { vi: 'Chợ truyền thống', en: 'Local market', zh: '传统集市', ko: '전통 시장', ja: 'ローカル市場' },
  bookstore: { vi: 'Nhà sách', en: 'Bookstore', zh: '书店', ko: '서점', ja: '書店' },
  shopping: { vi: 'Mua sắm', en: 'Shopping', zh: '购物中心', ko: '쇼핑', ja: 'ショッピング' },
  cinema: { vi: 'Rạp chiếu phim', en: 'Cinema', zh: '电影院', ko: '영화관', ja: '映画館' },
  karaoke: { vi: 'Karaoke', en: 'Karaoke', zh: '卡拉OK', ko: '노래방', ja: 'カラオケ' },
  nightlife: { vi: 'Bar · Nhạc sống', en: 'Bar & live music', zh: '酒吧现场乐', ko: '바·라이브', ja: 'バー・音楽' },
  walking_street: { vi: 'Phố đi bộ', en: 'Walking street', zh: '步行街', ko: '보행자 거리', ja: '遊歩道・通り' },
  amusement: { vi: 'Vui chơi', en: 'Recreation', zh: '休闲娱乐', ko: '액티비티', ja: 'レジャー' }
};

// Tất cả cặp nền / viền / chữ đều thuộc palette vn trong DESIGN.md, đạt tương phản WCAG AA >= 4.5:1.
const TONES = {
  saffron: {
    surface: 'bg-vn-paper',
    frame: 'border-vn-saffron-soft',
    emblem: 'border-vn-saffron-soft bg-vn-saffron-soft/45 text-vn-ink',
    pill: 'border-vn-saffron-soft bg-vn-paper-hi text-vn-ink',
    pattern: ''
  },
  crust: {
    surface: 'bg-vn-paper',
    frame: 'border-vn-rule',
    emblem: 'border-vn-saffron-soft bg-vn-saffron-soft/35 text-vn-lacquer-deep',
    pill: 'border-vn-rule bg-vn-paper-hi text-vn-ink',
    pattern: ''
  },
  lacquer: {
    surface: 'bg-vn-paper',
    frame: 'border-vn-lacquer-soft',
    emblem: 'border-vn-lacquer-soft bg-vn-lacquer/10 text-vn-lacquer-deep',
    pill: 'border-vn-lacquer-soft/80 bg-vn-paper-hi text-vn-lacquer-deep',
    pattern: 'vn-pattern'
  },
  temple: {
    surface: 'bg-vn-paper',
    frame: 'border-vn-lacquer-soft',
    emblem: 'border-vn-lacquer-soft bg-vn-lacquer/10 text-vn-lacquer-deep',
    pill: 'border-vn-lacquer-soft/80 bg-vn-paper-hi text-vn-lacquer-deep',
    pattern: 'vn-lotus'
  },
  jade: {
    surface: 'bg-vn-paper',
    frame: 'border-vn-jade-soft',
    emblem: 'border-vn-jade-soft bg-vn-jade-soft/40 text-vn-jade-ink',
    pill: 'border-vn-jade-soft bg-vn-paper-hi text-vn-jade-ink',
    pattern: ''
  },
  lotus: {
    surface: 'bg-vn-paper',
    frame: 'border-vn-lotus-soft',
    emblem: 'border-vn-lotus-soft bg-vn-lotus-soft/65 text-vn-lacquer-deep',
    pill: 'border-vn-lotus-soft bg-vn-paper-hi text-vn-ink',
    pattern: ''
  },
  coffee: {
    surface: 'bg-vn-paper-2',
    frame: 'border-vn-rule',
    emblem: 'border-vn-rule bg-vn-paper-hi text-vn-ink',
    pill: 'border-vn-rule bg-vn-paper-hi text-vn-ink',
    pattern: ''
  },
  night: {
    surface: 'bg-vn-paper-2',
    frame: 'border-vn-rule',
    emblem: 'border-vn-ink/20 bg-vn-ink text-vn-paper-hi',
    pill: 'border-vn-rule bg-vn-paper-hi text-vn-ink',
    pattern: ''
  }
};

const SPEC_CONFIG = {
  pho: { motif: 'noodle', tone: 'saffron' },
  banh_mi: { motif: 'baguette', tone: 'crust' },
  com: { motif: 'rice', tone: 'saffron' },
  hu_tieu_mi: { motif: 'noodle', tone: 'crust' },
  bun: { motif: 'noodle', tone: 'saffron' },
  oc_hai_san: { motif: 'seafood', tone: 'jade' },
  lau_nuong: { motif: 'hotpot', tone: 'lacquer' },
  japanese: { motif: 'sushi', tone: 'jade' },
  dim_sum: { motif: 'steamer', tone: 'lotus' },
  che_kem: { motif: 'sweet', tone: 'lotus' },
  dessert: { motif: 'cake', tone: 'lotus' },
  chay: { motif: 'leaf', tone: 'jade' },
  street_food: { motif: 'utensils', tone: 'saffron' },
  restaurant: { motif: 'utensils', tone: 'crust' },
  food: { motif: 'utensils', tone: 'saffron' },
  cafe: { motif: 'coffee', tone: 'coffee' },
  tea_milk: { motif: 'tea', tone: 'jade' },
  religious: { motif: 'temple', tone: 'temple' },
  museum: { motif: 'museum', tone: 'lacquer' },
  heritage: { motif: 'heritage', tone: 'lacquer' },
  theater: { motif: 'stage', tone: 'lacquer' },
  park: { motif: 'trees', tone: 'jade' },
  market: { motif: 'market', tone: 'crust' },
  bookstore: { motif: 'book', tone: 'coffee' },
  shopping: { motif: 'bag', tone: 'lotus' },
  cinema: { motif: 'film', tone: 'night' },
  karaoke: { motif: 'mic', tone: 'night' },
  nightlife: { motif: 'cocktail', tone: 'night' },
  walking_street: { motif: 'compass', tone: 'lacquer' },
  amusement: { motif: 'ticket', tone: 'jade' }
};

const DISH_TO_KIND = {
  pho: 'pho',
  banh_mi: 'banh_mi',
  com: 'com',
  hu_tieu_mi: 'hu_tieu_mi',
  bun: 'bun',
  oc_hai_san: 'oc_hai_san',
  lau: 'lau_nuong',
  nuong: 'lau_nuong',
  dim_sum: 'dim_sum',
  sushi_ramen: 'japanese',
  pizza_burger: 'restaurant',
  che_kem: 'che_kem',
  banh_trang_mieng: 'dessert'
};

const TYPE_TO_KIND = {
  religious: 'religious',
  museum: 'museum',
  heritage: 'heritage',
  theater: 'theater',
  park: 'park',
  market: 'market',
  bookstore: 'bookstore',
  mall: 'shopping',
  specialty_street: 'shopping',
  cinema: 'cinema',
  karaoke: 'karaoke',
  live_music: 'nightlife',
  bar_pub: 'nightlife',
  walking_street: 'walking_street',
  game_arcade: 'amusement',
  amusement: 'amusement',
  tea_milk: 'tea_milk',
  cafe: 'cafe',
  dessert: 'dessert',
  street_food: 'street_food',
  restaurant: 'restaurant',
  eatery: 'food'
};

const CUISINE_TO_KIND = {
  vegetarian: 'chay',
  seafood: 'oc_hai_san',
  japanese: 'japanese'
};

// Từ khoá trong TÊN địa điểm. `vi` so đúng dấu, vì bỏ dấu thì "của" thành "cua", "lâu" thành
// "lẩu", "Phố" thành "Phở". `ascii` chỉ dùng cho tên viết không dấu ("Pho Le"); `any` dùng cho cả hai.
const FOOD_TERMS = [
  ['chay', { any: ['chay', 'vegetarian', 'vegan'] }],
  ['banh_mi', { vi: ['bánh mì', 'bánh mỳ'], ascii: ['banh mi'] }],
  ['pho', { vi: ['phở'], ascii: ['pho'] }],
  ['dim_sum', { vi: ['điểm tâm', 'sủi cảo', 'há cảo', 'hoành thánh'], any: ['dim sum', 'dimsum'] }],
  ['japanese', { any: ['sushi', 'ramen', 'udon', 'omakase', 'izakaya', 'japanese'] }],
  ['hu_tieu_mi', { vi: ['hủ tiếu', 'hủ tíu', 'mì', 'mỳ'], ascii: ['hu tieu', 'mi quang'], any: ['noodle', 'noodles'] }],
  ['bun', { vi: ['bún', 'bánh canh'], ascii: ['bun bo', 'bun cha', 'bun dau', 'bun rieu', 'banh canh'] }],
  ['com', { vi: ['cơm'], ascii: ['com tam', 'com ga', 'com nieu'] }],
  ['oc_hai_san', { vi: ['ốc', 'hải sản', 'cua', 'ghẹ', 'nghêu'], ascii: ['hai san'], any: ['seafood'] }],
  ['lau_nuong', { vi: ['lẩu', 'nướng'], any: ['bbq', 'hotpot', 'hot pot', 'grill'] }],
  ['dessert', { vi: ['bánh ngọt', 'bánh kem'], any: ['bakery', 'patisserie', 'dessert', 'desserts'] }],
  ['che_kem', { vi: ['chè', 'kem', 'tàu hủ', 'tàu hũ'], any: ['ice cream', 'gelato'] }],
  ['street_food', { vi: ['bánh xèo', 'bánh khọt', 'bánh tráng', 'ăn vặt', 'bột chiên', 'phá lấu'], ascii: ['banh xeo'] }],
  ['tea_milk', { vi: ['trà sữa'], ascii: ['tra sua'], any: ['milk tea', 'bubble tea'] }],
  ['cafe', { vi: ['cà phê', 'cà fê'], ascii: ['ca phe'], any: ['cafe', 'café', 'coffee', 'roastery', 'espresso'] }]
];

const VENUE_TERMS = [
  ['karaoke', { any: ['karaoke', 'music box'] }],
  ['cinema', { vi: ['rạp'], any: ['cgv', 'lotte cinema', 'bhd star', 'cinestar', 'cinema', 'cineplex'] }],
  ['bookstore', { vi: ['nhà sách', 'đường sách'], any: ['bookstore', 'book store', 'book street', 'fahasa'] }],
  [
    'religious',
    {
      vi: ['chùa', 'nhà thờ', 'hội quán', 'miếu', 'tu viện', 'thiền viện', 'tịnh xá', 'thánh thất', 'quốc tự'],
      ascii: ['chua', 'nha tho'],
      any: ['pagoda', 'temple', 'church', 'monastery']
    }
  ],
  ['museum', { vi: ['bảo tàng'], ascii: ['bao tang'], any: ['museum', 'gallery', 'galerie'] }],
  [
    'heritage',
    { vi: ['dinh độc lập', 'di tích', 'bưu điện', 'tưởng niệm', 'lăng mộ'], any: ['palace', 'memorial'] }
  ],
  ['theater', { vi: ['nhà hát', 'sân khấu', 'kịch', 'múa rối'], any: ['theater', 'theatre', 'opera'] }],
  ['park', { vi: ['công viên', 'thảo cầm viên'], ascii: ['cong vien'], any: ['park'] }],
  ['walking_street', { vi: ['phố đi bộ'], any: ['walking street'] }],
  ['market', { vi: ['chợ'], any: ['market'] }],
  ['nightlife', { vi: ['phòng trà'], any: ['bar', 'pub', 'cocktail', 'speakeasy', 'taproom', 'live music', 'acoustic'] }]
];

// " phở hòa pasteur ": có khoảng trắng hai đầu để so trọn từ mà không cần \b (chỉ hiểu ASCII)
// hay lookbehind (Safari cũ báo lỗi cú pháp).
function toWords(input) {
  return ` ${String(input || '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()} `;
}

function hasVietnameseMarks(words) {
  return /đ|\p{M}/u.test(words.normalize('NFD'));
}

// Từ khoá đứng trước trong tên là món/loại chính: "Bún Thịt Nướng" là bún, "Lẩu Bò Kho" là lẩu.
function firstKindInName(words, rules) {
  const accented = hasVietnameseMarks(words);
  let best = null;
  let bestAt = Infinity;
  for (const [kind, terms] of rules) {
    for (const term of [...(terms.any || []), ...((accented ? terms.vi : terms.ascii) || [])]) {
      const at = words.indexOf(` ${term} `);
      if (at !== -1 && at < bestAt) {
        best = kind;
        bestAt = at;
      }
    }
  }
  return { kind: best, at: bestAt };
}

function foodKindFromName(words) {
  if (/ (?:chay|vegetarian|vegan) /.test(words)) return 'chay';
  return firstKindInName(words, FOOD_TERMS).kind;
}

function cafeKindFromName(words) {
  const sellsTea = / (?:trà|tea|matcha) /.test(words);
  const sellsCoffee = / (?:cà phê|ca phe|cafe|café|coffee) /.test(words);
  return sellsTea && !sellsCoffee ? 'tea_milk' : 'cafe';
}

function anyKindFromName(words) {
  const venue = firstKindInName(words, VENUE_TERMS);
  const food = firstKindInName(words, FOOD_TERMS);
  if (venue.at <= food.at) return venue.kind;
  return foodKindFromName(words);
}

function firstMatch(names, resolve) {
  for (const name of names) {
    const kind = resolve(name);
    if (kind) return kind;
  }
  return null;
}

export function resolvePlaceVisualKind(place) {
  if (!place || typeof place !== 'object') return 'heritage';

  const category = String(place.category || '').trim().toLowerCase();
  const typeCode = String(place.typeCode ?? place.type_code ?? '').trim().toLowerCase();
  const names = [place.name_vi, place.nameVi, place.place_name, place.name].filter(Boolean).map(toWords);

  if (category === 'cafe') {
    return TYPE_TO_KIND[typeCode] || (names.length ? cafeKindFromName(names[0]) : 'cafe');
  }

  if (category === 'food') {
    const named = firstMatch(names, foodKindFromName);
    if (named) return named;
    const cuisine = String(place.cuisineCode ?? place.cuisine_code ?? '').trim().toLowerCase();
    if (CUISINE_TO_KIND[cuisine]) return CUISINE_TO_KIND[cuisine];
    // Quán bán nhiều món thì không chọn đại một món: để nhãn quán ăn / nhà hàng.
    const dishKinds = new Set(
      (Array.isArray(place.dishes) ? place.dishes : []).map((dish) => DISH_TO_KIND[dish]).filter(Boolean)
    );
    if (dishKinds.size === 1) return [...dishKinds][0];
    return TYPE_TO_KIND[typeCode] || 'food';
  }

  if (TYPE_TO_KIND[typeCode]) return TYPE_TO_KIND[typeCode];

  const named = firstMatch(names, anyKindFromName);
  if (named) return named;

  switch (category) {
    case 'park':
    case 'nature':
      return 'park';
    case 'shopping':
      return 'shopping';
    case 'entertainment':
      return 'amusement';
    default:
      return 'heritage';
  }
}

export function resolvePlaceVisualSpec(place, lang = 'vi') {
  const kind = resolvePlaceVisualKind(place);
  const cfg = SPEC_CONFIG[kind] || SPEC_CONFIG.heritage;
  const labels = LABELS[kind] || LABELS.heritage;
  const safeLang = String(lang || 'vi').slice(0, 2).toLowerCase();
  const label = labels[safeLang] || labels.en || labels.vi;
  const tone = TONES[cfg.tone] || TONES.lacquer;
  return {
    kind,
    motif: cfg.motif,
    label,
    tone
  };
}
