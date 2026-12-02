import assert from 'node:assert/strict';
import test from 'node:test';
import { defaults, clearDeviceData, PREFS_KEY, readPreferences, writePreferences } from '../src/lib/preferences.js';
import { saveVehiclePreference, VEHICLE_KEY } from '../src/components/landing/dayRouteMapLogic.js';

function storage() {
  const entries = new Map();
  return {
    get length() { return entries.size; },
    key: i => [...entries.keys()][i],
    getItem: key => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, value),
    removeItem: key => entries.delete(key)
  };
}
test('safe defaults for missing, malformed and unavailable storage', () => {
  const local = storage();
  const expected = { ...defaults, defaultVehicle: 'scooter' };
  assert.deepEqual(readPreferences(local), expected);
  local.setItem(PREFS_KEY, '{');
  assert.deepEqual(readPreferences(local), expected);
  const denied = { getItem() { throw Error(); }, setItem() { throw Error(); } };
  assert.deepEqual(readPreferences(denied), expected);
  assert.doesNotThrow(() => writePreferences(defaults, denied));
});
test('persists supported values and loads the route picker vehicle directly', () => {
  const local = storage();
  const value = { ...defaults, fontSize: 'lg', tripReminders: false, landingBgOpacity: 25, landingBgBlur: 20 };
  writePreferences(value, local);
  saveVehiclePreference('suv', local);
  assert.deepEqual(readPreferences(local), { ...value, landingBgOpacity: 40, landingBgBlur: 12, defaultVehicle: 'suv' });
});
test('clears draft and preferences while preserving unrelated keys and restoring defaults', () => {
  const local = storage(), session = storage();
  for (const key of [PREFS_KEY, VEHICLE_KEY, 'hcmc_skip:a', 'hcmc_skip:b', 'auth']) local.setItem(key, 'saved');
  session.setItem('saigon_guide_trip_draft_v1', 'draft');
  assert.equal(clearDeviceData(local, session), true);
  assert.equal(local.length, 1);
  assert.equal(local.getItem('auth'), 'saved');
  assert.equal(session.length, 0);
  assert.deepEqual(readPreferences(local), { ...defaults, defaultVehicle: 'scooter' });
});
