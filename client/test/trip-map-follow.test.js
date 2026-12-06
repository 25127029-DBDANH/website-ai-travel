import assert from 'node:assert/strict';
import test from 'node:test';
import { buildFollowTrack, timelineCursor, tripMapMode } from '../src/lib/tripMapFollow.js';
import { routeVehiclePose } from '../src/components/landing/dayRouteMapLogic.js';

const pins = [[0, 0], [10, 10], [30, 10]];
const project = ([x, y]) => ({ x, y });
const legs = [{ geometry: [[0, 1], [0, 10], [9, 10]] }, { geometry: pins.slice(1) }];

test('follow requires a usable day route, including two distinct locations', () => {
  for (const [route, coords] of [[null, pins], [{ legs: [] }, [pins[0]]],
    [{ legs }, [null, ...pins.slice(1)]], [{ legs: [{}] }, pins.slice(1)],
    [{ legs: [{ geometry: [pins[0], pins[0]] }] }, [pins[0], pins[0]]]]) {
    assert.equal(buildFollowTrack(route, coords, project), null);
  }
});

test('mobile overview belongs to one day and desktop and missing tracks use the standard map', () => {
  const track = buildFollowTrack({ legs }, pins, project);
  assert.equal(tripMapMode(true, track, 1, null), 'follow');
  assert.equal(tripMapMode(true, track, 1, 1), 'overview');
  assert.equal(tripMapMode(true, track, 2, 1), 'follow');
  assert.equal(tripMapMode(false, track, 1, 1), null);
  assert.equal(tripMapMode(true, null, 1, 1), null);
});

test('vehicle follows street bends and lands on each card pin after street snapping and turns', () => {
  const { track, cursors } = buildFollowTrack({ legs }, pins, project);
  assert.deepEqual(cursors.map(c => {
    const { x, y } = routeVehiclePose(track, c);
    return [x, y];
  }), pins);
  const halfway = routeVehiclePose(track, timelineCursor([0, 100, 350], cursors, 50, false));
  assert.ok(halfway.y > 8 && halfway.x < 2);
});

test('scroll interpolates in either direction and clamps at both ends, including shared offsets', () => {
  const sample = y => timelineCursor([0, 200, 400], [0, 40, 100], y, false);
  assert.deepEqual([-4, 200, 300, 1000, 150].map(sample), [0, 40, 70, 100, 30]);
  assert.equal(timelineCursor([0, 70, 70], [0, 10, 20], 70, false), 20);
});

test('reduced motion snaps to the viewed stop without intermediate poses', () => {
  const sample = y => timelineCursor([0, 300, 400], [0, 25, 150], y, true);
  assert.deepEqual([0, 100, 160, 300, 355, 1000].map(sample), [0, 0, 25, 25, 150, 150]);
});
