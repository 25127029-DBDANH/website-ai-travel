import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { loadLocaleDictionary, SUPPORTED_LANGUAGES, translateKey } from '../src/i18n/localeTag.js';
import { translations } from '../src/i18n/translations.js';
import {
  cleanAnchorLabel,
  peekCachedReverseAddress,
  resetReverseAddressCache,
  reverseAddressCached
} from '../src/lib/anchorLabels.js';
import { resolveAllDayAnchors, sanitizeDayAnchors } from '../src/lib/dayAnchors.js';
import { geoApi } from '../src/lib/geoApi.js';
import {
  googleMapsDirectionsUrl,
  isCoordinateLabel,
  isUsableMapsText,
  MAX_GOOGLE_MAPS_URL_LENGTH,
  rideDestinationText
} from '../src/lib/externalApps.js';
import {
  adoptPersistedNotifications,
  buildTripWarningNotification,
  clearLocalNotifications,
  localizeNotificationItem,
  markReadInList,
  markTripWarningSeen,
  normalizeLocalNotification,
  normalizeServerNotification,
  persistentLocalNotifications,
  pushLocalNotification,
  readLocalNotifications,
  readSeenTripWarnings,
  writeLocalNotifications
} from '../src/lib/notifications.js';
import { formatSingleWarning, formatTripWarnings, stripInternalWarningCodes } from '../src/lib/tripWarnings.js';

const readSrc = (rel) => readFileSync(new URL(`../src/${rel}`, import.meta.url), 'utf8');

const VI_DIACRITIC_RE = /[ăâđêôơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/i;
const UPPER_BRACKET_CODE_RE = /\[[A-Z][A-Z0-9_]*\]/;

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
    clear: () => map.clear()
  };
}

test('T-262 #1: every internal warning code translates cleanly across all 5 languages with zero code or Vietnamese leaks', async () => {
  await Promise.all(['zh', 'ko', 'ja'].map((code) => loadLocaleDictionary(code)));

  const serverSamples = [
    {
      field: 'district_warning',
      raw: '[DISTRICT_EXPANDED] Đã mở rộng sang Quận 10, Bình Thạnh vì các quận đã chọn thiếu điểm phù hợp.'
    },
    {
      field: 'district_warning',
      raw: '[DISTRICT_BUDGET] Đã bỏ Quận 1, Quận 3 để giữ trong ngân sách 1.500.000 ₫.'
    },
    {
      field: 'district_warning',
      raw: '[DISTRICT_COVERAGE] Chưa xếp được điểm ở Thủ Đức vì thiếu điểm mở cửa phù hợp với giờ, bữa ăn và số ngày.'
    },
    {
      field: 'district_warning',
      raw: '[SLOT_SKIPPED] Ngày 1, buổi sáng: bỏ hoạt động xem phim vì ngoài khung giờ của ngày. Ngày 2, buổi chiều: bỏ một khung vì không có điểm mở cửa phù hợp. Ngày 2, buổi tối: bỏ khung ẩm thực.'
    },
    {
      field: 'district_warning',
      raw: '[SLOT_FALLBACK] Ngày 1, buổi chiều: không có điểm cà phê phù hợp nên chọn hoạt động khác. Ngày 2, buổi tối: Quận 1 không còn điểm phù hợp nên chuyển sang Quận 3.'
    },
    {
      field: 'meal_warning',
      raw: '[MEAL_CUISINE] Ngày 1, bữa trưa tại Quận 5 dùng quán khác loại món đã chọn.'
    },
    {
      field: 'meal_warning',
      raw: '[MEAL_AREA] Bữa tối chuyển sang quán gần lộ trình vì đã bỏ Quận 1 để giữ ngân sách.'
    },
    {
      field: 'budget_warning',
      raw: 'Lịch trình ước tính vượt ngân sách nhóm 637.799 ₫. Chưa tìm được điểm thay thế phù hợp để giữ nguyên lịch trong ngân sách.'
    },
    {
      field: 'district_warning',
      raw: '[FUTURE_NEW_CODE] Thông báo nội bộ mới từ máy chủ chưa có mẫu riêng.'
    }
  ];

  for (const lang of SUPPORTED_LANGUAGES) {
    for (const sample of serverSamples) {
      const out = formatSingleWarning(sample.raw, lang, sample.field);
      assert.ok(out.length > 0, `Empty output for ${lang} on ${sample.raw}`);
      assert.equal(
        UPPER_BRACKET_CODE_RE.test(out),
        false,
        `Leaked internal [CODE] in ${lang}: "${out}"`
      );
      if (lang !== 'vi') {
        const withoutDong = out.replace(/(\d)\s*[₫đ]/g, '$1');
        assert.equal(
          VI_DIACRITIC_RE.test(withoutDong),
          false,
          `Leaked Vietnamese diacritics in ${lang}: "${out}"`
        );
        assert.doesNotMatch(
          out,
          /\b(?:Quận|Ngày|Bữa|Đã|Chưa)\b/i,
          `Leaked Vietnamese words in ${lang}: "${out}"`
        );
      }
    }

    const combinedTrip = {
      id: 'trip-all-codes',
      title: 'Saigon Explorer',
      budget_warning: serverSamples[7].raw,
      district_warning: `${serverSamples[3].raw} ${serverSamples[4].raw} ${serverSamples[0].raw}`,
      meal_warning: `${serverSamples[5].raw} ${serverSamples[6].raw}`
    };
    const formatted = formatTripWarnings(combinedTrip, lang);
    assert.ok(formatted && formatted.lines.length === 9);
    assert.equal(UPPER_BRACKET_CODE_RE.test(formatted.title), false);
    assert.equal(UPPER_BRACKET_CODE_RE.test(formatted.body), false);
    if (lang !== 'vi') {
      assert.equal(VI_DIACRITIC_RE.test(formatted.body.replace(/(\d)\s*[₫đ]/g, '$1')), false);
    }
  }

  // Legacy saved notifications containing [UPPER_CODE] are stripped on load too.
  assert.equal(
    stripInternalWarningCodes('[SLOT_SKIPPED] [CUSTOM_TAG_2] Đã lược bớt 1 khung.'),
    'Đã lược bớt 1 khung.'
  );
  const legacyServer = normalizeServerNotification({
    id: 'srv-1',
    type: 'trip_created',
    title: '[TRIP_CODE] Đã lưu lịch trình',
    body: '[DISTRICT_EXPANDED] Đã mở rộng sang Quận 10.',
    created_at: '2026-12-29T08:00:00Z'
  });
  assert.equal(UPPER_BRACKET_CODE_RE.test(legacyServer.title), false);
  assert.equal(UPPER_BRACKET_CODE_RE.test(legacyServer.body), false);

  const legacyLocal = normalizeLocalNotification({
    id: 'trip-warning:old-1',
    type: 'trip_warning',
    title: '[OLD_CODE] Lưu ý',
    body: '[MEAL_CUISINE] Ngày 1, bữa trưa tại Quận 5 dùng quán khác loại món đã chọn.'
  });
  assert.equal(UPPER_BRACKET_CODE_RE.test(legacyLocal.title), false);
  assert.equal(UPPER_BRACKET_CODE_RE.test(legacyLocal.body), false);
  const localizedJa = localizeNotificationItem(legacyLocal, 'ja');
  assert.equal(UPPER_BRACKET_CODE_RE.test(localizedJa.body), false);
  assert.equal(VI_DIACRITIC_RE.test(localizedJa.body), false);
  assert.ok(localizedJa.body.includes('5区'));
});

test('T-262 #1: trip warning notification fires once per trip across reload, tab close/reopen, and read state never resets', () => {
  const localStore = createMemoryStorage();
  const trip = {
    id: 'trip-once-42',
    title: 'Khám phá Sài Gòn 2 ngày',
    district_warning: '[DISTRICT_EXPANDED] Đã mở rộng sang Quận 10 vì các quận đã chọn thiếu điểm phù hợp.',
    meal_warning: '[MEAL_CUISINE] Ngày 1, bữa tối tại Quận 5 dùng quán khác loại món đã chọn.'
  };

  // First visit pushes the notification and marks the trip id as seen in persistent localStorage.
  assert.equal(readSeenTripWarnings(localStore).has(trip.id), false);
  const item = buildTripWarningNotification(trip, 'vi', Date.UTC(2026, 11, 29, 9, 0));
  assert.ok(item);
  assert.equal(item.id, 'trip-warning:trip-once-42');
  assert.equal(item.link, '/trip/trip-once-42');
  assert.equal(item.read, false);

  markTripWarningSeen(localStore, trip.id);
  let list = pushLocalNotification([], item);
  writeLocalNotifications(localStore, list, 'user-7');

  // User reads the notification in Tab 1.
  list = markReadInList(list, item.id);
  writeLocalNotifications(localStore, list, 'user-7');

  // User closes Tab 1 (sessionStorage wiped!) and opens Tab 2 on the same trip:
  const restoredInNewTab = readLocalNotifications(localStore, 'user-7');
  assert.equal(restoredInNewTab.length, 1);
  assert.equal(restoredInNewTab[0].read, true, 'read flag must survive tab close & reopen');
  assert.equal(
    readSeenTripWarnings(localStore).has(trip.id),
    true,
    'seen ledger in localStorage blocks re-notifying as unread even after tab close or 30-item eviction'
  );

  // The ledger is per device, so signing in or out never announces the same trip again.
  clearLocalNotifications(localStore, 'user-7');
  assert.equal(readSeenTripWarnings(localStore).has(trip.id), true);
});

test('T-262 #1: only trip notes outlive the tab, and a note read in one tab is read in the others', () => {
  const note = buildTripWarningNotification({ id: 'a', title: 'A', budget_warning: 'x' }, 'en');
  const arrival = normalizeLocalNotification({ id: 'arrive:1', type: 'arrival_check', title: 'You are at Ben Thanh' });
  assert.deepEqual(persistentLocalNotifications([note, arrival]).map((item) => item.id), ['trip-warning:a']);

  const merged = adoptPersistedNotifications([arrival, note], [{ ...note, read: true }]);
  assert.equal(merged.find((item) => item.id === note.id).read, true);
  assert.ok(merged.some((item) => item.id === arrival.id), 'tab-only items stay');
  assert.equal(adoptPersistedNotifications(merged, [note]), merged, 'a stale unread copy changes nothing');
});

test('T-262 #1: sentences the client cannot read fall back by code, never to a wrong detail or Vietnamese', async () => {
  await Promise.all(['zh', 'ko', 'ja'].map((code) => loadLocaleDictionary(code)));
  const cases = [
    // The server writes an empty session for meal slots.
    ['district_warning', '[SLOT_SKIPPED] Ngày 2, buổi : bỏ một khung vì không có điểm mở cửa phù hợp.', 'trip.warning.slotSkippedFallback'],
    ['district_warning', '[SLOT_SKIPPED] Ngày 2, buổi khuya: bỏ khung ẩm thực.', 'trip.warning.slotSkippedFallback'],
    ['district_warning', '[SLOT_FALLBACK] Ngày 1, buổi sáng: không có điểm leo núi phù hợp nên chọn hoạt động khác.', 'trip.warning.slotFallbackGeneric'],
    ['meal_warning', '[MEAL_CUISINE] Ngày 1, bữa khuya tại Quận 5 dùng quán khác loại món đã chọn.', 'trip.warning.mealCuisineFallback'],
    ['meal_warning', '[MEAL_AREA] Câu viết lại.', 'trip.warning.mealAreaFallback'],
    ['district_warning', '[DISTRICT_EXPANDED] Câu viết lại.', 'trip.warning.districtExpandedFallback'],
    ['district_warning', '[NEW_CODE] Quá xa.', 'trip.warning.genericFallback'],
    // No accent that is only Vietnamese, and no accent at all.
    ['meal_warning', 'Quá xa, bà xã ơi', 'trip.warning.genericFallback'],
    ['budget_warning', 'Chi phi cao', 'trip.warning.budgetFallback']
  ];
  for (const lang of SUPPORTED_LANGUAGES.filter((code) => code !== 'vi')) {
    for (const [field, raw, key] of cases) {
      assert.equal(formatSingleWarning(raw, lang, field), translateKey(lang, key), `${lang}: ${raw}`);
    }
  }
  // Vietnamese keeps the server's words, without the empty "buổi :", one line per day.
  assert.deepEqual(
    formatTripWarnings({ id: 'x', district_warning: `${cases[0][1]} Ngày 3, buổi tối: bỏ khung ẩm thực.` }, 'vi').lines,
    ['Ngày 2: bỏ một khung vì không có điểm mở cửa phù hợp.', 'Ngày 3, buổi tối: bỏ khung ẩm thực.']
  );
});

test('T-262 #3: googleMapsDirectionsUrl sends place names + addresses, handles Vietnamese &/#/|, falls back to coords only when unusable, and caps at 2048 chars', () => {
  // Full Vietnamese names + addresses for origin, intermediate waypoints, and destination
  const url = googleMapsDirectionsUrl({
    origin: {
      lat: 10.7726,
      lng: 106.6982,
      label: 'Chợ Bến Thành, Lê Lợi, Quận 1, TP.HCM'
    },
    waypoints: [
      {
        lat: 10.7769,
        lng: 106.6953,
        name: 'Dinh Độc Lập',
        address: '135 Nam Kỳ Khởi Nghĩa, Bến Thành, Quận 1'
      },
      {
        lat: 10.7688,
        lng: 106.6815,
        name: 'Cà Phê & Trà #2 | Sài Gòn',
        address: '109/36 Nguyễn Thiện Thuật, Quận 3'
      }
    ],
    lat: 10.7544,
    lng: 106.6632,
    name: 'Tiến Phát & Điểm tâm #1 | Chợ Lớn',
    address: '18 Đ. Ký Hoà, Phường 11, Quận 5',
    transportMode: 'grab_bike'
  });

  assert.ok(url.length <= MAX_GOOGLE_MAPS_URL_LENGTH);
  // Raw #, | must not appear unencoded in the URL string
  assert.equal(url.includes('#'), false, 'raw # would truncate query into hash fragment');
  assert.equal(url.includes('|'), false, 'raw | must be percent-encoded');

  const parsed = new URL(url);
  assert.equal(parsed.searchParams.get('origin'), 'Chợ Bến Thành, Lê Lợi, Quận 1, TP.HCM');
  assert.equal(
    parsed.searchParams.get('destination'),
    'Tiến Phát & Điểm tâm #1 | Chợ Lớn, 18 Đ. Ký Hoà, Phường 11, Quận 5, TP. Hồ Chí Minh'
  );
  assert.equal(
    new URL(googleMapsDirectionsUrl({ lat: 10.775, lng: 106.7, label: '12 Lê Lợi' })).searchParams.get('destination'),
    '12 Lê Lợi, TP. Hồ Chí Minh',
    'a street without a city would open in another city'
  );
  assert.equal(
    new URL(googleMapsDirectionsUrl({ lat: 10.346, lng: 107.084, label: '12 Lê Lợi, Vũng Tàu' })).searchParams.get('destination'),
    '12 Lê Lợi, Vũng Tàu'
  );
  assert.equal(parsed.searchParams.get('travelmode'), 'two-wheeler');
  const waypointList = parsed.searchParams.get('waypoints').split('|');
  assert.equal(
    waypointList.length,
    2,
    'a literal | inside a stop name must not split 1 waypoint into 2 waypoints'
  );
  assert.equal(waypointList[0], 'Dinh Độc Lập, 135 Nam Kỳ Khởi Nghĩa, Bến Thành, Quận 1, TP. Hồ Chí Minh');
  assert.equal(waypointList[1], 'Cà Phê & Trà #2, Sài Gòn, 109/36 Nguyễn Thiện Thuật, Quận 3, TP. Hồ Chí Minh');
  assert.doesNotMatch(parsed.searchParams.get('destination'), /10\.7544/);
  assert.doesNotMatch(parsed.searchParams.get('origin'), /10\.7726/);

  // Points without usable address (unnamed GPS pin, legacy coordinate label, or placeholder) send coordinates
  const fallbackUrl = googleMapsDirectionsUrl({
    origin: { lat: 10.7769, lng: 106.7009, label: 'Điểm đã ghim trên bản đồ' },
    waypoints: [{ lat: 10.78, lng: 106.7, label: '10.7800, 106.7000' }],
    lat: 10.795,
    lng: 106.7218,
    label: 'Pinned spot on the map',
    transportMode: 'self_drive'
  });
  const fbParams = new URL(fallbackUrl).searchParams;
  assert.equal(fbParams.get('origin'), '10.7769,106.7009');
  assert.equal(fbParams.get('waypoints'), '10.78,106.7');
  assert.equal(fbParams.get('destination'), '10.795,106.7218');

  // Extreme long Vietnamese names + addresses stay strictly <= 2048 chars
  const longAddr = 'Số 123/45/67 Đường Nguyễn Thị Minh Khai, Phường Bến Nghé, Quận 1, Thành phố Hồ Chí Minh';
  const longName = 'Nhà Hàng Ẩm Thực Truyền Thống Sài Gòn Xưa & Nay Chi Nhánh Đặc Biệt #99';
  const hugeUrl = googleMapsDirectionsUrl({
    origin: { lat: 10.77, lng: 106.69, name: longName, address: `${longAddr} - Khu A` },
    waypoints: [1, 2, 3].map((n) => ({
      lat: 10.77 + n * 0.01,
      lng: 106.69 + n * 0.01,
      name: `${longName} ${n}`,
      address: `${longAddr} - Khu ${n}`
    })),
    lat: 10.81,
    lng: 106.73,
    name: `${longName} Cuối`,
    address: `${longAddr} - Khu Cuối`
  });
  assert.ok(
    hugeUrl.length <= MAX_GOOGLE_MAPS_URL_LENGTH,
    `Expected URL <= ${MAX_GOOGLE_MAPS_URL_LENGTH} chars, got ${hugeUrl.length}`
  );
  assert.doesNotThrow(() => new URL(hugeUrl));

  // rideDestinationText deduplicates identical name/address and strips coordinate pairs
  assert.equal(
    rideDestinationText({ place_name: 'Landmark 81, Bình Thạnh', address: 'Landmark 81, Bình Thạnh' }),
    'Landmark 81, Bình Thạnh'
  );
  assert.equal(
    rideDestinationText({ place_name: '10.7769, 106.7009', address: '10.7769, 106.7009' }),
    ''
  );
});

test('T-262 #3: coordinate-pair labels in old trips are stripped and reverseAddressCached deduplicates and handles failures', async () => {
  assert.equal(isCoordinateLabel('10.7769, 106.7009'), true);
  assert.equal(isCoordinateLabel('(10.7769, 106.7009)'), true);
  assert.equal(isCoordinateLabel('10.7769 106.7009'), true);
  assert.equal(isCoordinateLabel('109/36 Nguyễn Thiện Thuật, Quận 3'), false);
  assert.equal(isCoordinateLabel('109/36'), false);
  assert.equal(cleanAnchorLabel('10.7769, 106.7009'), '');
  assert.equal(cleanAnchorLabel('  Chợ Bến Thành  '), 'Chợ Bến Thành');

  // The server answers 200 with the numbers as the label when it finds no address.
  assert.equal(
    await geoApi.reverseAddress(10.7769, 106.7009, {
      fetchImpl: async () => Response.json({ label: '10.77690, 106.70090', lat: 10.7769, lng: 106.7009 })
    }),
    null
  );

  // Old saved trip & companion anchors with coordinate-pair labels are cleaned
  const legacyTrip = {
    days: 2,
    start_location: '10.7769, 106.7009',
    start_lat: 10.7769,
    start_lng: 106.7009
  };
  const legacyAnchors = sanitizeDayAnchors({
    1: {
      start: { mode: 'custom', label: '10.7726, 106.6982', lat: 10.7726, lng: 106.6982 },
      end: { mode: 'custom', label: '10.7950, 106.7218', lat: 10.795, lng: 106.7218 }
    }
  });
  assert.equal(legacyAnchors['1'].start.label, '');
  assert.equal(legacyAnchors['1'].end.label, '');
  const resolved = resolveAllDayAnchors(legacyTrip, {});
  assert.equal(resolved.tripStart.label, '');
  assert.equal(resolved.days[1].start.label, '');

  // reverseAddressCached caches resolved label and returns '' on error without throwing
  resetReverseAddressCache();
  let calls = 0;
  const fakeReverse = async () => {
    calls += 1;
    return { label: '135 Nam Kỳ Khởi Nghĩa, Phường Bến Thành, Quận 1' };
  };
  const [first, second] = await Promise.all([
    reverseAddressCached(10.7769, 106.6953, { reverseImpl: fakeReverse, backendEnabled: true }),
    reverseAddressCached(10.776901, 106.695301, { reverseImpl: fakeReverse, backendEnabled: true })
  ]);
  assert.equal(first, '135 Nam Kỳ Khởi Nghĩa, Phường Bến Thành, Quận 1');
  assert.equal(second, first);
  assert.equal(calls, 1, 'concurrent lookups for the same rounded coordinate share 1 request');
  assert.equal(peekCachedReverseAddress(10.7769, 106.6953), first);

  const failed = await reverseAddressCached(10.78, 106.7, {
    reverseImpl: async () => {
      throw new Error('reverse failed');
    },
    backendEnabled: true
  });
  assert.equal(failed, '');
  resetReverseAddressCache();
});

test('CI guard (T-262): removed trip.route.hint, no raw coordinate fallback in UI, and no coordinate jargon in i18n', async () => {
  const dicts = {
    vi: translations.vi,
    en: translations.en,
    zh: await loadLocaleDictionary('zh'),
    ko: await loadLocaleDictionary('ko'),
    ja: await loadLocaleDictionary('ja')
  };

  for (const [lang, dict] of Object.entries(dicts)) {
    assert.equal('trip.route.hint' in dict, false, `${lang} must not keep unused trip.route.hint`);
    // Our own wording for an unnamed point must never reach Google Maps as an address, nor
    // stay on screen in the language it was saved in.
    for (const key of ['trip.anchor.pinnedOnMap', 'trip.anchor.currentLocationFallback']) {
      assert.ok(dict[key], `${lang} missing ${key}`);
      assert.equal(cleanAnchorLabel(dict[key]), '', `${lang} ${key} is out of sync with externalApps.js`);
    }
    for (const key of ['trip.anchor.pinFallbackLabel', 'trip.route.start', 'trip.route.end', 'trip.route.startAndEnd']) {
      assert.equal(isUsableMapsText(dict[key]), false, `${lang} ${key} is out of sync with externalApps.js`);
    }

    const coordJargon = Object.entries(dict)
      .filter(([, value]) => /tọa độ|toạ độ|\bcoordinates?\b|座標|좌표|坐标/i.test(String(value)))
      .map(([key]) => key);
    assert.deepEqual(
      coordJargon,
      [],
      `${lang} still exposes technical coordinate jargon to travelers in: ${coordJargon.join(', ')}`
    );
  }

  for (const rel of [
    'components/itinerary/ItineraryPanel.jsx',
    'components/itinerary/DayAnchorModal.jsx',
    'components/companion/LiveCompanionView.jsx'
  ]) {
    const src = readSrc(rel);
    assert.equal(
      /toFixed\(\s*4\s*\)/.test(src),
      false,
      `${rel} must never render raw lat/lng .toFixed(4) coordinates to travelers`
    );
  }

  const panelSrc = readSrc('components/itinerary/ItineraryPanel.jsx');
  assert.equal(
    panelSrc.includes("['budget_warning', 'district_warning', 'meal_warning'].map"),
    false,
    'ItineraryPanel must route trip warnings to NotificationBell instead of rendering an inline amber banner'
  );
  assert.equal(panelSrc.includes('trip.route.hint'), false);
});
