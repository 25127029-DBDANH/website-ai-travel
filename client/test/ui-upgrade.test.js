import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import tailwindConfig from '../tailwind.config.js';
import { _resetBodyScrollLockForTests, lockBodyScroll } from '../src/hooks/useFocusTrap.js';
import { compactHighlights, parseRouteOverviewDays, truncateSentence } from '../src/lib/conceptFormat.js';
import {
  computeMidpointBearingDeg,
  getLegVisualStyle,
  getStopPinTone,
  resolveDayLegStatuses,
  ROUTE_STATE_COLORS,
  STOP_PIN_TONES
} from '../src/lib/tripMapRouteStyle.js';
import {
  buildQuickSampleParsed,
  QUICK_FILL_STEP,
  SUBMIT_STEP_IDS,
  WIZARD_STEPS
} from '../src/lib/tripWizardLogic.js';

const readText = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');

function walkFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full));
    else if (/\.(js|jsx|css)$/.test(entry.name)) out.push(full);
  }
  return out;
}

test('entire app uses unified Be Vietnam Pro base font without Fraunces, font-serif, or font-mono', () => {
  const html = readText('../index.html');
  const tw = readText('../tailwind.config.js');
  const css = readText('../src/styles.css');

  assert.equal(html.includes('Fraunces'), false);
  assert.ok(html.includes('Be+Vietnam+Pro'));
  assert.equal(tw.includes('Fraunces'), false);
  assert.equal(tw.includes('Palatino'), false);
  for (const [role, stack] of Object.entries(tailwindConfig.theme.fontFamily)) {
    assert.equal(stack[0], '"Be Vietnam Pro"', `font-${role} starts with another family`);
  }
  assert.equal(css.includes('Fraunces'), false);
  assert.equal(css.includes('Iowan Old Style'), false);
  assert.equal(/font-family:\s*monospace/.test(css), false);
  assert.match(css, /\.leaflet-container[\s\S]*Be Vietnam Pro/);

  const srcRoot = fileURLToPath(new URL('../src', import.meta.url));
  for (const file of walkFiles(srcRoot)) {
    const content = readFileSync(file, 'utf8');
    assert.equal(/\bfont-serif\b/.test(content), false, `font-serif found in ${file}`);
    assert.equal(/\bfont-mono\b/.test(content), false, `font-mono found in ${file}`);
  }
});

test('dedicated /plan route separates budget & options steps and quick-fill starts at step 2', () => {
  const app = readText('../src/App.jsx');
  const header = readText('../src/components/SiteHeader.jsx');
  const hero = readText('../src/components/landing/HeroSignboard.jsx');
  const intro = readText('../src/components/tripForm/TripIntro.jsx');

  assert.match(app, /path="\/plan"/);
  assert.match(header, /to="\/plan"/);
  assert.match(hero, /to="\/plan"/);
  assert.match(intro, /onQuickSample/);
  assert.match(intro, /form\.intro\.quickCreate/);
  assert.match(intro, /form\.intro\.manual/);
  assert.match(intro, /form\.intro\.sentenceApply/);

  assert.deepEqual(
    WIZARD_STEPS.map((s) => s.id),
    ['start', 'when_where', 'day_plan', 'who', 'budget', 'options']
  );
  assert.deepEqual(SUBMIT_STEP_IDS, ['options']);
  assert.equal(QUICK_FILL_STEP, 'when_where');

  const sampleDefault = buildQuickSampleParsed();
  assert.equal(sampleDefault.days, 2);
  assert.ok(sampleDefault.districts.length >= 1);
  assert.ok(sampleDefault.budget > 0);
  assert.equal(buildQuickSampleParsed(1).days, 1);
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

  const arrowDays = parseRouteOverviewDays(
    'Ngày 1: Bảo tàng Chứng tích Chiến tranh -> Ngày 2: Dinh Độc Lập -> Ngày 3: Việt Nam Quốc Tự -> Ngày 4: Công viên Đầm Sen -> Ngày 5: Thư giãn & mua sắm'
  );
  assert.equal(arrowDays.length, 5);
  assert.deepEqual(
    arrowDays.map((d) => d.label),
    ['Ngày 1', 'Ngày 2', 'Ngày 3', 'Ngày 4', 'Ngày 5']
  );
  assert.equal(arrowDays[0].body, 'Bảo tàng Chứng tích Chiến tranh');
  assert.equal(arrowDays[4].body, 'Thư giãn & mua sắm');

  const unicodeArrowAndSemi = parseRouteOverviewDays('Day 1: District 1 → Day 2: District 3; Day 3: District 5');
  assert.equal(unicodeArrowAndSemi.length, 3);
  assert.equal(unicodeArrowAndSemi[0].body, 'District 1');
  assert.equal(unicodeArrowAndSemi[1].body, 'District 3');

  const aiDistrictGrouped = parseRouteOverviewDays(
    'Quận 1: Sáng tham quan Dinh Độc Lập -> Chiều ăn vặt Cô Hiền -> Tối Cộng Cà Phê. Quận 3: Sáng Bảo tàng Chứng tích Chiến tranh -> Tối cà phê Phê La. Quận 5: Sáng Chợ Lớn -> Tối Gờ cafe.'
  );
  assert.equal(aiDistrictGrouped.length, 3);
  assert.deepEqual(
    aiDistrictGrouped.map((d) => d.label),
    ['Quận 1', 'Quận 3', 'Quận 5']
  );
  assert.equal(aiDistrictGrouped[0].steps.length, 3);
  assert.equal(aiDistrictGrouped[0].steps[1], 'Chiều ăn vặt Cô Hiền');
  assert.equal(aiDistrictGrouped[0].body.includes('->'), false);

  const rangedDays = parseRouteOverviewDays(
    'Ngày 1-2: Khám phá Quận 1. Ngày 3: Bảo tàng Quận 3. Ngày 4-5: Chợ Lớn và thư giãn.'
  );
  assert.equal(rangedDays.length, 3);
  assert.equal(rangedDays[0].label, 'Ngày 1-2');
  assert.equal(rangedDays[0].body, 'Khám phá Quận 1');
  assert.equal(rangedDays[2].label, 'Ngày 4-5');
});

test('ConceptDialog & lockBodyScroll lock html/body scroll and pause Lenis', () => {
  const dialogSrc = readText('../src/components/tripForm/ConceptDialog.jsx');
  const appSrc = readText('../src/App.jsx');

  assert.match(dialogSrc, /data-lenis-prevent/);
  assert.match(dialogSrc, /min-h-0 flex-1 .*overflow-y-auto/);
  assert.match(appSrc, /hcmc-scroll-lock/);
  assert.match(appSrc, /lenis\.stop\(\)/);

  _resetBodyScrollLockForTests();
  const fakeDoc = {
    body: { style: { overflow: '' } },
    documentElement: { style: { overflow: 'auto' } }
  };
  const unlock = lockBodyScroll(fakeDoc);
  assert.equal(fakeDoc.body.style.overflow, 'hidden');
  assert.equal(fakeDoc.documentElement.style.overflow, 'hidden');
  unlock();
  assert.equal(fakeDoc.body.style.overflow, '');
  assert.equal(fakeDoc.documentElement.style.overflow, 'auto');
});

test('tripMapRouteStyle marks checked-in legs solid, next leg animated dashed, upcoming static dashed, and pins by status', () => {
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
  assert.equal(nextStyle.weight, doneStyle.weight);
  assert.equal(nextStyle.casingWeight, doneStyle.casingWeight);
  assert.equal(nextStyle.opacity, doneStyle.opacity);
  assert.equal(nextStyle.casingOpacity, doneStyle.casingOpacity);

  const nextHighlighted = getLegVisualStyle('next', { isHighlighted: true });
  const doneHighlighted = getLegVisualStyle('completed', { isHighlighted: true });
  assert.equal(nextHighlighted.weight, doneHighlighted.weight);
  assert.equal(nextHighlighted.casingWeight, doneHighlighted.casingWeight);

  const upcomingNormal = getLegVisualStyle('upcoming');
  assert.ok(nextStyle.weight > upcomingNormal.weight);
  assert.ok(nextStyle.opacity > upcomingNormal.opacity);
  assert.equal(upcomingNormal.weight, 4);
  assert.equal(upcomingNormal.opacity, 0.85);
  assert.equal(upcomingNormal.casingOpacity, 0.8);
  assert.equal(upcomingNormal.dashArray, '6 8');
  assert.equal(upcomingNormal.className.includes('trip-leg-line--animated'), false);

  const upStyle = getLegVisualStyle('upcoming', { hasOtherHighlight: true, isHighlighted: false });
  assert.equal(upStyle.color, ROUTE_STATE_COLORS.upcoming);
  assert.ok(upStyle.opacity < 0.3);

  const eastDeg = computeMidpointBearingDeg([
    [10.77, 106.69],
    [10.77, 106.71]
  ]);
  assert.equal(eastDeg, 0);

  assert.equal(getStopPinTone('visited'), STOP_PIN_TONES.visited);
  assert.equal(getStopPinTone('next'), STOP_PIN_TONES.next);
  assert.equal(getStopPinTone('upcoming'), STOP_PIN_TONES.upcoming);
  assert.equal(getStopPinTone('unknown'), STOP_PIN_TONES.upcoming);

  const tripMapSrc = readText('../src/components/itinerary/TripMap.jsx');
  const css = readText('../src/styles.css');
  assert.match(tripMapSrc, /trip-map-pin--stop/);
  assert.match(tripMapSrc, /getStopPinTone/);
  assert.match(css, /\.trip-map-pin--stop/);
  assert.match(css, /\.trip-leg-badge\s*\{[\s\S]*border-radius:\s*6px/);
});
