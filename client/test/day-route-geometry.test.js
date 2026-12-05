import assert from 'node:assert/strict';
import test from 'node:test';
import snapshot from '../src/data/landingRouteGeometry.json' with { type: 'json' };
import { buildSampleDayRoute, projectCatalogMap, routeLineKm } from '../src/lib/landingData.js';
import { translations } from '../src/i18n/translations.js';
import zh from '../src/i18n/locales/zh.js';
import ko from '../src/i18n/locales/ko.js';
import ja from '../src/i18n/locales/ja.js';
import {
  buildRouteTrack, computeRouteProgressState, geographicRoute, projectRoute, routeVehiclePose, shortestTurn
} from '../src/components/landing/dayRouteMapLogic.js';

const project = (lat, lng) => ({ x: lng * 3, y: lat * 2 });
const points = (...xy) => xy.map(([x, y]) => ({ x, y }));

test('shipped geometry follows six streets with bends, anchored at all seven real demo pins', () => {
  const { stops } = buildSampleDayRoute();
  assert.deepEqual(snapshot.stops, stops.map(s => [s.longitude, s.latitude]));
  assert.equal(snapshot.legs.length, 6);
  const map = projectCatalogMap([], stops);
  const lines = projectRoute(geographicRoute(stops, snapshot), map.project);
  const track = buildRouteTrack(lines);
  lines.forEach((line, i) => {
    const [start, end] = [line[0], line.at(-1)];
    assert.deepEqual({ ...start, index: i }, map.pins[i]);
    assert.deepEqual({ ...end, index: i + 1 }, map.pins[i + 1]);
    assert.ok(snapshot.legs[i].length > 2);
    const length = track.lenAt[i + 1] - track.lenAt[i];
    assert.ok(length > Math.hypot(end.x - start.x, end.y - start.y) + 1, 'street must depart from chord');
  });
});

test('projection includes each snapped endpoint and intermediate vertex in GeoJSON order', () => {
  const stops = [{ latitude: 10, longitude: 106 }, { latitude: 11, longitude: 107 }];
  const geometry = { stops: [[106, 10], [107, 11]], legs: [[[106.001, 10], [106.5, 10.2], [107, 10.999]]] };
  const lines = projectRoute(geographicRoute(stops, geometry), project);
  assert.deepEqual(lines[0], [project(10, 106), project(10, 106.001), project(10.2, 106.5),
    project(10.999, 107), project(11, 107)]);
});

test('drift at either endpoint above 60 m falls back only on adjacent legs, 59 m retains streets', () => {
  const original = [[106, 10], [106.01, 10], [106.02, 10], [106.03, 10]];
  const geometry = { stops: original, legs: original.slice(1).map(([lng, lat]) => [[lng - 0.005, lat]]) };
  for (const [metres, counts] of [[59, [3, 3, 3]], [61, [2, 2, 3]]]) {
    const stops = original.map(([longitude, lat], i) => ({ longitude, latitude: lat + (i === 1 ? metres / 111195 : 0) }));
    const lines = geographicRoute(stops, geometry);
    assert.deepEqual(lines.map(line => line.length), counts);
    assert.deepEqual(lines[0].at(-1), [stops[1].longitude, stops[1].latitude]);
  }
});

test('lenAt follows every segment, skips duplicate vertices and places the arrow on its local tangent', () => {
  const track = buildRouteTrack([points([0, 0], [3, 0], [3, 0], [3, 10]), points([3, 10], [7, 10])]);
  assert.deepEqual(track.lenAt, [0, 13, 17]);
  assert.deepEqual(track.legs[0].arrow, { x: 3, y: 3.5, angle: 90 });
  const turn = track.phases.find(p => p.kind === 'turn');
  for (const t of [0, 0.25, 0.5, 0.75, 1]) {
    const pose = routeVehiclePose(track, turn.begin + turn.cost * t);
    assert.deepEqual([pose.x, pose.y, pose.drawnLength], [3, 0, 3]);
    assert.ok(Math.abs(pose.angle - 90 * t * t * (3 - 2 * t)) < 1e-8);
  }
});

test('a stop turns via the shortest arc across ±180° and activates the card throughout the dwell', () => {
  const track = buildRouteTrack([points([20, 0], [10, 1]), points([10, 1], [0, 0])]);
  const turn = track.phases.find(p => p.kind === 'turn');
  assert.ok(turn.delta > 0 && turn.delta < 25);
  assert.equal(shortestTurn(175, -175), 10);
  assert.equal(shortestTurn(-175, 175), -10);
  for (const t of [0.1, 0.5, 0.9]) {
    const state = computeRouteProgressState(track, 0.04 + 0.9 * (turn.begin + turn.cost * t) / track.duration);
    assert.deepEqual([state.x, state.y, state.activeIdx], [10, 1, 1]);
    assert.ok(Math.abs(shortestTurn(180, state.angle)) < 6);
  }
});

test('small street bends interpolate the heading while moving in both scroll directions', () => {
  const track = buildRouteTrack([points([20, 0], [10, 1], [0, 0])]);
  assert.deepEqual(track.phases.map(phase => phase.kind), ['drive', 'drive']);
  const at = track.phases[1].begin;
  const poses = [-0.3, 0, 0.3].map(offset => routeVehiclePose(track, at + offset));
  assert.ok(poses[0].x > poses[1].x && poses[1].x > poses[2].x);
  assert.ok(Math.abs(shortestTurn(poses[1].angle, 180)) < 1e-8);
  assert.ok(shortestTurn(poses[0].angle, poses[2].angle) > 0);
  assert.deepEqual(poses[0], routeVehiclePose(track, at - 0.3));
});


// Independent great-circle length of the whole drawn route: pin → snapped street → pin per leg.
function polylineKm(stops) {
  const rad = d => d * Math.PI / 180;
  let km = 0;
  snapshot.legs.forEach((leg, i) => {
    const line = [snapshot.stops[i], ...leg, snapshot.stops[i + 1]];
    for (let j = 1; j < line.length; j++) {
      const [[lng1, lat1], [lng2, lat2]] = [line[j - 1], line[j]];
      const a = Math.sin(rad(lat2 - lat1) / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lng2 - lng1) / 2) ** 2;
      km += 2 * 6371 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    }
  });
  assert.equal(snapshot.legs.length, stops.length - 1);
  return km;
}

test('demo km and fares follow the drawn street route, not the chord between pins (T-121b)', () => {
  const route = buildSampleDayRoute();
  const expected = polylineKm(route.stops);
  assert.ok(Math.abs(route.totalKm - expected) <= 0.1, `totalKm ${route.totalKm} vs polyline ${expected}`);
  assert.ok(Math.abs(route.stops.at(-1).cumKm - expected) <= 0.1);
  const chord = route.stops.slice(1).reduce((sum, s, i) => sum + routeLineKm([
    [route.stops[i].longitude, route.stops[i].latitude], [s.longitude, s.latitude]
  ]) / 1.3, 0);
  assert.ok(route.totalKm > chord + 3, 'street route must be clearly longer than straight lines');
});

test('a leg that lost its street geometry falls back to the app estimate (chord × 1.3)', () => {
  const line = [[106.70, 10.77], [106.71, 10.77]];
  const chord = routeLineKm([...line.slice(0, 1), [106.705, 10.77], ...line.slice(1)]);
  assert.ok(Math.abs(routeLineKm(line) - chord * 1.3) < 1e-9);
});

test('mapStats and finePrint no longer claim straight-line distance in any language', () => {
  const banned = /straight-line|straight line|chim bay|đường thẳng|直线|직선|直線/i;
  const dicts = { vi: translations.vi, en: translations.en, zh, ko, ja };
  for (const [lang, dict] of Object.entries(dicts)) {
    for (const key of ['landing.day.mapStats', 'landing.day.finePrint']) {
      assert.ok(dict[key], `${lang} ${key} missing`);
      assert.doesNotMatch(dict[key], banned, `${lang} ${key}`);
    }
    assert.match(dict['landing.day.mapStats'], /\{count\}.*\{km\}/);
  }
});
