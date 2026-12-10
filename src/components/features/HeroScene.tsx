import { useMemo, useRef, useEffect, Suspense } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { EffectComposer, Bloom } from '@react-three/postprocessing';
import * as THREE from 'three';
import LogoMark, { HeroLighting, CAMERA_LOOK_TARGET, CAMERA_BASE_POSITION, HERO_CENTER } from './LogoMark';
import { ScanlineDissolveEffect } from '@/lib/three/ScanlineDissolveEffect';
import { usePrefersReducedMotion } from '@/hooks/usePrefersReducedMotion';

// The hero is a single continuously-moving subject — the Kivaro cube mark
// (LogoMark) — redrawn by ScanlineDissolveEffect as scanlines that peel
// off into a stream of dashes. There is no assemble/hold/disperse cycle:
// the mark drifts, the dashes flow, the line gaps travel across its
// surface, and scrolling pushes all of it faster, so the scene is never
// at rest and never cuts.
const REVEAL_DELAY = 0.25;
const REVEAL_DURATION = 1.8;
// Scanline spacing in CSS pixels.
const SCANLINE_PERIOD = 3.5;
const CAMERA_FOV = 55;
// The canvas covers the whole hero section, which below lg (and on short
// desktop windows) is taller than it is wide. A perspective camera keeps
// its vertical field of view, so a tall canvas sees only a thin vertical
// slice of the scene and the mark — framed right of centre for the
// desktop text column — ends up cut off at the right edge. Below this
// aspect ratio ViewportFraming keeps the desktop's horizontal framing and
// extends the frame downward instead.
const MIN_FRAME_ASPECT = 1.1;
// Matches Tailwind's lg: the hero is a single stacked column below it.
const LG_WIDTH = 1024;

function easeOutCubic(t: number) {
  return 1 - Math.pow(1 - t, 3);
}

function ScanlinePass({ reducedMotion }: { reducedMotion: boolean }) {
  const { viewport } = useThree();
  const effect = useMemo(() => new ScanlineDissolveEffect({ period: SCANLINE_PERIOD }), []);
  const flow = useRef(0);
  const lastScroll = useRef(0);
  const scrollBoost = useRef(0);

  useEffect(() => {
    effect.set('uPixelRatio', viewport.dpr);
  }, [effect, viewport.dpr]);

  useEffect(() => () => effect.dispose(), [effect]);

  useFrame((state, delta) => {
    const dt = Math.min(delta, 0.1);
    const t = state.clock.elapsedTime;
    if (reducedMotion) {
      effect.set('uReveal', 1);
      effect.set('uStream', 0.6);
      return;
    }
    // The stream's clock runs faster while the page is scrolling and eases
    // back after — scrolling visibly stirs the hero instead of the graphic
    // ignoring it.
    const y = window.scrollY;
    const velocity = Math.abs(y - lastScroll.current) / Math.max(dt, 1e-3);
    lastScroll.current = y;
    scrollBoost.current = THREE.MathUtils.damp(scrollBoost.current, Math.min(velocity / 600, 2.5), 3, dt);
    flow.current += dt * (1 + scrollBoost.current);

    effect.set('uFlow', flow.current);
    effect.set('uReveal', easeOutCubic(THREE.MathUtils.clamp((t - REVEAL_DELAY) / REVEAL_DURATION, 0, 1)));
    effect.set('uStream', 0.85 + 0.15 * Math.sin(t * 0.4) + Math.min(scrollBoost.current, 1) * 0.3);
  });

  return <primitive object={effect} dispose={null} />;
}

// Idle drift + pointer-parallax + a gentle scroll-linked drift, so the
// camera reads as alive even before the user moves the mouse. Scroll is
// read directly off window.scrollY inside the frame loop and clamped to a
// small range so it never fights the page's own scroll feel. Damped by
// real elapsed time rather than a fixed per-frame fraction, so the glide
// feels the same on 60Hz and 120Hz screens.
function CameraRig() {
  const { camera } = useThree();
  const pointerTarget = useRef({ x: 0, y: 0 });

  useEffect(() => {
    const handleMove = (e: PointerEvent) => {
      pointerTarget.current.x = (e.clientX / window.innerWidth - 0.5) * 2;
      pointerTarget.current.y = (e.clientY / window.innerHeight - 0.5) * 2;
    };
    window.addEventListener('pointermove', handleMove);
    return () => window.removeEventListener('pointermove', handleMove);
  }, []);

  useFrame((state, delta) => {
    const scrollDrift = THREE.MathUtils.clamp(window.scrollY / 900, 0, 1);
    const idle = Math.sin(state.clock.elapsedTime * 0.06) * 0.15;
    const dt = Math.min(delta, 0.1);
    camera.position.x = THREE.MathUtils.damp(camera.position.x, CAMERA_BASE_POSITION[0] + pointerTarget.current.x * 0.5 + idle - scrollDrift * 0.35, 1.3, dt);
    camera.position.y = THREE.MathUtils.damp(camera.position.y, CAMERA_BASE_POSITION[1] - pointerTarget.current.y * 0.25 - scrollDrift * 0.3, 1.3, dt);
    camera.lookAt(CAMERA_LOOK_TARGET[0], CAMERA_LOOK_TARGET[1], CAMERA_LOOK_TARGET[2]);
  });

  return null;
}

// Where the mark's centre sits in the desktop framing, in NDC.
const MARK_NDC = (() => {
  const probe = new THREE.PerspectiveCamera(CAMERA_FOV, MIN_FRAME_ASPECT, 0.1, 24);
  probe.position.set(...CAMERA_BASE_POSITION);
  probe.lookAt(...CAMERA_LOOK_TARGET);
  probe.updateMatrixWorld();
  return new THREE.Vector3(...HERO_CENTER).project(probe);
})();
// The mark's width (sway included) as a share of the frame's width, read
// off a desktop render; used to size it in pixels below lg.
const MARK_WIDTH_SHARE = 0.34;
// Below lg: the mark's width in CSS px, at most this or a third of the
// screen, whichever is smaller.
const STACKED_MARK_MAX_PX = 150;

// Keeps the whole mark in frame on tall canvases (see MIN_FRAME_ASPECT):
// the camera renders a MIN_FRAME_ASPECT frame and a view offset places
// the canvas window on it. At lg and up the frame is centred on the first
// screen, so the mark keeps its desktop place and the frame just extends
// down the section. Below lg, where the copy is one stacked column, the frame is
// scaled and shifted so the mark sits at a fixed size at the right edge,
// level with the first call-to-action button (data-hero-mark-anchor) — the open
// space beside the buttons — rather than behind the headline or cut off.
function ViewportFraming({ reducedMotion }: { reducedMotion: boolean }) {
  const camera = useThree((s) => s.camera) as THREE.PerspectiveCamera;
  const size = useThree((s) => s.size);
  const gl = useThree((s) => s.gl);
  const anchorY = useRef<number | null>(null);

  useEffect(() => {
    const canvas = gl.domElement;
    const anchor = canvas.closest('section')?.querySelector<HTMLElement>('[data-hero-mark-anchor]');
    if (!anchor) return;
    // The first button: on phones the row wraps to two lines, and lining
    // up with the first keeps the mark clear of the floating chat button
    // in the bottom-right corner.
    const target = anchor.firstElementChild ?? anchor;
    const measure = () => {
      const a = target.getBoundingClientRect();
      const c = canvas.getBoundingClientRect();
      anchorY.current = a.top + a.height / 2 - c.top;
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(anchor);
    observer.observe(canvas);
    // Again once the hero copy's entrance animation has settled.
    const settle = window.setTimeout(measure, 1500);
    return () => {
      observer.disconnect();
      window.clearTimeout(settle);
    };
  }, [gl]);

  // Runs every frame because R3F resets the camera's aspect on resize.
  useFrame(() => {
    // CameraRig aims the camera when motion is on; without it, aim here.
    if (reducedMotion) camera.lookAt(...CAMERA_LOOK_TARGET);
    const { width, height } = size;
    const stacked = width < LG_WIDTH && anchorY.current !== null;
    if (!stacked && width / height >= MIN_FRAME_ASPECT) {
      if (camera.view?.enabled) camera.clearViewOffset();
      return;
    }
    let frameWidth = width;
    let offsetX = 0;
    // Desktop layout: centre the frame on the part of the hero visible on
    // load, so the mark keeps its desktop place relative to the screen.
    let offsetY = (width / MIN_FRAME_ASPECT - Math.min(height, window.innerHeight)) / 2;
    if (stacked) {
      const markPx = Math.min(width / 3, STACKED_MARK_MAX_PX);
      frameWidth = markPx / MARK_WIDTH_SHARE;
      const frameHeight = frameWidth / MIN_FRAME_ASPECT;
      const margin = Math.max(12, width * 0.04);
      const targetX = width - margin - markPx / 2;
      const targetY = anchorY.current!;
      offsetX = ((MARK_NDC.x + 1) / 2) * frameWidth - targetX;
      offsetY = ((1 - MARK_NDC.y) / 2) * frameHeight - targetY;
    }
    camera.aspect = MIN_FRAME_ASPECT;
    camera.setViewOffset(frameWidth, frameWidth / MIN_FRAME_ASPECT, offsetX, offsetY, width, height);
  });

  return null;
}

function Scene({ reducedMotion }: { reducedMotion: boolean }) {
  useFrame((state) => {
    if (reducedMotion) state.invalidate();
  });

  return (
    <>
      <HeroLighting />
      <LogoMark reducedMotion={reducedMotion} />
      {!reducedMotion && <CameraRig />}
      <ViewportFraming reducedMotion={reducedMotion} />
      <EffectComposer multisampling={0}>
        <ScanlinePass reducedMotion={reducedMotion} />
        <Bloom luminanceThreshold={0.25} luminanceSmoothing={0.6} intensity={0.7} radius={0.5} mipmapBlur />
      </EffectComposer>
    </>
  );
}

export default function HeroScene() {
  const reducedMotion = usePrefersReducedMotion();
  // Always-on frameloop for the hero: an earlier viewport-based switch to
  // 'demand' froze its clock-driven animation (nothing calls invalidate()),
  // so only reduced motion drops to 'demand'.
  return (
    <div className="absolute inset-0" aria-hidden="true">
      <Canvas
        // The scanline and bloom passes are full-screen, so their cost
        // scales with pixel count; DPR stays capped below 2.
        dpr={[1, 1.75]}
        gl={{ antialias: false, alpha: true, powerPreference: 'high-performance' }}
        camera={{ position: CAMERA_BASE_POSITION, fov: CAMERA_FOV, near: 0.1, far: 24 }}
        frameloop={reducedMotion ? 'demand' : 'always'}
        style={{ pointerEvents: 'none' }}
      >
        <Suspense fallback={null}>
          <Scene reducedMotion={reducedMotion} />
        </Suspense>
      </Canvas>
    </div>
  );
}
