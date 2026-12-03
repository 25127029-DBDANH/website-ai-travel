import { useReducedMotion } from 'motion/react';
import {
  Component,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState
} from 'react';
import { usePreferences } from '../../context/PreferencesContext.jsx';
import { useI18n } from '../../i18n/I18nContext.jsx';
import { cn } from '../../lib/cn.js';
import {
  applyDragDelta,
  applyKeyboardRotation,
  AUTO_ROTATE_RESUME_DELAY_SEC,
  classifyPointerGesture,
  createRotationState,
  pauseAutoRotate,
  shouldAutoRotate,
  supportsWebGL
} from './landmark81Logic.js';

const Landmark81Canvas = lazy(() => import('./Landmark81Canvas.jsx'));

class CanvasErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch() {
    this.props.onError?.();
  }

  render() {
    if (this.state.hasError) return null;
    return this.props.children;
  }
}

// Crisp architectural geometry SVG fallback for Landmark 81 (used before 3D loads,
// under prefers-reduced-motion, or when WebGL is unavailable/lost).
function Landmark81StaticSvg() {
  const columns = [
    { x: 26, y: 122, w: 12, h: 42, fill: '#E8DFCE', cap: '#3A322B' },
    { x: 39, y: 98, w: 12, h: 66, fill: '#F7F3EA', cap: '#B83226' },
    { x: 52, y: 74, w: 12, h: 90, fill: '#E8DFCE', cap: '#3A322B' },
    { x: 65, y: 50, w: 14, h: 114, fill: '#F7F3EA', cap: '#B83226' },
    { x: 80, y: 66, w: 12, h: 98, fill: '#E8DFCE', cap: '#B83226' },
    { x: 93, y: 92, w: 12, h: 72, fill: '#F7F3EA', cap: '#3A322B' },
    { x: 106, y: 118, w: 12, h: 46, fill: '#E8DFCE', cap: '#3A322B' }
  ];

  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 144 184"
      width="144"
      height="184"
      className="h-full w-full select-none"
      data-landmark-svg="true"
    >
      {/* Warm circular plinth shadow */}
      <ellipse cx="72" cy="170" rx="54" ry="8" fill="#1D1915" fillOpacity="0.12" />
      <polygon points="24,164 120,164 126,170 18,170" fill="#1D1915" />
      <rect x="26" y="160" width="92" height="4" rx="1" fill="#3A322B" />

      {/* Back stepped bamboo shafts for architectural depth */}
      <rect x="33" y="108" width="11" height="54" fill="#D6CBB8" />
      <rect x="46" y="84" width="11" height="78" fill="#D6CBB8" />
      <rect x="86" y="80" width="11" height="82" fill="#D6CBB8" />
      <rect x="99" y="104" width="11" height="58" fill="#D6CBB8" />

      {/* Primary bundled bamboo facade */}
      {columns.map((col) => (
        <g key={col.x}>
          <rect
            x={col.x}
            y={col.y}
            width={col.w}
            height={col.h}
            fill={col.fill}
            stroke="#1D1915"
            strokeOpacity="0.24"
            strokeWidth="0.9"
          />
          {/* Right bevel shade */}
          <rect
            x={col.x + col.w - 3}
            y={col.y}
            width="3"
            height={col.h}
            fill="#1D1915"
            fillOpacity="0.08"
          />
          {/* Terrace cap */}
          <rect x={col.x} y={col.y - 3} width={col.w} height="3.5" fill={col.cap} />
        </g>
      ))}

      {/* Subtle structural sky-terrace bands on inner core */}
      <line x1="52" y1="106" x2="92" y2="106" stroke="#3A322B" strokeWidth="1.2" strokeOpacity="0.45" />
      <line x1="65" y1="82" x2="79" y2="82" stroke="#3A322B" strokeWidth="1.2" strokeOpacity="0.55" />

      {/* Tapered lacquer crown & gold spire */}
      <polygon points="65,47 79,47 75,34 69,34" fill="#C0392B" />
      <polygon points="69,34 75,34 73,24 71,24" fill="#F7F3EA" stroke="#1D1915" strokeOpacity="0.25" strokeWidth="0.7" />
      <line x1="72" y1="24" x2="72" y2="9" stroke="#C59B43" strokeWidth="1.8" strokeLinecap="round" />
      <polygon points="72,5 74.8,9 72,13 69.2,9" fill="#C59B43" />
    </svg>
  );
}

export default function Landmark81Tower({ reduced: reducedProp, autoRotate: autoRotateProp }) {
  const { t } = useI18n();
  const prefCtx = usePreferences();
  const prefs = prefCtx?.prefs;
  const motionReduced = useReducedMotion();

  const isReduced =
    typeof reducedProp === 'boolean'
      ? reducedProp
      : Boolean(motionReduced);

  const stageRef = useRef(null);
  const controllerRef = useRef(createRotationState());
  const draggingRef = useRef(false);
  const lastAngleStrRef = useRef(null);
  const gestureRef = useRef({
    active: false,
    pointerId: null,
    pointerType: 'mouse',
    startX: 0,
    startY: 0,
    lastX: 0,
    axis: 'pending'
  });

  const [hasEnteredView, setHasEnteredView] = useState(false);
  const [isInViewport, setIsInViewport] = useState(false);
  const [isPageVisible, setIsPageVisible] = useState(() =>
    typeof document === 'undefined' ? true : !document.hidden
  );
  const [afterFirstPaint, setAfterFirstPaint] = useState(false);
  const [hasWebGL, setHasWebGL] = useState(false);
  const [webglFailed, setWebglFailed] = useState(false);
  const [webglReady, setWebglReady] = useState(false);
  const [dragging, setDragging] = useState(false);

  const syncAngleAttributes = useCallback((angle) => {
    const node = stageRef.current;
    if (!node) return;
    const formatted = angle.toFixed(3);
    if (lastAngleStrRef.current === formatted) return;
    lastAngleStrRef.current = formatted;
    node.setAttribute('data-angle', formatted);
    node.setAttribute('data-rotation-rad', formatted);
  }, []);

  useLayoutEffect(() => {
    syncAngleAttributes(controllerRef.current.angle);
  }, [syncAngleAttributes]);

  useEffect(() => {
    setHasWebGL(supportsWebGL());
  }, []);

  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    const handleVisibility = () => setIsPageVisible(!document.hidden);
    document.addEventListener('visibilitychange', handleVisibility);
    handleVisibility();
    return () => document.removeEventListener('visibilitychange', handleVisibility);
  }, []);

  useEffect(() => {
    const node = stageRef.current;
    if (!node) return undefined;
    if (typeof IntersectionObserver === 'undefined') {
      setHasEnteredView(true);
      setIsInViewport(true);
      return undefined;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries.some((entry) => entry.isIntersecting);
        setIsInViewport(visible);
        if (visible) setHasEnteredView(true);
      },
      { rootMargin: '80px' }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!hasEnteredView || isReduced || !hasWebGL || webglFailed) return undefined;
    let cancelled = false;
    let idleId = 0;
    let timerId = 0;
    const rafId = requestAnimationFrame(() => {
      if (cancelled) return;
      if (typeof window.requestIdleCallback === 'function') {
        idleId = window.requestIdleCallback(() => {
          if (!cancelled) setAfterFirstPaint(true);
        }, { timeout: 600 });
      } else {
        timerId = window.setTimeout(() => {
          if (!cancelled) setAfterFirstPaint(true);
        }, 80);
      }
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
      if (idleId && typeof window.cancelIdleCallback === 'function') {
        window.cancelIdleCallback(idleId);
      }
      if (timerId) clearTimeout(timerId);
    };
  }, [hasEnteredView, isReduced, hasWebGL, webglFailed]);

  const shouldMountCanvas = !isReduced && hasWebGL && !webglFailed && hasEnteredView && afterFirstPaint;
  const interactive = shouldMountCanvas && webglReady;
  const autoRotatePrefEnabled =
    typeof autoRotateProp === 'boolean'
      ? autoRotateProp
      : prefs?.landingHeroAutoRotate !== false;
  const canAutoRotate =
    interactive &&
    shouldAutoRotate({
      enabled: autoRotatePrefEnabled,
      reduced: isReduced,
      inView: isInViewport,
      pageVisible: isPageVisible,
      dragging: false
    });

  useEffect(() => {
    if (!shouldMountCanvas) setWebglReady(false);
  }, [shouldMountCanvas]);

  const handleWebGLFailure = useCallback(() => {
    setWebglFailed(true);
    setWebglReady(false);
  }, []);

  const handleWebGLReady = useCallback(() => {
    setWebglReady(true);
  }, []);

  const pauseTowerAutoRotate = useCallback(() => {
    const controller = controllerRef.current;
    controller.cancelResumeTimer?.();
    const paused = pauseAutoRotate(controller, AUTO_ROTATE_RESUME_DELAY_SEC);
    controller.autoRotateResumeIn = paused.autoRotateResumeIn;
    controller.autoRotateBlend = paused.autoRotateBlend;
  }, []);

  const endGesture = useCallback((event) => {
    const gesture = gestureRef.current;
    if (!gesture.active) return;
    if (event?.pointerId != null && gesture.pointerId !== event.pointerId) return;

    const stage = stageRef.current;
    if (stage && gesture.pointerId != null && stage.hasPointerCapture?.(gesture.pointerId)) {
      try {
        stage.releasePointerCapture(gesture.pointerId);
      } catch {
        // Ignore if capture already released.
      }
    }

    const wasDragging = draggingRef.current;
    gesture.active = false;
    gesture.pointerId = null;
    gesture.axis = 'pending';
    draggingRef.current = false;
    setDragging(false);
    if (wasDragging) {
      pauseTowerAutoRotate();
    }
    controllerRef.current.requestFrame?.();
  }, [pauseTowerAutoRotate]);

  const handlePointerDown = useCallback(
    (event) => {
      if (!interactive) return;
      if (event.pointerType === 'mouse' && event.button !== 0) return;

      gestureRef.current = {
        active: true,
        pointerId: event.pointerId,
        pointerType: event.pointerType || 'mouse',
        startX: event.clientX,
        startY: event.clientY,
        lastX: event.clientX,
        axis: event.pointerType === 'mouse' ? 'horizontal' : 'pending'
      };

      if (event.pointerType === 'mouse') {
        draggingRef.current = true;
        controllerRef.current.velocity = 0;
        controllerRef.current.targetAngle = null;
        pauseTowerAutoRotate();
        setDragging(true);
        try {
          event.currentTarget.setPointerCapture(event.pointerId);
        } catch {
          // Pointer capture unsupported in synthetic test events.
        }
      }
    },
    [interactive, pauseTowerAutoRotate]
  );

  const handlePointerMove = useCallback(
    (event) => {
      if (!interactive) return;
      const gesture = gestureRef.current;
      if (!gesture.active || gesture.pointerId !== event.pointerId) return;

      if (gesture.axis === 'pending') {
        const nextAxis = classifyPointerGesture(
          event.clientX - gesture.startX,
          event.clientY - gesture.startY
        );
        if (nextAxis === 'pending') return;
        if (nextAxis === 'vertical') {
          // Yield to vertical page scroll immediately.
          gesture.active = false;
          gesture.pointerId = null;
          return;
        }
        gesture.axis = 'horizontal';
        gesture.lastX = event.clientX;
        draggingRef.current = true;
        controllerRef.current.velocity = 0;
        controllerRef.current.targetAngle = null;
        pauseTowerAutoRotate();
        setDragging(true);
        return;
      }

      if (gesture.axis !== 'horizontal') return;
      const dx = event.clientX - gesture.lastX;
      gesture.lastX = event.clientX;
      if (dx === 0) return;

      controllerRef.current.cancelResumeTimer?.();
      const next = applyDragDelta(controllerRef.current, dx);
      controllerRef.current.angle = next.angle;
      controllerRef.current.velocity = next.velocity;
      controllerRef.current.targetAngle = next.targetAngle;
      controllerRef.current.active = next.active;
      controllerRef.current.autoRotateResumeIn = next.autoRotateResumeIn;
      controllerRef.current.autoRotateBlend = next.autoRotateBlend;
      syncAngleAttributes(next.angle);
      controllerRef.current.requestFrame?.();
    },
    [interactive, pauseTowerAutoRotate, syncAngleAttributes]
  );

  const handleKeyDown = useCallback(
    (event) => {
      if (!interactive) return;
      const { state: next, handled } = applyKeyboardRotation(controllerRef.current, event.key);
      if (!handled) return;
      event.preventDefault();
      controllerRef.current.cancelResumeTimer?.();
      controllerRef.current.angle = next.angle;
      controllerRef.current.velocity = next.velocity;
      controllerRef.current.targetAngle = next.targetAngle;
      controllerRef.current.active = next.active;
      controllerRef.current.autoRotateResumeIn = next.autoRotateResumeIn;
      controllerRef.current.autoRotateBlend = next.autoRotateBlend;
      syncAngleAttributes(next.targetAngle ?? next.angle);
      controllerRef.current.requestFrame?.();
    },
    [interactive, syncAngleAttributes]
  );

  const ariaLabel = interactive ? t('hero.landmark3dAria') : t('hero.landmarkStaticAria');

  return (
    <div
      ref={stageRef}
      role="img"
      tabIndex={0}
      aria-label={ariaLabel}
      aria-roledescription={interactive ? t('hero.landmark3dRole') : undefined}
      data-landmark-mode={interactive ? '3d' : 'svg'}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={endGesture}
      onPointerCancel={endGesture}
      onLostPointerCapture={endGesture}
      onKeyDown={handleKeyDown}
      className={cn(
        'landmark81-stage relative h-[144px] w-[134px] shrink-0 rounded-xl focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-vn-lacquer sm:h-[172px] sm:w-[152px]',
        interactive && (dragging ? 'cursor-grabbing' : 'cursor-grab')
      )}
    >
      {(!shouldMountCanvas || !webglReady) && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-1">
          <Landmark81StaticSvg />
        </div>
      )}
      {shouldMountCanvas && (
        <div
          className={cn(
            'absolute inset-0',
            webglReady ? 'opacity-100' : 'opacity-0'
          )}
        >
          <CanvasErrorBoundary onError={handleWebGLFailure}>
            <Suspense fallback={null}>
              <Landmark81Canvas
                controllerRef={controllerRef}
                draggingRef={draggingRef}
                canAutoRotate={canAutoRotate}
                onAngleChange={syncAngleAttributes}
                onContextLost={handleWebGLFailure}
                onReady={handleWebGLReady}
              />
            </Suspense>
          </CanvasErrorBoundary>
        </div>
      )}
    </div>
  );
}
