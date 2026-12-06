import * as THREE from 'three';

export interface DebugStatsInput {
  position: THREE.Vector3;
  target: THREE.Vector3;
  rotation: THREE.Euler;
  /** The pose `__map.jump()` returns to (the scene's `getPose`). */
  pose: CameraPose;
  /** Triangles in the mounted terrain patches (skirts included). */
  terrainTriangles: number;
  /** Mounted terrain patches. */
  patches: number;
  /** Triangles the renderer drew last frame (terrain, dots, labels, overlays). */
  frameTriangles: number;
  drawCalls: number;
}

const fmt = (n: number, digits = 1): string => n.toFixed(digits);
const int = (n: number): string => Math.round(n).toLocaleString('en-US');

/**
 * Camera pose of an orbit rig around `target`: azimuth is the compass bearing the camera looks
 * along (0 = north / -Z, 90 = east), tilt is the angle from straight down (0 = top-down).
 */
export function orbitPose(
  position: THREE.Vector3,
  target: THREE.Vector3,
): { azimuth: number; tilt: number; distance: number } {
  const dx = position.x - target.x;
  const dy = position.y - target.y;
  const dz = position.z - target.z;
  const distance = Math.hypot(dx, dy, dz);
  const azimuth = (THREE.MathUtils.radToDeg(Math.atan2(dx, dz)) + 360) % 360;
  const tilt =
    distance > 0
      ? THREE.MathUtils.radToDeg(Math.acos(THREE.MathUtils.clamp(dy / distance, -1, 1)))
      : 0;
  return { azimuth, tilt, distance };
}

/** An exact camera pose: the orbit target (world meters) and the camera's place around it, in
 * {@link orbitPose} terms (degrees, meters). What the dev console's `__map.jump()` takes. */
export interface CameraPose {
  target: [x: number, y: number, z: number];
  azimuth: number;
  tilt: number;
  distance: number;
}

/** The dev-only `window.__map` console handle. */
export interface MapConsole {
  /** The exact camera pose now (2D: as the top-down 3D camera showing the same scale). */
  pose: () => CameraPose;
  /** Puts the camera at `pose` at once; 2D keeps its north-up, top-down view. */
  jump: (pose: CameraPose) => void;
  /** Last frame's triangles and draw calls, and the mounted terrain's. */
  stats: () => RenderStats;
}

export interface RenderStats {
  terrainTriangles: number;
  patches: number;
  frameTriangles: number;
  drawCalls: number;
}

/** Inverse of {@link orbitPose}: where the camera sits for `pose`. */
export function orbitPosition(pose: CameraPose, out = new THREE.Vector3()): THREE.Vector3 {
  const az = THREE.MathUtils.degToRad(pose.azimuth);
  const tilt = THREE.MathUtils.degToRad(pose.tilt);
  const ground = pose.distance * Math.sin(tilt);
  const [x, y, z] = pose.target;
  return out.set(
    x + ground * Math.sin(az),
    y + pose.distance * Math.cos(tilt),
    z + ground * Math.cos(az),
  );
}

/** The pose of a camera at `position` orbiting `target`, rounded to centimetres/hundredths. */
export function cameraPose(position: THREE.Vector3, target: THREE.Vector3): CameraPose {
  const round = (n: number): number => Math.round(n * 100) / 100;
  const { azimuth, tilt, distance } = orbitPose(position, target);
  return {
    target: [round(target.x), round(target.y), round(target.z)],
    azimuth: round(azimuth),
    tilt: round(tilt),
    distance: round(distance),
  };
}

/** The console command that jumps back to this pose (shown in the readout, copy and paste). */
export function jumpCommand(pose: CameraPose): string {
  return `__map.jump(${JSON.stringify(pose)})`;
}

/** The dev-only debug readout: camera position and rotation, and triangle counts. */
export function formatDebugStats(input: DebugStatsInput): string {
  const { position: p, target: t, rotation: r } = input;
  const { azimuth, tilt, distance } = orbitPose(p, t);
  const deg = THREE.MathUtils.radToDeg;
  return [
    `pos    ${fmt(p.x)}, ${fmt(p.y)}, ${fmt(p.z)} m`,
    `target ${fmt(t.x)}, ${fmt(t.y)}, ${fmt(t.z)} m`,
    `rot    ${fmt(deg(r.x))}, ${fmt(deg(r.y))}, ${fmt(deg(r.z))} deg (xyz)`,
    `orbit  az ${fmt(azimuth)}  tilt ${fmt(tilt)}  dist ${fmt(distance, 0)} m`,
    `jump   ${jumpCommand(input.pose)}`,
    `tris   terrain ${int(input.terrainTriangles)} (${input.patches} patches)`,
    `       frame ${int(input.frameTriangles)}  draws ${int(input.drawCalls)}`,
  ].join('\n');
}
