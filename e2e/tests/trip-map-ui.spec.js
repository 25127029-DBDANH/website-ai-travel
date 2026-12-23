import { expect, test } from './fixtures.js';

const transparentPng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6xkAAAAASUVORK5CYII=',
  'base64'
);

const trip = {
  id: 't234',
  title: 'District 1 Loop',
  days: 1,
  member_count: 1,
  budget: 400000,
  status: 'generated',
  transport_mode: 'grab_bike',
  start_lat: 10.782,
  start_lng: 106.692
};

const baseStops = [
  {
    day_number: 1,
    order_index: 1,
    place_id: 'p1',
    place_name: 'Ben Thanh Market',
    district: 'District 1',
    latitude: 10.7725,
    longitude: 106.698,
    estimated_cost: 0,
    time_slot: '08:00 - 09:00',
    start_time: '08:00',
    end_time: '09:00',
    visited: true
  },
  {
    day_number: 1,
    order_index: 2,
    place_id: 'p2',
    place_name: 'Saigon Opera House',
    district: 'District 1',
    latitude: 10.7766,
    longitude: 106.7032,
    estimated_cost: 50000,
    time_slot: '17:30 - 18:30',
    start_time: '17:30',
    end_time: '18:30',
    visited: false,
    transit_info: {
      mode: 'grab_bike',
      duration_min: 14,
      distance_km: 1.5,
      is_rush_hour: false
    }
  },
  {
    day_number: 1,
    order_index: 3,
    place_id: 'p3',
    place_name: 'Nguyen Hue Street',
    district: 'District 1',
    latitude: 10.774,
    longitude: 106.7038,
    estimated_cost: 0,
    time_slot: '19:00 - 20:00',
    start_time: '19:00',
    end_time: '20:00',
    visited: false
  }
];

function rectsOverlap(a, b) {
  return !(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y);
}

async function mockTripPage(page, { rushActive = false, stops = baseStops } = {}) {
  const items = stops.map((s) =>
    rushActive && s.order_index === 2
      ? { ...s, transit_info: { ...(s.transit_info || {}), is_rush_hour: true } }
      : s
  );

  await page.addInitScript(() => localStorage.setItem('hcmc_lang', 'en'));
  await page.route(/(?:tile\.openstreetmap\.org|tile\.openstreetmap\.fr|basemaps\.cartocdn\.com|arcgisonline\.com)\//, (route) =>
    route.fulfill({ contentType: 'image/png', body: transparentPng })
  );
  await page.route('**/api/v1/trips/t234', (route) =>
    route.request().method() === 'OPTIONS'
      ? route.fallback()
      : route.fulfill({ json: { trip, itinerary_items: items } })
  );
  await page.route('**/api/v1/ai/swap-prefetch', (route) =>
    route.request().method() === 'OPTIONS'
      ? route.fallback()
      : route.fulfill({ json: { trip_id: 't234', items: [] } })
  );
  await page.route('**/api/v1/places/nearby**', (route) =>
    route.request().method() === 'OPTIONS'
      ? route.fallback()
      : route.fulfill({ json: { places: [] } })
  );
  await page.route('**/api/v1/places/*', (route) => {
    if (route.request().method() === 'OPTIONS') return route.fallback();
    const id = route.request().url().split('/').pop();
    const stop = items.find((s) => s.place_id === id) || items[0];
    return route.fulfill({
      json: {
        id: stop.place_id,
        name: stop.place_name,
        name_vi: stop.place_name,
        latitude: stop.latitude,
        longitude: stop.longitude
      }
    });
  });
  await page.route('**/api/v1/trips/t234/rain-mode', (route) => {
    if (route.request().method() === 'OPTIONS') return route.fallback();
    const updated = items.map((s) =>
      s.order_index === 2
        ? { ...s, transit_info: { ...(s.transit_info || {}), is_rush_hour: true } }
        : s
    );
    return route.fulfill({ json: { trip, itinerary_items: updated, swapped_count: 0 } });
  });
  await page.route('**/geo/route', (route) => {
    if (route.request().method() === 'OPTIONS') return route.fallback();
    const { points } = route.request().postDataJSON();
    const coords = points.map(({ lat, lng }) => [lat, lng]);
    return route.fulfill({
      json: {
        source: 'osrm',
        legs: coords.slice(1).map((end, i) => ({
          geometry: [coords[i], end],
          distance_km: 1.5,
          duration_min: 7
        }))
      }
    });
  });
  await page.goto('/trip/t234');
  await expect(page.locator('.trip-leg-line')).toHaveCount(items.length);
}

test('enabling rush hour shows hit-testable chip, next badge sits above pins, legend clears attribution, and pin opens popup before drawer', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockTripPage(page, { rushActive: false });

  // Interactively enable rush hour via Tools menu -> Rush hour -> Keep original (+20 min)
  await page.getByRole('button', { name: /Tools/i }).first().click();
  await page.getByRole('menuitem', { name: /Rush hour/i }).first().click();
  const modal = page.getByRole('dialog');
  await expect(modal).toBeVisible();
  await modal.locator('button.btn-primary').last().click();
  await expect(modal).toBeHidden();

  // Rush hour chip visible outside Leaflet canvas and hit-testable via elementFromPoint
  const rushChip = page.locator('[data-map-rush-chip="true"]');
  await expect(rushChip).toBeVisible();
  const rushHit = await rushChip.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return Boolean(top && (top === el || el.contains(top)));
  });
  expect(rushHit).toBe(true);

  // Legend strip does not overlap Leaflet attribution
  const legendBox = await page.locator('[data-map-legend="true"]').boundingBox();
  const attrBox = await page.locator('.leaflet-control-attribution').boundingBox();
  expect(legendBox).not.toBeNull();
  expect(attrBox).not.toBeNull();
  expect(rectsOverlap(legendBox, attrBox)).toBe(false);

  // Next leg badge is visible, has no "→", and elementFromPoint at badge center hits the badge (not covered by pin)
  const nextBadge = page.locator('.trip-leg-marker[data-leg-status="next"] .trip-leg-badge');
  await expect(nextBadge).toBeVisible();
  await expect(nextBadge).toHaveText('2');
  const badgeHit = await nextBadge.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return {
      ok: Boolean(top && (top === el || el.contains(top))),
      hitTag: top ? `${top.tagName}.${top.className?.toString?.() || ''}` : 'none'
    };
  });
  expect(badgeHit.ok, `next badge covered by ${badgeHit.hitTag}`).toBe(true);

  // Click a pin: opens popup only (NOT drawer), then popup button opens drawer
  const nextPin = page.locator('.trip-map-pin--next').first();
  await nextPin.click();
  const popup = page.locator('.leaflet-popup');
  await expect(popup).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await popup.getByRole('button', { name: 'View details' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
});

test('mobile 390x844 overview legend does not overlap Leaflet attribution and rush chip stays visible in follow mode', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockTripPage(page, { rushActive: true });

  // Follow mode: rush chip is still visible and hit-testable
  const rushChip = page.locator('[data-map-rush-chip="true"]');
  await expect(rushChip).toBeVisible();

  // Switch to overview mode to inspect the full legend strip vs Leaflet attribution
  await page.getByRole('button', { name: 'Show full route', exact: true }).click();
  const legend = page.locator('[data-map-legend="true"]');
  await expect(legend).toBeVisible();
  await expect(legend).toContainText('Active leg');

  const legendBox = await legend.boundingBox();
  const attrBox = await page.locator('.leaflet-control-attribution').boundingBox();
  expect(legendBox).not.toBeNull();
  expect(attrBox).not.toBeNull();
  expect(rectsOverlap(legendBox, attrBox)).toBe(false);
});

// T-251: stops 1 and 2 share one coordinate, 3 is about 25 m away, 4 is about 500 m away.
const crowdedStops = [
  [10.7725, 106.698],
  [10.7725, 106.698],
  [10.7727, 106.6981],
  [10.7766, 106.7]
].map(([latitude, longitude], i) => ({
  ...baseStops[2],
  order_index: i + 1,
  place_id: `c${i + 1}`,
  place_name: `Crowded ${i + 1}`,
  latitude,
  longitude,
  visited: i === 0
}));

const readPins = (page) => page.evaluate(() => {
  const centre = (el) => {
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  };
  const leaders = [...document.querySelectorAll('.trip-map-leader')];
  return [...document.querySelectorAll('.trip-map-marker')].filter((el) => el.querySelector('.trip-map-pin--stop')).map((el, i) => {
    const label = el.querySelector('.trip-map-pin-label');
    const { x, y } = centre(label);
    const hit = document.elementFromPoint(x, y);
    const r = el.getBoundingClientRect();
    return {
      name: label.textContent,
      box: { x: r.x, y: r.y, width: r.width, height: r.height },
      tip: { x: r.x + 15, y: r.y + 34 },
      hit: el.contains(hit),
      dot: centre(leaders[i].querySelector('.trip-map-leader-dot')),
      leader: getComputedStyle(leaders[i].querySelector('.trip-map-leader-line')).opacity
    };
  });
});

async function settledPins(page) {
  let previous = '';
  await expect.poll(async () => {
    const now = JSON.stringify(await readPins(page));
    const same = now === previous;
    previous = now;
    return same;
  }, { intervals: [120] }).toBe(true);
  return JSON.parse(previous);
}

function expectReadable(pins, zoomLabel) {
  for (const [i, pin] of pins.entries()) {
    expect(pin.hit, `${zoomLabel}: pin ${pin.name} is covered`).toBe(true);
    for (const other of pins.slice(i + 1)) {
      expect(rectsOverlap(pin.box, other.box), `${zoomLabel}: pins ${pin.name} and ${other.name} overlap`).toBe(false);
    }
    // A pin off its coordinate has a visible line back to it; one on its coordinate has none.
    const moved = Math.hypot(pin.tip.x - pin.dot.x, pin.tip.y - pin.dot.y) > 1.5;
    expect(pin.leader, `${zoomLabel}: pin ${pin.name} leader`).toBe(moved ? '1' : '0');
  }
  // Stops 1 and 2 share a coordinate, so their dots must too.
  expect(Math.hypot(pins[0].dot.x - pins[1].dot.x, pins[0].dot.y - pins[1].dot.y)).toBeLessThan(1);
}

async function expectEveryPinOpens(page, act) {
  for (let i = 0; i < crowdedStops.length; i += 1) {
    const { x, y, width, height } = (await settledPins(page))[i].box;
    await act({ x: x + width / 2, y: y + height / 2 });
    await expect(page.locator('.leaflet-popup-content')).toContainText(`Crowded ${i + 1}`);
    await page.keyboard.press('Escape');
    await expect(page.locator('.leaflet-popup')).toHaveCount(0);
  }
}

for (const reducedMotion of ['no-preference', 'reduce']) {
  test(`crowded pins stay readable and clickable at every zoom (motion: ${reducedMotion})`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion });
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockTripPage(page, { stops: crowdedStops });

    const first = await settledPins(page);
    expect(first).toHaveLength(4);
    expectReadable(first, 'first view');
    await expectEveryPinOpens(page, ({ x, y }) => page.mouse.click(x, y));

    for (const [button, steps] of [['Zoom out', 4], ['Zoom in', 6]]) {
      for (let step = 1; step <= steps; step += 1) {
        await page.getByRole('button', { name: button }).click();
        await page.waitForTimeout(300);
        expectReadable(await settledPins(page), `${button} ${step}`);
      }
    }
  });
}

test.describe('touch', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('crowded pins can each be tapped in the mobile overview', async ({ page }) => {
    await mockTripPage(page, { stops: crowdedStops });
    await page.getByRole('button', { name: 'Show full route', exact: true }).tap();
    await expect(page.locator('[data-map-mode="overview"]')).toBeVisible();
    expectReadable(await settledPins(page), 'mobile overview');
    // Escape closes the overview on mobile, so close each popup with its own button.
    for (let i = 0; i < crowdedStops.length; i += 1) {
      const { x, y, width, height } = (await settledPins(page))[i].box;
      await page.touchscreen.tap(x + width / 2, y + height / 2);
      await expect(page.locator('.leaflet-popup-content')).toContainText(`Crowded ${i + 1}`);
      await page.locator('.leaflet-popup-close-button').tap();
      await expect(page.locator('.leaflet-popup')).toHaveCount(0);
    }
  });
});
