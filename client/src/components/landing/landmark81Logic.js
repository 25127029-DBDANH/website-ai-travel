// Pure geometry blueprint & drag/inertia/keyboard rotation physics for Landmark 81.

export const INITIAL_ROTATION_Y = -0.44;
export const DRAG_SENSITIVITY = 0.011;
export const MAX_DRAG_DELTA_PX = 80;
export const MAX_VELOCITY = 0.24;
export const INERTIA_DAMPING = 0.91;
export const VELOCITY_EPSILON = 0.0005;
export const KEYBOARD_STEP_RAD = 0.35;
export const TARGET_LERP_FACTOR = 0.18;
export const ANGLE_EPSILON = 0.001;
export const GESTURE_LOCK_THRESHOLD_PX = 6;
export const AUTO_ROTATE_PERIOD_SEC = 27;
export const AUTO_ROTATE_SPEED_RAD_PER_SEC = (Math.PI * 2) / AUTO_ROTATE_PERIOD_SEC;
export const AUTO_ROTATE_RESUME_DELAY_SEC = 2.5;
export const AUTO_ROTATE_RAMP_DURATION_SEC = 1.2;
const RESUME_EPSILON = 1e-6;

export const LANDMARK81_PALETTE = Object.freeze({
  paperHi: '#F7F3EA',
  paperWarm: '#E8DFCE',
  lacquer: '#B83226',
  lacquerBright: '#C0392B',
  ink: '#1D1915',
  inkWarm: '#3A322B',
  gold: '#C59B43'
});

// 5x5 bamboo-bundle (bó tre) tube heights rising in asymmetric stepped tiers to the central spire.
export const LANDMARK81_HEIGHT_GRID = Object.freeze([
  Object.freeze([0.85, 1.38, 1.92, 1.52, 0.94]),
  Object.freeze([1.28, 2.26, 2.94, 2.42, 1.46]),
  Object.freeze([1.82, 3.04, 3.74, 2.78, 1.68]),
  Object.freeze([1.42, 2.52, 3.12, 2.16, 1.22]),
  Object.freeze([0.92, 1.58, 2.02, 1.34, 0.82])
]);

export const LANDMARK81_TUBE_SIZE = 0.215;
export const LANDMARK81_TUBE_PITCH = 0.232;

export function buildLandmark81Tubes() {
  const tubes = [];
  const half = (LANDMARK81_HEIGHT_GRID.length - 1) / 2;

  for (let row = 0; row < LANDMARK81_HEIGHT_GRID.length; row += 1) {
    const line = LANDMARK81_HEIGHT_GRID[row];
    for (let col = 0; col < line.length; col += 1) {
      const height = line[col];
      const isCore = row === 2 && col === 2;
      const isInner = Math.abs(row - 2) <= 1 && Math.abs(col - 2) <= 1;
      const isAccentCap = isCore || (isInner && (row + col) % 2 === 1);
      const tone = (row + col) % 2 === 0 ? LANDMARK81_PALETTE.paperHi : LANDMARK81_PALETTE.paperWarm;

      tubes.push({
        id: `t-${row}-${col}`,
        row,
        col,
        x: (col - half) * LANDMARK81_TUBE_PITCH,
        z: (row - half) * LANDMARK81_TUBE_PITCH,
        width: LANDMARK81_TUBE_SIZE,
        height,
        tone,
        isCore,
        isInner,
        isAccentCap
      });
    }
  }
  return tubes;
}

export function createRotationState(initialAngle = INITIAL_ROTATION_Y) {
  return {
    angle: initialAngle,
    velocity: 0,
    targetAngle: null,
    active: false,
    autoRotateResumeIn: 0,
    autoRotateBlend: 0
  };
}

export function shouldAutoRotate({
  enabled = true,
  reduced = false,
  inView = true,
  pageVisible = true,
  dragging = false
} = {}) {
  return Boolean(enabled && !reduced && inView && pageVisible && !dragging);
}

export function pauseAutoRotate(state, resumeDelaySec = AUTO_ROTATE_RESUME_DELAY_SEC) {
  const safeDelay =
    typeof resumeDelaySec === 'number' && Number.isFinite(resumeDelaySec)
      ? Math.max(0, resumeDelaySec)
      : AUTO_ROTATE_RESUME_DELAY_SEC;
  return {
    ...state,
    autoRotateResumeIn: safeDelay,
    autoRotateBlend: 0
  };
}

export function clampDragDelta(dx, maxDelta = MAX_DRAG_DELTA_PX) {
  if (typeof dx !== 'number' || !Number.isFinite(dx)) return 0;
  const limit = Math.abs(maxDelta);
  if (dx > limit) return limit;
  if (dx < -limit) return -limit;
  return dx;
}

export function classifyPointerGesture(totalDx, totalDy, threshold = GESTURE_LOCK_THRESHOLD_PX) {
  const ax = Math.abs(Number.isFinite(totalDx) ? totalDx : 0);
  const ay = Math.abs(Number.isFinite(totalDy) ? totalDy : 0);
  if (Math.hypot(ax, ay) < threshold) return 'pending';
  return ax > ay ? 'horizontal' : 'vertical';
}

export function computeDragRotationStep(dx, sensitivity = DRAG_SENSITIVITY) {
  const clampedDx = clampDragDelta(dx);
  const deltaAngle = clampedDx * sensitivity;
  const velocity = Math.max(-MAX_VELOCITY, Math.min(MAX_VELOCITY, deltaAngle));
  return { deltaAngle, velocity };
}

export function applyDragDelta(state, dx, sensitivity = DRAG_SENSITIVITY) {
  const { deltaAngle, velocity } = computeDragRotationStep(dx, sensitivity);
  return {
    angle: state.angle + deltaAngle,
    velocity,
    targetAngle: null,
    active: Math.abs(velocity) > VELOCITY_EPSILON,
    autoRotateResumeIn: AUTO_ROTATE_RESUME_DELAY_SEC,
    autoRotateBlend: 0
  };
}

export function applyKeyboardRotation(state, key, stepRad = KEYBOARD_STEP_RAD) {
  if (key !== 'ArrowLeft' && key !== 'ArrowRight') {
    return { state, handled: false };
  }
  const direction = key === 'ArrowRight' ? 1 : -1;
  const baseAngle = state.targetAngle !== null ? state.targetAngle : state.angle;
  return {
    handled: true,
    state: {
      angle: state.angle,
      velocity: 0,
      targetAngle: baseAngle + direction * stepRad,
      active: true,
      autoRotateResumeIn: AUTO_ROTATE_RESUME_DELAY_SEC,
      autoRotateBlend: 0
    }
  };
}

export function stepRotationPhysics(state, dtSeconds = 1 / 60) {
  const safeDt = typeof dtSeconds === 'number' && Number.isFinite(dtSeconds)
    ? Math.min(Math.max(dtSeconds, 0.001), 0.05)
    : 1 / 60;
  const steps = safeDt * 60;
  const currentResumeIn =
    typeof state.autoRotateResumeIn === 'number' && Number.isFinite(state.autoRotateResumeIn)
      ? Math.max(0, state.autoRotateResumeIn)
      : 0;
  const remainingResume = currentResumeIn - safeDt;
  const nextResumeIn = remainingResume <= RESUME_EPSILON ? 0 : remainingResume;

  if (state.targetAngle !== null) {
    const diff = state.targetAngle - state.angle;
    if (Math.abs(diff) <= ANGLE_EPSILON) {
      return {
        angle: state.targetAngle,
        velocity: 0,
        targetAngle: null,
        active: false,
        autoRotateResumeIn: nextResumeIn,
        autoRotateBlend: 0
      };
    }
    const alpha = 1 - Math.pow(1 - TARGET_LERP_FACTOR, steps);
    const nextAngle = state.angle + diff * alpha;
    const remaining = Math.abs(state.targetAngle - nextAngle);
    if (remaining <= ANGLE_EPSILON) {
      return {
        angle: state.targetAngle,
        velocity: 0,
        targetAngle: null,
        active: false,
        autoRotateResumeIn: nextResumeIn,
        autoRotateBlend: 0
      };
    }
    return {
      angle: nextAngle,
      velocity: 0,
      targetAngle: state.targetAngle,
      active: true,
      autoRotateResumeIn: nextResumeIn,
      autoRotateBlend: 0
    };
  }

  if (Math.abs(state.velocity) > VELOCITY_EPSILON) {
    const nextAngle = state.angle + state.velocity * steps;
    const nextVelocity = state.velocity * Math.pow(INERTIA_DAMPING, steps);
    if (Math.abs(nextVelocity) <= VELOCITY_EPSILON) {
      return {
        angle: nextAngle,
        velocity: 0,
        targetAngle: null,
        active: false,
        autoRotateResumeIn: nextResumeIn,
        autoRotateBlend: 0
      };
    }
    return {
      angle: nextAngle,
      velocity: nextVelocity,
      targetAngle: null,
      active: true,
      autoRotateResumeIn: nextResumeIn,
      autoRotateBlend: 0
    };
  }

  return {
    angle: state.angle,
    velocity: 0,
    targetAngle: null,
    active: false,
    autoRotateResumeIn: nextResumeIn,
    autoRotateBlend: state.autoRotateBlend || 0
  };
}

export function stepAutoRotate(state, dtSeconds = 1 / 60, options = {}) {
  const {
    enabled = true,
    reduced = false,
    inView = true,
    pageVisible = true,
    dragging = false,
    speed = AUTO_ROTATE_SPEED_RAD_PER_SEC,
    resumeDelay = AUTO_ROTATE_RESUME_DELAY_SEC,
    rampDuration = AUTO_ROTATE_RAMP_DURATION_SEC
  } = options;

  const safeDt =
    typeof dtSeconds === 'number' && Number.isFinite(dtSeconds)
      ? Math.min(Math.max(dtSeconds, 0), 0.05)
      : 1 / 60;
  const currentResumeIn =
    typeof state.autoRotateResumeIn === 'number' && Number.isFinite(state.autoRotateResumeIn)
      ? Math.max(0, state.autoRotateResumeIn)
      : 0;
  const currentBlend =
    typeof state.autoRotateBlend === 'number' && Number.isFinite(state.autoRotateBlend)
      ? Math.min(Math.max(state.autoRotateBlend, 0), 1)
      : 0;

  if (dragging) {
    return {
      ...state,
      autoRotateResumeIn: Math.max(0, resumeDelay),
      autoRotateBlend: 0,
      autoRotating: false
    };
  }

  if (!shouldAutoRotate({ enabled, reduced, inView, pageVisible, dragging: false })) {
    return {
      ...state,
      autoRotateResumeIn: currentResumeIn,
      autoRotateBlend: 0,
      autoRotating: false
    };
  }

  const manualMotionActive =
    state.targetAngle !== null || Math.abs(state.velocity || 0) > VELOCITY_EPSILON;
  if (manualMotionActive) {
    const remaining = currentResumeIn - safeDt;
    return {
      ...state,
      autoRotateResumeIn: remaining <= RESUME_EPSILON ? 0 : remaining,
      autoRotateBlend: 0,
      autoRotating: false
    };
  }

  if (currentResumeIn > RESUME_EPSILON) {
    const remaining = currentResumeIn - safeDt;
    return {
      ...state,
      autoRotateResumeIn: remaining <= RESUME_EPSILON ? 0 : remaining,
      autoRotateBlend: 0,
      autoRotating: false
    };
  }

  const safeRamp = rampDuration > 0 ? rampDuration : 0;
  const nextBlend = safeRamp > 0 ? Math.min(1, currentBlend + safeDt / safeRamp) : 1;
  const easedFactor = nextBlend * nextBlend * (3 - 2 * nextBlend);
  const deltaAngle = speed * easedFactor * safeDt;

  return {
    ...state,
    angle: state.angle + deltaAngle,
    autoRotateResumeIn: 0,
    autoRotateBlend: nextBlend,
    autoRotating: true
  };
}

export function supportsWebGL() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    if (!gl) return false;
    gl.getExtension?.('WEBGL_lose_context')?.loseContext?.();
    return true;
  } catch {
    return false;
  }
}
