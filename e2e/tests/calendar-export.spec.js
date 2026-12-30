import { Buffer } from 'node:buffer';
import { readFile } from 'node:fs/promises';
import { expect, test } from './fixtures.js';

const TRANSPARENT_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6xkAAAAASUVORK5CYII=',
  'base64'
);

const TRAVEL_DATE = '2026-12-10';
const DAY2_DATE = '2026-12-11';

const BASE_STOPS = [
  {
    day_number: 1,
    order_index: 1,
    place_id: 'palace',
    place_name: 'Reunification Palace',
    start_time: '08:30',
    end_time: '10:00',
    address: '135 Nam Ky Khoi Nghia, District 1',
    latitude: 10.7769,
    longitude: 106.6953,
    estimated_cost: 40000,
    is_indoor: true
  },
  {
    day_number: 2,
    order_index: 1,
    place_id: 'market',
    place_name: 'Ben Thanh Market',
    start_time: '09:30',
    end_time: '11:00',
    address: 'Ben Thanh, District 1',
    latitude: 10.7725,
    longitude: 106.698,
    estimated_cost: 0,
    is_indoor: true
  }
];

async function stubTripPageDependencies(page, trip) {
  await page.route(
    /(?:tile\.openstreetmap\.org|basemaps\.cartocdn\.com|arcgisonline\.com)\//,
    (route) => route.fulfill({ contentType: 'image/png', body: TRANSPARENT_PNG })
  );
  await page.route(`**/api/v1/trips/${trip.id}`, (route) =>
    route.request().method() === 'OPTIONS'
      ? route.fallback()
      : route.fulfill({ json: { trip, itinerary_items: BASE_STOPS } })
  );
  await page.route('**/api/v1/places/nearby**', (route) =>
    route.request().method() === 'OPTIONS' ? route.fallback() : route.fulfill({ json: { places: [] } })
  );
  await page.route('**/api/v1/places/*', (route) =>
    route.request().method() === 'OPTIONS'
      ? route.fallback()
      : route.fulfill({
          json: { id: 'palace', name: 'Reunification Palace', name_vi: 'Dinh Độc Lập', latitude: 10.7769, longitude: 106.6953 }
        })
  );
  await page.route('**/geo/route', (route) =>
    route.request().method() === 'OPTIONS'
      ? route.fallback()
      : route.fulfill({ json: { source: 'straight', legs: [] } })
  );
}

test('ICS export anchors Day 1 to travel_date and Google Calendar button downloads .ICS + opens import URL (T-215 #3, #5)', async ({
  page,
  context
}) => {
  const trip = {
    id: 't219-dated',
    title: 'Saigon 2 Days',
    days: 2,
    member_count: 2,
    budget: 3000000,
    status: 'generated',
    transport_mode: 'grab_bike',
    travel_date: TRAVEL_DATE
  };

  await stubTripPageDependencies(page, trip);

  // Intercept external Google Calendar navigation in the popup tab so tests stay offline/deterministic.
  await context.route('https://calendar.google.com/**', (route) =>
    route.fulfill({ status: 200, contentType: 'text/html', body: '<html><body>Google Calendar Import</body></html>' })
  );

  // Observe real POST /api/v1/calendar/export-ics requests (not mocked — real backend generates the ICS).
  const exportPayloads = [];
  page.on('request', (req) => {
    if (req.url().endsWith('/api/v1/calendar/export-ics') && req.method() === 'POST') {
      exportPayloads.push(req.postDataJSON());
    }
  });

  await page.goto(`/trip/${trip.id}`, { waitUntil: 'load' });
  await expect(page.locator('#stop-1-1')).toBeVisible();

  // Open the Export Calendar modal
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Export', exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(TRAVEL_DATE);

  // 1. Direct .ICS download hits real backend with start_date = travel_date
  const [icsDownload] = await Promise.all([
    page.waitForEvent('download'),
    dialog.getByRole('button', { name: 'Download .ICS file' }).click()
  ]);
  const icsPath = await icsDownload.path();
  const icsContent = await readFile(icsPath, 'utf8');

  expect(exportPayloads.length).toBe(1);
  expect(exportPayloads[0].start_date).toBe(TRAVEL_DATE);
  expect(icsContent).toContain(`DTSTART;TZID=Asia/Ho_Chi_Minh:${TRAVEL_DATE.replace(/-/g, '')}T083000`);
  expect(icsContent).toContain(`DTSTART;TZID=Asia/Ho_Chi_Minh:${DAY2_DATE.replace(/-/g, '')}T093000`);
  await expect(dialog.getByRole('status')).toContainText('.ICS file downloaded');

  // 2. Google Calendar button performs REAL .ICS download AND opens Google Calendar import page
  let downloadCount = 0;
  let popupCount = 0;
  page.on('download', () => {
    downloadCount += 1;
  });
  page.on('popup', () => {
    popupCount += 1;
  });

  const [googleDownload, googlePopup] = await Promise.all([
    page.waitForEvent('download'),
    page.waitForEvent('popup'),
    dialog.getByRole('link', { name: 'Download .ICS & open Google Calendar' }).click()
  ]);

  await googlePopup.waitForLoadState('domcontentloaded');
  expect(downloadCount).toBe(1);
  expect(popupCount).toBe(1);
  expect(googlePopup.url()).toBe('https://calendar.google.com/calendar/r/settings/export');

  const googleIcsPath = await googleDownload.path();
  const googleIcsContent = await readFile(googleIcsPath, 'utf8');
  expect(googleIcsContent).toContain(`DTSTART;TZID=Asia/Ho_Chi_Minh:${TRAVEL_DATE.replace(/-/g, '')}T083000`);

  // Modal remains open with matching status message and fallback link (no silent 2s auto-close)
  await expect(dialog.getByRole('status')).toContainText('opened Google Calendar');
  await expect(dialog.getByRole('link', { name: 'Open Google Calendar import page' })).toHaveAttribute(
    'href',
    'https://calendar.google.com/calendar/r/settings/export'
  );
  await googlePopup.close();

  // 3. If download fails, do NOT report success
  await page.evaluate(() => {
    URL.createObjectURL = () => {
      throw new Error('simulated blob failure');
    };
  });
  await dialog.getByRole('button', { name: 'Download .ICS file' }).click();
  await expect(dialog.getByRole('alert')).toContainText('Could not export the .ICS file');
  await expect(dialog.getByRole('status')).toHaveCount(0);
});

test('Trip without travel_date clearly explains tomorrow default in UI and exports tomorrow (T-215 #3)', async ({
  page
}) => {
  const trip = {
    id: 't219-nodate',
    title: 'Saigon Flexible',
    days: 1,
    member_count: 1,
    budget: 1000000,
    status: 'generated',
    transport_mode: 'grab_bike',
    travel_date: null
  };

  await stubTripPageDependencies(page, trip);

  const exportPayloads = [];
  page.on('request', (req) => {
    if (req.url().endsWith('/api/v1/calendar/export-ics') && req.method() === 'POST') {
      exportPayloads.push(req.postDataJSON());
    }
  });

  await page.goto(`/trip/${trip.id}`, { waitUntil: 'load' });
  await expect(page.locator('#stop-1-1')).toBeVisible();

  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Export', exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('No travel date selected; the calendar starts tomorrow.');

  const [icsDownload] = await Promise.all([
    page.waitForEvent('download'),
    dialog.getByRole('button', { name: 'Download .ICS file' }).click()
  ]);
  const icsContent = await readFile(await icsDownload.path(), 'utf8');

  expect(exportPayloads.length).toBe(1);
  expect(exportPayloads[0].start_date).toBeUndefined();
  expect(icsContent).toContain('BEGIN:VCALENDAR');
  expect(icsContent).toContain('BEGIN:VEVENT');
});
