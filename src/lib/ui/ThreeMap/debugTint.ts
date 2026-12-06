import * as THREE from 'three';
import { TILE_LEVEL_COLORS, TILE_LEVEL_CROP_DARKEN } from './constants.ts';

/** Debug tile-level tint: the colour for the zoom of the data a patch draws, darker when the patch
 * is a crop of a coarser ancestor (`dataZ < z`). Written into `out`. */
export function tileLevelColor(dataZ: number, z: number, out: THREE.Color): THREE.Color {
  const index = Math.min(Math.max(Math.round(dataZ), 0), TILE_LEVEL_COLORS.length - 1);
  out.setHex(TILE_LEVEL_COLORS[index]);
  if (dataZ < z) out.multiplyScalar(1 - TILE_LEVEL_CROP_DARKEN);
  return out;
}

/**
 * Debug outline of a terrain patch's footprint: its border as built by `buildTileGeometry` (vertex
 * index pairs in `userData.outline`, one per merged run along each edge), lifted a little so the
 * line is not buried in the surface.
 */
export function buildEdgeOutline(
  geometry: THREE.BufferGeometry,
  color: number,
  tileSize: number,
): THREE.LineSegments {
  const positions = geometry.getAttribute('position');
  const pairs = (geometry.userData.outline ?? []) as number[];
  const lift = Math.max(1, tileSize * 0.004);
  const out: number[] = [];
  for (const i of pairs) out.push(positions.getX(i), positions.getY(i) + lift, positions.getZ(i));
  const lines = new THREE.BufferGeometry();
  lines.setAttribute('position', new THREE.Float32BufferAttribute(out, 3));
  const material = new THREE.LineBasicMaterial({ color, fog: false });
  const mesh = new THREE.LineSegments(lines, material);
  mesh.frustumCulled = false;
  return mesh;
}
