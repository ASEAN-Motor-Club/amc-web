import * as THREE from 'three';

export interface DebugStatsInput {
  position: THREE.Vector3;
  target: THREE.Vector3;
  rotation: THREE.Euler;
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
    `tris   terrain ${int(input.terrainTriangles)} (${input.patches} patches)`,
    `       frame ${int(input.frameTriangles)}  draws ${int(input.drawCalls)}`,
  ].join('\n');
}
