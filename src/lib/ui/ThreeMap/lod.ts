import * as THREE from 'three';
import {
  CENTRE_LOD_FALLOFF,
  LOD_SPLIT_PX,
  MIN_RENDER_ZOOM,
  PREFETCH_FRUSTUM_SCALE,
} from './constants.ts';
import { tileWorldRect } from './heightmap.ts';
import type { TilesMeta, LeafTile } from './three-map-types.ts';

export interface LodSelection {
  /** Leaves that touch the camera's real frustum: what must be drawn. */
  render: LeafTile[];
  /** Leaves only in the widened frustum: loaded ahead of a pan, not drawn. */
  prefetch: LeafTile[];
}

const _frustum = new THREE.Frustum();
const _wideFrustum = new THREE.Frustum();
const _matrix = new THREE.Matrix4();
const _box = new THREE.Box3();
const _wide = new THREE.PerspectiveCamera();

function frustumOf(camera: THREE.PerspectiveCamera, out: THREE.Frustum): void {
  _matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  out.setFromProjectionMatrix(_matrix);
}

/** True if any cell on the ring just outside a leaf's square holds a leaf finer than `limit`. */
function hasFinerNeighbour(
  level: Int8Array,
  grid: number,
  x0: number,
  y0: number,
  side: number,
  limit: number,
): boolean {
  const finer = (cx: number, cy: number): boolean =>
    cx >= 0 && cy >= 0 && cx < grid && cy < grid && level[cy * grid + cx] > limit;
  for (let i = -1; i <= side; i++) {
    if (
      finer(x0 + i, y0 - 1) ||
      finer(x0 + i, y0 + side) ||
      finer(x0 - 1, y0 + i) ||
      finer(x0 + side, y0 + i)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Restricted-quadtree balance: no leaf may sit next to a leaf more than one zoom finer. Keeps tile
 * seams to one level of difference, so skirts stay short and cracks stay thin. Splits the coarser
 * leaf (never merges), repeating until stable.
 */
export function balanceLeaves(leaves: LeafTile[], maxZoom: number): LeafTile[] {
  const grid = 1 << maxZoom;
  const level = new Int8Array(grid * grid).fill(-1);
  const paint = (z: number, x: number, y: number): void => {
    const side = 1 << (maxZoom - z);
    for (let cy = y * side; cy < (y + 1) * side; cy++) {
      for (let cx = x * side; cx < (x + 1) * side; cx++) level[cy * grid + cx] = z;
    }
  };
  let current = leaves;
  for (const [z, x, y] of current) paint(z, x, y);

  for (let pass = 0; pass <= maxZoom; pass++) {
    const next: LeafTile[] = [];
    let changed = false;
    for (const leaf of current) {
      const [z, x, y] = leaf;
      if (z >= maxZoom) {
        next.push(leaf);
        continue;
      }
      const side = 1 << (maxZoom - z);
      const x0 = x * side;
      const y0 = y * side;
      const tooFine = hasFinerNeighbour(level, grid, x0, y0, side, z + 1);
      if (!tooFine) {
        next.push(leaf);
        continue;
      }
      changed = true;
      for (let dy = 0; dy < 2; dy++) {
        for (let dx = 0; dx < 2; dx++) {
          next.push([z + 1, x * 2 + dx, y * 2 + dy]);
          paint(z + 1, x * 2 + dx, y * 2 + dy);
        }
      }
    }
    current = next;
    if (!changed) break;
  }
  return current;
}

/**
 * Centre-biased screen-space-error quadtree selection. A node splits while its projected edge
 * exceeds `LOD_SPLIT_PX`, where its distance is the camera-to-target distance plus
 * `CENTRE_LOD_FALLOFF` times the node's distance from the orbit `target`: the ground under the
 * screen centre gets the finest tiles and detail falls off in rings around it (what the user looks
 * at is sharp whatever the tilt), instead of piling up in the ground nearest the camera. The walk
 * runs over a widened frustum and is balanced 2:1; the leaves touching the real frustum are
 * `render`, the rest of the widened set is `prefetch`.
 */
export function selectLeafTiles(
  camera: THREE.PerspectiveCamera,
  meta: TilesMeta,
  viewHeightPx: number,
  target: THREE.Vector3,
): LodSelection {
  camera.updateMatrixWorld();
  frustumOf(camera, _frustum);
  _wide.copy(camera, false);
  _wide.fov = Math.min(camera.fov * PREFETCH_FRUSTUM_SCALE, 140);
  _wide.aspect = camera.aspect;
  _wide.near = camera.near;
  _wide.far = camera.far;
  _wide.updateProjectionMatrix();
  _wide.updateMatrixWorld();
  frustumOf(_wide, _wideFrustum);

  const minY = Math.min(meta.minZ, meta.maxZ, 0);
  const maxY = Math.max(meta.minZ, meta.maxZ, 0);
  const pxPerRad = viewHeightPx / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)));
  const maxZoom = meta.maxZoom;
  const cameraToTarget = Math.max(camera.position.distanceTo(target), 1);

  const wideLeaves: LeafTile[] = [];
  function visit(z: number, x: number, y: number): void {
    const { worldX0, worldZ0, tileSize } = tileWorldRect(meta, z, x, y);
    _box.min.set(worldX0, minY, worldZ0);
    _box.max.set(worldX0 + tileSize, maxY, worldZ0 + tileSize);
    if (!_wideFrustum.intersectsBox(_box)) return;
    const distance = cameraToTarget + CENTRE_LOD_FALLOFF * _box.distanceToPoint(target);
    const projected = (tileSize / distance) * pxPerRad;
    if (z >= maxZoom || projected <= LOD_SPLIT_PX) {
      wideLeaves.push([z, x, y]);
      return;
    }
    visit(z + 1, x * 2, y * 2);
    visit(z + 1, x * 2 + 1, y * 2);
    visit(z + 1, x * 2, y * 2 + 1);
    visit(z + 1, x * 2 + 1, y * 2 + 1);
  }
  const rootGrid = 1 << MIN_RENDER_ZOOM;
  for (let y = 0; y < rootGrid; y++)
    for (let x = 0; x < rootGrid; x++) visit(MIN_RENDER_ZOOM, x, y);

  const balanced = balanceLeaves(wideLeaves, maxZoom);
  const render: LeafTile[] = [];
  const prefetch: LeafTile[] = [];
  for (const leaf of balanced) {
    const { worldX0, worldZ0, tileSize } = tileWorldRect(meta, leaf[0], leaf[1], leaf[2]);
    _box.min.set(worldX0, minY, worldZ0);
    _box.max.set(worldX0 + tileSize, maxY, worldZ0 + tileSize);
    (_frustum.intersectsBox(_box) ? render : prefetch).push(leaf);
  }
  return { render, prefetch };
}
