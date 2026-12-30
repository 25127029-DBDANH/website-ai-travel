import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
  clear: () => store.clear()
};

const { downloadIcsFile, generateIcsContent, setUseBackend } = await import('../src/lib/api.js');

function installDownloadDomStub(t) {
  const clicks = [];
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const previousCreateObjectURL = URL.createObjectURL;
  const previousRevokeObjectURL = URL.revokeObjectURL;

  URL.createObjectURL = () => 'blob:test-ics';
  URL.revokeObjectURL = () => {};

  const fakeAnchor = {
    href: '',
    attrs: {},
    setAttribute(name, value) {
      this.attrs[name] = value;
    },
    click() {
      clicks.push({ href: this.href, download: this.attrs.download });
    }
  };

  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      createElement: () => fakeAnchor,
      body: {
        appendChild: () => {},
        removeChild: () => {}
      }
    }
  });

  t.after(() => {
    URL.createObjectURL = previousCreateObjectURL;
    URL.revokeObjectURL = previousRevokeObjectURL;
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument);
    else delete globalThis.document;
  });

  return clicks;
}

const SAMPLE_ITEMS = [
  {
    day_number: 1,
    order_index: 1,
    place_name: 'Dinh Độc Lập',
    start_time: '08:30',
    end_time: '10:00',
    address: '135 Nam Kỳ Khởi Nghĩa, Quận 1',
    estimated_cost: 40000,
    is_indoor: true
  },
  {
    day_number: 2,
    order_index: 1,
    place_name: 'Chợ Bến Thành',
    start_time: '09:00',
    end_time: '10:30',
    address: 'Quận 1',
    estimated_cost: 0,
    is_indoor: true
  }
];

test('downloadIcsFile sends start_date = trip.travel_date in POST /api/v1/calendar/export-ics (T-215 #3)', async (t) => {
  setUseBackend(true);
  const clicks = installDownloadDomStub(t);
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push({ url, method: options?.method, body: options?.body ? JSON.parse(options.body) : null });
    return {
      ok: true,
      text: async () => 'BEGIN:VCALENDAR\r\nDTSTART;TZID=Asia/Ho_Chi_Minh:20261210T083000\r\nEND:VCALENDAR\r\n'
    };
  });

  const result = await downloadIcsFile(
    { id: 'trip-219', title: 'Sài Gòn 2N1Đ', travel_date: '2026-12-10' },
    SAMPLE_ITEMS
  );

  assert.equal(result.source, 'backend');
  assert.equal(requests.length, 1);
  assert.match(requests[0].url, /\/api\/v1\/calendar\/export-ics$/);
  assert.equal(requests[0].method, 'POST');
  assert.equal(requests[0].body.start_date, '2026-12-10');
  assert.equal(clicks.length, 1);
  assert.equal(clicks[0].download, 'lich-trinh-saigon-trip-219.ics');
});

test('downloadIcsFile passes start_date query param on GET /api/v1/calendar/ics/:id when items empty', async (t) => {
  setUseBackend(true);
  installDownloadDomStub(t);
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push({ url, method: options?.method });
    return {
      ok: true,
      text: async () => 'BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n'
    };
  });

  const result = await downloadIcsFile(
    { id: 'trip-empty', title: 'Sài Gòn', travel_date: '2026-12-10' },
    []
  );

  assert.equal(result.source, 'backend');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].method, 'GET');
  assert.match(requests[0].url, /\/api\/v1\/calendar\/ics\/trip-empty\?start_date=2026-12-10$/);
});

test('downloadIcsFile omits start_date when trip has no valid travel_date', async (t) => {
  setUseBackend(true);
  installDownloadDomStub(t);
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push({ url, body: options?.body ? JSON.parse(options.body) : null });
    return {
      ok: true,
      text: async () => 'BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n'
    };
  });

  await downloadIcsFile({ id: 'trip-nodate', title: 'Sài Gòn', travel_date: null }, SAMPLE_ITEMS);
  await downloadIcsFile({ id: 'trip-baddate', title: 'Sài Gòn', travel_date: '2026-02-30' }, SAMPLE_ITEMS);

  assert.equal(requests.length, 2);
  assert.equal('start_date' in requests[0].body, false);
  assert.equal('start_date' in requests[1].body, false);
});

test('generateIcsContent (local/no-backend branch) anchors Day 1 to trip.travel_date and shifts Day 2+ (T-215 #3)', () => {
  const ics = generateIcsContent(
    { id: 'trip-local', title: 'Sài Gòn 2N1Đ', travel_date: '2026-12-10' },
    SAMPLE_ITEMS
  );

  assert.match(ics, /DTSTART(?:;TZID=Asia\/Ho_Chi_Minh)?:20261210T083000/);
  assert.match(ics, /DTEND(?:;TZID=Asia\/Ho_Chi_Minh)?:20261210T100000/);
  assert.match(ics, /DTSTART(?:;TZID=Asia\/Ho_Chi_Minh)?:20261211T090000/);
});

test('generateIcsContent falls back to tomorrow when trip has no valid travel_date', () => {
  const now = new Date();
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const pad = (n) => String(n).padStart(2, '0');
  const expectedDay1 = `${tomorrow.getFullYear()}${pad(tomorrow.getMonth() + 1)}${pad(tomorrow.getDate())}`;

  const ics = generateIcsContent({ id: 'trip-nodate', title: 'Sài Gòn' }, [SAMPLE_ITEMS[0]]);
  assert.match(ics, new RegExp(`DTSTART(?:;TZID=Asia\\/Ho_Chi_Minh)?:${expectedDay1}T083000`));
});

test('ItineraryPanel Export modal uses direct Google Calendar sync and removes legacy import-page redirect (T-272)', () => {
  const src = readFileSync(
    new URL('../src/components/itinerary/ItineraryPanel.jsx', import.meta.url),
    'utf8'
  );

  assert.doesNotMatch(src, /GOOGLE_CALENDAR_IMPORT_URL/);
  assert.doesNotMatch(src, /handleGoogleCalendarImport/);
  assert.doesNotMatch(src, /calendar\/r\/settings\/export/);
  assert.match(src, /import\('\.\.\/\.\.\/lib\/googleCalendar\.js'\)/);
  assert.match(src, /calendarNoDateNotice/);
  assert.doesNotMatch(
    src,
    /setTimeout\(\(\) => setShowCalendarModal\(false\), 2000\)/,
    'Google Calendar button must not fake success with a no-op setTimeout'
  );
});
