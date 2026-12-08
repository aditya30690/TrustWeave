import { Canvas, useFrame } from '@react-three/fiber';
import { Line, OrbitControls, PerformanceMonitor } from '@react-three/drei';
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { usePrefersReducedMotion } from '../hooks/usePrefersReducedMotion';
import { useScrollProgress } from '../hooks/useScrollProgress';
import RealisticHead from './RealisticHead';
import { HEAD_FALLBACK_URL } from './headModelAsset.js';
import { ErrorBoundary } from '../features/ErrorBoundary.jsx';
import './TrustFabric.css';

const DENSITY_CONFIG = {
  desktop: {
    meridians: 14,
    rings: 9,
    segments: 64,
    headOffsetX: 2.45,
    headOffsetY: 0.1,
    headScale: 0.92,
  },

  tablet: {
    meridians: 10,
    rings: 7,
    segments: 48,
    headOffsetX: 1.8,
    headOffsetY: 0.05,
    headScale: 0.75,
  },

  mobile: {
    meridians: 8,
    rings: 6,
    segments: 40,
    headOffsetX: 0,
    headOffsetY: -1.7,
    headScale: 0.56,
  },
};

function getDensityTier() {
  const width = window.innerWidth;

  if (width <= 560) {
    return 'mobile';
  }

  if (width <= 1024) {
    return 'tablet';
  }

  return 'desktop';
}

function useFabricDensity() {
  const [tier, setTier] = useState(getDensityTier);

  useEffect(() => {
    const handleResize = () => {
      setTier(getDensityTier());
    };

    window.addEventListener('resize', handleResize, {
      passive: true,
    });

    return () => {
      window.removeEventListener('resize', handleResize);
    };
  }, []);

  return DENSITY_CONFIG[tier];
}

function FabricMesh({
  meridians,
  rings,
  segments,
  prefersReducedMotion,
  scrollProgress,
}) {
  const groupRef = useRef();

  const lines = useMemo(() => {
    const result = [];

    const radius = 2.8;

    // Vertical / longitude lines
    for (let i = 0; i < meridians; i += 1) {
      const longitude =
        (i / meridians) * Math.PI * 2;

      const points = [];

      for (let j = 0; j <= segments; j += 1) {
        const latitude =
          -Math.PI / 2 +
          (j / segments) * Math.PI;

        const x =
          radius *
          Math.cos(latitude) *
          Math.cos(longitude);

        const y =
          radius * Math.sin(latitude);

        const z =
          radius *
          Math.cos(latitude) *
          Math.sin(longitude);

        points.push(
          new THREE.Vector3(x, y, z)
        );
      }

      result.push(points);
    }

    // Horizontal / latitude rings
    for (let i = 1; i < rings; i += 1) {
      const latitude =
        -Math.PI / 2 +
        (i / rings) * Math.PI;

      const points = [];

      for (let j = 0; j <= segments; j += 1) {
        const longitude =
          (j / segments) * Math.PI * 2;

        const x =
          radius *
          Math.cos(latitude) *
          Math.cos(longitude);

        const y =
          radius * Math.sin(latitude);

        const z =
          radius *
          Math.cos(latitude) *
          Math.sin(longitude);

        points.push(
          new THREE.Vector3(x, y, z)
        );
      }

      result.push(points);
    }

    return result;
  }, [meridians, rings, segments]);

  useFrame((state) => {
    if (!groupRef.current) {
      return;
    }

    if (prefersReducedMotion) {
      return;
    }

    const time = state.clock.getElapsedTime();

    const scrollRotation =
      scrollProgress * Math.PI * 0.6;

    groupRef.current.rotation.y =
      time * 0.08 + scrollRotation;

    groupRef.current.rotation.x =
      Math.sin(time * 0.35) * 0.08;

    groupRef.current.position.y =
      Math.sin(time * 0.5) * 0.06;
  });

  return (
    <group ref={groupRef}>
      {lines.map((points, index) => (
        <Line
          key={index}
          points={points}
          color="#3fd6c4"
          transparent
          opacity={0.09}
          lineWidth={0.7}
        />
      ))}
    </group>
  );
}

function FabricNodes({
  meridians,
  rings,
}) {
  const nodes = useMemo(() => {
    const result = [];
    const radius = 2.82;

    // Selected intersections instead of putting
    // a particle on every line intersection.
    for (let i = 0; i < meridians; i += 2) {
      const longitude =
        (i / meridians) * Math.PI * 2;

      for (let j = 1; j < rings; j += 2) {
        const latitude =
          -Math.PI / 2 +
          (j / rings) * Math.PI;

        const x =
          radius *
          Math.cos(latitude) *
          Math.cos(longitude);

        const y =
          radius * Math.sin(latitude);

        const z =
          radius *
          Math.cos(latitude) *
          Math.sin(longitude);

        result.push([x, y, z]);
      }
    }

    return result;
  }, [meridians, rings]);

  return (
    <>
      {nodes.map((position, index) => (
        <mesh
          key={index}
          position={position}
        >
          <sphereGeometry
            args={[0.025, 8, 8]}
          />

          <meshBasicMaterial
            color="#5fd8e8"
            transparent
            opacity={0.28}
          />
        </mesh>
      ))}
    </>
  );
}

function FabricParticles() {
  const particles = useMemo(() => {
    const count = 45; // sparse: the background supports the character, it does not compete with it
    const result = [];

    // deterministic, evenly scattered points (pure render: same layout every mount, no Math.random)
    const hash = (n) => {
      const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
      return x - Math.floor(x);
    };
    for (let i = 0; i < count; i += 1) {
      const radius =
        2.95 + hash(i + 0.5) * 0.45;

      const theta =
        hash(i + 17.25) * Math.PI * 2;

      const phi =
        Math.acos(
          2 * hash(i + 41.75) - 1
        );

      result.push(
        new THREE.Vector3(
          radius *
            Math.sin(phi) *
            Math.cos(theta),

          radius *
            Math.cos(phi),

          radius *
            Math.sin(phi) *
            Math.sin(theta)
        )
      );
    }

    return result;
  }, []);

  return (
    <>
      {particles.map((position, index) => (
        <mesh
          key={index}
          position={position}
        >
          <sphereGeometry
            args={[0.012, 5, 5]}
          />

          <meshBasicMaterial
            color="#9aa6c4"
            transparent
            opacity={0.22}
          />
        </mesh>
      ))}
    </>
  );
}

function FabricGroup({ onHeadFailed }) {
  const groupRef = useRef();
  const identityRef = useRef();

  const prefersReducedMotion =
    usePrefersReducedMotion();

  const scrollProgress =
    useScrollProgress();

  const density =
    useFabricDensity();

  const mouse = useRef({
    x: 0,
    y: 0,
  });

  const smoothMouse = useRef({
    x: 0,
    y: 0,
  });

  useEffect(() => {
    if (prefersReducedMotion) {
      return undefined;
    }

    const handleMouseMove = (event) => {
      mouse.current = {
        x:
          (event.clientX /
            window.innerWidth) *
            2 -
          1,

        y:
          (event.clientY /
            window.innerHeight) *
            2 -
          1,
      };
    };

    window.addEventListener(
      'mousemove',
      handleMouseMove,
      {
        passive: true,
      }
    );

    return () => {
      window.removeEventListener(
        'mousemove',
        handleMouseMove
      );
    };
  }, [prefersReducedMotion]);

  useFrame((state) => {
    if (prefersReducedMotion) {
      return;
    }

    const time =
      state.clock.getElapsedTime();

    smoothMouse.current.x +=
      (mouse.current.x -
        smoothMouse.current.x) *
      0.04;

    smoothMouse.current.y +=
      (mouse.current.y -
        smoothMouse.current.y) *
      0.04;

    if (groupRef.current) {
      groupRef.current.rotation.y +=
        smoothMouse.current.x * 0.001;

      groupRef.current.rotation.x =
        smoothMouse.current.y * 0.001;

      groupRef.current.position.y =
        Math.sin(time * 0.5) * 0.04;
    }

    if (identityRef.current) {
      identityRef.current.rotation.y =
        Math.sin(time * 0.15) * 0.06 +
        smoothMouse.current.x * 0.2 +
        scrollProgress * 0.35;

      identityRef.current.rotation.x =
        smoothMouse.current.y * 0.08;
    }
  });

  return (
    <>
      <group ref={groupRef}>
        <FabricMesh
          meridians={density.meridians}
          rings={density.rings}
          segments={density.segments}
          prefersReducedMotion={
            prefersReducedMotion
          }
          scrollProgress={scrollProgress}
        />

        <FabricNodes
          meridians={density.meridians}
          rings={density.rings}
        />

        <FabricParticles />
      </group>

      <group
        ref={identityRef}
        position={[
          density.headOffsetX,
          density.headOffsetY,
          0,
        ]}
        scale={density.headScale}
      >
        {/* If the character cannot load or fails its geometry check, the static picture of the same character is shown
            instead (rendered from the same model), never a damaged or different head. */}
        <ErrorBoundary name="3D head" fallback={<ReportHeadFailure onFail={onHeadFailed} />}>
          <Suspense fallback={null}>
            <RealisticHead reducedMotion={prefersReducedMotion} />
          </Suspense>
        </ErrorBoundary>
      </group>
    </>
  );
}

// Renders the 3D scene only while it is on screen. Scrolled away, the render loop pauses (frameloop "never"), so the
// GPU and CPU are free for the rest of the page; it resumes as soon as the scene is visible again. The scene, its
// WebGL context and its animations are kept, so nothing is rebuilt.
function useOnScreen(ref) {
  const [onScreen, setOnScreen] = useState(true);
  const [pageVisible, setPageVisible] = useState(() => typeof document === 'undefined' || !document.hidden);
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof IntersectionObserver !== 'function') return undefined;
    const observer = new IntersectionObserver(([entry]) => setOnScreen(entry.isIntersecting), { threshold: 0 });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  // Also stop rendering while the tab is hidden (browsers usually pause animation frames there; this makes it certain).
  useEffect(() => {
    const onVisibility = () => setPageVisible(!document.hidden);
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);
  return onScreen && pageVisible;
}

// Low-powered or data-saving devices get a lighter canvas (no antialiasing, 1x pixel ratio). Same scene and motion.
const LOW_POWER =
  typeof navigator !== 'undefined' &&
  (Boolean(navigator.connection && navigator.connection.saveData) ||
    (navigator.hardwareConcurrency || 8) <= 4 ||
    (navigator.deviceMemory || 8) <= 4);

const STATIC_FALLBACK = (
  <img className="trust-fabric__fallback" src={HEAD_FALLBACK_URL} alt="" decoding="async" />
);

// Rendered inside the canvas when the 3D head fails: tells the page to show the static picture over the canvas.
function ReportHeadFailure({ onFail }) {
  useEffect(() => {
    onFail();
  }, [onFail]);
  return null;
}

// The GPU can drop the WebGL context (driver reset, memory pressure, too many tabs). Preventing the default lets the
// browser restore it, and three.js then rebuilds its resources, instead of leaving a dead canvas.
function keepContextRestorable({ gl }) {
  gl.domElement.addEventListener('webglcontextlost', (event) => event.preventDefault(), { passive: false });
}

function TrustFabric() {
  const wrapperRef = useRef(null);
  const onScreen = useOnScreen(wrapperRef);
  // Adaptive quality: start at most 1.5x pixel ratio (1x on low-power devices) and drop to 1x if the frame rate falls.
  const [dpr, setDpr] = useState(LOW_POWER ? 1 : 1.5);
  const [headFailed, setHeadFailed] = useState(false);
  const onHeadFailed = useCallback(() => setHeadFailed(true), []);

  return (
    <div className="trust-fabric" ref={wrapperRef}>
      {/* Without WebGL (or if the scene fails), a static picture keeps the hero intact. */}
      <ErrorBoundary name="Landing 3D scene" fallback={STATIC_FALLBACK}>
      <Canvas
        fallback={STATIC_FALLBACK}
        onCreated={keepContextRestorable}
        frameloop={onScreen ? 'always' : 'never'}
        camera={{
          position: [0, 0, 8],
          fov: 45,
        }}
        dpr={dpr}
        gl={{
          antialias: !LOW_POWER,
          alpha: true,
          powerPreference: 'high-performance',
        }}
      >
        <PerformanceMonitor
          onDecline={() => setDpr(1)}
          onIncline={() => setDpr(LOW_POWER ? 1 : 1.5)}
          flipflops={3}
          onFallback={() => setDpr(1)}
        />
        {/* low ambient: the head has its own cinematic lights; a strong ambient flattened and whitened the skin */}
        <ambientLight intensity={0.14} />

        <FabricGroup onHeadFailed={onHeadFailed} />

        <OrbitControls
          enableZoom={false}
          enablePan={false}
          enableRotate={false}
        />
      </Canvas>
      </ErrorBoundary>
      {headFailed && STATIC_FALLBACK}
    </div>
  );
}

export default TrustFabric;