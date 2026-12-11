import { Buffer } from 'node:buffer';
import { expect, test } from './fixtures.js';
import snapshot from '../../client/src/lib/catalogSnapshot.json' with { type: 'json' };

// Số địa điểm theo quận lấy từ snapshot để crawl thêm dữ liệu không làm vỡ E2E (T-134, T-200).
const DISTRICT_ORDER = ['Quận 1', 'Quận 3', 'Quận 5', 'Quận 10', 'Quận 11', 'Bình Thạnh', 'Thủ Đức'];
const DISTRICT_EN = {
  'Quận 1': 'District 1',
  'Quận 3': 'District 3',
  'Quận 5': 'District 5',
  'Quận 10': 'District 10',
  'Quận 11': 'District 11',
  'Bình Thạnh': 'Binh Thanh',
  'Thủ Đức': 'Thu Duc'
};
const ACTIVE_DISTRICTS = DISTRICT_ORDER.filter((d) => Object.hasOwn(snapshot.districts, d));
const DISTRICT_LABELS_EN = ACTIVE_DISTRICTS.map((d) => DISTRICT_EN[d] || d);
const DISTRICT_COUNTS = ACTIVE_DISTRICTS.map((d) => snapshot.districts[d]);
const DISTRICT_TRIGGER_RE = new RegExp(`${ACTIVE_DISTRICTS.length} districts`, 'i');

const TRANSPARENT_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
);

test.describe('Smoke checks', () => {
  test.beforeEach(async ({ page }) => {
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

  test('landing page loads without console errors', async ({ page }) => {
    const consoleErrors = [];
    const pageErrors = [];

    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });
    page.on('pageerror', (error) => {
      pageErrors.push(error.message);
    });

    await page.goto('/', { waitUntil: 'load' });

    const initialScrollY = await page.evaluate(() => Math.round(window.scrollY));
    expect(initialScrollY, 'Landing page should stay at top on initial load').toBe(0);

    await expect(
      page.getByRole('heading', { level: 1, name: /SAIGON/i })
    ).toBeVisible();
    await expect(page.locator('input[name="hero_days"], input[name="hero_budget"]')).toHaveCount(0);
    const heroCta = page.getByRole('region', { name: 'SAIGON', exact: true }).getByRole('link', { name: 'Plan my trip now' });
    await expect(heroCta).toHaveAttribute('href', '/plan');
    await expect(
      page.getByRole('heading', { level: 2, name: /One day out in Saigon/i })
    ).toBeVisible();
    const daySection = page.locator('#mot-ngay');
    await expect(daySection.locator('[data-stop] [id^=day-name-]')).toHaveText([
      'Banh Mi Hoa Ma',
      'La Viet Coffee Saigon',
      'Tien Phat Hong Kong Dim Sum',
      'Reunification Palace',
      'Ut Le Crab Tapioca Noodle Soup',
      'Karaoke Rome',
      'Lien Pork Rib Hu Tieu'
    ]);
    await expect(
      daySection.getByRole('link', { name: /© OpenStreetMap contributors/i })
    ).toHaveAttribute('href', 'https://www.openstreetmap.org/copyright');
    await expect(
      page.getByRole('heading', { level: 2, name: 'How many days are you in Saigon?' })
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'My Trips' })).toBeVisible();

    await heroCta.click();
    await expect(page).toHaveURL(/\/plan$/);
    await expect(page.getByRole('heading', { name: 'Describe your trip' })).toBeVisible();
    expect(pageErrors, 'Unexpected uncaught page errors on /').toEqual([]);
    expect(consoleErrors, 'Unexpected console.error logs on /').toEqual([]);
  });

  test('sample stop opens the place drawer and previews the next fare', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('hcmc_lang', 'vi'));
    await page.goto('/');
    const cards = page.locator('#mot-ngay ol');
    const palace = cards.getByRole('button', { name: 'Dinh Độc Lập', exact: true });
    await palace.click();
    const drawer = page.getByRole('dialog');
    await expect(drawer).toContainText('Dinh Độc Lập');
    await expect(drawer).toContainText(/07:00\s*–\s*18:00/);
    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();
    await expect(palace).toBeFocused();
    await cards.getByRole('button', { name: 'Là Việt Coffee Saigon' }).hover();
    const summary = page.getByRole('tooltip');
    for (const provider of ['GrabBike', 'Xanh SM', 'BeBike']) {
      await expect(summary).toContainText(provider);
    }
    await summary.hover();
    await expect(summary).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(summary).toBeHidden();
  });

  test('sample vehicle picker updates fares and remembers keyboard selection', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.addInitScript(() => localStorage.setItem('hcmc_lang', 'vi'));
    await page.goto('/');
    const section = page.locator('#mot-ngay');
    const groups = section.getByRole('radiogroup', { name: 'Nhóm phương tiện' });
    const models = section.getByRole('radiogroup', { name: 'Loại xe' });
    const rides = section.locator('dl div').filter({ has: page.getByText('Tiền xe', { exact: true }) }).locator('dd');
    await expect(models.getByRole('radio', { name: 'Tay ga' })).toBeChecked();
    await expect(rides).toHaveText('130.800đ');
    await groups.getByRole('radio', { name: 'Ô tô' }).check();
    await expect(rides).toHaveText('284.000đ');
    await expect(section.locator('[data-route-total]')).toHaveText('949.000đ');
    const sedan = models.getByRole('radio', { name: 'Sedan 4 chỗ' });
    await expect(sedan).toBeChecked();
    await sedan.press('ArrowRight');
    const hatchback = models.getByRole('radio', { name: 'Hatchback' });
    await expect(hatchback).toBeFocused();
    await expect(hatchback).toBeChecked();
    await page.reload();
    await expect(hatchback).toBeChecked();
    await section.locator('ol').getByRole('button', { name: 'Là Việt Coffee Saigon' }).hover();
    const summary = page.getByRole('tooltip');
    for (const provider of ['GrabCar', 'Xanh SM Taxi điện', 'BeCar']) {
      await expect(summary).toContainText(provider);
    }
  });

  test('district totals and social notices on the landing page', async ({ page }) => {
    await page.goto('/');
    const zones = page.locator('#khu');
    await expect(zones.locator('dt')).toHaveText(DISTRICT_LABELS_EN);
    await expect(zones.locator('dd')).toHaveText(DISTRICT_COUNTS.map((n) => `${n} places`));
    await expect(page.locator('#cach-dung, a[href="#cach-dung"]')).toHaveCount(0);
    const footer = page.getByRole('contentinfo');
    await expect(footer.getByRole('navigation', { name: /Sài Gòn Guide — Main sections/i })).toBeVisible();
    const tip = footer.getByRole('tooltip');
    await footer.getByRole('button', { name: 'Facebook', exact: true }).hover();
    await expect(tip).toBeVisible();
    await page.mouse.move(4, 4);
    await expect(tip).toBeHidden();
    for (const name of ['Facebook', 'Instagram', 'TikTok', 'Zalo']) {
      const button = footer.getByRole('button', { name, exact: true });
      await button.hover();
      await expect(tip).toBeVisible();
      const btnBox = await button.boundingBox();
      const tipBox = await tip.boundingBox();
      expect(btnBox && tipBox, `Expected bounding boxes for ${name} button and tooltip`).toBeTruthy();
      await page.mouse.move(btnBox.x + btnBox.width / 2, tipBox.y + tipBox.height - 4, { steps: 60 });
      await expect(tip).toBeVisible();
      await tip.hover();
      await expect(tip).toBeVisible();
      await button.focus();
      await button.press('Escape');
      await expect(tip).toBeHidden();
      await button.press('Enter');
      await expect(footer.locator('[aria-live="polite"]')).toContainText(name);
      await expect(tip).toBeVisible();
    }
  });

  test('hero lists district coverage on hover, click toggle, and focus', async ({ page }) => {
    await page.goto('/');
    const trigger = page.getByRole('button', { name: DISTRICT_TRIGGER_RE });
    const list = page.locator('#hero-districts');
    await trigger.hover();
    await expect(list.getByRole('listitem')).toHaveCount(ACTIVE_DISTRICTS.length);
    await expect(list.getByText(String(DISTRICT_COUNTS[0]), { exact: true })).toBeVisible();
    await trigger.click();
    await expect(list).toBeHidden();
    await trigger.click();
    await expect(list).toBeVisible();
    await page.mouse.move(4, 4);
    await expect(list).toBeHidden();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    await expect(trigger).toBeFocused();
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await expect(list).toBeVisible();
    await trigger.press('Escape');
    await expect(trigger).toBeFocused();
    await expect(list).toBeHidden();
  });

  test.describe('touch district list', () => {
    test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });
    test('touch reveals the social notice and tapping outside dismisses it', async ({ page }) => {
      await page.goto('/');
      const footer = page.getByRole('contentinfo');
      await footer.getByRole('button', { name: 'Zalo' }).tap();
      await expect(footer.getByRole('tooltip')).toBeVisible();
      await footer.getByText('© OpenStreetMap contributors').locator('..').tap({ position: { x: 2, y: 2 } });
      await expect(footer.getByRole('tooltip')).toBeHidden();
    });
    test('tap opens and closes district counts', async ({ page }) => {
      await page.goto('/');
      const trigger = page.getByRole('button', { name: DISTRICT_TRIGGER_RE });
      await trigger.tap();
      await expect(page.locator('#hero-districts')).toBeVisible();
      await trigger.tap();
      await expect(page.locator('#hero-districts')).toBeHidden();
    });
  });

  test('hero CTA focuses the planner and full day route shows immediately with reduced motion', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/');
    await expect(page.locator('#mot-ngay [data-stop="6"]')).toHaveAttribute('data-stop-active', 'true');
    await expect(page.locator('#route-draw line[transform="scale(1 1)"]')).toHaveCount(6);
    const landmark = page.locator('[data-landmark-mode]');
    await expect(landmark).toBeVisible();
    await expect(landmark).toHaveAttribute('data-landmark-mode', 'svg');
    await expect(landmark.locator('[data-landmark-svg="true"]')).toBeVisible();
    await expect(landmark.locator('canvas')).toHaveCount(0);
    await expect(page.locator('section[aria-labelledby="hero-heading"] figcaption')).toHaveCount(0);
    const angleBefore = await landmark.getAttribute('data-angle');
    await page.waitForTimeout(1100);
    const angleAfter = await landmark.getAttribute('data-angle');
    expect(angleAfter, 'Reduced motion must keep Landmark 81 angle fixed').toBe(angleBefore);
    await page.getByRole('region', { name: 'SAIGON', exact: true }).getByRole('link', { name: 'Plan my trip now', exact: true }).click();
    await expect(page).toHaveURL(/\/plan$/);
    await expect(page.getByRole('heading', { name: 'Describe your trip' })).toBeVisible();
  });

  test('hero centers noAccount under CTA at 1440/390/360 and Landmark 81 auto-rotates without caption', async ({ page }) => {
    const consoleErrors = [];
    const pageErrors = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (error) => {
      pageErrors.push(error.message);
    });

    await page.addInitScript(() => {
      localStorage.setItem('hcmc_lang', 'vi');
      localStorage.setItem('hcmc_skip:welcome_auth', JSON.stringify({ forever: true }));
    });

    for (const [width, height] of [
      [1440, 900],
      [390, 844],
      [360, 800]
    ]) {
      await page.setViewportSize({ width, height });
      await page.goto('/', { waitUntil: 'load' });
      await page.evaluate(() => document.fonts.ready);

      const hero = page.locator('section[aria-labelledby="hero-heading"]');
      const cta = hero.locator('a.btn-lacquer');
      const noAccount = hero.getByText('Không cần tài khoản.', { exact: true });
      await expect(cta).toBeVisible();
      await expect(noAccount).toBeVisible();
      await expect(hero.locator('figcaption')).toHaveCount(0);
      await expect(hero.getByText(/Landmark 81/)).toHaveCount(0);

      const metrics = await page.evaluate(() => {
        const btn = document.querySelector('section[aria-labelledby="hero-heading"] a.btn-lacquer');
        const note = btn?.parentElement?.querySelector('span.text-center');
        const btnRect = btn?.getBoundingClientRect();
        const noteRect = note?.getBoundingClientRect();
        return {
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
          centerDelta:
            btnRect && noteRect
              ? Math.abs(
                  btnRect.left + btnRect.width / 2 - (noteRect.left + noteRect.width / 2)
                )
              : 999
        };
      });

      expect(metrics.scrollWidth, `No horizontal overflow at ${width}px`).toBeLessThanOrEqual(
        metrics.innerWidth
      );
      expect(metrics.centerDelta, `noAccount centered under CTA at ${width}px`).toBeLessThanOrEqual(2);
    }

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/', { waitUntil: 'load' });
    const stage = page.locator('[data-landmark-mode]');
    await expect(stage).toBeVisible();
    await expect(stage).toHaveAttribute('role', 'img');
    await expect(stage).toHaveAttribute('aria-label', /Landmark 81/);

    let is3d = false;
    try {
      await page.waitForSelector('[data-landmark-mode="3d"]', { timeout: 4000 });
      is3d = true;
    } catch {
      is3d = false;
    }

    if (is3d) {
      const angleStart = Number(await stage.getAttribute('data-angle'));
      await page.waitForTimeout(1200);
      const angleAfterIdle = Number(await stage.getAttribute('data-angle'));
      expect(
        Math.abs(angleAfterIdle - angleStart),
        '3D Landmark 81 must auto-rotate after ~1s without interaction'
      ).toBeGreaterThan(0.05);
    }

    await stage.focus();
    await expect(stage).toBeFocused();
    await stage.press('ArrowRight');
    await stage.press('ArrowLeft');

    expect(pageErrors, 'Zero page errors during Landmark 81 interaction').toEqual([]);
    expect(consoleErrors, 'Zero console errors during Landmark 81 interaction').toEqual([]);
  });

  test('day route map lazy-loads Leaflet OSM container when scrolled into view', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/');
    const daySection = page.locator('#mot-ngay');
    await expect(daySection.locator('.day-route-leaflet')).toHaveCount(0);
    await daySection.scrollIntoViewIfNeeded();
    await expect(daySection.locator('.day-route-leaflet.leaflet-container')).toBeVisible();
    const firstTileSrc = await daySection
      .locator('.day-route-leaflet img.leaflet-tile')
      .first()
      .getAttribute('src');
    expect(firstTileSrc).toMatch(/^https:\/\/tile\.openstreetmap\.org\/\d+\/\d+\/\d+\.png$/);
    await expect(daySection.getByRole('link', { name: /© OpenStreetMap contributors/i })).toBeVisible();
  });

  test('mobile day map can be collapsed and reopened with the keyboard', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    const toggle = page.getByRole('button', { name: 'Hide map' });
    const map = page.locator('#day-route-map-panel');
    await toggle.focus();
    await toggle.press('Enter');
    const showMap = page.getByRole('button', { name: 'Show map' });
    await expect(showMap).toHaveAttribute('aria-expanded', 'false');
    await expect(map).toBeHidden();
    await showMap.press('Space');
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(map).toBeVisible();
  });

  test('/trip/demo displays itinerary stops and map', async ({ page }) => {
    const pageErrors = [];
    page.on('pageerror', (error) => {
      pageErrors.push(error.message);
    });

    await page.goto('/trip/demo', { waitUntil: 'domcontentloaded' });

    await expect(
      page.getByRole('heading', { level: 1, name: 'Khám phá Sài Gòn 3 ngày' })
    ).toBeVisible();

    const itinerary = page.getByRole('region', { name: 'Your itinerary' });
    await expect(itinerary).toBeVisible();

    const stops = itinerary.getByRole('article');
    await expect(stops.first()).toBeVisible();
    expect(await stops.count()).toBeGreaterThanOrEqual(1);
    await expect(
      // First demo stop is a real catalog place since T-221 (no demo-* ids any more).
      itinerary.getByRole('heading', { level: 3, name: 'Nhà hát Thành phố Hồ Chí Minh' })
    ).toBeVisible();

    await expect(page.getByText('Day 1 Map')).toBeVisible();
    await expect(page.locator('.leaflet-container')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Zoom in' })).toBeVisible();
    await expect(page.locator('.leaflet-marker-icon').first()).toBeVisible();

    expect(pageErrors, 'Unexpected uncaught page errors on /trip/demo').toEqual([]);
  });
});
