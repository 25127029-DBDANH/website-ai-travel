// T-069d: Live companion wiring for arrival check + trip reminders.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { translations } from '../src/i18n/translations.js';

const readSrc = (rel) => readFileSync(new URL(`../src/${rel}`, import.meta.url), 'utf8');

test('LiveCompanionView mounts CompanionAlerts with the day items and the real visited toggle', () => {
  const live = readSrc('components/companion/LiveCompanionView.jsx');
  assert.match(
    live,
    /<CompanionAlerts dayItems=\{dayItems\} onToggleVisited=\{onToggleVisited\} \/>/
  );
});

test('CompanionAlerts publishes through pushLocal and never sends coordinates anywhere', () => {
  const src = readSrc('components/companion/CompanionAlerts.jsx');
  assert.match(src, /useArrivalCheck\(\{ enabled, target, onNotify, lang \}\)/);
  assert.match(src, /onNotify=\{pushLocal\}/);
  // T-264: the reminders moved to the trip page (TripReminders.jsx) so they run on every tab.
  assert.equal(src.includes('useTripReminders'), false);
  const reminders = readSrc('components/companion/TripReminders.jsx');
  assert.match(reminders, /enabled: Boolean\(travelDate\) && prefs\.tripReminders/);
  assert.match(reminders, /onNotify: pushLocal, lang, leadMinutes: prefs\.reminderLeadMinutes, timeFormat: prefs\.timeFormat/);
  // Arrival action reuses the same handler as the itinerary checkbox.
  assert.match(src, /onToggleVisited\?\.\(target\)/);
  for (const forbidden of ['lib/api', 'fetch(', 'console.', 'localStorage', 'sessionStorage']) {
    assert.equal(src.includes(forbidden), false, `CompanionAlerts must not use ${forbidden}`);
  }
  assert.equal(src.includes('transition-all'), false);
});

test('geo copy exists in both languages and states the privacy promise', () => {
  const keys = Object.keys(translations.en).filter((key) => key.startsWith('notify.geo.'));
  assert.ok(keys.length >= 10);
  for (const key of keys) assert.ok(translations.vi[key], `missing vi ${key}`);
  assert.equal(translations.vi['notify.geo.privacy'], 'Vị trí chỉ dùng trên máy bạn, không gửi lên máy chủ.');
  assert.equal(translations.vi['notify.geo.enable'], 'Bật định vị');
});
