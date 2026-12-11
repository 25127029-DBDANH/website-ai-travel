import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import ja from '../src/i18n/locales/ja.js';
import ko from '../src/i18n/locales/ko.js';
import zh from '../src/i18n/locales/zh.js';
import { translations } from '../src/i18n/translations.js';
import { formatVnd } from '../src/lib/format.js';
import {
  computeSummaryExpenses,
  formatStopUnitCost,
  getSummaryProgressState,
  initialExpenseActual,
  isDiningSummaryItem,
  shouldShowExpenseDiff
} from '../src/lib/tripSummary.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

test('isDiningSummaryItem counts food, cafe, aliases, and meal-tagged stops', () => {
  for (const cat of ['food', 'restaurant', 'street_food', 'cafe', 'coffee', 'CAFE', ' Coffee ']) {
    assert.equal(isDiningSummaryItem({ category: cat }), true, `Expected dining for category ${cat}`);
  }

  assert.equal(isDiningSummaryItem({ category: 'sightseeing', meal: 'lunch' }), true);
  assert.equal(isDiningSummaryItem({ category: 'nature', meal: 'breakfast' }), true);
  assert.equal(isDiningSummaryItem({ category: 'shopping', meal: 'dinner' }), true);
  assert.equal(isDiningSummaryItem({ category: 'sightseeing', is_lunch: true }), true);

  for (const cat of ['sightseeing', 'museum', 'nature', 'shopping', 'entertainment', '', null, undefined]) {
    assert.equal(isDiningSummaryItem({ category: cat }), false, `Expected activity for category ${String(cat)}`);
  }
  assert.equal(isDiningSummaryItem(null), false);
});

test('computeSummaryExpenses includes cafe stops in diningCost (live QA 2-day couple regression)', () => {
  const items = [
    {
      place_name: 'Bảo tàng Thành phố Hồ Chí Minh',
      category: 'sightseeing',
      estimated_cost: 30000,
      transit_info: null
    },
    {
      place_name: 'Bột chiên khoai môn Cô Hiền',
      category: 'food',
      meal: 'lunch',
      estimated_cost: 50000,
      transit_info: { mode: 'grab_bike', estimated_fare_vnd: 16872 }
    },
    {
      place_name: 'Katinat - 56-58 Phan Bội Châu',
      category: 'cafe',
      estimated_cost: 50000,
      transit_info: { mode: 'grab_bike', estimated_fare_vnd: 15288 }
    },
    {
      place_name: "Eddie's New York Deli & Diner",
      category: 'food',
      meal: 'dinner',
      estimated_cost: 200000,
      transit_info: { mode: 'grab_bike', estimated_fare_vnd: 13800 }
    },
    {
      place_name: 'Bưu điện Trung tâm Sài Gòn',
      category: 'sightseeing',
      estimated_cost: 0,
      transit_info: null
    },
    {
      place_name: 'My Banh Mi',
      category: 'food',
      meal: 'lunch',
      estimated_cost: 250000,
      transit_info: { mode: 'grab_bike', estimated_fare_vnd: 13800 }
    },
    {
      place_name: 'Starbucks - Saigon Centre',
      category: 'cafe',
      estimated_cost: 50000,
      transit_info: { mode: 'grab_bike', estimated_fare_vnd: 13800 }
    },
    {
      place_name: 'Café Cardinal',
      category: 'food',
      meal: 'dinner',
      estimated_cost: 400000,
      transit_info: { mode: 'grab_bike', estimated_fare_vnd: 13800 }
    }
  ];

  const stats = computeSummaryExpenses(items, { memberCount: 2, initialBudget: 2500000 });
  assert.equal(stats.diningCost, 2000000);
  assert.equal(stats.activitiesCost, 60000);
  assert.equal(stats.transportCost, 174720);
  assert.equal(stats.totalSpent, 2234720);
  assert.equal(stats.remaining, 265280);
  assert.equal(stats.isUnderBudget, true);
});

test('computeSummaryExpenses handles memberCount scaling, grab_car flat fare, over-budget, and empty lists', () => {
  const sample = [
    { category: 'coffee', estimated_cost: 40000, transit_info: { mode: 'grab_car', estimated_fare_vnd: 50000 } },
    { category: 'sightseeing', estimated_cost: 100000, transit_info: { mode: 'grab_bike', estimated_fare_vnd: 20000 } }
  ];

  const single = computeSummaryExpenses(sample, { memberCount: 1, initialBudget: 300000 });
  assert.equal(single.diningCost, 40000);
  assert.equal(single.activitiesCost, 100000);
  assert.equal(single.transportCost, 70000);
  assert.equal(single.totalSpent, 210000);
  assert.equal(single.remaining, 90000);
  assert.equal(single.isUnderBudget, true);

  const group4 = computeSummaryExpenses(sample, { memberCount: 4, initialBudget: 500000 });
  assert.equal(group4.diningCost, 160000);
  assert.equal(group4.activitiesCost, 400000);
  // grab_car is not multiplied per person; grab_bike is multiplied per person (50k + 4 * 20k)
  assert.equal(group4.transportCost, 130000);
  assert.equal(group4.totalSpent, 690000);
  assert.equal(group4.remaining, 190000);
  assert.equal(group4.isUnderBudget, false);

  const empty = computeSummaryExpenses([], { memberCount: 2, initialBudget: 1000000 });
  assert.deepEqual(empty, {
    activitiesCost: 0,
    diningCost: 0,
    transportCost: 0,
    totalSpent: 0,
    remaining: 1000000,
    isUnderBudget: true
  });
});

// T-213: bỏ hẳn tab "Tổng kết" vì thông tin đã có ở các tab trước (Lịch trình, Đi thực tế, Chi tiêu).
test('trip page has no Summary tab: component, render branch and i18n keys are gone (T-213)', () => {
  const tripPageSrc = fs.readFileSync(path.resolve(__dirname, '../src/pages/TripPage.jsx'), 'utf8');
  assert.equal(fs.existsSync(path.resolve(__dirname, '../src/components/companion/TripSummaryView.jsx')), false);
  assert.doesNotMatch(tripPageSrc, /TripSummaryView|setViewMode\('summary'\)|trip\.tabs\.summary/);
  assert.equal((tripPageSrc.match(/role="tab"/g) || []).length, 3);
  // "Hoàn thành chuyến đi" mở ảnh kỷ niệm thay cho trang tổng kết cũ.
  assert.match(tripPageSrc, /onFinishTrip=\{\(\) => setShowRecapModal\(true\)\}/);

  const dicts = { en: translations.en, vi: translations.vi, ja, ko, zh };
  for (const [lang, dict] of Object.entries(dicts)) {
    const stale = Object.keys(dict).filter((key) => key === 'trip.tabs.summary' || key.startsWith('companion.summary.'));
    assert.deepEqual(stale, [], `${lang} still has Summary tab keys`);
  }
});

test('getSummaryProgressState, onlyVisited, shouldShowExpenseDiff & formatStopUnitCost behave cleanly', () => {
  assert.equal(getSummaryProgressState(0, 0), 'not_started');
  assert.equal(getSummaryProgressState(0, 8), 'not_started');
  assert.equal(getSummaryProgressState(3, 8), 'in_progress');
  assert.equal(getSummaryProgressState(8, 8), 'completed');

  assert.equal(initialExpenseActual(200000, false), 0);
  assert.equal(initialExpenseActual(200000, true), 200000);

  assert.equal(shouldShowExpenseDiff({ isRecorded: false }), false);
  assert.equal(shouldShowExpenseDiff({ isRecorded: true }), true);

  const unvisitedItems = [
    { category: 'food', estimated_cost: 50000, visited: false, transit_info: { mode: 'grab_bike', estimated_fare_vnd: 20000 } }
  ];
  const zeroWhenNotStarted = computeSummaryExpenses(unvisitedItems, {
    memberCount: 4,
    initialBudget: 1000000,
    onlyVisited: true,
    returnLegs: [
      { day_number: 1, visited: false, transit_info: { mode: 'grab_bike', estimated_fare_vnd: 20000 } }
    ]
  });
  assert.deepEqual(zeroWhenNotStarted, {
    activitiesCost: 0,
    diningCost: 0,
    transportCost: 0,
    totalSpent: 0,
    remaining: 1000000,
    isUnderBudget: true
  });

  const withVisitedReturn = computeSummaryExpenses(unvisitedItems, {
    memberCount: 2,
    initialBudget: 500000,
    onlyVisited: false,
    returnLegs: [
      { day_number: 1, visited: true, transit_info: { mode: 'grab_bike', estimated_fare_vnd: 15000 } }
    ]
  });
  assert.equal(withVisitedReturn.transportCost, (20000 + 15000) * 2);

  const tVi = (k) => translations.vi[k] || k;
  const tEn = (k) => translations.en[k] || k;
  assert.equal(formatStopUnitCost(0, 4, formatVnd, 'vi', tVi), translations.vi['itinerary.free']);
  assert.equal(formatStopUnitCost(50000, 1, formatVnd, 'vi', tVi), formatVnd(50000, 'vi'));
  assert.equal(
    formatStopUnitCost(50000, 4, formatVnd, 'vi', tVi),
    `${formatVnd(50000, 'vi')}/${translations.vi['itinerary.card.perPersonShort']}`
  );
  assert.equal(
    formatStopUnitCost(50000, 4, formatVnd, 'en', tEn),
    `${formatVnd(50000, 'en')}/${translations.en['itinerary.card.perPersonShort']}`
  );

  const expenseSrc = fs.readFileSync(
    path.resolve(__dirname, '../src/components/companion/ExpenseTrackerView.jsx'),
    'utf8'
  );
  assert.ok(expenseSrc.includes('initialExpenseActual('));
  assert.ok(expenseSrc.includes('shouldShowExpenseDiff('));
  assert.ok(expenseSrc.includes('companion.expense.noCheckinNotice'));
});
