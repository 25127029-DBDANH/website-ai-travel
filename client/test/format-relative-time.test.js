import assert from 'node:assert/strict';
import test from 'node:test';
import { formatRelativeTime, parseTimestamp } from '../src/lib/format.js';

test('parseTimestamp treats naive UTC ISO strings consistently with explicit UTC and offsets', () => {
  const expected = Date.UTC(2026, 11, 8, 15, 55, 0);

  assert.equal(parseTimestamp('2026-12-08T15:55:00'), expected);
  assert.equal(parseTimestamp('2026-12-08T15:55:00.123456'), Date.UTC(2026, 11, 8, 15, 55, 0, 123));
  assert.equal(parseTimestamp('2026-12-08 15:55:00'), expected);
  assert.equal(parseTimestamp('2026-12-08T15:55:00Z'), expected);
  assert.equal(parseTimestamp('2026-12-08T22:55:00+07:00'), expected);
  assert.equal(parseTimestamp(new Date(expected)), expected);
  assert.equal(parseTimestamp(expected), expected);

  for (const invalid of [null, undefined, '', '   ', 'bad', NaN, Infinity]) {
    assert.ok(Number.isNaN(parseTimestamp(invalid)), `Expected NaN for ${String(invalid)}`);
  }
});

test('formatRelativeTime avoids +7h drift across Z, +07:00, and naive UTC timestamps', () => {
  const now = Date.UTC(2026, 11, 8, 16, 0, 0); // 2026-12-08T16:00:00Z (23:00+07:00)
  const fiveMinAgoTimestamps = [
    '2026-12-08T15:55:00Z',
    '2026-12-08T22:55:00+07:00',
    '2026-12-08T15:55:00',
    '2026-12-08T15:55:00.456789',
    '2026-12-08 15:55:00'
  ];

  const expectedVi = new Intl.RelativeTimeFormat('vi-VN', { numeric: 'auto' }).format(-5, 'minute');
  const expectedEn = new Intl.RelativeTimeFormat('en-US', { numeric: 'auto' }).format(-5, 'minute');

  for (const ts of fiveMinAgoTimestamps) {
    assert.equal(formatRelativeTime('vi', ts, now), expectedVi);
    assert.equal(formatRelativeTime('en', ts, now), expectedEn);
  }

  const justNowExpectedVi = new Intl.RelativeTimeFormat('vi-VN', { numeric: 'auto' }).format(0, 'second');
  assert.equal(formatRelativeTime('vi', '2026-12-08T15:59:40', now), justNowExpectedVi);

  for (const invalid of [null, '', 'invalid', NaN]) {
    assert.equal(formatRelativeTime('vi', invalid, now), '');
  }
});
