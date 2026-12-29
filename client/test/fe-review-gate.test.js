// T-056: FE review gate regression tests (IME guard, modal a11y, composite animations, map stability).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { listBudgetOptions } from '../src/lib/itineraryAdaptive.js';
import { _resetBodyScrollLockForTests, lockBodyScroll } from '../src/hooks/useFocusTrap.js';

const readSrc = (rel) => readFileSync(new URL(`../src/${rel}`, import.meta.url), 'utf8');

test('ExpenseTrackerView guards Enter keydown with isImeComposing', () => {
  const src = readSrc('components/companion/ExpenseTrackerView.jsx');
  assert.ok(src.includes('isImeComposing'), 'ExpenseTrackerView must import and use isImeComposing');
  assert.match(src, /key === 'Enter'[\s\S]{0,120}isImeComposing\(e\)/);
});

test('in-scope modals trap focus and expose aria-labelledby without non-keyboard div buttons', () => {
  const ride = readSrc('components/common/RidePickerModal.jsx');
  const checkin = readSrc('components/companion/CheckinModal.jsx');
  const concept = readSrc('components/tripForm/ConceptDialog.jsx');
  const wait = readSrc('components/tripForm/AiWaitingPanel.jsx');

  for (const [name, src] of [
    ['RidePickerModal', ride],
    ['CheckinModal', checkin],
    ['ConceptDialog', concept],
    ['AiWaitingPanel', wait]
  ]) {
    assert.ok(src.includes('useFocusTrap('), `${name} must trap focus via useFocusTrap`);
    assert.ok(src.includes('aria-labelledby='), `${name} must provide aria-labelledby`);
    assert.ok(src.includes('role="dialog"'), `${name} must set role="dialog"`);
  }

  // RidePickerModal provider cards must use semantic <button aria-pressed>, not clickable <div>,
  // and must never invent hardcoded 1.2 km / 25k VND fallback fares
  assert.equal(/<div[\s\S]{0,160}onClick=\{\(\)\s*=>\s*setSelectedService/.test(ride), false);
  assert.ok(ride.includes('aria-pressed={isSelected}'));
  assert.equal(/\?\?\s*1\.2\b|\|\|\s*25000\b/.test(ride), false);
  // Brand styles remain untouched
  assert.ok(ride.includes('#00B14F') && ride.includes('#28BDBF') && ride.includes('#0A60B0'));

  // Wizard focus error map must cover per-day hours field
  const wizardLogic = readSrc('lib/tripWizardLogic.js');
  assert.ok(wizardLogic.includes("'day_schedules'"));
});

test('in-scope files avoid transition-all and layout-animating progress bars', () => {
  const files = [
    'components/TripForm.jsx',
    'components/form/OptionSelect.jsx',
    'components/tripForm/TripIntro.jsx',
    'components/tripForm/StepWhenWhere.jsx',
    'components/tripForm/StartAddressField.jsx',
    'components/tripForm/StartAddressMap.jsx',
    'components/tripForm/StepWho.jsx',
    'components/tripForm/StepVibe.jsx',
    'components/tripForm/StepFinetune.jsx',
    'components/tripForm/TripSummary.jsx',
    'components/tripForm/AiWaitingPanel.jsx',
    'components/tripForm/ConceptDialog.jsx',
    'components/tripForm/WizardProgress.jsx',
    'components/common/RidePickerModal.jsx',
    'components/companion/LiveCompanionView.jsx',
    'components/place/PlaceDrawer.jsx',
    'components/itinerary/TripMap.jsx',
    'components/itinerary/TimelineItem.jsx'
  ];

  for (const rel of files) {
    const src = readSrc(rel);
    assert.equal(src.includes('transition-all'), false, `transition-all found in ${rel}`);
    assert.equal(src.includes('transition-[width]'), false, `transition-[width] found in ${rel}`);
  }
});

test('TripMap escapes popup HTML and keeps onOpenDetail out of marker-rebuild effect deps', () => {
  const map = readSrc('components/itinerary/TripMap.jsx');
  assert.ok(map.includes('function escapeHtml('));
  assert.ok(map.includes('onOpenDetailRef'));
  assert.equal(
    /\[points,\s*activeDay,\s*collapsed,\s*hasPoints,\s*reduced,\s*lang,\s*onOpenDetail/.test(map),
    false,
    'onOpenDetail in marker-rebuild deps tears down markers on parent re-renders'
  );
});

test('lockBodyScroll ref-counts nested overlays without sticking overflow: hidden', () => {
  _resetBodyScrollLockForTests();
  const fakeDoc = { body: { style: { overflow: 'auto' } } };

  const releaseDrawer = lockBodyScroll(fakeDoc);
  assert.equal(fakeDoc.body.style.overflow, 'hidden');

  const releaseModal = lockBodyScroll(fakeDoc);
  assert.equal(fakeDoc.body.style.overflow, 'hidden');

  // Out-of-order release: closing drawer first keeps scroll locked until modal also closes
  releaseDrawer();
  assert.equal(fakeDoc.body.style.overflow, 'hidden');

  releaseModal();
  assert.equal(fakeDoc.body.style.overflow, 'auto');
});

test('PlaceDrawer closes before confirm-visited modal and CheckinModal/ItineraryPanel enforce review guards', () => {
  const drawer = readSrc('components/place/PlaceDrawer.jsx');
  assert.match(drawer, /onClick=\{\(\)\s*=>\s*\{\s*onClose\(\);\s*actions\.onToggleVisited\(stop\);/s);

  const checkin = readSrc('components/companion/CheckinModal.jsx');
  assert.ok(checkin.includes('max-h-[90dvh]'));
  assert.ok(checkin.includes('overflow-y-auto'));
  assert.ok(checkin.includes('htmlFor={noteInputId}'));
  // T-213: kiểm loại ảnh + giới hạn ảnh gốc 20 MB nằm ở lib/checkinPhoto.js, modal vẫn chặn trước khi xử lý.
  assert.ok(checkin.includes('isAllowedCheckinFile(file)'));
  assert.ok(checkin.includes('file.size > MAX_CHECKIN_SOURCE_BYTES'));
  assert.ok(checkin.includes('prepareCheckinPhoto(file)'));
  assert.ok(checkin.includes("e.target.value = ''"));
  assert.ok(checkin.includes('const [reading, setReading] = useState(false)'));
  assert.ok(checkin.includes('disabled={saving || reading}'));
  assert.match(checkin, /if \(readOnly \|\| saving \|\| reading \|\| !onConfirm\) return;/);

  const panel = readSrc('components/itinerary/ItineraryPanel.jsx');
  assert.ok(panel.includes('allDayVisited'));
  assert.ok(panel.includes('hasUnvisitedTransitLeg'));
  assert.ok(panel.includes('disabled={allDayVisited || !hasUnvisitedTransitLeg || adaptiveBusy}'));
  assert.ok(panel.includes('listBudgetOptions(currentAlternatives.targets, dayItems, budgetOptions)'));
  const stop = { day_number: 1, order_index: 1, place_id: 'cafe', estimated_cost: 55000 };
  const same = { place_id: 'same', estimated_cost: 55000 };
  assert.deepEqual(listBudgetOptions([{ order_index: 1, alternatives: [same] }], [stop]), []);
  const cheaper = { place_id: 'cheaper', estimated_cost: 54999 };
  assert.equal(listBudgetOptions([{ order_index: 1, alternatives: [cheaper] }], [stop])[0].choices[0].netSavings, 1);
});
