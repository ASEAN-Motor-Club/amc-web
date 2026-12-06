import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { createRoadLod, simplify, splitByCell } from './roadLod.ts';
import type { Polyline } from './worldLines.ts';

const line = (points: number[], closed = false): Polyline => ({
  points: Float32Array.from(points),
  color: [1, 1, 1, 1],
  width: 4,
  closed,
});

describe('simplify', () => {
  it('drops points within the tolerance and keeps the ends', () => {
    const points = Float32Array.from([0, 0, 0, 5, 0, 0.1, 10, 0, 0]);
    expect(Array.from(simplify(points, false, 0.5))).toEqual([0, 0, 0, 10, 0, 0]);
  });

  it('keeps a point farther than the tolerance, height included', () => {
    const points = Float32Array.from([0, 0, 0, 5, 2, 0, 10, 0, 0]);
    expect(simplify(points, false, 1).length / 3).toBe(3);
  });

  it('returns the points untouched at tolerance 0', () => {
    const points = Float32Array.from([0, 0, 0, 5, 0, 0, 10, 0, 0]);
    expect(simplify(points, false, 0)).toBe(points);
  });

  it('keeps a loop a loop', () => {
    // A square with an extra point mid-edge: the mid-edge point goes, the corners stay.
    const square = Float32Array.from([0, 0, 0, 5, 0, 0, 10, 0, 0, 10, 0, 10, 0, 0, 10]);
    expect(Array.from(simplify(square, true, 0.5))).toEqual([
      0, 0, 0, 10, 0, 0, 10, 0, 10, 0, 0, 10,
    ]);
  });
});

describe('splitByCell', () => {
  const root = { x: 0, z: 0, size: 100 };

  it('keeps a line inside one cell whole', () => {
    const cells = splitByCell(line([10, 0, 10, 20, 0, 10, 30, 0, 10], true), root, 2);
    expect([...cells.keys()]).toEqual([0]);
    expect(cells.get(0)?.[0].closed).toBe(true);
  });

  it('cuts a crossing line into runs that overlap by one segment', () => {
    // Segments 0-1 in cell 0 (x < 50), 2-3 in cell 1.
    const cells = splitByCell(
      line([0, 0, 10, 20, 0, 10, 40, 0, 10, 60, 0, 10, 80, 0, 10]),
      root,
      2,
    );
    const xs = (cell: number) =>
      Array.from(cells.get(cell)?.[0].points ?? []).filter((_, i) => i % 3 === 0);
    expect(xs(0)).toEqual([0, 20, 40, 60]);
    expect(xs(1)).toEqual([20, 40, 60, 80]);
    // Each run keeps only the road's own end, not the cut.
    expect(cells.get(0)?.[0].ends).toEqual([true, false]);
    expect(cells.get(1)?.[0].ends).toEqual([false, true]);
  });

  it('starts a loop at a cell change so no run wraps the seam', () => {
    const loop = line([10, 0, 10, 90, 0, 10, 90, 0, 90, 10, 0, 90], true);
    const cells = splitByCell(loop, root, 2);
    // Side midpoints (50,10) → cell 1, (90,50) and (50,90) → cell 3, (10,50) → cell 2. Cell 0
    // holds the seam point but no midpoint, so no run is cut there.
    expect([...cells.keys()].sort()).toEqual([1, 2, 3]);
    const sizes = [1, 2, 3].map((cell) => {
      const [run] = cells.get(cell) ?? [];
      expect(run.closed).toBe(false);
      return run.points.length / 3;
    });
    // One or two sides each, plus an overlap segment on both ends.
    expect(sizes).toEqual([4, 4, 5]);
  });
});

describe('createRoadLod', () => {
  const camera = new THREE.OrthographicCamera(-50, 50, 50, -50, 0.1, 1000);
  camera.position.set(50, 100, 50);
  camera.lookAt(50, 0, 50);
  camera.updateMatrixWorld();
  const frustum = new THREE.Frustum().setFromProjectionMatrix(
    new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
  );
  const roads = [[line([0, 0, 0, 50, 0, 1, 100, 0, 0, 100, 0, 100])]];
  const lod = createRoadLod(roads, [
    { toleranceM: 8, cellsPerSide: 1 },
    { toleranceM: 0, cellsPerSide: 2 },
  ]);
  const view = (pxPerWorld: number) => ({
    frustum,
    cameraPosition: camera.position,
    pxPerWorld,
    perspective: false,
    tolerancePx: 0.5,
    reach: () => 2,
  });

  it('draws the coarse root when its tolerance is under the limit on screen', () => {
    expect(lod.select(view(0.05))).toEqual(['0:0:0']);
  });

  it('descends to the source level when zoomed in, only where there are roads', () => {
    const keys = lod.select(view(10));
    expect(keys.every((key) => key.startsWith('1:'))).toBe(true);
    expect(keys).not.toContain('1:0:1');
  });

  it('skips cells outside the frustum', () => {
    const away = new THREE.Frustum().setFromProjectionMatrix(
      new THREE.Matrix4().makeOrthographic(1000, 1100, 1100, 1000, 0.1, 1000),
    );
    expect(lod.select({ ...view(10), frustum: away })).toEqual([]);
  });
});
