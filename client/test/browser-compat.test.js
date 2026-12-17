// T-217 CI guard: chặn các API JS mới hơn Safari 14 / Chrome 90 (ES2022/ES2023)
// lọt vào client/src (Vite/esbuild chỉ hạ cú pháp, không polyfill prototype/static API).
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { overrideDays, sanitizeActivitySlots } from '../src/lib/activityKinds.js';
import { computeReturnLegs } from '../src/lib/dayAnchors.js';
import { itineraryMeal } from '../src/lib/mealPlanning.js';
import { normalizeDaySchedules } from '../src/lib/tripFormLogic.js';
import { timelineCursor } from '../src/lib/tripMapFollow.js';
import {
  buildRouteTrack,
  computeRouteProgressState,
  routeVehiclePose
} from '../src/components/landing/dayRouteMapLogic.js';

const CLIENT_DIR = fileURLToPath(new URL('..', import.meta.url));
const SRC_DIR = path.join(CLIENT_DIR, 'src');

// Danh sách API không có trên Safari 14 / Chrome 90 (cần viết cách tương đương không đột biến).
const FORBIDDEN_APIS = [
  { name: 'Array.prototype.toSorted', re: /\.\s*toSorted\s*\(/ },
  { name: 'Array.prototype.toReversed', re: /\.\s*toReversed\s*\(/ },
  { name: 'Array.prototype.toSpliced', re: /\.\s*toSpliced\s*\(/ },
  { name: 'Array.prototype.findLast', re: /\.\s*findLast\s*\(/ },
  { name: 'Array.prototype.findLastIndex', re: /\.\s*findLastIndex\s*\(/ },
  { name: 'Array.prototype.with', re: /\.\s*with\s*\(/ },
  { name: 'Object.groupBy', re: /\bObject\s*\.\s*groupBy\s*\(/ },
  { name: 'Map.groupBy', re: /\bMap\s*\.\s*groupBy\s*\(/ },
  { name: 'Array/String.prototype.at', re: /\.\s*at\s*\(/ },
  { name: 'Object.hasOwn', re: /\bObject\s*\.\s*hasOwn\s*\(/ },
  // Safari < 16.4: lỗi ngay khi nạp module, hỏng cả trang.
  { name: 'RegExp lookbehind', re: /\(\?<[=!]/ }
];

function walkSourceFiles(dir) {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...walkSourceFiles(fullPath));
    } else if (/\.(js|jsx)$/.test(entry.name)) {
      files.push(fullPath);
    }
  }
  return files;
}

// Xoá nội dung comment nhưng giữ nguyên số dòng để báo đúng file:dòng.
function stripCommentsPreserveLines(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:\\])\/\/[^\n]*/g, '$1');
}

function withOldBrowserGlobals(fn) {
  const arrayMethods = ['toSorted', 'toReversed', 'toSpliced', 'findLast', 'findLastIndex', 'with', 'at'];
  const savedArray = new Map();
  for (const name of arrayMethods) {
    savedArray.set(name, Object.getOwnPropertyDescriptor(Array.prototype, name));
    delete Array.prototype[name];
  }
  const savedStringAt = Object.getOwnPropertyDescriptor(String.prototype, 'at');
  delete String.prototype.at;
  const savedObjectGroupBy = Object.getOwnPropertyDescriptor(Object, 'groupBy');
  delete Object.groupBy;
  const savedObjectHasOwn = Object.getOwnPropertyDescriptor(Object, 'hasOwn');
  delete Object.hasOwn;
  const savedMapGroupBy = Object.getOwnPropertyDescriptor(Map, 'groupBy');
  delete Map.groupBy;

  try {
    return fn();
  } finally {
    for (const [name, desc] of savedArray.entries()) {
      if (desc) Object.defineProperty(Array.prototype, name, desc);
    }
    if (savedStringAt) Object.defineProperty(String.prototype, 'at', savedStringAt);
    if (savedObjectGroupBy) Object.defineProperty(Object, 'groupBy', savedObjectGroupBy);
    if (savedObjectHasOwn) Object.defineProperty(Object, 'hasOwn', savedObjectHasOwn);
    if (savedMapGroupBy) Object.defineProperty(Map, 'groupBy', savedMapGroupBy);
  }
}

test('client/src does not use ES2022/ES2023 APIs unsupported on Safari 14 / Chrome 90', () => {
  const violations = [];
  for (const filePath of walkSourceFiles(SRC_DIR)) {
    const relPath = path.relative(CLIENT_DIR, filePath).replace(/\\/g, '/');
    const cleaned = stripCommentsPreserveLines(readFileSync(filePath, 'utf8'));
    const lines = cleaned.split('\n');
    for (let idx = 0; idx < lines.length; idx += 1) {
      const line = lines[idx];
      for (const api of FORBIDDEN_APIS) {
        if (api.re.test(line)) {
          violations.push(`${relPath}:${idx + 1} [${api.name}] -> ${line.trim()}`);
        }
      }
    }
  }
  assert.deepEqual(
    violations,
    [],
    `Found unsupported browser APIs in client/src:\n${violations.join('\n')}`
  );
});

test('client/vite.config.js sets build.target for Safari 14+ and Chrome 90+', () => {
  const viteConfig = readFileSync(path.join(CLIENT_DIR, 'vite.config.js'), 'utf8');
  assert.match(viteConfig, /\btarget\s*:/, 'build.target must be explicitly configured');
  assert.match(viteConfig, /safari14/, 'build.target must include safari14');
  assert.match(viteConfig, /chrome90/, 'build.target must include chrome90');
});

test('core pure helpers run without ES2022/ES2023 APIs and do not mutate input arrays', () => {
  withOldBrowserGlobals(() => {
    const rawSlots = [
      { day: 2, session: 'evening', kind: 'night' },
      { day: null, session: 'morning', kind: 'sightseeing' },
      { day: 1, session: 'afternoon', kind: 'cafe' }
    ];
    const slotsSnapshot = structuredClone ? rawSlots.map((s) => ({ ...s })) : JSON.parse(JSON.stringify(rawSlots));
    const sanitized = sanitizeActivitySlots(rawSlots, 3);
    assert.deepEqual(rawSlots, slotsSnapshot);
    assert.deepEqual(sanitized.map((s) => s.day), [null, 1, 2]);
    assert.deepEqual(overrideDays(sanitized), [1, 2]);

    const schedules = [
      { day_number: 3, day_start: '09:00', day_end: '20:00' },
      { day_number: 1, day_start: '08:00', day_end: '21:00' }
    ];
    const normalized = normalizeDaySchedules(schedules, 3);
    assert.deepEqual(normalized.map((s) => s.day_number), [1, 3]);
    assert.equal(schedules[0].day_number, 3);

    const dayItems = [
      { day_number: 1, order_index: 2, place_name: 'B', latitude: 10.78, longitude: 106.70 },
      { day_number: 1, order_index: 1, place_name: 'A', latitude: 10.77, longitude: 106.69 }
    ];
    const resolvedAnchors = {
      days: {
        1: { end: { label: 'Khách sạn', lat: 10.76, lng: 106.68, visited: false } }
      }
    };
    const legs = computeReturnLegs(
      { transport_mode: 'grab_bike', member_count: 2 },
      dayItems,
      resolvedAnchors
    );
    assert.equal(legs.length, 1);
    assert.equal(legs[0].fromStop.place_name, 'B');
    assert.equal(dayItems[0].order_index, 2);

    const track = buildRouteTrack([
      [{ x: 0, y: 0 }, { x: 100, y: 0 }],
      [{ x: 100, y: 0 }, { x: 100, y: 100 }]
    ]);
    const pose = routeVehiclePose(track, track.duration + 10);
    assert.equal(pose.x, 100);
    const progressState = computeRouteProgressState(track, 0.5, false);
    assert.ok(Number.isInteger(progressState.activeIdx));

    assert.equal(itineraryMeal({ meal: 'breakfast' }), 'breakfast');
    assert.equal(itineraryMeal({ is_lunch: true }), 'lunch');
    assert.equal(timelineCursor([10, 50, 90], [0, 5, 10], 100, false), 10);
  });
});
