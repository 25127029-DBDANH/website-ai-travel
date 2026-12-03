import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { useCallback, useEffect, useMemo, useRef } from 'react';
import {
  BoxGeometry,
  ConeGeometry,
  CylinderGeometry,
  MeshStandardMaterial,
  OctahedronGeometry
} from 'three';
import {
  buildLandmark81Tubes,
  LANDMARK81_PALETTE,
  stepAutoRotate,
  stepRotationPhysics,
  VELOCITY_EPSILON
} from './landmark81Logic.js';

const TOWER_TUBES = buildLandmark81Tubes();
const PLINTH_HEIGHT = 0.14;
const CORE_TOP = 3.74;

function TowerModel({ controllerRef, draggingRef, canAutoRotate, onAngleChange }) {
  const groupRef = useRef(null);
  const canAutoRotateRef = useRef(canAutoRotate);
  const onAngleChangeRef = useRef(onAngleChange);
  const resumeTimerRef = useRef(null);
  const { invalidate } = useThree();

  const resources = useMemo(() => {
    const unitBox = new BoxGeometry(1, 1, 1);
    const plinthBaseGeo = new CylinderGeometry(0.96, 1.04, PLINTH_HEIGHT, 8);
    const plinthRingGeo = new CylinderGeometry(0.84, 0.88, 0.05, 8);
    const crownLowerGeo = new ConeGeometry(0.155, 0.38, 4);
    const crownUpperGeo = new ConeGeometry(0.08, 0.24, 4);
    const spireMastGeo = new CylinderGeometry(0.014, 0.024, 0.44, 6);
    const spireTipGeo = new OctahedronGeometry(0.038, 0);

    const paperHiMat = new MeshStandardMaterial({
      color: LANDMARK81_PALETTE.paperHi,
      roughness: 0.46,
      metalness: 0.08
    });
    const paperWarmMat = new MeshStandardMaterial({
      color: LANDMARK81_PALETTE.paperWarm,
      roughness: 0.52,
      metalness: 0.06
    });
    const lacquerMat = new MeshStandardMaterial({
      color: LANDMARK81_PALETTE.lacquer,
      roughness: 0.36,
      metalness: 0.14
    });
    const lacquerBrightMat = new MeshStandardMaterial({
      color: LANDMARK81_PALETTE.lacquerBright,
      roughness: 0.32,
      metalness: 0.16
    });
    const inkMat = new MeshStandardMaterial({
      color: LANDMARK81_PALETTE.ink,
      roughness: 0.62,
      metalness: 0.12
    });
    const inkWarmMat = new MeshStandardMaterial({
      color: LANDMARK81_PALETTE.inkWarm,
      roughness: 0.56,
      metalness: 0.14
    });
    const goldMat = new MeshStandardMaterial({
      color: LANDMARK81_PALETTE.gold,
      roughness: 0.28,
      metalness: 0.48
    });

    return {
      geometries: [
        unitBox,
        plinthBaseGeo,
        plinthRingGeo,
        crownLowerGeo,
        crownUpperGeo,
        spireMastGeo,
        spireTipGeo
      ],
      materials: [
        paperHiMat,
        paperWarmMat,
        lacquerMat,
        lacquerBrightMat,
        inkMat,
        inkWarmMat,
        goldMat
      ],
      unitBox,
      plinthBaseGeo,
      plinthRingGeo,
      crownLowerGeo,
      crownUpperGeo,
      spireMastGeo,
      spireTipGeo,
      paperHiMat,
      paperWarmMat,
      lacquerMat,
      lacquerBrightMat,
      inkMat,
      inkWarmMat,
      goldMat
    };
  }, []);

  const clearResumeTimer = useCallback(() => {
    if (resumeTimerRef.current !== null) {
      window.clearTimeout(resumeTimerRef.current);
      resumeTimerRef.current = null;
    }
  }, []);

  const scheduleResume = useCallback(
    (delaySec) => {
      clearResumeTimer();
      if (!canAutoRotateRef.current || draggingRef.current) return;
      const delayMs = Math.max(16, Math.round(delaySec * 1000));
      resumeTimerRef.current = window.setTimeout(() => {
        resumeTimerRef.current = null;
        if (!canAutoRotateRef.current || draggingRef.current) return;
        const controller = controllerRef.current;
        controller.autoRotateResumeIn = 0;
        invalidate();
      }, delayMs);
    },
    [clearResumeTimer, controllerRef, draggingRef, invalidate]
  );

  useEffect(() => {
    onAngleChangeRef.current = onAngleChange;
  }, [onAngleChange]);

  useEffect(() => {
    canAutoRotateRef.current = canAutoRotate;
    const controller = controllerRef.current;
    if (!canAutoRotate) {
      clearResumeTimer();
      controller.autoRotateBlend = 0;
      return;
    }
    if (draggingRef.current) return;
    if (controller.autoRotateResumeIn > 0) {
      scheduleResume(controller.autoRotateResumeIn);
    } else {
      invalidate();
    }
  }, [canAutoRotate, clearResumeTimer, controllerRef, draggingRef, invalidate, scheduleResume]);

  useEffect(() => {
    const controller = controllerRef.current;
    controller.requestFrame = invalidate;
    controller.cancelResumeTimer = clearResumeTimer;
    if (groupRef.current) {
      groupRef.current.rotation.y = controller.angle;
    }
    onAngleChangeRef.current?.(controller.angle);
    invalidate();
    return () => {
      clearResumeTimer();
      if (controller.requestFrame === invalidate) {
        controller.requestFrame = null;
      }
      if (controller.cancelResumeTimer === clearResumeTimer) {
        controller.cancelResumeTimer = null;
      }
      for (const geometry of resources.geometries) geometry.dispose();
      for (const material of resources.materials) material.dispose();
    };
  }, [clearResumeTimer, controllerRef, invalidate, resources]);

  useFrame((_, delta) => {
    const group = groupRef.current;
    if (!group) return;

    const controller = controllerRef.current;
    if (draggingRef.current) {
      clearResumeTimer();
      controller.autoRotateBlend = 0;
      group.rotation.y = controller.angle;
      onAngleChangeRef.current?.(controller.angle);
      return;
    }

    const needsManualStep =
      controller.targetAngle !== null || Math.abs(controller.velocity) > VELOCITY_EPSILON;
    if (needsManualStep) {
      clearResumeTimer();
      const next = stepRotationPhysics(controller, delta);
      controller.angle = next.angle;
      controller.velocity = next.velocity;
      controller.targetAngle = next.targetAngle;
      controller.active = next.active;
      controller.autoRotateResumeIn = next.autoRotateResumeIn;
      controller.autoRotateBlend = next.autoRotateBlend;
      group.rotation.y = controller.angle;
      onAngleChangeRef.current?.(controller.angle);
      if (next.active) {
        invalidate();
      } else if (canAutoRotateRef.current) {
        if (controller.autoRotateResumeIn > 0) {
          scheduleResume(controller.autoRotateResumeIn);
        } else {
          invalidate();
        }
      }
      return;
    }

    controller.velocity = 0;
    controller.active = false;

    if (canAutoRotateRef.current) {
      if (controller.autoRotateResumeIn > 0) {
        controller.autoRotateBlend = 0;
        if (resumeTimerRef.current === null) {
          scheduleResume(controller.autoRotateResumeIn);
        }
      } else {
        const next = stepAutoRotate(controller, delta, {
          enabled: true,
          reduced: false,
          inView: true,
          pageVisible: true,
          dragging: false
        });
        controller.angle = next.angle;
        controller.autoRotateResumeIn = next.autoRotateResumeIn;
        controller.autoRotateBlend = next.autoRotateBlend;
        if (next.autoRotating) {
          invalidate();
        }
      }
    } else {
      clearResumeTimer();
      controller.autoRotateBlend = 0;
    }

    group.rotation.y = controller.angle;
    onAngleChangeRef.current?.(controller.angle);
  });

  return (
    <group ref={groupRef} position={[0, -1.62, 0]} scale={0.76}>
      {/* Architectural plinth base */}
      <mesh
        geometry={resources.plinthBaseGeo}
        material={resources.inkMat}
        position={[0, PLINTH_HEIGHT / 2, 0]}
        rotation={[0, Math.PI / 8, 0]}
      />
      <mesh
        geometry={resources.plinthRingGeo}
        material={resources.inkWarmMat}
        position={[0, PLINTH_HEIGHT + 0.025, 0]}
        rotation={[0, Math.PI / 8, 0]}
      />

      {/* 25 bundled bamboo tubes (5x5 grid) */}
      {TOWER_TUBES.map((tube) => {
        const baseY = PLINTH_HEIGHT + 0.04;
        const bodyMat =
          tube.tone === LANDMARK81_PALETTE.paperHi ? resources.paperHiMat : resources.paperWarmMat;
        const capHeight = tube.isAccentCap ? 0.065 : 0.032;
        const capMat = tube.isAccentCap ? resources.lacquerMat : resources.inkWarmMat;

        return (
          <group key={tube.id} position={[tube.x, baseY, tube.z]}>
            <mesh
              geometry={resources.unitBox}
              material={bodyMat}
              position={[0, tube.height / 2, 0]}
              scale={[tube.width, tube.height, tube.width]}
            />
            <mesh
              geometry={resources.unitBox}
              material={capMat}
              position={[0, tube.height + capHeight / 2, 0]}
              scale={[tube.width * 0.96, capHeight, tube.width * 0.96]}
            />
            {tube.isInner && (
              <mesh
                geometry={resources.unitBox}
                material={resources.inkWarmMat}
                position={[0, tube.height * 0.62, 0]}
                scale={[tube.width * 1.03, 0.024, tube.width * 1.03]}
              />
            )}
          </group>
        );
      })}

      {/* Tapered lacquer crown & gold spire on top of central core */}
      <mesh
        geometry={resources.crownLowerGeo}
        material={resources.lacquerBrightMat}
        position={[0, PLINTH_HEIGHT + 0.04 + CORE_TOP + 0.24, 0]}
        rotation={[0, Math.PI / 4, 0]}
      />
      <mesh
        geometry={resources.crownUpperGeo}
        material={resources.paperHiMat}
        position={[0, PLINTH_HEIGHT + 0.04 + CORE_TOP + 0.48, 0]}
        rotation={[0, Math.PI / 4, 0]}
      />
      <mesh
        geometry={resources.spireMastGeo}
        material={resources.goldMat}
        position={[0, PLINTH_HEIGHT + 0.04 + CORE_TOP + 0.72, 0]}
      />
      <mesh
        geometry={resources.spireTipGeo}
        material={resources.goldMat}
        position={[0, PLINTH_HEIGHT + 0.04 + CORE_TOP + 0.95, 0]}
      />
    </group>
  );
}

export default function Landmark81Canvas({
  controllerRef,
  draggingRef,
  canAutoRotate = false,
  onAngleChange,
  onContextLost,
  onReady
}) {
  const domElementRef = useRef(null);
  const lostHandlerRef = useRef(null);

  useEffect(() => {
    return () => {
      const domEl = domElementRef.current;
      const handler = lostHandlerRef.current;
      if (domEl && handler) {
        domEl.removeEventListener('webglcontextlost', handler);
      }
      domElementRef.current = null;
      lostHandlerRef.current = null;
    };
  }, []);

  return (
    <Canvas
      frameloop="demand"
      dpr={[1, 1.5]}
      gl={{ alpha: true, antialias: true, powerPreference: 'low-power' }}
      camera={{ position: [0, 1.6, 7.2], fov: 32 }}
      style={{ width: '100%', height: '100%', display: 'block', pointerEvents: 'none' }}
      onCreated={({ gl }) => {
        const domEl = gl.domElement;
        const handleLost = (event) => {
          event.preventDefault();
          onContextLost?.();
        };
        domEl.addEventListener('webglcontextlost', handleLost, false);
        domElementRef.current = domEl;
        lostHandlerRef.current = handleLost;
        onReady?.();
      }}
    >
      <ambientLight intensity={0.85} color="#FAF6EE" />
      <directionalLight position={[5, 8, 6]} intensity={1.35} color="#FFF8EE" />
      <directionalLight position={[-5, 3, -4]} intensity={0.65} color="#E6B88A" />
      <TowerModel
        controllerRef={controllerRef}
        draggingRef={draggingRef}
        canAutoRotate={canAutoRotate}
        onAngleChange={onAngleChange}
      />
    </Canvas>
  );
}
