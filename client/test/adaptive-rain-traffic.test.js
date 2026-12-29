import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { googleMapsDirectionsUrl } from '../src/lib/externalApps.js';
import {
  isRushHourStop,
  resolveEffectiveGoogleMapsMode,
  selectRushTargetLeg
} from '../src/lib/itineraryAdaptive.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('resolveEffectiveGoogleMapsMode switches grab_bike to driving when rain mode is active', () => {
  const rainModeMode = resolveEffectiveGoogleMapsMode({
    tripMode: 'grab_bike',
    legMode: 'grab_bike',
    rainMode: true,
    visited: false
  });
  assert.equal(rainModeMode, 'grab_car');
  const url = googleMapsDirectionsUrl({
    lat: 10.77,
    lng: 106.69,
    origin: { lat: 10.76, lng: 106.68 },
    transportMode: rainModeMode
  });
  assert.ok(url.includes('travelmode=driving'), `Expected travelmode=driving, got ${url}`);

  assert.equal(
    resolveEffectiveGoogleMapsMode({ tripMode: 'grab_bike', legMode: 'self_drive', rainMode: true }),
    'self_drive'
  );
  assert.equal(
    resolveEffectiveGoogleMapsMode({ tripMode: 'grab_bike', legMode: 'public', rainMode: true }),
    'public'
  );
  assert.equal(
    resolveEffectiveGoogleMapsMode({ tripMode: 'grab_bike', legMode: 'grab_bike', rainMode: true, visited: true }),
    'grab_bike'
  );
  assert.equal(
    resolveEffectiveGoogleMapsMode({ tripMode: 'walk', legMode: 'walk', rainMode: true }),
    'grab_car'
  );
  // LiveCompanionView uses legMode + rainMode rather than letting stale trip.transport_mode override
  assert.equal(
    resolveEffectiveGoogleMapsMode({ tripMode: 'grab_bike', legMode: 'grab_car', rainMode: true }),
    'grab_car'
  );
});

test('selectRushTargetLeg avoids false warnings outside 17:00-19:00 and distinguishes same vs cross district', () => {
  const middayQ1Day = [
    { place_id: 'a', place_name: 'Stop A', district: 'Quận 1', order_index: 1, start_time: '09:00', end_time: '11:00' },
    { place_id: 'b', place_name: 'Stop B', district: 'Quận 1', order_index: 2, start_time: '11:30', end_time: '12:45' },
    { place_id: 'c', place_name: 'Cafe Chiều', category: 'cafe', district: 'Quận 1', order_index: 3, start_time: '13:00', end_time: '13:40' }
  ];
  assert.equal(selectRushTargetLeg(middayQ1Day), null);

  const mixedDay = [
    ...middayQ1Day,
    { place_id: 'd', place_name: 'Cafe 17h', category: 'cafe', district: 'Quận 1', order_index: 4, start_time: '17:15', end_time: '18:00' },
    { place_id: 'e', place_name: 'Quán tối Q3', category: 'food', district: 'Quận 3', order_index: 5, start_time: '18:15', end_time: '19:30' }
  ];
  const cross = selectRushTargetLeg(mixedDay);
  assert.ok(cross);
  assert.equal(cross.targetStop.place_id, 'e');
  assert.equal(cross.isCrossDistrict, true);

  const sameDistrictEvening = [
    middayQ1Day[0],
    { place_id: 'd', place_name: 'Cafe 17h', category: 'cafe', district: 'Quận 1', order_index: 2, start_time: '17:30', end_time: '18:30' }
  ];
  const same = selectRushTargetLeg(sameDistrictEvening);
  assert.ok(same);
  assert.equal(same.isCrossDistrict, false);

  // Stop starting before 17:00 (e.g. 16:00-17:30) does not trigger a false rush-hour warning
  assert.equal(isRushHourStop({ time_slot: '16:00 - 17:30' }), false);
  assert.equal(isRushHourStop({ time_slot: '17:15 - 18:30' }), true);
});

test('LiveCompanionView & ItineraryPanel wire adaptive rush-hour guards and empty rain state', () => {
  const liveSrc = fs.readFileSync(path.join(ROOT, 'src/components/companion/LiveCompanionView.jsx'), 'utf8');
  assert.match(liveSrc, /resolveEffectiveGoogleMapsMode/);

  const panelSrc = fs.readFileSync(path.join(ROOT, 'src/components/itinerary/ItineraryPanel.jsx'), 'utf8');
  assert.match(panelSrc, /disabled=\{allDayVisited \|\| !hasUnvisitedTransitLeg \|\| !rushTargetLeg \|\| adaptiveBusy\}/);
  assert.match(panelSrc, /itinerary\.rain\.noAlternatives/);
});
