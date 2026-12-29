import { Buffer } from 'node:buffer';
import { test, expect } from './fixtures.js';

// T-254: even when EVERY lh3.googleusercontent.com URL returns 403, no page or modal
// may show a broken <img>, landmarks show their self-hosted Wikimedia Commons photos
// with author + license attribution, and places without photos show distinct fallbacks.
const TILE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
);

async function blockAllGooglePhotos(page) {
  await page.route(/googleusercontent\.com\//, (route) =>
    route.fulfill({ status: 403, contentType: 'text/plain', body: 'Forbidden' })
  );
  await page.route(/(?:tile\.openstreetmap\.org|basemaps\.cartocdn\.com|arcgisonline\.com|openstreetmap\.fr)\//, (route) =>
    route.fulfill({ contentType: 'image/png', body: TILE_PNG })
  );
}

async function assertZeroBrokenImages(page) {
  // A card walks its dead links one by one, so one failed <img> may exist for an instant between two
  // renders. Poll the settled state: a broken image that stays on screen still fails.
  await expect
    .poll(
      () =>
        page.locator('img').evaluateAll((imgs) =>
          imgs
            .filter((img) => {
              const style = window.getComputedStyle(img);
              if (style.display === 'none' || style.visibility === 'hidden') return false;
              return !img.getAttribute('src') || (img.complete && img.naturalWidth === 0);
            })
            .map((img) => ({ src: img.currentSrc || img.src, alt: img.alt }))
        ),
      { message: 'Broken <img> left on screen', timeout: 3000 }
    )
    .toEqual([]);
}

test('homepage hero, day route tooltip, drawer attribution and /plan survive 100% Google photo 403 without layout shift', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('hcmc_lang', 'vi');
    window.__t254Cls = 0;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (!entry.hadRecentInput) window.__t254Cls += entry.value;
      }
    }).observe({ type: 'layout-shift', buffered: true });
  });
  await blockAllGooglePhotos(page);

  await page.goto('/');
  const heroButtons = page.locator('[aria-labelledby="hero-heading"] .hero-photo-button');
  await expect(heroButtons.locator('.hero-photo-current')).toHaveCount(4, { timeout: 10000 });

  // Open the first hero landmark in PlaceDrawer -> must show Wikimedia Commons author & license link + Google Maps button
  const firstCaption = await heroButtons.first().locator('.hero-photo-caption').textContent();
  await heroButtons.first().click();
  const drawer = page.getByRole('dialog');
  await expect(drawer.getByRole('heading', { name: firstCaption, exact: true })).toBeVisible();
  await expect(drawer.getByText(/Wikimedia Commons/)).toBeVisible();
  await expect(drawer.locator('a[href*="creativecommons.org"], a[href*="commons.wikimedia.org/wiki/Commons:Licensing"]').first()).toBeVisible();
  await expect(drawer.locator('a[href*="google.com/maps"]')).toBeVisible();
  await drawer.getByRole('button', { name: 'Đóng' }).click();
  await expect(drawer).toBeHidden();

  // Hover first DayRouteStory stop card -> DayStopSummary tooltip opens with fallback tile & 0 broken images
  const firstStopBtn = page.locator('#mot-ngay li[data-stop="0"] button');
  await firstStopBtn.scrollIntoViewIfNeeded();
  await firstStopBtn.hover();
  const summaryTooltip = page.locator('#day-stop-summary');
  await expect(summaryTooltip).toBeVisible();
  await expect(summaryTooltip.locator('[data-photo-fallback="banh_mi"]')).toBeVisible();
  await assertZeroBrokenImages(page);
  // The tooltip follows its card while the page scrolls: leave the card so CLS measures photos only.
  await page.mouse.move(0, 0);
  await expect(summaryTooltip).toBeHidden();

  // Scroll through the rest of LandingPage to trigger lazy images
  await page.evaluate(async () => {
    for (let y = 0; y < document.body.scrollHeight; y += 600) {
      window.scrollTo(0, y);
      await new Promise((r) => setTimeout(r, 80));
    }
  });
  await page.waitForTimeout(300);
  await assertZeroBrokenImages(page);
  const cls = await page.evaluate(() => window.__t254Cls || 0);
  expect(cls).toBeLessThan(0.02);

  // /plan page also renders cleanly with 0 broken images under 100% Google 403
  await page.goto('/plan');
  await expect(page.locator('#plan-heading')).toBeVisible();
  await assertZeroBrokenImages(page);
});

test('saved trip, drawer, swap modal, live companion, recap, my trips and shared trip survive 100% Google photo 403', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('hcmc_lang', 'vi'));
  await blockAllGooglePhotos(page);

  const deadUrl = (slug) => `https://lh3.googleusercontent.com/grass-cs/${slug}=w800-h600-k-no`;
  const trip = {
    id: 't254',
    title: 'Sài Gòn bền ảnh',
    days: 1,
    member_count: 2,
    budget: 800000,
    status: 'completed',
    cover_photo: deadUrl('dead-cover'),
    cover_place_name: 'Phở Hòa Pasteur',
    transport_mode: 'grab_bike',
    created_at: '2026-12-20T08:00:00Z'
  };
  const stops = [
    {
      day_number: 1,
      order_index: 1,
      time_slot: '07:30 - 08:30',
      place_id: '0edd2c52-48ed-5747-b4e4-7e601bc1d460',
      place_name: 'Dinh Độc Lập',
      category: 'culture',
      district: 'Quận 1',
      address: '135 Nam Kỳ Khởi Nghĩa, Quận 1',
      latitude: 10.7769981,
      longitude: 106.6952919,
      estimated_cost: 65000,
      photo_url: deadUrl('dead-palace-snapshot')
    },
    {
      day_number: 1,
      order_index: 2,
      time_slot: '09:00 - 10:00',
      place_id: 'dead-bm',
      place_name: 'Bánh Mì Hòa Mã',
      category: 'food',
      district: 'Quận 3',
      address: '53 Cao Thắng, Quận 3',
      latitude: 10.7702047,
      longitude: 106.6815941,
      estimated_cost: 50000,
      photo_url: deadUrl('dead-banhmi')
    },
    {
      day_number: 1,
      order_index: 3,
      time_slot: '10:30 - 11:30',
      place_id: 'dead-cf',
      place_name: 'Là Việt Coffee Saigon',
      category: 'cafe',
      district: 'Quận 3',
      address: '57A Tú Xương, Quận 3',
      latitude: 10.7775793,
      longitude: 106.683654,
      estimated_cost: 55000,
      photo_url: deadUrl('dead-cafe')
    }
  ];

  await page.route('**/geo/route', (route) =>
    route.request().method() === 'OPTIONS' ? route.fallback() : route.fulfill({ json: {} })
  );
  await page.route('**/api/v1/trips/me', (route) =>
    route.request().method() === 'OPTIONS'
      ? route.fallback()
      : route.fulfill({ json: { trips: [trip], total: 1 } })
  );
  await page.route('**/api/v1/trips/shared/tok-254', (route) =>
    route.request().method() === 'OPTIONS'
      ? route.fallback()
      : route.fulfill({ json: { trip, itinerary_items: stops } })
  );
  await page.route('**/api/v1/trips/t254', (route) =>
    route.request().method() === 'OPTIONS'
      ? route.fallback()
      : route.fulfill({ json: { trip, itinerary_items: stops } })
  );
  await page.route('**/api/v1/ai/swap-prefetch', (route) =>
    route.request().method() === 'OPTIONS'
      ? route.fallback()
      : route.fulfill({
          json: {
            ai_called: true,
            items: [
              {
                place_id: 'dead-bm',
                source: 'gemini',
                alternatives: [
                  {
                    place_id: 'alt-1',
                    place_name: 'Phở Lệ Quận 5',
                    category: 'food',
                    district: 'Quận 5',
                    estimated_cost: 75000,
                    photo_url: deadUrl('dead-alt-1'),
                    replacement_reason: 'Quán phở lâu đời'
                  }
                ]
              }
            ]
          }
        })
  );
  await page.route(/\/api\/v1\/places\/dead-(bm|cf)$/, (route) =>
    route.request().method() === 'OPTIONS'
      ? route.fallback()
      : route.fulfill({
          json: {
            id: route.request().url().split('/').pop(),
            name: 'No Photo Spot',
            name_vi: route.request().url().endsWith('bm') ? 'Bánh Mì Hòa Mã' : 'Là Việt Coffee Saigon',
            category: route.request().url().endsWith('bm') ? 'food' : 'cafe',
            district: 'Quận 3',
            address: '53 Cao Thắng, Quận 3',
            latitude: 10.7702,
            longitude: 106.6815,
            photo_url: null,
            photo: null,
            photos: route.request().url().endsWith('cf')
              ? [1, 2, 3, 4].map((n) => ({ url: deadUrl(`dead-cf-${n}`), source: 'Google Maps' }))
              : []
          }
        })
  );

  // 1. /trips card with dead cover_photo falls back cleanly
  await page.goto('/trips');
  await expect(page.getByText('Sài Gòn bền ảnh')).toBeVisible();
  await expect(page.locator('[data-photo-fallback="pho"]')).toBeVisible();
  await assertZeroBrokenImages(page);

  // 2. /trip/t254 recovers Dinh Độc Lập via self-hosted Commons photo & renders distinct fallbacks for Bánh mì / Cà phê
  await page.goto('/trip/t254');
  const palaceImg = page.locator('article').filter({ hasText: 'Dinh Độc Lập' }).locator('img');
  await expect(palaceImg).toHaveAttribute('src', /\/images\/places\/dinh-doc-lap-1\.jpg/);
  await expect(page.locator('article').filter({ hasText: 'Bánh Mì Hòa Mã' }).locator('[data-photo-fallback="banh_mi"]')).toBeVisible();
  await expect(page.locator('article').filter({ hasText: 'Là Việt Coffee Saigon' }).locator('[data-photo-fallback="cafe"]')).toBeVisible();
  await assertZeroBrokenImages(page);

  // 3. PlaceDrawer on no-photo stop keeps Google Maps directions button and shows fallback
  await page.locator('article').filter({ hasText: 'Bánh Mì Hòa Mã' }).getByRole('button', { name: 'Chi tiết' }).click();
  const drawer = page.getByRole('dialog');
  await expect(drawer.locator('[data-photo-fallback="banh_mi"]')).toBeVisible();
  await expect(drawer.locator('a[href*="google.com/maps"]')).toBeVisible();
  await drawer.getByRole('button', { name: 'Đóng' }).click();
  await expect(drawer).toBeHidden();

  // 3b. A venue whose four gallery links are all dead shows one placeholder: no counter, arrows or photo credit
  await page.locator('article').filter({ hasText: 'Là Việt Coffee Saigon' }).getByRole('button', { name: 'Chi tiết' }).click();
  const deadGallery = drawer.locator('[aria-roledescription="carousel"]');
  await expect(deadGallery.locator('[data-photo-fallback="cafe"]')).toHaveCount(1);
  await expect(deadGallery.locator('img')).toHaveCount(0);
  await expect(drawer.getByRole('button', { name: 'Ảnh tiếp theo' })).toHaveCount(0);
  await expect(drawer.getByText('Ảnh: Google Maps')).toHaveCount(0);
  await expect(drawer.locator('a[href*="google.com/maps"]')).toBeVisible();
  await drawer.getByRole('button', { name: 'Đóng' }).click();
  await expect(drawer).toBeHidden();

  // 4. StopSwapModal handles 403 option photo cleanly
  await page.locator('article').filter({ hasText: 'Bánh Mì Hòa Mã' }).getByRole('button', { name: 'Đổi địa điểm' }).click();
  const swapDialog = page.getByRole('dialog');
  await expect(swapDialog.locator('[data-photo-fallback="pho"]')).toBeVisible();
  await assertZeroBrokenImages(page);
  await swapDialog.getByRole('button', { name: 'Đóng' }).last().click();
  await expect(swapDialog).toBeHidden();

  // 5. LiveCompanionView ("Đi thực tế") recovers the dead next-stop photo from the catalog
  await page.getByRole('tab', { name: 'Đi thực tế' }).click();
  await expect(page.getByRole('img', { name: 'Dinh Độc Lập' }).first()).toHaveAttribute(
    'src',
    /\/images\/places\/dinh-doc-lap-1\.jpg/
  );
  await assertZeroBrokenImages(page);

  // 6. TripRecapModal ("Ảnh kỷ niệm") recovers Dinh Độc Lập and labels the stops without photos
  await page.getByRole('button', { name: 'Tùy chọn chuyến đi' }).click();
  await page.getByRole('menuitem', { name: 'Ảnh kỷ niệm' }).click();
  // The recap overlay has no dialog role: scope to its photo card through the trip title.
  const recapCard = page.getByRole('heading', { level: 2, name: 'Sài Gòn bền ảnh' }).locator('xpath=../..');
  await expect(recapCard.getByRole('img', { name: 'Dinh Độc Lập' })).toHaveAttribute(
    'src',
    /\/images\/places\/dinh-doc-lap-1\.jpg/
  );
  await expect(recapCard.locator('[data-photo-fallback="banh_mi"]')).toBeVisible();
  await assertZeroBrokenImages(page);
  await page.getByRole('button', { name: 'Đóng', exact: true }).click();
  await expect(recapCard).toBeHidden();

  // 7. SharedTripPage ("/s/tok-254") recovers Commons photo & renders fallbacks
  await page.goto('/s/tok-254');
  await expect(page.locator('article').filter({ hasText: 'Dinh Độc Lập' }).locator('img')).toHaveAttribute(
    'src',
    /\/images\/places\/dinh-doc-lap-1\.jpg/
  );
  await expect(page.locator('article').filter({ hasText: 'Bánh Mì Hòa Mã' }).locator('[data-photo-fallback="banh_mi"]')).toBeVisible();
  await assertZeroBrokenImages(page);
});
