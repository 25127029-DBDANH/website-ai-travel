import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { readVehiclePreference, saveVehiclePreference, VEHICLE_KEY } from '../src/components/landing/dayRouteMapLogic.js';
import { translations } from '../src/i18n/translations.js';
import { TILE_PROVIDER_STORAGE_KEY, USER_TILE_PROVIDER_STORAGE_KEY } from '../src/lib/mapTiles.js';
import {
  clearDeviceData,
  defaults,
  formatClockTime,
  normalize,
  PREFERENCE_GROUP_DEFAULTS,
  PREFS_KEY,
  readPreferences,
  writePreferences
} from '../src/lib/preferences.js';
import * as tripFormLogic from '../src/lib/tripFormLogic.js';
import { buildAiRequest, defaultTripForm } from '../src/lib/tripFormLogic.js';
import { parseDraft, serializeDraft } from '../src/lib/tripWizardLogic.js';

function storage() {
  const entries = new Map();
  return {
    get length() { return entries.size; },
    key: (i) => [...entries.keys()][i],
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, value),
    removeItem: (key) => entries.delete(key)
  };
}

test('safe defaults for missing, malformed and unavailable storage without fontSize, reducedMotion, or defaultVehicle', () => {
  const local = storage();
  assert.equal('fontSize' in defaults, false);
  assert.equal('reducedMotion' in defaults, false);
  assert.equal('defaultVehicle' in defaults, false);

  assert.deepEqual(readPreferences(local), defaults);
  local.setItem(PREFS_KEY, '{');
  assert.deepEqual(readPreferences(local), defaults);
  const denied = { getItem() { throw Error(); }, setItem() { throw Error(); } };
  assert.deepEqual(readPreferences(denied), defaults);
  assert.doesNotThrow(() => writePreferences(defaults, denied));
});

test('persists supported values while homepage route vehicle remains safely readable from localStorage', () => {
  const local = storage();
  const value = {
    ...defaults,
    timeFormat: '12h',
    landingMarquee: false,
    landingHeroAutoRotate: false,
    tripReminders: false,
    reminderLeadMinutes: 30,
    mapTileProvider: 'osmfr',
    landingBgOpacity: 25,
    landingBgBlur: 20
  };
  writePreferences(value, local);
  saveVehiclePreference('suv', local);
  assert.deepEqual(readPreferences(local), {
    ...value,
    landingBgOpacity: 40,
    landingBgBlur: 12
  });
  assert.equal(readVehiclePreference(local), 'suv');
  assert.equal(readVehiclePreference(storage()), 'scooter');
});

test('normalize() validates supported keys, rejects garbage, and ignores legacy fontSize, reducedMotion, defaultVehicle, and trip keys', () => {
  const valid = normalize({
    fontSize: 'sm',
    reducedMotion: 'on',
    defaultVehicle: 'suv',
    timeFormat: '12h',
    landingBgOpacity: 73,
    landingBgBlur: 6.4,
    landingMarquee: false,
    landingHeroAutoRotate: false,
    tripReminders: false,
    reminderLeadMinutes: '5',
    arrivalCheckDefault: true,
    mapTileProvider: 'esri'
  });
  assert.equal('fontSize' in valid, false);
  assert.equal('reducedMotion' in valid, false);
  assert.equal('defaultVehicle' in valid, false);
  assert.equal(valid.timeFormat, '12h');
  assert.equal(valid.landingBgOpacity, 75);
  assert.equal(valid.landingBgBlur, 6);
  assert.equal(valid.landingMarquee, false);
  assert.equal(valid.landingHeroAutoRotate, false);
  assert.equal(valid.tripReminders, false);
  assert.equal(valid.reminderLeadMinutes, 5);
  assert.equal(valid.arrivalCheckDefault, true);
  assert.equal(valid.mapTileProvider, 'esri');

  const garbage = normalize({
    fontSize: 'xl',
    reducedMotion: 'maybe',
    timeFormat: '99h',
    landingBgOpacity: Number.NaN,
    landingBgBlur: -9,
    landingMarquee: 'no',
    landingHeroAutoRotate: 0,
    tripReminders: null,
    reminderLeadMinutes: 10,
    arrivalCheckDefault: 'yes',
    mapTileProvider: 'cartocdn'
  });
  assert.deepEqual(garbage, defaults);

  // Legacy localStorage payloads carrying removed fontSize, reducedMotion, defaultVehicle, or trip keys are ignored cleanly.
  const local = storage();
  local.setItem(
    PREFS_KEY,
    JSON.stringify({
      fontSize: 'lg',
      reducedMotion: 'on',
      defaultVehicle: 'sedan',
      defaultPace: 'relaxed',
      defaultBudgetPerPerson: 2_000_000,
      defaultStartTime: '09:00',
      defaultStayArea: 'd3'
    })
  );
  const migrated = readPreferences(local);
  assert.deepEqual(migrated, defaults);
  assert.equal('fontSize' in migrated, false);
  assert.equal('reducedMotion' in migrated, false);
  assert.equal('defaultVehicle' in migrated, false);
  assert.equal('defaultPace' in migrated, false);
});

test('formatClockTime handles 24h, 12h, ranges, midnight/noon, and non-time strings', () => {
  assert.equal(formatClockTime('14:30', '24h'), '14:30');
  assert.equal(formatClockTime('14:30', '12h'), '2:30 PM');
  assert.equal(formatClockTime('00:00', '12h'), '12:00 AM');
  assert.equal(formatClockTime('00:45', '12h'), '12:45 AM');
  assert.equal(formatClockTime('12:00', '12h'), '12:00 PM');
  assert.equal(formatClockTime('08:30 - 10:15', '12h'), '8:30 AM - 10:15 AM');
  assert.equal(formatClockTime('08:30 – 19:45', '12h'), '8:30 AM – 7:45 PM');
  assert.equal(formatClockTime('08:30 - 10:15', '24h'), '08:30 - 10:15');
  assert.equal(formatClockTime('25:00', '12h'), '25:00');
  assert.equal(formatClockTime('Linh hoạt', '12h'), 'Linh hoạt');
  assert.equal(formatClockTime('', '12h'), '');
  assert.equal(formatClockTime(null, '12h'), '');
});

test('TripForm uses original baseline defaults (decoupled from quick settings) and preserves saved drafts', () => {
  assert.equal('tripFormFromPreferences' in tripFormLogic, false);
  const tripFormSrc = readFileSync(new URL('../src/components/TripForm.jsx', import.meta.url), 'utf8');
  assert.equal(tripFormSrc.includes('tripFormFromPreferences'), false);
  assert.equal(tripFormSrc.includes('usePreferences'), false);
  assert.ok(tripFormSrc.includes('defaultTripForm()'));

  const form = defaultTripForm();
  assert.equal(form.start_location, 'Quận 1, TP. Hồ Chí Minh');
  assert.equal(form.days, 3);
  assert.equal(form.group_size, 1);
  assert.equal('budget_preset' in form, false);
  assert.equal(form.budget, 3_000_000);
  // T-207: nhịp độ không còn trong form; "Lịch từng buổi" bắt đầu bằng gợi ý điền sẵn.
  assert.equal('pace_override' in form, false);
  assert.equal(form.activity_slots_custom, false);
  assert.equal(form.day_start, '');
  assert.equal(form.day_end, '');

  const aiReq = buildAiRequest(form);
  assert.equal(aiReq.pace, 'moderate');
  assert.equal(aiReq.day_start, undefined);
  assert.equal(aiReq.day_end, undefined);

  const draftRaw = serializeDraft({
    form: { ...form, start_location: 'Quận 5, TP. Hồ Chí Minh', budget: 1_500_000 },
    step: 'budget',
    sentence: ''
  });
  const parsedDraft = parseDraft(draftRaw);
  assert.equal(parsedDraft.form.start_location, 'Quận 5, TP. Hồ Chí Minh');
  assert.equal(parsedDraft.form.budget, 1_500_000);
});

test('clears draft and preferences while preserving unrelated keys and restoring defaults', () => {
  const local = storage();
  const session = storage();
  for (const key of [
    PREFS_KEY,
    VEHICLE_KEY,
    USER_TILE_PROVIDER_STORAGE_KEY,
    'hcmc_skip:a',
    'hcmc_skip:b',
    'hcmc_auth_token',
    'hcmc_session_hint'
  ]) {
    local.setItem(key, 'saved');
  }
  session.setItem('saigon_guide_trip_draft_v1', 'draft');
  session.setItem(TILE_PROVIDER_STORAGE_KEY, 'osmfr');
  assert.equal(clearDeviceData(local, session), true);
  // Sign-in state survives: the pre-cookie token waiting for its upgrade and the session hint.
  assert.equal(local.length, 2);
  assert.equal(local.getItem('hcmc_auth_token'), 'saved');
  assert.equal(local.getItem('hcmc_session_hint'), 'saved');
  assert.equal(session.length, 0);
  assert.deepEqual(readPreferences(local), defaults);
});

test('QuickSettingsMenu uses LanguageSelect, omits fontSize/reducedMotion/defaultVehicle/subtitle, and cleans unused i18n keys', () => {
  const src = readFileSync(new URL('../src/components/QuickSettingsMenu.jsx', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');

  assert.ok(src.includes('forwardRef('));
  assert.ok(src.includes('<LanguageSelect'));
  assert.ok(src.includes('role="tablist"'));
  assert.ok(src.includes('aria-expanded={isExpanded}'));
  assert.ok(src.includes('aria-controls={panelId}'));
  for (const groupId of ['general', 'homepage', 'notifications', 'map', 'billing', 'privacy']) {
    assert.ok(src.includes(`id: '${groupId}'`), `Missing settings group ${groupId}`);
  }
  for (const forbidden of [
    'prefs.fontSize',
    'prefs.reducedMotion',
    'prefs.defaultVehicle',
    "q('subtitle')",
    'quick-dialog-subtitle',
    'VEHICLE_MODELS'
  ]) {
    assert.equal(src.includes(forbidden), false, `QuickSettingsMenu must not contain ${forbidden}`);
  }

  assert.equal(css.includes('data-font-size'), false, 'styles.css must not keep data-font-size overrides');
  assert.equal(css.includes('data-reduced-motion'), false, 'styles.css must not keep data-reduced-motion overrides');
  assert.ok(css.includes('prefers-reduced-motion: reduce'), 'styles.css must still honor OS prefers-reduced-motion');

  assert.deepEqual(Object.keys(PREFERENCE_GROUP_DEFAULTS), ['general', 'homepage', 'notifications', 'map']);
  assert.deepEqual(PREFERENCE_GROUP_DEFAULTS.general, { timeFormat: '24h' });
  assert.deepEqual(PREFERENCE_GROUP_DEFAULTS.map, { mapTileProvider: 'auto' });

  const removedKeys = [
    'quick.subtitle',
    'quick.font',
    'quick.sm',
    'quick.md',
    'quick.lg',
    'quick.motion',
    'quick.system',
    'quick.vehicle',
    'quick.general',
    'quick.image',
    'quick.privacy',
    'language.en',
    'language.vi',
    'quick.group.trip',
    'quick.group.tripDesc',
    'quick.trip',
    'quick.pace',
    'quick.pace.auto',
    'quick.pace.relaxed',
    'quick.pace.moderate',
    'quick.pace.packed',
    'quick.budget',
    'quick.budget.500000',
    'quick.budget.1000000',
    'quick.budget.2000000',
    'quick.startTime',
    'quick.stayArea'
  ];
  for (const lang of ['vi', 'en']) {
    assert.ok(translations[lang]['quick.group.map'], `Missing ${lang} quick.group.map`);
    for (const key of removedKeys) {
      assert.equal(key in translations[lang], false, `Unused ${lang} key must be removed: ${key}`);
    }
  }
});
