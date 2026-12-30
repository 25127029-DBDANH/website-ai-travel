import { Buffer } from 'node:buffer';
import { test, expect } from './fixtures.js';

// T-278: mọi điểm trong lịch hiện mô tả đúng ngôn ngữ đang dùng và đổi ngay khi chuyển ngôn ngữ.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
);

const TRIP = {
  id: 't278-desc',
  title: 'T-278 Saigon Descriptions',
  days: 1,
  member_count: 1,
  budget: 800000,
  status: 'generated',
  transport_mode: 'self_drive'
};

const CAFE_I18N = {
  vi: 'Quán cà phê rang xay thủ công không gian yên tĩnh giữa Quận 3.',
  en: 'Specialty coffee roastery with a quiet courtyard in District 3.',
  zh: '第三郡安静的手工烘焙咖啡馆。',
  ko: '3군의 조용한 스페셜티 로스터리 카페입니다.',
  ja: '3区の落ち着いた自家焙煎スペシャルティカフェです。'
};

const MUSEUM_I18N = {
  vi: 'Bảo tàng mỹ thuật trong dinh thự Pháp cổ giữa trung tâm Quận 1.',
  en: 'Fine arts museum housed in a colonial villa in central District 1.',
  zh: '位于第一郡市中心法式老建筑内的美术馆。',
  ko: '1군 중심부의 프랑스식 저택에 자리한 미술관입니다.',
  ja: '1区中心部のコロニアル建築にある美術館です。'
};

const PHO_I18N = {
  vi: 'Quán phở bò lâu đời trên đường Pasteur với nước dùng trong ngọt.',
  en: 'Long-standing beef pho house on Pasteur Street known for its clear broth.',
  zh: '巴斯德街老字号牛肉河粉店，汤头清甜。',
  ko: '파스퇴르 거리의 오랜 전통을 지닌 맑은 육수의 쌀국수 맛집입니다.',
  ja: 'パスツール通りの澄んだスープが名物の老舗牛肉フォー店です。'
};

const PHO_AI_VI = 'Ghé ăn sáng sớm cho khỏi đông, nước dùng ngọt thanh.';

const STOPS = [
  {
    day_number: 1,
    order_index: 1,
    place_id: 'p-t278-cafe',
    place_name: 'Là Việt Coffee',
    category: 'cafe',
    district: 'Quận 3',
    address: '57A Tú Xương, Quận 3',
    latitude: 10.7776,
    longitude: 106.6836,
    start_time: '08:00',
    end_time: '09:00',
    time_slot: '08:00 - 09:00',
    estimated_cost: 55000,
    visited: false,
    is_indoor: true,
    photo_url: 'https://lh3.googleusercontent.com/gps-cs-s/t278-cafe=w800-h600-k-no',
    description: 'Coffee shop',
    description_i18n: CAFE_I18N
  },
  {
    day_number: 1,
    order_index: 2,
    place_id: 'p-t278-museum',
    place_name: 'Bảo tàng Mỹ thuật',
    category: 'culture',
    district: 'Quận 1',
    address: '97A Phó Đức Chính, Quận 1',
    latitude: 10.7699,
    longitude: 106.6992,
    start_time: '09:30',
    end_time: '11:00',
    time_slot: '09:30 - 11:00',
    estimated_cost: 30000,
    visited: false,
    is_indoor: true,
    photo_url: 'https://lh3.googleusercontent.com/gps-cs-s/t278-museum=w800-h600-k-no',
    description: '',
    description_i18n: MUSEUM_I18N
  },
  {
    day_number: 1,
    order_index: 3,
    place_id: 'p-t278-pho',
    place_name: 'Phở Hòa Pasteur',
    category: 'food',
    district: 'Quận 3',
    address: '260C Pasteur, Quận 3',
    latitude: 10.7858,
    longitude: 106.6897,
    start_time: '11:30',
    end_time: '12:30',
    time_slot: '11:30 - 12:30',
    estimated_cost: 90000,
    visited: false,
    is_indoor: true,
    photo_url: 'https://lh3.googleusercontent.com/gps-cs-s/t278-pho=w800-h600-k-no',
    description: PHO_AI_VI,
    description_i18n: PHO_I18N
  }
];

async function mockTripWithDescriptions(page) {
  await page.addInitScript(() => window.localStorage.setItem('hcmc_lang', 'vi'));
  await page.route(/lh3\.googleusercontent\.com\//, (route) =>
    route.fulfill({ contentType: 'image/png', body: PNG })
  );
  await page.route(/(?:tile\.openstreetmap\.org|basemaps\.cartocdn\.com|arcgisonline\.com)\//, (route) =>
    route.fulfill({ contentType: 'image/png', body: PNG })
  );
  await page.route('**/geo/route', (route) =>
    route.request().method() === 'OPTIONS' ? route.fallback() : route.fulfill({ json: {} })
  );
  await page.route('**/api/v1/trips/t278-desc', (route) =>
    route.request().method() === 'OPTIONS'
      ? route.fallback()
      : route.fulfill({ json: { trip: TRIP, itinerary_items: STOPS } })
  );
  await page.route('**/api/v1/places/p-t278-cafe', (route) =>
    route.request().method() === 'OPTIONS'
      ? route.fallback()
      : route.fulfill({
          json: {
            id: 'p-t278-cafe',
            name: 'La Viet Coffee',
            name_vi: 'Là Việt Coffee',
            district: 'Quận 3',
            address: '57A Tú Xương, Quận 3',
            category: 'cafe',
            latitude: 10.7776,
            longitude: 106.6836,
            entry_fee_vnd: 55000,
            is_indoor: true,
            description: 'Coffee shop',
            description_i18n: CAFE_I18N
          }
        })
  );
  await page.route('**/api/v1/places/nearby**', (route) =>
    route.request().method() === 'OPTIONS' ? route.fallback() : route.fulfill({ json: { results: [] } })
  );
  await page.route('**/api/v1/ai/swap-prefetch', (route) =>
    route.request().method() === 'OPTIONS'
      ? route.fallback()
      : route.fulfill({ json: { items: [], ai_called: false } })
  );
}

test('place descriptions render in Vietnamese and switch immediately to English without reload', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 900 });
  await mockTripWithDescriptions(page);
  await page.goto('/trip/t278-desc', { waitUntil: 'load' });

  // 1. Vietnamese view: legacy "Coffee shop" replaced, empty description filled, VI AI note preserved.
  await expect(page.getByText(CAFE_I18N.vi)).toBeVisible();
  await expect(page.getByText('Coffee shop', { exact: true })).toHaveCount(0);
  await expect(page.getByText(MUSEUM_I18N.vi)).toBeVisible();
  await expect(page.getByText(PHO_AI_VI)).toBeVisible();

  // Check LiveCompanionView in Vietnamese as well.
  await page.getByRole('tab', { name: 'Đi thực tế', exact: true }).click();
  await expect(page.getByText(CAFE_I18N.vi)).toBeVisible();
  await page.getByRole('tab', { name: 'Lịch trình', exact: true }).click();

  // Switch language to English via the header language selector (no page reload).
  let navigationCount = 0;
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) navigationCount += 1;
  });

  const langSelect = page.locator('[data-language-select="header"]').first();
  const trigger = langSelect.locator('button[aria-haspopup="listbox"]');
  await expect(trigger).toBeVisible();
  await trigger.click();
  await langSelect.getByRole('option', { name: 'English', exact: true }).click();

  // 2. English view: all 3 stops immediately switch to English (legacy label replaced, empty filled, VI AI note switched).
  await expect(page.getByText(CAFE_I18N.en)).toBeVisible();
  await expect(page.getByText('Coffee shop', { exact: true })).toHaveCount(0);
  await expect(page.getByText(MUSEUM_I18N.en)).toBeVisible();
  await expect(page.getByText(PHO_I18N.en)).toBeVisible();
  await expect(page.getByText(PHO_AI_VI)).toHaveCount(0);
  expect(navigationCount).toBe(0);

  // 3. PlaceDrawer shows English description for the "Coffee shop" stop too.
  await page.getByRole('button', { name: 'Details', exact: true }).first().click();
  const drawer = page.getByRole('dialog');
  await expect(drawer).toBeVisible();
  await expect(drawer.getByText(CAFE_I18N.en)).toBeVisible();
  await expect(drawer.getByText('Coffee shop', { exact: true })).toHaveCount(0);
});
