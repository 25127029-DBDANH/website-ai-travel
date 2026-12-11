import { Buffer } from 'node:buffer';
import { expect, test } from './fixtures.js';

const TRANSPARENT_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
);

// T-217 CI guard: giả lập trình duyệt cũ (Safari 14 / Chrome 90) không có API ES2022/ES2023.
async function stripModernJsApis(page) {
  await page.addInitScript(() => {
    for (const method of ['toSorted', 'toReversed', 'toSpliced', 'findLast', 'findLastIndex', 'with', 'at']) {
      delete Array.prototype[method];
    }
    delete String.prototype.at;
    delete Object.groupBy;
    delete Object.hasOwn;
    if (typeof Map !== 'undefined') delete Map.groupBy;
    localStorage.setItem('hcmc_lang', 'vi');
  });
}

test.describe('Old browser compatibility (Safari 14 / Chrome 90)', () => {
  test.beforeEach(async ({ page }) => {
    await stripModernJsApis(page);
    await page.route(
      /^https:\/\/(?:tile\.openstreetmap\.org|server\.arcgisonline\.com|[abc]\.tile\.openstreetmap\.fr)\//,
      (route) =>
        route.fulfill({
          status: 200,
          contentType: 'image/png',
          body: TRANSPARENT_PNG
        })
    );
  });

  test('landing page and trip planner form work without ES2022/ES2023 APIs', async ({ page }) => {
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto('/', { waitUntil: 'load' });

    await expect(page.getByRole('heading', { level: 1, name: /SÀI GÒN/i })).toBeVisible();
    const daySection = page.locator('#mot-ngay');
    await daySection.scrollIntoViewIfNeeded();
    await expect(daySection.locator('[data-stop] [id^=day-name-]').first()).toBeVisible();

    // Mở trang form theo từng bước để chạy activityKinds.js + tripFormLogic.js (#141: form ở /plan)
    await page.goto('/plan', { waitUntil: 'load' });
    const wizardBtn = page.getByRole('button', { name: 'Tự chọn từng bước', exact: true });
    await wizardBtn.scrollIntoViewIfNeeded();
    await wizardBtn.click();
    await expect(page.getByRole('button', { name: '2N1Đ', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '2N1Đ', exact: true }).click();
    await page.getByRole('button', { name: 'Tiếp', exact: true }).click();
    await expect(page.getByRole('heading', { level: 3, name: 'Lịch từng buổi', exact: true })).toBeVisible();

    expect(pageErrors, 'Không được có pageerror trên trang chủ và form lập lịch').toEqual([]);
  });

  test('/trip/demo itinerary (with return leg) and live companion tabs work without ES2022/ES2023 APIs', async ({ page }) => {
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    // Gắn sẵn điểm về ngày 1 để kích hoạt computeReturnLegs (dayAnchors.js)
    await page.addInitScript(() => {
      localStorage.setItem(
        'saigon-guide-day-anchors-v1:demo',
        JSON.stringify({
          1: {
            end: {
              mode: 'custom',
              label: 'Chợ Bến Thành, Quận 1, TP.HCM',
              lat: 10.7726,
              lng: 106.6982,
              visited: false
            }
          }
        })
      );
    });

    await page.goto('/trip/demo', { waitUntil: 'domcontentloaded' });

    await expect(page.getByRole('heading', { level: 1, name: 'Khám phá Sài Gòn 3 ngày' })).toBeVisible();
    const itinerary = page.getByRole('region', { name: /Lịch trình của bạn/i });
    await expect(itinerary).toBeVisible();
    // T-221 (#144) đổi /trip/demo sang điểm thật của catalog; Bưu điện có ở ngày 1 cả demo backend lẫn demo dự phòng.
    const demoStop = 'Bưu điện Trung tâm Sài Gòn';
    await expect(itinerary.getByRole('heading', { level: 3, name: demoStop })).toBeVisible();

    // Chuyển nhanh sang tab Đi thực tế lúc bản đồ có thể đang chạy hiệu ứng fitBounds/zoom (T-215 #14)
    const liveTab = page.getByRole('tab', { name: 'Đi thực tế' });
    await liveTab.click();
    await expect(liveTab).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByText(demoStop).first()).toBeVisible();
    // Chờ quá thời hạn 250ms _onZoomTransitionEnd của Leaflet để bắt lỗi _leaflet_pos nếu còn
    await page.waitForTimeout(350);

    // Quay lại tab Lịch trình và thử đổi tab ngay sau khi zoom bản đồ
    const itineraryTab = page.getByRole('tab', { name: 'Lịch trình' });
    await itineraryTab.click();
    await expect(itineraryTab).toHaveAttribute('aria-selected', 'true');
    await expect(itinerary).toBeVisible();
    await expect(page.locator('.leaflet-container')).toBeVisible();

    const zoomInBtn = page.getByRole('button', { name: 'Zoom in' });
    await zoomInBtn.click();
    await liveTab.click();
    await expect(liveTab).toHaveAttribute('aria-selected', 'true');
    await page.waitForTimeout(350);

    await itineraryTab.click();
    await expect(itineraryTab).toHaveAttribute('aria-selected', 'true');
    await expect(itinerary).toBeVisible();

    expect(pageErrors, 'Không được có pageerror trên /trip/demo (Lịch trình + Đi thực tế)').toEqual([]);
  });
});
