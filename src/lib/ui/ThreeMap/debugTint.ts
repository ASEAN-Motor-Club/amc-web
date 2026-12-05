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
 * Debug outline of a terrain patch's footprint: the four border rows of its grid, lifted a little so
 * the line is not buried in the surface. The geometry is `N * N` grid vertices followed by skirt
 * vertices (see `buildTileGeometry`), so `N` follows from the vertex count.
 */
export function buildEdgeOutline(
  geometry: THREE.BufferGeometry,
  color: number,
  tileSize: number,
): THREE.LineSegments {
  const positions = geometry.getAttribute('position');
  const n = Math.round(Math.sqrt(positions.count + 4) - 2);
  const lift = Math.max(1, tileSize * 0.004);
  const at = (row: number, col: number): number[] => {
    const i = row * n + col;
    return [positions.getX(i), positions.getY(i) + lift, positions.getZ(i)];
  };
  const out: number[] = [];
  const segment = (a: number[], b: number[]): void => {
    out.push(...a, ...b);
  };
  for (let i = 0; i < n - 1; i++) {
    segment(at(0, i), at(0, i + 1));
    segment(at(n - 1, i), at(n - 1, i + 1));
    segment(at(i, 0), at(i + 1, 0));
    segment(at(i, n - 1), at(i + 1, n - 1));
  }
  const lines = new THREE.BufferGeometry();
  lines.setAttribute('position', new THREE.Float32BufferAttribute(out, 3));
  const material = new THREE.LineBasicMaterial({ color, fog: false });
  const mesh = new THREE.LineSegments(lines, material);
  mesh.frustumCulled = false;
  return mesh;
}
