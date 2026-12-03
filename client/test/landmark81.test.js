import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  applyDragDelta,
  applyKeyboardRotation,
  AUTO_ROTATE_PERIOD_SEC,
  AUTO_ROTATE_RAMP_DURATION_SEC,
  AUTO_ROTATE_RESUME_DELAY_SEC,
  AUTO_ROTATE_SPEED_RAD_PER_SEC,
  buildLandmark81Tubes,
  clampDragDelta,
  classifyPointerGesture,
  createRotationState,
  INITIAL_ROTATION_Y,
  KEYBOARD_STEP_RAD,
  MAX_DRAG_DELTA_PX,
  MAX_VELOCITY,
  pauseAutoRotate,
  shouldAutoRotate,
  stepAutoRotate,
  stepRotationPhysics,
  VELOCITY_EPSILON
} from '../src/components/landing/landmark81Logic.js';
import { translations } from '../src/i18n/translations.js';

const SRC_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src');

test('landmark81Logic: builds 25 bundled bamboo tubes (5x5) peaking at central core', () => {
  const tubes = buildLandmark81Tubes();
  assert.equal(tubes.length, 25);

  const core = tubes.find((t) => t.row === 2 && t.col === 2);
  assert.ok(core?.isCore);
  for (const tube of tubes) {
    if (!tube.isCore) {
      assert.ok(tube.height < core.height, `Tube ${tube.id} must be shorter than central core`);
    }
    assert.ok(tube.height > 0 && tube.width > 0);
  }
});

test('landmark81Logic: clamps drag deltas and locks gesture axis without hijacking vertical scroll', () => {
  assert.equal(clampDragDelta(250), MAX_DRAG_DELTA_PX);
  assert.equal(clampDragDelta(-999), -MAX_DRAG_DELTA_PX);
  assert.equal(clampDragDelta(Number.NaN), 0);
  assert.equal(clampDragDelta(Number.POSITIVE_INFINITY), 0);

  assert.equal(classifyPointerGesture(2, 2), 'pending');
  assert.equal(classifyPointerGesture(14, 3), 'horizontal');
  assert.equal(classifyPointerGesture(-12, 4), 'horizontal');
  assert.equal(classifyPointerGesture(3, 14), 'vertical');
  assert.equal(classifyPointerGesture(8, 8), 'vertical');
});

test('landmark81Logic: drag inertia glides and decays to complete rest (0% idle CPU)', () => {
  let state = createRotationState();
  assert.equal(state.angle, INITIAL_ROTATION_Y);
  assert.equal(state.active, false);

  state = applyDragDelta(state, 50);
  assert.ok(state.angle > INITIAL_ROTATION_Y);
  assert.ok(state.velocity > 0 && state.velocity <= MAX_VELOCITY);
  assert.equal(state.active, true);

  const angleAfterDrag = state.angle;
  let steps = 0;
  while (state.active && steps < 300) {
    state = stepRotationPhysics(state, 1 / 60);
    steps += 1;
  }

  assert.ok(steps > 5 && steps < 200, `Expected bounded inertia settling steps, got ${steps}`);
  assert.ok(state.angle > angleAfterDrag, 'Inertia must continue gliding after release');
  assert.equal(state.velocity, 0);
  assert.equal(state.active, false);
  assert.ok(Math.abs(state.velocity) <= VELOCITY_EPSILON);
});

test('landmark81Logic: ArrowLeft and ArrowRight smoothly interpolate by ~0.35 rad and stop cleanly', () => {
  const initial = createRotationState(0);
  const ignored = applyKeyboardRotation(initial, 'ArrowUp');
  assert.equal(ignored.handled, false);
  assert.equal(ignored.state.active, false);

  const right = applyKeyboardRotation(initial, 'ArrowRight');
  assert.equal(right.handled, true);
  assert.equal(right.state.targetAngle, KEYBOARD_STEP_RAD);
  assert.equal(right.state.active, true);

  let state = right.state;
  let steps = 0;
  while (state.active && steps < 120) {
    state = stepRotationPhysics(state, 1 / 60);
    steps += 1;
  }
  assert.equal(state.active, false);
  assert.equal(state.targetAngle, null);
  assert.ok(Math.abs(state.angle - KEYBOARD_STEP_RAD) < 1e-6);

  const left = applyKeyboardRotation(state, 'ArrowLeft');
  assert.equal(left.handled, true);
  assert.ok(Math.abs(left.state.targetAngle) < 1e-6);
});

test('landmark81Logic: auto-rotate period is 24-30s and ramps up smoothly from rest', () => {
  assert.ok(
    AUTO_ROTATE_PERIOD_SEC >= 24 && AUTO_ROTATE_PERIOD_SEC <= 30,
    `Expected period in 24..30s, got ${AUTO_ROTATE_PERIOD_SEC}`
  );
  assert.ok(
    Math.abs(AUTO_ROTATE_SPEED_RAD_PER_SEC * AUTO_ROTATE_PERIOD_SEC - Math.PI * 2) < 1e-9
  );

  let state = createRotationState(0);
  const dt = 1 / 60;
  const frameDeltas = [];
  const rampFrames = Math.round(AUTO_ROTATE_RAMP_DURATION_SEC * 60);

  for (let i = 0; i < rampFrames + 10; i += 1) {
    const prevAngle = state.angle;
    state = stepAutoRotate(state, dt, { enabled: true, reduced: false, inView: true, pageVisible: true, dragging: false });
    assert.equal(state.autoRotating, true);
    frameDeltas.push(state.angle - prevAngle);
  }

  // Acceleration must be strictly non-decreasing during ramp and smaller at start than steady state
  assert.ok(frameDeltas[0] > 0, 'First auto-rotate frame must advance angle slightly');
  assert.ok(frameDeltas[0] < frameDeltas[10], 'Ramp must accelerate smoothly');
  assert.ok(frameDeltas[10] < frameDeltas[Math.floor(rampFrames / 2)], 'Mid-ramp must be faster than early ramp');
  assert.ok(frameDeltas[Math.floor(rampFrames / 2)] < frameDeltas[rampFrames], 'Steady state must be faster than mid-ramp');

  const steadyDelta = AUTO_ROTATE_SPEED_RAD_PER_SEC * dt;
  assert.ok(
    Math.abs(frameDeltas[rampFrames + 5] - steadyDelta) < 1e-9,
    'After ramp, speed must settle at steady AUTO_ROTATE_SPEED_RAD_PER_SEC'
  );
  assert.equal(state.autoRotateBlend, 1);
});

test('landmark81Logic: auto-rotate stops during drag and resumes smoothly after exact resume delay', () => {
  const dt = 1 / 60;
  let state = createRotationState(0);

  // While dragging: angle does not advance via auto-rotate and cooldown stays armed
  const dragged = stepAutoRotate(state, dt, { dragging: true });
  assert.equal(dragged.angle, 0);
  assert.equal(dragged.autoRotating, false);
  assert.equal(dragged.autoRotateBlend, 0);
  assert.equal(dragged.autoRotateResumeIn, AUTO_ROTATE_RESUME_DELAY_SEC);

  // Simulate manual drag & immediate pause (zero residual velocity)
  state = pauseAutoRotate(createRotationState(1.25), AUTO_ROTATE_RESUME_DELAY_SEC);
  const waitFrames = Math.round(AUTO_ROTATE_RESUME_DELAY_SEC * 60);

  // For the full resume delay minus 1 frame, tower must remain still at 1.25 rad
  for (let i = 0; i < waitFrames - 1; i += 1) {
    state = stepAutoRotate(state, dt);
    assert.equal(state.angle, 1.25, `Must stay paused at frame ${i}`);
    assert.equal(state.autoRotating, false);
    assert.equal(state.autoRotateBlend, 0);
  }

  // Final cooldown frame zeroes the remaining delay
  state = stepAutoRotate(state, dt);
  assert.ok(state.autoRotateResumeIn <= 1e-9);

  // Next frames resume smoothly from 1.25 rad with gradual ramp
  const firstResume = stepAutoRotate(state, dt);
  assert.equal(firstResume.autoRotating, true);
  assert.ok(firstResume.angle > 1.25, 'Auto-rotate must resume from current angle');
  assert.ok(firstResume.autoRotateBlend > 0 && firstResume.autoRotateBlend < 0.1, 'Must ramp gently from 0');

  const secondResume = stepAutoRotate(firstResume, dt);
  assert.ok(
    secondResume.angle - firstResume.angle > firstResume.angle - 1.25,
    'Second frame after resume must accelerate gently'
  );
});

test('landmark81Logic: auto-rotate stays off when reduced, disabled, off-screen, or tab hidden', () => {
  const dt = 1 / 60;
  const base = createRotationState(0.5);

  assert.equal(shouldAutoRotate({ enabled: true, reduced: false, inView: true, pageVisible: true, dragging: false }), true);
  assert.equal(shouldAutoRotate({ enabled: false }), false);
  assert.equal(shouldAutoRotate({ reduced: true }), false);
  assert.equal(shouldAutoRotate({ inView: false }), false);
  assert.equal(shouldAutoRotate({ pageVisible: false }), false);
  assert.equal(shouldAutoRotate({ dragging: true }), false);

  for (const opts of [
    { reduced: true },
    { enabled: false },
    { inView: false },
    { pageVisible: false },
    { dragging: true }
  ]) {
    let state = base;
    for (let i = 0; i < 60; i += 1) {
      state = stepAutoRotate(state, dt, opts);
    }
    assert.equal(state.angle, 0.5, `Angle must not move when ${JSON.stringify(opts)}`);
    assert.equal(state.autoRotating, false);
    assert.equal(state.autoRotateBlend, 0);
  }
});

test('Landmark 81 structural contract: lazy split, demand frameloop, auto-rotate guards, no caption, no external URLs', () => {
  const heroSrc = fs.readFileSync(path.join(SRC_ROOT, 'components/landing/HeroSignboard.jsx'), 'utf8');
  const towerSrc = fs.readFileSync(path.join(SRC_ROOT, 'components/landing/Landmark81Tower.jsx'), 'utf8');
  const canvasSrc = fs.readFileSync(path.join(SRC_ROOT, 'components/landing/Landmark81Canvas.jsx'), 'utf8');
  const stylesSrc = fs.readFileSync(path.join(SRC_ROOT, 'styles.css'), 'utf8');

  assert.doesNotMatch(heroSrc, /hero-tile-mark/, 'HeroSignboard must remove .hero-tile-mark');
  assert.doesNotMatch(stylesSrc, /\.hero-tile-mark\b/, 'styles.css must remove unused .hero-tile-mark');
  assert.equal(fs.existsSync(path.join(SRC_ROOT, 'components/landing/Hero3D.jsx')), false, 'Dead Hero3D.jsx must be deleted');
  assert.match(heroSrc, /Landmark81Tower/, 'HeroSignboard must render Landmark81Tower');
  assert.match(heroSrc, /autoRotate=\{!autoRotateOff\}/, 'HeroSignboard must pass autoRotate flag to Landmark81Tower');
  assert.match(heroSrc, /inline-flex w-full flex-col items-center gap-2 sm:w-fit/, 'CTA + noAccount must share button-width column');
  assert.match(heroSrc, /w-full text-center[\s\S]*?hero\.noAccount/, 'hero.noAccount must be centered across button width');

  assert.match(stylesSrc, /\.landmark81-stage[\s\S]*?touch-action:\s*pan-y/, 'Stage must preserve vertical scroll with touch-action: pan-y');
  assert.match(stylesSrc, /-webkit-user-select:\s*none;\s*user-select:\s*none;/, 'Safari -webkit-user-select must precede user-select');

  assert.match(towerSrc, /lazy\(\(\)\s*=>\s*import\(['"]\.\/Landmark81Canvas\.jsx['"]\)\)/, 'Landmark81Tower must lazy-load Landmark81Canvas');
  assert.doesNotMatch(towerSrc, /from ['"](?:three|@react-three\/)/, 'Landmark81Tower must not statically import three or @react-three/*');
  assert.match(towerSrc, /IntersectionObserver/, 'Landmark81Tower must track viewport intersection');
  assert.match(towerSrc, /visibilitychange/, 'Landmark81Tower must pause when tab is hidden');
  assert.match(towerSrc, /landingHeroAutoRotate/, 'Landmark81Tower must honor prefs.landingHeroAutoRotate');
  assert.match(towerSrc, /useReducedMotion/, 'Landmark81Tower must respect prefers-reduced-motion');
  assert.match(towerSrc, /CanvasErrorBoundary/, 'Landmark81Tower must guard WebGL errors with an ErrorBoundary');
  assert.match(towerSrc, /data-angle/, 'Landmark81Tower must expose data-angle on wrapper');
  assert.doesNotMatch(towerSrc, /<figcaption\b/, 'Landmark81Tower must not render visible figcaption');
  assert.doesNotMatch(towerSrc, /hero\.landmark3dHint|hero\.landmarkName/, 'Landmark81Tower must not reference removed caption keys');

  assert.match(canvasSrc, /frameloop="demand"/, 'Canvas must use frameloop="demand"');
  assert.match(canvasSrc, /dpr=\{\[1,\s*1\.5\]\}/, 'Canvas must cap dpr at 1.5');
  assert.match(canvasSrc, /webglcontextlost/, 'Canvas must handle webglcontextlost gracefully');
  assert.match(canvasSrc, /\.dispose\(\)/, 'Canvas must dispose Three.js geometries and materials on unmount');
  assert.doesNotMatch(canvasSrc, /@react-three\/drei/, 'Canvas must not import @react-three/drei');
  assert.doesNotMatch(canvasSrc, /https?:\/\//, 'Canvas must not fetch external models or textures');

  for (const lang of ['vi', 'en']) {
    for (const key of ['hero.landmark3dRole', 'hero.landmark3dAria', 'hero.landmarkStaticAria']) {
      assert.ok(translations[lang][key], `Missing ${lang} translation key: ${key}`);
    }
    for (const removedKey of ['hero.landmarkName', 'hero.landmark3dHint']) {
      assert.equal(translations[lang][removedKey], undefined, `Unused ${lang} translation key must be removed: ${removedKey}`);
    }
  }
});
