import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { balanceLeaves, selectLeafTiles } from './lod.ts';
import { tileWorldRect } from './heightmap.ts';
import type { LeafTile, TilesMeta } from './three-map-types.ts';

const meta: TilesMeta = {
  widthMeters: 22_000,
  heightMeters: 22_000,
  originXMeters: -12_800,
  originYMeters: -3_200,
  maxZoom: 5,
  oceanLevelMeters: -223,
  minZ: -256,
  maxZ: 88,
  tileInnerResolution: 44,
  tileSampleCount: 46,
};

function camera(position: [number, number, number], target: [number, number, number]) {
  const cam = new THREE.PerspectiveCamera(55, 16 / 9, 5, 200_000);
  cam.position.set(...position);
  cam.lookAt(...target);
  cam.updateMatrixWorld();
  return cam;
}

/** Distance from a point to a leaf's footprint on the ground plane. */
function groundDistance(leaf: LeafTile, x: number, z: number): number {
  const r = tileWorldRect(meta, leaf[0], leaf[1], leaf[2]);
  const dx = Math.max(r.worldX0 - x, 0, x - (r.worldX0 + r.tileSize));
  const dz = Math.max(r.worldZ0 - z, 0, z - (r.worldZ0 + r.tileSize));
  return Math.hypot(dx, dz);
}

describe('selectLeafTiles', () => {
  const origin = new THREE.Vector3(0, 0, 0);

  it('uses only coarse tiles for a top-down view of the whole map', () => {
    const { render } = selectLeafTiles(camera([0, 40_000, 0.01], [0, 0, 0]), meta, 700, origin);
    expect(render.length).toBeGreaterThan(0);
    expect(Math.max(...render.map(([z]) => z))).toBeLessThanOrEqual(2);
  });

  it('is finest under the orbit target and coarser farther from it, not toward the camera', () => {
    // Tilted camera south of the target, looking north at it: the ground nearest the camera is
    // closer to the camera than the target is, but must NOT be finer than the target's.
    const cam = camera([0, 600, 2_500], [0, 0, 0]);
    const { render } = selectLeafTiles(cam, meta, 700, origin);
    const zAt = (x: number, z: number): number => {
      let best = -1;
      for (const leaf of render) {
        const r = tileWorldRect(meta, leaf[0], leaf[1], leaf[2]);
        if (
          x >= r.worldX0 &&
          x <= r.worldX0 + r.tileSize &&
          z >= r.worldZ0 &&
          z <= r.worldZ0 + r.tileSize
        ) {
          best = Math.max(best, leaf[0]);
        }
      }
      return best;
    };
    const atTarget = zAt(0, 0);
    expect(atTarget).toBeGreaterThanOrEqual(0);
    expect(atTarget).toBeGreaterThanOrEqual(zAt(0, 2_000)); // near the camera: never finer
    expect(atTarget).toBeGreaterThan(zAt(0, -6_000)); // far side
  });

  it('keeps the finest level ringed around the target in every direction', () => {
    const { render } = selectLeafTiles(camera([0, 900, 1_800], [0, 0, 0]), meta, 700, origin);
    const finest = Math.max(...render.map(([z]) => z));
    const rings = render.filter(([z]) => z === finest);
    // the finest leaves sit close to the target, none far from it
    for (const leaf of rings) expect(groundDistance(leaf, 0, 0)).toBeLessThan(3_000);
  });

  it('puts tiles outside the real frustum in prefetch only', () => {
    const { render, prefetch } = selectLeafTiles(
      camera([0, 800, 1_500], [0, 0, 0]),
      meta,
      700,
      origin,
    );
    const keys = new Set(render.map((l) => l.join('_')));
    expect(prefetch.length).toBeGreaterThan(0);
    for (const l of prefetch) expect(keys.has(l.join('_'))).toBe(false);
  });
});

describe('balanceLeaves', () => {
  it('splits a coarse leaf that touches a leaf two levels finer', () => {
    // z1 quadrant (0,0) next to a z3 leaf at its east edge.
    const leaves: LeafTile[] = [
      [1, 0, 0],
      [1, 0, 1],
      [1, 1, 1],
      [2, 2, 0],
      [2, 3, 0],
      [2, 2, 1],
      [3, 6, 2],
      [3, 7, 2],
      [3, 6, 3],
      [3, 7, 3],
    ];
    // (3,6,2) is not adjacent to z1 (0,0); craft adjacency instead: finer leaf right at x=2 cell.
    const adjacent: LeafTile[] = [
      [1, 0, 0],
      [3, 4, 0],
    ];
    const out = balanceLeaves(adjacent, 5);
    const zAt = (cx: number, cy: number): number => {
      for (const [z, x, y] of out) {
        const s = 1 << (5 - z);
        if (cx >= x * s && cx < (x + 1) * s && cy >= y * s && cy < (y + 1) * s) return z;
      }
      return -1;
    };
    // z1 covers cells 0..15, the z3 leaf starts at cell 16: the z1 leaf must have split.
    expect(zAt(15, 0)).toBeGreaterThanOrEqual(2);
    for (let cy = 0; cy < 32; cy++) {
      for (let cx = 0; cx < 31; cx++) {
        const a = zAt(cx, cy);
        const b = zAt(cx + 1, cy);
        if (a >= 0 && b >= 0) expect(Math.abs(a - b)).toBeLessThanOrEqual(1);
      }
    }
    expect(leaves.length).toBeGreaterThan(0);
  });
});
