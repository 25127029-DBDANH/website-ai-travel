import { Buffer } from 'node:buffer';
import { readFile } from 'node:fs/promises';
import { expect, test } from './fixtures.js';

const TRANSPARENT_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6xkAAAAASUVORK5CYII=',
  'base64'
);

const TRAVEL_DATE = '2026-12-10';
const DAY2_DATE = '2026-12-11';
const ICS_BTN_NAME = 'Download .ICS (Apple Calendar & other apps)';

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

async function stubTripPageDependencies(page, trip, stops = BASE_STOPS) {
  await page.route(
    /(?:tile\.openstreetmap\.org|basemaps\.cartocdn\.com|arcgisonline\.com)\//,
    (route) => route.fulfill({ contentType: 'image/png', body: TRANSPARENT_PNG })
  );
  await page.route(`**/api/v1/trips/${trip.id}`, (route) =>
    route.request().method() === 'OPTIONS'
      ? route.fallback()
      : route.fulfill({ json: { trip, itinerary_items: stops } })
  );
  await page.route('**/api/v1/places/nearby**', (route) =>
    route.request().method() === 'OPTIONS' ? route.fallback() : route.fulfill({ json: { places: [] } })
  );
  await page.route('**/api/v1/places/*', (route) =>
    route.request().method() === 'OPTIONS'
      ? route.fallback()
      : route.fulfill({
          json: {
            id: 'palace',
            name: 'Reunification Palace',
            name_vi: 'Dinh Độc Lập',
            latitude: 10.7769,
            longitude: 106.6953
          }
        })
  );
  await page.route('**/geo/route', (route) =>
    route.request().method() === 'OPTIONS'
      ? route.fallback()
      : route.fulfill({ json: { source: 'straight', legs: [] } })
  );
}

function buildMockGsiScript({ mode = 'grant', delayMs = 25 } = {}) {
  return `
    window.__gcalOAuthLog = window.__gcalOAuthLog || [];
    window.google = {
      accounts: {
        id: { initialize() {}, renderButton() {} },
        oauth2: {
          initTokenClient(cfg) {
            window.__gcalOAuthLog.push({
              step: 'init',
              scope: cfg.scope,
              include_granted_scopes: cfg.include_granted_scopes
            });
            return {
              requestAccessToken(opts) {
                window.__gcalOAuthLog.push({ step: 'request', opts });
                setTimeout(() => {
                  const activeMode = window.__gcalNextOAuthMode || ${JSON.stringify(mode)};
                  if (activeMode === 'popup_closed') {
                    cfg.error_callback && cfg.error_callback({ type: 'popup_closed' });
                  } else if (activeMode === 'popup_blocked') {
                    cfg.error_callback && cfg.error_callback({ type: 'popup_failed_to_open' });
                  } else {
                    cfg.callback && cfg.callback({
                      access_token: 'ya29.e2e_fake_memory_only_token',
                      expires_in: 3600,
                      scope: cfg.scope
                    });
                  }
                }, ${Number(delayMs) || 25});
              }
            };
          }
        }
      }
    };
  `;
}

async function installMockGoogleCalendarApi(page) {
  const state = {
    calendarCreates: [],
    calendarPatches: [],
    eventInserts: [],
    eventUpdates: [],
    eventDeletes: [],
    calendars: new Map()
  };

  await page.route('https://www.googleapis.com/calendar/v3/**', async (route) => {
    const req = route.request();
    const method = req.method();
    const url = new URL(req.url());
    const segments = url.pathname.replace('/calendar/v3', '').split('/').filter(Boolean);

    if (method === 'POST' && segments.length === 1 && segments[0] === 'calendars') {
      const body = req.postDataJSON();
      const id = `e2e-cal-${state.calendarCreates.length + 1}`;
      state.calendarCreates.push({ id, body });
      state.calendars.set(id, { meta: body, events: new Map() });
      await route.fulfill({ status: 200, json: { id, ...body } });
      return;
    }

    const calId = decodeURIComponent(segments[1] || '');
    const cal = state.calendars.get(calId);
    if (!cal) {
      await route.fulfill({ status: 404, json: { error: { code: 404, message: 'Not Found' } } });
      return;
    }

    if (method === 'PATCH' && segments.length === 2) {
      const body = req.postDataJSON();
      state.calendarPatches.push({ calId, body });
      cal.meta = { ...cal.meta, ...body };
      await route.fulfill({ status: 200, json: { id: calId, ...cal.meta } });
      return;
    }

    if (method === 'GET' && segments.length === 3 && segments[2] === 'events') {
      await route.fulfill({
        status: 200,
        json: { items: Array.from(cal.events.values()) }
      });
      return;
    }

    if (method === 'POST' && segments.length === 3 && segments[2] === 'events') {
      const ev = req.postDataJSON();
      state.eventInserts.push({ calId, ev });
      cal.events.set(ev.id, ev);
      await route.fulfill({ status: 200, json: ev });
      return;
    }

    if (method === 'PUT' && segments.length === 4 && segments[2] === 'events') {
      const evId = decodeURIComponent(segments[3]);
      const ev = req.postDataJSON();
      state.eventUpdates.push({ calId, evId, ev });
      cal.events.set(evId, ev);
      await route.fulfill({ status: 200, json: ev });
      return;
    }

    if (method === 'DELETE' && segments.length === 4 && segments[2] === 'events') {
      const evId = decodeURIComponent(segments[3]);
      state.eventDeletes.push({ calId, evId });
      cal.events.delete(evId);
      await route.fulfill({ status: 204, body: '' });
      return;
    }

    await route.fulfill({ status: 400, json: { error: { code: 400 } } });
  });

  return state;
}

test('Google Calendar direct sync creates dedicated calendar, updates without duplicating on re-click, keeps token out of storage, and preserves .ICS export (T-272)', async ({
  page
}) => {
  const trip = {
    id: 't272-sync',
    title: 'Saigon 2 Days',
    days: 2,
    member_count: 2,
    budget: 3000000,
    status: 'generated',
    transport_mode: 'grab_bike',
    travel_date: TRAVEL_DATE,
    start_location: '888 Secret Home Alley, District 3',
    start_lat: 10.78111,
    start_lng: 106.68999
  };

  await stubTripPageDependencies(page, trip);
  await page.route('https://accounts.google.com/gsi/client**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/javascript; charset=utf-8',
      body: buildMockGsiScript({ mode: 'grant', delayMs: 20 })
    })
  );
  const gcalApi = await installMockGoogleCalendarApi(page);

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
  await expect(dialog).toContainText(TRAVEL_DATE);

  // Legacy import link is gone; modal has exact 3 action buttons (PDF, Google Calendar, Apple/other .ICS).
  await expect(dialog.getByRole('link', { name: /Download \.ICS & open Google Calendar/i })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Save as PDF / Print' })).toBeVisible();
  const addGoogleBtn = dialog.getByRole('button', { name: 'Add to Google Calendar' });
  await expect(addGoogleBtn).toBeEnabled();
  await expect(dialog.getByRole('button', { name: ICS_BTN_NAME })).toBeVisible();

  // 1. Click "Add to Google Calendar" -> creates 1 dedicated calendar + 2 events, hides home address.
  await addGoogleBtn.click();
  await expect(dialog.getByRole('status')).toContainText('Added your trip to Google Calendar.');
  await expect(dialog.getByRole('link', { name: 'Open Google Calendar' })).toHaveAttribute(
    'href',
    'https://calendar.google.com/calendar/r/day/2026/12/10'
  );

  expect(gcalApi.calendarCreates.length).toBe(1);
  expect(gcalApi.calendarCreates[0].body).toEqual({
    summary: 'Saigon 2 Days',
    timeZone: 'Asia/Ho_Chi_Minh'
  });
  expect(gcalApi.eventInserts.length).toBe(2);
  const allPayloadsJson = JSON.stringify({
    calendars: gcalApi.calendarCreates,
    events: gcalApi.eventInserts
  });
  expect(allPayloadsJson).not.toContain('888 Secret Home Alley');
  expect(allPayloadsJson).not.toContain('10.78111');
  expect(allPayloadsJson).not.toContain('106.68999');

  const oauthLog = await page.evaluate(() => window.__gcalOAuthLog);
  expect(oauthLog[0]).toEqual({
    step: 'init',
    scope: 'https://www.googleapis.com/auth/calendar.app.created',
    include_granted_scopes: false
  });

  // Token must never be written to localStorage or sessionStorage.
  const storageDump = await page.evaluate(() => {
    const entries = [];
    for (const store of [localStorage, sessionStorage]) {
      for (let i = 0; i < store.length; i += 1) {
        const k = store.key(i);
        entries.push(`${k}=${store.getItem(k)}`);
      }
    }
    return entries.join('\n');
  });
  expect(storageDump).not.toContain('ya29.');
  expect(storageDump).toContain('e2e-cal-1');

  // 2. Button now reads "Update Google Calendar"; clicking again updates events without creating a 2nd calendar.
  const updateGoogleBtn = dialog.getByRole('button', { name: 'Update Google Calendar' });
  await expect(updateGoogleBtn).toBeVisible();
  await updateGoogleBtn.click();
  await expect(dialog.getByRole('status')).toContainText('Updated your trip in Google Calendar.');
  expect(gcalApi.calendarCreates.length).toBe(1);
  expect(gcalApi.eventInserts.length).toBe(2);
  expect(gcalApi.eventUpdates.length).toBe(2);

  // 3. Direct .ICS download for Apple Calendar & other apps still works against real backend.
  const [icsDownload] = await Promise.all([
    page.waitForEvent('download'),
    dialog.getByRole('button', { name: ICS_BTN_NAME }).click()
  ]);
  const icsContent = await readFile(await icsDownload.path(), 'utf8');
  expect(exportPayloads.length).toBe(1);
  expect(exportPayloads[0].start_date).toBe(TRAVEL_DATE);
  expect(icsContent).toContain(`DTSTART;TZID=Asia/Ho_Chi_Minh:${TRAVEL_DATE.replace(/-/g, '')}T083000`);
  expect(icsContent).toContain(`DTSTART;TZID=Asia/Ho_Chi_Minh:${DAY2_DATE.replace(/-/g, '')}T093000`);
  await expect(dialog.getByRole('status')).toContainText('.ICS file downloaded');

  // 4. If .ICS download fails, show error alert and never claim success.
  await page.evaluate(() => {
    URL.createObjectURL = () => {
      throw new Error('simulated blob failure');
    };
  });
  await dialog.getByRole('button', { name: ICS_BTN_NAME }).click();
  await expect(dialog.getByRole('alert')).toContainText('Could not export the .ICS file');
  await expect(dialog.getByRole('status')).toHaveCount(0);
});

test('Closing Google popup shows calm non-error notice, and double-clicking never runs sync twice (T-272)', async ({
  page
}) => {
  const trip = {
    id: 't272-cancel-dbl',
    title: 'Saigon Solo Day',
    days: 1,
    member_count: 1,
    budget: 1200000,
    status: 'generated',
    transport_mode: 'grab_bike',
    travel_date: null
  };

  await stubTripPageDependencies(page, trip, [BASE_STOPS[0]]);
  await page.route('https://accounts.google.com/gsi/client**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/javascript; charset=utf-8',
      body: buildMockGsiScript({ mode: 'popup_closed', delayMs: 60 })
    })
  );
  const gcalApi = await installMockGoogleCalendarApi(page);

  await page.goto(`/trip/${trip.id}`, { waitUntil: 'load' });
  await expect(page.locator('#stop-1-1')).toBeVisible();

  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Export', exact: true });
  await expect(dialog).toContainText('No travel date selected; the calendar starts tomorrow.');

  const addBtn = dialog.getByRole('button', { name: 'Add to Google Calendar' });
  await expect(addBtn).toBeEnabled();

  // 1. User closes Google popup -> neutral status (NOT red role="alert"), zero API calls.
  await addBtn.click();
  await expect(dialog.getByRole('status')).toContainText(
    'Cancelled — nothing was added to Google Calendar.'
  );
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  expect(gcalApi.calendarCreates.length).toBe(0);

  // 2. Switch mock to grant and fire rapid double click -> only ONE OAuth request & ONE calendar created.
  await page.evaluate(() => {
    window.__gcalOAuthLog = [];
    window.__gcalNextOAuthMode = 'grant';
  });
  await addBtn.dblclick();
  await expect(dialog.getByRole('status')).toContainText('Added your trip to Google Calendar.');

  const requestCount = await page.evaluate(
    () => window.__gcalOAuthLog.filter((entry) => entry.step === 'request').length
  );
  expect(requestCount).toBe(1);
  expect(gcalApi.calendarCreates.length).toBe(1);
  expect(gcalApi.eventInserts.length).toBe(1);
});

test('Inside Zalo in-app browser, clicking Add to Google Calendar closes Export first and opens Safari guide without stacking dialogs (T-272)', async ({
  browser
}) => {
  const trip = {
    id: 't272-zalo',
    title: 'Saigon Zalo Share',
    days: 1,
    member_count: 2,
    budget: 1500000,
    status: 'generated',
    transport_mode: 'grab_bike',
    travel_date: TRAVEL_DATE
  };

  const zaloContext = await browser.newContext({
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Zalo/24.06.01'
  });
  await zaloContext.addInitScript(() => {
    localStorage.setItem('hcmc_skip:welcome_auth', JSON.stringify({ forever: true }));
    localStorage.setItem('hcmc_lang', 'en');
  });

  try {
    const page = await zaloContext.newPage();
    await stubTripPageDependencies(page, trip, [BASE_STOPS[0]]);

    let googleNetworkHits = 0;
    await page.route('https://accounts.google.com/**', (route) => {
      googleNetworkHits += 1;
      return route.fulfill({ status: 200, contentType: 'application/javascript', body: '' });
    });

    await page.goto(`/trip/${trip.id}`, { waitUntil: 'load' });
    await expect(page.locator('#stop-1-1')).toBeVisible();

    await page.getByRole('button', { name: 'Export', exact: true }).click();
    const exportDialog = page.getByRole('dialog', { name: 'Export', exact: true });
    await expect(exportDialog).toBeVisible();

    await exportDialog.getByRole('button', { name: 'Add to Google Calendar' }).click();

    await expect(exportDialog).toBeHidden();
    const helpDialog = page.getByRole('dialog', {
      name: 'Open in browser to add to Google Calendar'
    });
    await expect(helpDialog).toBeVisible();
    await expect(helpDialog).toContainText('Zalo');
    await expect(helpDialog).toContainText('Safari');
    await expect(page.getByRole('dialog')).toHaveCount(1);
    expect(googleNetworkHits).toBe(0);
  } finally {
    await zaloContext.close();
  }
});

test('Google script load failure recovers on retry click, and API permission error points to .ICS download below (T-272)', async ({
  page
}) => {
  const trip = {
    id: 't272-retry-fallback',
    title: 'Saigon Resilient',
    days: 1,
    member_count: 1,
    budget: 1000000,
    status: 'generated',
    transport_mode: 'grab_bike',
    travel_date: TRAVEL_DATE
  };

  await stubTripPageDependencies(page, trip, [BASE_STOPS[0]]);

  let scriptAttempts = 0;
  await page.route('https://accounts.google.com/gsi/client**', (route) => {
    scriptAttempts += 1;
    if (scriptAttempts === 1) {
      return route.abort('failed');
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/javascript; charset=utf-8',
      body: buildMockGsiScript({ mode: 'grant', delayMs: 15 })
    });
  });

  await page.route('https://www.googleapis.com/calendar/v3/**', (route) =>
    route.fulfill({
      status: 403,
      json: {
        error: {
          code: 403,
          errors: [{ reason: 'accessNotConfigured' }],
          message: 'Google Calendar API has not been used in project before or it is disabled.'
        }
      }
    })
  );

  await page.goto(`/trip/${trip.id}`, { waitUntil: 'load' });
  await expect(page.locator('#stop-1-1')).toBeVisible();

  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Export', exact: true });
  const addBtn = dialog.getByRole('button', { name: 'Add to Google Calendar' });

  // First script fetch failed, so button re-enables to let the user retry.
  await expect(addBtn).toBeEnabled();
  expect(scriptAttempts).toBe(1);

  // Clicking retries loading the Google script, obtains token, hits 403 accessNotConfigured,
  // and directs the user to the .ICS download button right below.
  await addBtn.click();
  await expect(dialog.getByRole('alert')).toContainText('use the .ICS download button below');
  expect(scriptAttempts).toBe(2);
  await expect(dialog.getByRole('button', { name: ICS_BTN_NAME })).toBeEnabled();
});

