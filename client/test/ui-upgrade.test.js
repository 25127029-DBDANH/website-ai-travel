import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { compactHighlights, parseRouteOverviewDays, truncateSentence } from '../src/lib/conceptFormat.js';
import {
  computeMidpointBearingDeg,
  getLegVisualStyle,
  resolveDayLegStatuses,
  ROUTE_STATE_COLORS
} from '../src/lib/tripMapRouteStyle.js';
import { quickFillTargetStep, SUBMIT_STEP_IDS, WIZARD_STEPS } from '../src/lib/tripWizardLogic.js';

const readText = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');

test('entire app uses unified Be Vietnam Pro base font without Fraunces', () => {
  const html = readText('../index.html');
  const tw = readText('../tailwind.config.js');
  const css = readText('../src/styles.css');

  assert.equal(html.includes('Fraunces'), false);
  assert.ok(html.includes('Be+Vietnam+Pro'));
  assert.equal(tw.includes('Fraunces'), false);
  assert.equal(tw.includes('Palatino'), false);
  assert.equal(css.includes('Fraunces'), false);
  assert.equal(css.includes('Iowan Old Style'), false);
});

test('dedicated /plan route separates budget & options steps and quick-fill starts at step 2', () => {
  const app = readText('../src/App.jsx');
  const header = readText('../src/components/SiteHeader.jsx');
  const hero = readText('../src/components/landing/HeroSignboard.jsx');

  assert.match(app, /path="\/plan"/);
  assert.match(header, /to="\/plan"/);
  assert.match(hero, /to="\/plan"/);

  assert.deepEqual(
    WIZARD_STEPS.map((s) => s.id),
    ['start', 'when_where', 'day_plan', 'who', 'budget', 'options']
  );
  assert.deepEqual(SUBMIT_STEP_IDS, ['options']);
  assert.equal(quickFillTargetStep(), 'when_where');
});

test('conceptFormat condenses verbose summaries, highlights, and day routes cleanly', () => {
  const short = truncateSentence('Ngắn gọn vừa đủ.', 100);
  assert.deepEqual(short, { preview: 'Ngắn gọn vừa đủ.', full: 'Ngắn gọn vừa đủ.', hasMore: false });

  const long = truncateSentence(
    'Gợi ý chuyến đi 2 ngày cho gia đình 4 người, cân bằng lịch sử và nghệ thuật tại các quận trung tâm với nhiều lựa chọn ăn uống địa phương đặc sắc và phù hợp ngân sách.',
    80
  );
  assert.equal(long.hasMore, true);
  assert.ok(long.preview.endsWith('…'));
  assert.ok(long.preview.length <= 82);

  const hl = compactHighlights(['A', 'B', 'C', 'D'], 3);
  assert.deepEqual(hl.visible, ['A', 'B', 'C']);
  assert.equal(hl.hiddenCount, 1);

  const days = parseRouteOverviewDays(
    'Ngày 1: Khám phá Quận 1 và Quận 3. Ngày 2: Di sản Quận 5 và vui chơi Quận 11.'
  );
  assert.equal(days.length, 2);
  assert.equal(days[0].label, 'Ngày 1');
  assert.match(days[1].body, /Quận 5/);
});

test('tripMapRouteStyle marks checked-in legs as solid emerald and unvisited legs as animated dashed', () => {
  const statusesStart = resolveDayLegStatuses({
    stops: [{ visited: false }, { visited: false }, { visited: false }],
    hasStart: true,
    end: null
  });
  assert.deepEqual(statusesStart, ['next', 'upcoming', 'upcoming']);

  const statusesAfterStop1 = resolveDayLegStatuses({
    stops: [{ visited: true }, { visited: false }, { visited: false }],
    hasStart: true,
    end: { visited: false }
  });
  assert.deepEqual(statusesAfterStop1, ['completed', 'next', 'upcoming', 'upcoming']);

  const doneStyle = getLegVisualStyle('completed');
  assert.equal(doneStyle.color, ROUTE_STATE_COLORS.completed);
  assert.equal(doneStyle.dashArray, null);

  const nextStyle = getLegVisualStyle('next');
  assert.equal(nextStyle.color, ROUTE_STATE_COLORS.next);
  assert.ok(nextStyle.dashArray);
  assert.ok(nextStyle.className.includes('trip-leg-line--animated'));

  const upStyle = getLegVisualStyle('upcoming', { hasOtherHighlight: true, isHighlighted: false });
  assert.equal(upStyle.color, ROUTE_STATE_COLORS.upcoming);
  assert.ok(upStyle.opacity < 0.3);

  const eastDeg = computeMidpointBearingDeg([
    [10.77, 106.69],
    [10.77, 106.71]
  ]);
  assert.equal(eastDeg, 0);
});
