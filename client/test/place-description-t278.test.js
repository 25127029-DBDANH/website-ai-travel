import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  detectDescriptionLanguage,
  normalizeDescriptionI18n,
  placeDescription
} from '../src/lib/placeDescription.js';
import { mergePlace, normalizePlace } from '../src/lib/placeDetail.js';
import { toCatalogReplacement } from '../src/lib/itineraryAdaptive.js';
import { groupPdfDays } from '../src/lib/tripPdf.js';
import {
  GOOGLE_CALENDAR_SCOPE,
  _setGoogleCalendarTimingForTests,
  buildGoogleCalendarPlan,
  clearGoogleCalendarMemoryToken,
  syncTripToGoogleCalendar
} from '../src/lib/googleCalendar.js';
import { buildSampleDayRoute } from '../src/lib/landingData.js';
import { applyRainyPlan, optimizeBudget as catalogOptimizeBudget } from '../src/lib/catalogService.js';
import {
  _setOfflineStoreEnvForTests,
  readOfflineTrip,
  saveOfflineTrip
} from '../src/lib/tripOfflineStore.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');

const lsStore = new Map();
globalThis.localStorage = {
  getItem: (k) => (lsStore.has(k) ? lsStore.get(k) : null),
  setItem: (k, v) => lsStore.set(k, String(v)),
  removeItem: (k) => lsStore.delete(k),
  clear: () => lsStore.clear()
};

const {
  api,
  downloadIcsFile,
  generateIcsContent,
  setUseBackend
} = await import('../src/lib/api.js');

const I18N_5 = {
  vi: 'Quán phở bò gia truyền nổi tiếng ở Quận 3 với nước dùng ngọt thanh.',
  en: 'Historic beef pho spot in District 3 known for its clear, savory broth.',
  zh: '第三郡人气老字号牛肉河粉店，汤头清甜浓郁。',
  ko: '3군에서 유명한 전통 소고기 쌀국수 맛집으로 진한 육수가 일품입니다.',
  ja: '3区で人気の老舗牛肉フォー店で、旨味のある澄んだスープが名物です。'
};

const CAFE_I18N = {
  vi: 'Quán cà phê rang xay thủ công không gian yên tĩnh tại Quận 3.',
  en: 'Craft coffee roastery with a calm space in District 3.',
  zh: '第三郡安静的手工烘焙咖啡馆。',
  ko: '3군의 조용한 수제 로스팅 카페입니다.',
  ja: '3区の落ち着いた自家焙煎カフェです。'
};

test('placeDescription: returns description_i18n[lang] across all 5 languages when description matches any i18n entry or is empty', () => {
  const langs = ['vi', 'en', 'zh', 'ko', 'ja'];
  for (const seedLang of langs) {
    const place = { description: I18N_5[seedLang], description_i18n: I18N_5 };
    for (const targetLang of langs) {
      assert.equal(
        placeDescription(place, targetLang),
        I18N_5[targetLang],
        `matching ${seedLang} -> ${targetLang}`
      );
    }
  }

  for (const emptyDesc of ['', '   ', null, undefined]) {
    const place = { description: emptyDesc, description_i18n: I18N_5 };
    for (const targetLang of langs) {
      assert.equal(placeDescription(place, targetLang), I18N_5[targetLang]);
    }
  }
});

test('placeDescription: replaces legacy Google English labels even when viewing in English', () => {
  const legacyLabels = [
    'Coffee shop',
    'Cafe',
    'Noodle shop',
    'Dim sum restaurant',
    'Buddhist temple',
    'Catholic church',
    'Karaoke bar',
    'Bistro',
    'Performing arts theater',
    'Place of worship',
    'Hong Kong style fast food restaurant',
    'Shopping mall'
  ];

  for (const label of legacyLabels) {
    assert.equal(detectDescriptionLanguage(label), 'label', `expected legacy Google label: ${label}`);
    for (const lang of ['vi', 'en', 'zh', 'ko', 'ja']) {
      assert.equal(
        placeDescription({ description: label, description_i18n: CAFE_I18N }, lang),
        CAFE_I18N[lang],
        `legacy "${label}" in ${lang}`
      );
    }
  }

  // Real English AI notes must NOT be treated as legacy Google labels.
  for (const realNote of [
    'Try the broth at Phở Hòa',
    'Cozy coffee shop with iced latte',
    'Stop for morning coffee before walking to the market.',
    'Quiet temple tucked inside District 5.'
  ]) {
    assert.equal(detectDescriptionLanguage(realNote) === 'label', false, `must not treat AI note as legacy label: ${realNote}`);
  }
});

test('placeDescription: keeps matching-language AI notes (including Vietnamese restaurant names inside EN/ZH/KO/JA, Kanji-only JA, short VI) and switches on other languages', () => {
  const cases = [
    {
      name: 'English AI note with Vietnamese diacritic restaurant name',
      desc: 'Try the broth at Phở Hòa',
      nativeLang: 'en',
      otherLangs: ['vi', 'zh', 'ko', 'ja']
    },
    {
      name: 'English AI note with Saigon landmark name (proper noun capitalization)',
      desc: 'Visit Ben Thanh Market and Chợ Bến Thành',
      nativeLang: 'en',
      otherLangs: ['vi', 'zh', 'ko', 'ja']
    },
    {
      name: 'English AI note quoting Vietnamese dishes',
      desc: 'Order bánh mì and cà phê sữa đá at Bánh Mì Huỳnh Hoa',
      nativeLang: 'en',
      otherLangs: ['vi', 'zh', 'ko', 'ja']
    },
    {
      name: 'Korean AI note with Vietnamese diacritic name',
      desc: 'Phở Hòa에서 진한 소고기 쌀국수 국물을 맛보세요.',
      nativeLang: 'ko',
      otherLangs: ['vi', 'en', 'zh', 'ja']
    },
    {
      name: 'Japanese AI note with Kana and Vietnamese diacritic name',
      desc: 'Phở Hòaで温かい牛肉フォーを味わうのがおすすめです。',
      nativeLang: 'ja',
      otherLangs: ['vi', 'en', 'zh', 'ko']
    },
    {
      name: 'Chinese AI note with Vietnamese diacritic name',
      desc: '在 Phở Hòa 品尝招牌牛肉河粉，汤头清甜。',
      nativeLang: 'zh',
      otherLangs: ['vi', 'en', 'ko', 'ja']
    },
    {
      name: 'Japanese Kanji-only note with Japanese Shinjitai',
      desc: '伝統建築見学',
      nativeLang: 'ja',
      otherLangs: ['vi', 'en', 'ko']
    },
    {
      name: 'Short Vietnamese AI note (4 words)',
      desc: 'Phở bò thơm ngon',
      nativeLang: 'vi',
      otherLangs: ['en', 'zh', 'ko', 'ja']
    },
    {
      name: 'Short Vietnamese AI note (3 words)',
      desc: 'Ghé ăn sáng',
      nativeLang: 'vi',
      otherLangs: ['en', 'zh', 'ko', 'ja']
    },
    {
      name: 'Short Vietnamese AI note with English loanword',
      desc: 'Quán cà phê view sông đẹp, không gian chill',
      nativeLang: 'vi',
      otherLangs: ['en', 'zh', 'ko', 'ja']
    }
  ];

  for (const c of cases) {
    const place = { description: c.desc, description_i18n: I18N_5 };
    assert.equal(
      placeDescription(place, c.nativeLang),
      c.desc,
      `${c.name}: must keep AI note in ${c.nativeLang}`
    );
    for (const other of c.otherLangs) {
      assert.equal(
        placeDescription(place, other),
        I18N_5[other],
        `${c.name}: must switch to ${other} description_i18n`
      );
    }
  }
});

test('placeDescription: ambiguous Kanji-only note stays kept in ja/zh and switches in vi/en/ko; uncertain Latin keeps AI note; missing description_i18n preserves description', () => {
  // Pure shared Han/Kanji (ambiguous between ja and zh) -> keep in ja & zh, replace in vi/en/ko.
  const sharedKanji = { description: '名物料理', description_i18n: I18N_5 };
  assert.equal(detectDescriptionLanguage('名物料理'), 'han');
  assert.equal(placeDescription(sharedKanji, 'ja'), '名物料理');
  assert.equal(placeDescription(sharedKanji, 'zh'), '名物料理');
  assert.equal(placeDescription(sharedKanji, 'vi'), I18N_5.vi);
  assert.equal(placeDescription(sharedKanji, 'en'), I18N_5.en);
  assert.equal(placeDescription(sharedKanji, 'ko'), I18N_5.ko);

  // Uncertain Latin note -> keep AI note.
  const uncertain = { description: 'Bánh Mì Hòa Mã', description_i18n: I18N_5 };
  assert.equal(detectDescriptionLanguage('Bánh Mì Hòa Mã'), null);
  assert.equal(placeDescription(uncertain, 'vi'), 'Bánh Mì Hòa Mã');
  assert.equal(placeDescription(uncertain, 'en'), 'Bánh Mì Hòa Mã');

  // Missing description_i18n -> never lose existing description.
  assert.equal(placeDescription({ description: 'Coffee shop' }, 'vi'), 'Coffee shop');
  assert.equal(placeDescription({ description: 'Ghi chú cũ không có i18n' }, 'en'), 'Ghi chú cũ không có i18n');
  assert.equal(placeDescription(null, 'vi'), '');
  assert.deepEqual(normalizeDescriptionI18n({ vi: '  Xin chào  ', en: '   ', zh: null }), { vi: 'Xin chào' });
});

test('normalizePlace and mergePlace carry description_i18n and keep detail description winning', () => {
  const seed = {
    place_id: 'p-pho',
    place_name: 'Phở Hòa',
    description: 'Ghi chú AI cho bữa sáng',
    description_i18n: { vi: I18N_5.vi, en: I18N_5.en }
  };
  const detail = {
    id: 'p-pho',
    name: 'Pho Hoa',
    name_vi: 'Phở Hòa',
    description: I18N_5.vi,
    description_i18n: I18N_5
  };

  const normalizedSeed = normalizePlace(seed);
  assert.deepEqual(normalizedSeed.description_i18n, { vi: I18N_5.vi, en: I18N_5.en });

  const merged = mergePlace(seed, detail);
  // Detail description still wins as before, and description_i18n comes along so switching lang works.
  assert.equal(merged.description, I18N_5.vi);
  assert.deepEqual(merged.description_i18n, I18N_5);
  assert.equal(placeDescription(merged, 'en'), I18N_5.en);
  assert.equal(placeDescription(merged, 'ja'), I18N_5.ja);

  // When detail has no description_i18n, seed's description_i18n survives.
  const mergedNoDetailI18n = mergePlace(seed, { id: 'p-pho', description: '' });
  assert.deepEqual(mergedNoDetailI18n.description_i18n, { vi: I18N_5.vi, en: I18N_5.en });
  assert.equal(mergedNoDetailI18n.description, 'Ghi chú AI cho bữa sáng');
});

test('PDF (groupPdfDays), Google Calendar (buildGoogleCalendarPlan + re-sync), and ICS use placeDescription in active language', async (t) => {
  const trip = {
    id: 'trip-t278',
    title: 'Saigon Food Day',
    days: 1,
    member_count: 1,
    travel_date: '2026-12-20',
    transport_mode: 'grab_bike'
  };
  const items = [
    {
      day_number: 1,
      order_index: 1,
      place_id: 'p-cafe',
      place_name: 'Là Việt Coffee',
      start_time: '08:30',
      end_time: '09:30',
      address: '57A Tú Xương, Quận 3',
      estimated_cost: 50000,
      description: 'Coffee shop',
      description_i18n: CAFE_I18N
    },
    {
      day_number: 1,
      order_index: 2,
      place_id: 'p-pho',
      place_name: 'Phở Hòa',
      start_time: '10:00',
      end_time: '11:00',
      address: '260C Pasteur, Quận 3',
      estimated_cost: 80000,
      description: 'Ghé ăn sáng sớm cho khỏi đông, nước dùng ngọt thanh.',
      description_i18n: I18N_5
    }
  ];

  // 1. PDF model
  const pdfVi = groupPdfDays(trip, items, 'vi');
  assert.deepEqual(pdfVi.days[0].stops[0].notes, [CAFE_I18N.vi]);
  assert.deepEqual(pdfVi.days[0].stops[1].notes, ['Ghé ăn sáng sớm cho khỏi đông, nước dùng ngọt thanh.']);

  const pdfEn = groupPdfDays(trip, items, 'en');
  assert.deepEqual(pdfEn.days[0].stops[0].notes, [CAFE_I18N.en]);
  assert.deepEqual(pdfEn.days[0].stops[1].notes, [I18N_5.en]);

  const pdfJa = groupPdfDays(trip, items, 'ja');
  assert.deepEqual(pdfJa.days[0].stops[0].notes, [CAFE_I18N.ja]);
  assert.deepEqual(pdfJa.days[0].stops[1].notes, [I18N_5.ja]);

  // 2. Google Calendar plan + idempotent second sync (no duplicate events!)
  const gcalEn = buildGoogleCalendarPlan(trip, items, { lang: 'en' });
  assert.ok(gcalEn.events[0].description.startsWith(CAFE_I18N.en));
  assert.ok(!gcalEn.events[0].description.includes('Coffee shop'));
  assert.ok(gcalEn.events[1].description.startsWith(I18N_5.en));

  const gcalKo = buildGoogleCalendarPlan(trip, items, { lang: 'ko' });
  assert.ok(gcalKo.events[0].description.startsWith(CAFE_I18N.ko));
  assert.ok(gcalKo.events[1].description.startsWith(I18N_5.ko));

  // Verify clicking Google Calendar sync twice creates ZERO duplicate events (same lang & switched lang).
  clearGoogleCalendarMemoryToken();
  _setGoogleCalendarTimingForTests({ timeoutMs: 2000, retryDelaysMs: [1, 1, 1] });
  t.after(() => {
    clearGoogleCalendarMemoryToken();
    _setGoogleCalendarTimingForTests(null);
  });

  const memMap = new Map();
  const storage = {
    getItem: (k) => (memMap.has(k) ? memMap.get(k) : null),
    setItem: (k, v) => memMap.set(k, String(v)),
    removeItem: (k) => memMap.delete(k)
  };
  const remoteEvents = new Map();
  let insertCount = 0;
  let updateCount = 0;
  const fakeFetch = async (url, init = {}) => {
    const method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : null;
    if (url.endsWith('/calendars') && method === 'POST') {
      return new Response(JSON.stringify({ id: 'cal-t278' }), { status: 200 });
    }
    if (url.includes('/calendars/cal-t278') && !url.includes('/events') && method === 'PATCH') {
      return new Response(JSON.stringify({ id: 'cal-t278' }), { status: 200 });
    }
    if (url.includes('/events?') && method === 'GET') {
      return new Response(JSON.stringify({ items: Array.from(remoteEvents.values()) }), { status: 200 });
    }
    if (url.endsWith('/events') && method === 'POST') {
      insertCount += 1;
      remoteEvents.set(body.id, { ...body });
      return new Response(JSON.stringify(body), { status: 200 });
    }
    if (url.includes('/events/') && method === 'PUT') {
      updateCount += 1;
      remoteEvents.set(body.id, { ...body });
      return new Response(JSON.stringify(body), { status: 200 });
    }
    return new Response(null, { status: 204 });
  };
  const fakeGoogle = {
    accounts: {
      oauth2: {
        initTokenClient(cfg) {
          return {
            requestAccessToken() {
              queueMicrotask(() =>
                cfg.callback?.({ access_token: 'tok-t278', expires_in: 3600, scope: GOOGLE_CALENDAR_SCOPE })
              );
            }
          };
        }
      }
    }
  };

  const first = await syncTripToGoogleCalendar({
    trip,
    items,
    lang: 'vi',
    storage,
    fetchImpl: fakeFetch,
    googleObj: fakeGoogle,
    clientId: 'client-t278'
  });
  assert.equal(first.ok, true);
  assert.equal(insertCount, 2);
  assert.equal(remoteEvents.size, 2);

  // Second click in same language updates in place without creating duplicates.
  const second = await syncTripToGoogleCalendar({
    trip,
    items,
    lang: 'vi',
    storage,
    fetchImpl: fakeFetch,
    googleObj: fakeGoogle,
    clientId: 'client-t278'
  });
  assert.equal(second.ok, true);
  assert.equal(insertCount, 2, 'must not POST duplicate events on second sync');
  assert.equal(remoteEvents.size, 2);

  // Sync after switching to English updates the existing event descriptions without duplicates.
  const third = await syncTripToGoogleCalendar({
    trip,
    items,
    lang: 'en',
    storage,
    fetchImpl: fakeFetch,
    googleObj: fakeGoogle,
    clientId: 'client-t278'
  });
  assert.equal(third.ok, true);
  assert.equal(insertCount, 2, 'must not POST duplicate events when language changes');
  assert.ok(updateCount >= 2);
  assert.equal(remoteEvents.size, 2);
  const syncedDescriptions = Array.from(remoteEvents.values()).map((ev) => ev.description);
  assert.ok(syncedDescriptions.some((d) => d.startsWith(CAFE_I18N.en)));
  assert.ok(syncedDescriptions.some((d) => d.startsWith(I18N_5.en)));

  // 3. ICS local & backend export
  const icsEn = generateIcsContent(trip, items, 'en');
  assert.ok(icsEn.includes(`DESCRIPTION:${CAFE_I18N.en}`));
  assert.ok(icsEn.includes(`DESCRIPTION:${I18N_5.en}`));
  assert.ok(!icsEn.includes('DESCRIPTION:Coffee shop'));

  const icsZh = generateIcsContent(trip, items, { lang: 'zh' });
  assert.ok(icsZh.includes(`DESCRIPTION:${CAFE_I18N.zh}`));
  assert.ok(icsZh.includes(`DESCRIPTION:${I18N_5.zh}`));

  // downloadIcsFile sends localized description to backend POST /api/v1/calendar/export-ics.
  setUseBackend(true);
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const previousCreateObjectURL = URL.createObjectURL;
  const previousRevokeObjectURL = URL.revokeObjectURL;
  URL.createObjectURL = () => 'blob:t278-ics';
  URL.revokeObjectURL = () => {};
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      createElement: () => ({ href: '', setAttribute() {}, click() {} }),
      body: { appendChild() {}, removeChild() {} }
    }
  });
  t.after(() => {
    URL.createObjectURL = previousCreateObjectURL;
    URL.revokeObjectURL = previousRevokeObjectURL;
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument);
    else delete globalThis.document;
  });

  let sentBody = null;
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    sentBody = JSON.parse(options.body);
    return { ok: true, text: async () => 'BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n' };
  });

  await downloadIcsFile(trip, items, { lang: 'en' });
  assert.equal(sentBody.items[0].description, CAFE_I18N.en);
  assert.equal(sentBody.items[1].description, I18N_5.en);
});

test('swapping a stop replaces both description and description_i18n with zero stale leakage', async (t) => {
  // 1. toCatalogReplacement carries description_i18n
  const rep = toCatalogReplacement({
    place_id: 'new-1',
    place_name: 'New Spot',
    description: CAFE_I18N.vi,
    description_i18n: CAFE_I18N,
    estimated_cost: 40000
  });
  assert.deepEqual(rep.description_i18n, CAFE_I18N);

  // 2. api.swapPlace replaces both description and description_i18n (and clears old description_i18n if replacement lacks it)
  setUseBackend(false);
  const created = await api.createTrip({
    title: 'Swap test',
    days: 1,
    budget: 1000000,
    itinerary_items: [
      {
        day_number: 1,
        order_index: 1,
        place_id: 'old-place',
        place_name: 'Old Place',
        category: 'food',
        district: 'Quận 1',
        latitude: 10.776,
        longitude: 106.7,
        start_time: '09:00',
        end_time: '10:30',
        estimated_cost: 120000,
        is_indoor: false,
        description: 'Mô tả điểm cũ',
        description_i18n: I18N_5
      }
    ]
  });

  // Swap with replacement that has NO description_i18n -> old description_i18n must be deleted!
  const afterNoI18n = await api.swapPlace(created.id, 1, 1, {
    place_id: 'new-plain',
    place_name: 'New Plain Place',
    category: 'food',
    district: 'Quận 1',
    latitude: 10.777,
    longitude: 106.701,
    estimated_cost: 100000,
    description: 'Only new plain description'
  });
  assert.equal(afterNoI18n.items[0].description, 'Only new plain description');
  assert.equal('description_i18n' in afterNoI18n.items[0], false);

  // Swap again with replacement that has new description_i18n and empty description -> old description must be cleared!
  const afterWithI18n = await api.swapPlace(created.id, 1, 1, {
    place_id: 'new-i18n',
    place_name: 'New I18n Place',
    category: 'cafe',
    district: 'Quận 3',
    latitude: 10.778,
    longitude: 106.69,
    estimated_cost: 50000,
    description_i18n: CAFE_I18N
  });
  assert.equal(afterWithI18n.items[0].description, '');
  assert.deepEqual(afterWithI18n.items[0].description_i18n, CAFE_I18N);
  assert.equal(placeDescription(afterWithI18n.items[0], 'ja'), CAFE_I18N.ja);

  // 3. api.optimizeBudget clears stale description_i18n when cheaper replacement has none
  const budgetSwap = await api.optimizeBudget(created.id, 1, 1, {
    place_id: 'cheap-1',
    place_name: 'Cheap Spot',
    category: 'cafe',
    district: 'Quận 3',
    latitude: 10.778,
    longitude: 106.69,
    estimated_cost: 20000,
    description: 'Cheaper place desc'
  });
  assert.equal(budgetSwap.items[0].description, 'Cheaper place desc');
  assert.equal('description_i18n' in budgetSwap.items[0], false);

  // 4. getIndoorAlternatives preserves description_i18n from backend search results
  setUseBackend(true);
  t.mock.method(globalThis, 'fetch', async () => ({
    ok: true,
    status: 200,
    headers: { get: () => 'application/json' },
    json: async () => ({
      results: [
        {
          id: 'indoor-1',
          name_vi: 'Bảo tàng Mỹ thuật',
          district: 'Quận 1',
          category: 'culture',
          is_indoor: true,
          latitude: 10.77,
          longitude: 106.699,
          entry_fee_vnd: 30000,
          description: 'Art museum',
          description_i18n: I18N_5
        }
      ]
    })
  }));
  const indoor = await api.getIndoorAlternatives({ place_id: 'out-1', place_name: 'Park', district: 'Quận 1' });
  assert.equal(indoor.length, 1);
  assert.deepEqual(indoor[0].description_i18n, I18N_5);
  setUseBackend(false);

  // 5. catalogService applyRainyPlan & optimizeBudget clear stale description_i18n from replaced stops
  const rainy = applyRainyPlan([
    {
      place_id: 'outdoor-x',
      place_name: 'Công viên Test',
      category: 'nature',
      district: 'Quận 1',
      is_indoor: false,
      estimated_cost: 0,
      description: 'Old outdoor desc',
      description_i18n: I18N_5
    }
  ]);
  assert.equal(rainy.replacedCount, 1);
  assert.equal('description_i18n' in rainy.updatedItems[0], false);
  assert.notEqual(rainy.updatedItems[0].description, 'Old outdoor desc');

  const cheaper = catalogOptimizeBudget([
    {
      place_id: 'expensive-food',
      place_name: 'Nhà hàng Đắt',
      category: 'food',
      district: 'Quận 1',
      estimated_cost: 300000,
      description: 'Old expensive desc',
      description_i18n: I18N_5
    }
  ]);
  assert.ok(cheaper.savings > 0);
  assert.equal('description_i18n' in cheaper.updatedItems[0], false);
  assert.notEqual(cheaper.updatedItems[0].description, 'Old expensive desc');
});

test('offline trip store preserves description_i18n round-trip and landingData carries description_i18n on sample seeds', async (t) => {
  const mem = new Map();
  const fakeLs = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v)),
    removeItem: (k) => mem.delete(k)
  };
  _setOfflineStoreEnvForTests({ indexedDB: null, localStorage: fakeLs, caches: null, fetch: null });
  t.after(() => _setOfflineStoreEnvForTests(null));

  await saveOfflineTrip(
    {
      trip: { id: 'trip-offline-278', title: 'Offline Trip', days: 1 },
      itinerary_items: [
        {
          day_number: 1,
          order_index: 1,
          place_id: 'p-1',
          place_name: 'Phở Hòa',
          description: 'Coffee shop',
          description_i18n: I18N_5
        }
      ]
    },
    { scope: 'guest:test', cachePhotos: false }
  );

  const restored = await readOfflineTrip('trip-offline-278', { scope: 'guest:test' });
  assert.ok(restored);
  assert.deepEqual(restored.itinerary_items[0].description_i18n, I18N_5);
  assert.equal(placeDescription(restored.itinerary_items[0], 'ko'), I18N_5.ko);

  // landingData buildSampleDayRoute preserves description_i18n and resolves seed description by lang
  const baseStops = buildSampleDayRoute([]).stops;
  const liveCafe = {
    ...baseStops[1].detail.seed,
    description: 'Cafe',
    description_i18n: CAFE_I18N
  };
  const liveEn = buildSampleDayRoute([liveCafe], 'en');
  assert.deepEqual(liveEn.stops[1].detail.seed.description_i18n, CAFE_I18N);
  assert.equal(liveEn.stops[1].detail.seed.description, CAFE_I18N.en);
});

test('CI guard (T-278): every place description UI & export surface uses placeDescription instead of raw .description', () => {
  const guardedFiles = [
    ['components/itinerary/TimelineItem.jsx', /item\.description\b/],
    ['components/itinerary/StopSwapModal.jsx', /alt\.description\b/],
    ['components/place/PlaceDrawer.jsx', /place\??\.description\b/],
    ['components/companion/LiveCompanionView.jsx', /nextStop\.description\b/],
    ['lib/tripPdf.js', /stop\.description\b/],
    ['lib/googleCalendar.js', /stop\.description\b/]
  ];

  for (const [relPath, forbiddenRaw] of guardedFiles) {
    const src = fs.readFileSync(path.join(ROOT, relPath), 'utf8');
    assert.match(src, /placeDescription\(/, `${relPath} must resolve descriptions via placeDescription()`);
    assert.doesNotMatch(src, forbiddenRaw, `${relPath} must not render/export raw place .description directly`);
  }
});
