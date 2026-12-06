import * as THREE from 'three';
import type { Renderer } from 'three/webgpu';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { CameraRig } from './cameraRig.ts';
import { orbitPosition } from './debugStats.ts';
import {
  CAMERA_FOV_DEG,
  FOG_FAR,
  LOOK_UP_ANGLE_FAR_DEG,
  NEAR_PLANE_ALTITUDE_FRACTION,
  NEAR_PLANE_MAX,
  NEAR_PLANE_MIN,
  LOOK_UP_ANGLE_NEAR_DEG,
  ROTATE_SPEED_FAR,
  PERSPECTIVE_MAX_DISTANCE,
  PERSPECTIVE_START_DISTANCE,
  ROTATE_SPEED_NEAR,
  ROTATION_LERP_DISTANCE,
  TOUCH_GESTURE_LOCK_PX,
  TOUCH_TILT_RAD_PER_VIEW_HEIGHT,
  ZOOM_DAMPING_FACTOR,
} from './constants.ts';
import type { TilesMeta } from './three-map-types.ts';
import { topDownDistance, worldXZToPx, zoomForMetersPerCssPx, type MapViewState } from './view.ts';
import { wheelLogDelta } from './wheel.ts';

export interface PerspectiveRig extends CameraRig {
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  /**
   * Eases the camera to a north-up, straight-down view of the same target at the same scale (the
   * 2D view's pose), like Google Maps before it flattens to 2D. Resolves when it lands, or at once
   * if the user grabs the map and cancels it.
   */
  animateToTopDown: (seconds: number) => Promise<void>;
}

const easeInOut = (t: number): number => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);

/**
 * The tilting 3D rig. `OrbitControls` is deliberately hobbled: `{ LEFT: null, MIDDLE: DOLLY,
 * RIGHT: ROTATE }`, no pan, no built-in zoom. Custom drivers replace the defaults: an inertial
 * exponential wheel/button zoom here, and the ground-anchored one-finger/left-drag pan in
 * `groundPan.ts`. On touch one finger only pans; two fingers drive the camera here like a phone
 * map, in one of two mutually exclusive modes picked by the first clear movement and held until
 * a finger lifts (Google Maps): pinch zooms and twisting rotates the map with the fingers (as if
 * grabbed), or dragging both fingers vertically tilts (up tilts toward the horizon, the inverse
 * of a grab).
 * Rotate speed and the look-up cap lerp with the zoom fraction in `update(dt)`.
 */
export function createPerspectiveRig(
  renderer: Renderer,
  meta: TilesMeta,
  minDistance = 30,
): PerspectiveRig {
  const camera = new THREE.PerspectiveCamera(
    CAMERA_FOV_DEG,
    window.innerWidth / window.innerHeight,
    // The near plane must sit inside the zoom range: close-up editors (minDistance 4 m)
    // need a tight near plane, the main map keeps the default 5 m.
    Math.min(5, minDistance * 0.4),
    FOG_FAR,
  );

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.minDistance = minDistance;
  controls.maxDistance = PERSPECTIVE_MAX_DISTANCE;

  camera.position.set(0, PERSPECTIVE_START_DISTANCE, 0);
  camera.lookAt(controls.target);
  controls.mouseButtons = { LEFT: null, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.ROTATE };
  controls.enablePan = false;
  controls.enableZoom = false;
  controls.touches = { ONE: null, TWO: null };

  let zoomLog = 0;
  const onWheel = (event: WheelEvent): void => {
    event.preventDefault();
    cancelGlide();
    const deltaLog = wheelLogDelta(event);
    if (deltaLog !== 0 && zoomLog > 0 !== deltaLog > 0) {
      zoomLog = 0;
    }
    zoomLog += deltaLog;
  };
  renderer.domElement.addEventListener('wheel', onWheel, { passive: false });

  // ---- top-down glide ----
  interface Glide {
    elapsed: number;
    seconds: number;
    from: THREE.Spherical;
    toRadius: number;
    dTheta: number;
    resolve: () => void;
  }
  let glide: Glide | undefined;
  function cancelGlide(): void {
    glide?.resolve();
    glide = undefined;
  }
  const wrapTheta = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));

  // ---- dynamic clip planes ----
  // The near plane follows the camera's height above the highest terrain, so a depth buffer of
  // plain 24 bits (reversed, see the scene) resolves ridge lines from a few metres to the whole map.
  const corners: [number, number][] = [
    [-meta.widthMeters / 2, -meta.heightMeters / 2],
    [meta.widthMeters / 2, -meta.heightMeters / 2],
    [-meta.widthMeters / 2, meta.heightMeters / 2],
    [meta.widthMeters / 2, meta.heightMeters / 2],
  ];
  function updateClipPlanes(): void {
    const height = Math.max(camera.position.y - Math.max(meta.maxZ, 0), 0);
    const near = THREE.MathUtils.clamp(
      height * NEAR_PLANE_ALTITUDE_FRACTION,
      Math.min(NEAR_PLANE_MIN, minDistance * 0.4),
      NEAR_PLANE_MAX,
    );
    let farthest = 0;
    for (const [cx, cz] of corners) {
      farthest = Math.max(
        farthest,
        Math.hypot(cx - camera.position.x, cz - camera.position.z, camera.position.y),
      );
    }
    const far = THREE.MathUtils.clamp(farthest * 1.1, near * 20, FOG_FAR);
    const changed = (a: number, b: number): boolean => Math.abs(a - b) > 0.05 * b;
    if (changed(near, camera.near) || changed(far, camera.far)) {
      camera.near = near;
      camera.far = far;
      camera.updateProjectionMatrix();
    }
  }

  /**
   * Moves the camera on its orbit around the target: scales the distance by `factor` (within the
   * zoom limits), turns the azimuth by `theta` (counter-clockwise from above for positive) and
   * the polar angle by `phi` (positive tilts toward the horizon, up to `maxPolarAngle`).
   */
  function orbitBy(factor: number, theta = 0, phi = 0): void {
    const spherical = new THREE.Spherical().setFromVector3(
      camera.position.clone().sub(controls.target),
    );
    spherical.radius = THREE.MathUtils.clamp(
      spherical.radius * factor,
      controls.minDistance,
      controls.maxDistance,
    );
    spherical.theta += theta;
    spherical.phi = THREE.MathUtils.clamp(spherical.phi + phi, 1e-4, controls.maxPolarAngle);
    camera.position.setFromSpherical(spherical).add(controls.target);
  }

  function integrateZoom(dt: number): void {
    if (zoomLog === 0) return;
    orbitBy(Math.exp(zoomLog));
    zoomLog *= Math.pow(1 - ZOOM_DAMPING_FACTOR, dt * 60);
    if (Math.abs(zoomLog) < 0.002) zoomLog = 0;
  }

  // Two-finger gesture, applied straight from the finger deltas (no inertia, the fingers are the
  // damping). The first clear movement locks one mode until a finger lifts, so tilting never
  // jitters with zoom/rotate noise and vice versa: `tilt` (midpoint's vertical travel) or
  // `zoomRotate` (spread -> zoom, twist -> azimuth).
  /** The view's CSS height (not the canvas's: the canvas may be larger), set by `resize`. */
  let viewHeight = renderer.domElement.clientHeight;
  const touches = new Map<number, { x: number; y: number }>();
  interface Pinch {
    spread: number;
    angle: number;
    midY: number;
  }
  const wrapAngle = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));
  let pinch: Pinch | undefined;
  let pinchStart: Pinch | undefined;
  let pinchMode: 'pending' | 'tilt' | 'zoomRotate' = 'pending';
  const readPinch = (): Pinch | undefined => {
    if (touches.size !== 2) return undefined;
    const [a, b] = [...touches.values()];
    return {
      spread: Math.hypot(a.x - b.x, a.y - b.y),
      // Screen y points down, so an increasing angle is a clockwise twist.
      angle: Math.atan2(b.y - a.y, b.x - a.x),
      midY: (a.y + b.y) / 2,
    };
  };
  const onPointerDown = (event: PointerEvent): void => {
    cancelGlide();
    if (event.pointerType === 'mouse') return;
    touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
    pinch = readPinch();
    pinchStart = pinch;
    pinchMode = 'pending';
  };
  /** Picks the gesture's mode once one movement clearly dominates; undefined while ambiguous. */
  const chooseMode = (start: Pinch, next: Pinch): 'tilt' | 'zoomRotate' | undefined => {
    const drag = Math.abs(next.midY - start.midY);
    const spreadTravel = Math.abs(next.spread - start.spread);
    // The arc each finger sweeps around the midpoint, in px.
    const twistTravel = Math.abs(wrapAngle(next.angle - start.angle)) * (next.spread / 2);
    if (Math.max(drag, spreadTravel, twistTravel) < TOUCH_GESTURE_LOCK_PX) return undefined;
    return drag > spreadTravel && drag > twistTravel ? 'tilt' : 'zoomRotate';
  };
  const onPointerMove = (event: PointerEvent): void => {
    const touch = touches.get(event.pointerId);
    if (!touch) return;
    touch.x = event.clientX;
    touch.y = event.clientY;
    const next = readPinch();
    if (!pinch || !pinchStart || !next) return;
    if (pinchMode === 'pending') {
      const chosen = chooseMode(pinchStart, next);
      if (!chosen) return;
      pinchMode = chosen;
      // Measure from here: the deadzone's travel is discarded rather than jumping on lock.
      pinch = next;
      zoomLog = 0;
      return;
    }
    zoomLog = 0;
    if (pinchMode === 'tilt') {
      // Fingers up (negative dy) tilt toward the horizon (+phi).
      const dy = next.midY - pinch.midY;
      orbitBy(1, 0, (-dy / Math.max(viewHeight, 1)) * TOUCH_TILT_RAD_PER_VIEW_HEIGHT);
    } else {
      const factor = next.spread > 0 && pinch.spread > 0 ? pinch.spread / next.spread : 1;
      // The map follows a clockwise twist, so the camera orbits the other way round (+theta).
      orbitBy(factor, wrapAngle(next.angle - pinch.angle));
    }
    pinch = next;
  };
  const onPointerEnd = (event: PointerEvent): void => {
    touches.delete(event.pointerId);
    pinch = undefined;
    pinchStart = undefined;
  };
  const dom = renderer.domElement;
  dom.addEventListener('pointerdown', onPointerDown);
  dom.addEventListener('pointermove', onPointerMove);
  dom.addEventListener('pointerup', onPointerEnd);
  dom.addEventListener('pointercancel', onPointerEnd);

  /** Pending zoom-button travel in accumulator log-units. Buttons feed this
   * instead of teleporting the camera, so each click glides. */
  let buttonZoomPending = 0;

  // Shift+left-drag rotates. OrbitControls hardcodes "modifiers on a ROTATE mapping =
  // pan", and pan is disabled — so shift+left mapped to ROTATE would do nothing.
  // The inverse trick works: mapping LEFT to PAN makes the modifier branch take the
  // ROTATE path (enableRotate is on), while the no-modifier path is a no-op because
  // enablePan is false (and groundPan ignores shift presses anyway). OrbitControls
  // reads mouseButtons at pointerdown, so a mid-press switch is harmless.
  const setShiftRotate = (event: KeyboardEvent): void => {
    if (event.key !== 'Shift' || event.repeat) return;
    controls.mouseButtons = { ...controls.mouseButtons, LEFT: THREE.MOUSE.PAN };
  };
  const clearShiftRotate = (event: KeyboardEvent): void => {
    if (event.key !== 'Shift') return;
    controls.mouseButtons = { ...controls.mouseButtons, LEFT: null };
  };
  window.addEventListener('keydown', setShiftRotate);
  window.addEventListener('keyup', clearShiftRotate);
  // A shift release between a drag's pointerdown and pointerup would leave OrbitControls
  // rotating without the button mapped - re-sync on blur (alt-tab, window switch).
  const clearShiftRotateOnBlur = (): void => {
    controls.mouseButtons = { ...controls.mouseButtons, LEFT: null };
  };
  window.addEventListener('blur', clearShiftRotateOnBlur);

  return {
    camera,
    controls,
    update(dt) {
      const distance = camera.position.distanceTo(controls.target);
      const t = THREE.MathUtils.clamp(
        (distance - controls.minDistance) / (ROTATION_LERP_DISTANCE - controls.minDistance),
        0,
        1,
      );
      controls.rotateSpeed = THREE.MathUtils.lerp(ROTATE_SPEED_NEAR, ROTATE_SPEED_FAR, t);
      controls.maxPolarAngle = THREE.MathUtils.degToRad(
        THREE.MathUtils.lerp(LOOK_UP_ANGLE_NEAR_DEG, LOOK_UP_ANGLE_FAR_DEG, t),
      );
      // Drain queued button clicks into the shared inertial accumulator.
      if (buttonZoomPending !== 0) {
        zoomLog += buttonZoomPending;
        buttonZoomPending = 0;
      }
      if (glide) {
        zoomLog = 0;
        glide.elapsed += dt;
        const t = Math.min(glide.elapsed / glide.seconds, 1);
        const e = easeInOut(t);
        const spherical = new THREE.Spherical(
          glide.from.radius * (glide.toRadius / glide.from.radius) ** e,
          glide.from.phi * (1 - e) + 1e-4 * e,
          glide.from.theta + glide.dTheta * e,
        );
        camera.position.setFromSpherical(spherical).add(controls.target);
        if (t >= 1) cancelGlide();
      } else {
        integrateZoom(dt);
      }
      updateClipPlanes();
      controls.update();
    },
    jumpTo(pose) {
      cancelGlide();
      zoomLog = 0;
      buttonZoomPending = 0;
      controls.target.set(...pose.target);
      orbitPosition(pose, camera.position);
      updateClipPlanes();
      controls.update();
    },
    animateToTopDown(seconds) {
      cancelGlide();
      const from = new THREE.Spherical().setFromVector3(
        camera.position.clone().sub(controls.target),
      );
      const state = this.getViewState();
      const toRadius = THREE.MathUtils.clamp(
        topDownDistance(state.zoom, Math.max(viewHeight, 1), CAMERA_FOV_DEG),
        controls.minDistance,
        controls.maxDistance,
      );
      const dTheta = wrapTheta(-from.theta);
      if (seconds <= 0 || (from.phi < 1e-3 && Math.abs(dTheta) < 1e-3)) return Promise.resolve();
      return new Promise<void>((resolve) => {
        glide = { elapsed: 0, seconds, from, toRadius, dTheta, resolve };
      });
    },
    stepBy(logStep) {
      // Damping DECAYS the queue each frame, so the accumulator integrates
      // ~1/ZOOM_DAMPING_FACTOR (≈2.86x) of whatever it holds. Queue the deficit
      // complement so the glide lands exactly on logStep.
      buttonZoomPending += logStep * ZOOM_DAMPING_FACTOR;
    },
    getViewState(): MapViewState {
      // The visible world height at the target (distance * 2 tan(fov/2)) over the view height
      // is the same metres-per-CSS-px an orthographic view at that zoom would show.
      const distance = camera.position.distanceTo(controls.target);
      const visibleHeight = 2 * distance * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
      const cssHeight = Math.max(viewHeight, 1);
      return {
        center: worldXZToPx(controls.target.x, controls.target.z, meta),
        zoom: zoomForMetersPerCssPx(visibleHeight / cssHeight),
      };
    },
    resize(width, height) {
      viewHeight = height;
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
    },
    dispose() {
      cancelGlide();
      renderer.domElement.removeEventListener('wheel', onWheel);
      dom.removeEventListener('pointerdown', onPointerDown);
      dom.removeEventListener('pointermove', onPointerMove);
      dom.removeEventListener('pointerup', onPointerEnd);
      dom.removeEventListener('pointercancel', onPointerEnd);
      window.removeEventListener('keydown', setShiftRotate);
      window.removeEventListener('keyup', clearShiftRotate);
      window.removeEventListener('blur', clearShiftRotateOnBlur);
    },
  };
}
