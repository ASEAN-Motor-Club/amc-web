import { describe, expect, it } from 'vitest';
import { buildSdfRoadData, levelMaxMetersPerPx, type SdfRoadData } from './sdfRoadData.ts';
import type { Polyline } from './worldLines.ts';

const line = (points: number[], width = 4, closed = false): Polyline => ({
  points: Float32Array.from(points),
  color: [1, 1, 1, 1],
  width,
  closed,
});

const options = {
  levels: [{ toleranceM: 4 }, { toleranceM: 0 }],
  tolerancePx: 0.5,
  maxMinWidthCss: 2,
  maxMetersPerPx: 4,
  cellReaches: 4,
  minCellSize: 8,
  blockCells: 2,
};

/** The segment numbers a level's cell at world (x, z) lists. */
function cellSegments(data: SdfRoadData, level: number, x: number, z: number): number[] {
  const l = data.levels[level];
  const ix = Math.floor((x - l.originX) / l.cellSize);
  const iz = Math.floor((z - l.originZ) / l.cellSize);
  const cell = (l.cellBase + iz * l.cols + ix) * 4;
  const [start, count] = [data.cells[cell], data.cells[cell + 1]];
  return Array.from(data.indices.subarray(start, start + count));
}

describe('levelMaxMetersPerPx', () => {
  it('ends a level where the coarser one above is within the tolerance', () => {
    expect(levelMaxMetersPerPx(options.levels, 1, 0.5, 4)).toBe(8);
    expect(levelMaxMetersPerPx(options.levels, 0, 0.5, 4)).toBe(4);
  });
});

describe('buildSdfRoadData', () => {
  it('packs every segment per level with its half-width and pass', () => {
    // A bend: the middle point is 1 m off the chord, dropped at 4 m tolerance, kept at 0.
    const data = buildSdfRoadData(
      [[line([0, 0, 0, 50, 0, 1, 100, 0, 0])], [line([0, 5, 50, 100, 5, 50], 8)]],
      options,
    );
    expect(data.segmentCount).toBe(1 + 1 + 2 + 1);
    expect(Array.from(data.segments.subarray(0, 8))).toEqual([0, 0, 0, 2, 100, 0, 0, 0]);
    // The second pass's road in the coarse level.
    expect(Array.from(data.segments.subarray(8, 16))).toEqual([0, 5, 50, 4, 100, 5, 50, 1]);
    expect(data.minY).toBe(0);
    expect(data.maxY).toBe(5);
  });

  it('closes a loop back to its first point', () => {
    const data = buildSdfRoadData([[line([0, 0, 0, 10, 0, 0, 10, 0, 10], 2, true)]], {
      ...options,
      levels: [{ toleranceM: 0 }],
    });
    expect(data.segmentCount).toBe(3);
    expect(Array.from(data.segments.subarray(16, 24))).toEqual([10, 0, 10, 1, 0, 0, 0, 0]);
  });

  it('lists a segment in every cell its drawn edge can reach, and only those', () => {
    const data = buildSdfRoadData([[line([0, 0, 0, 400, 0, 0])]], options);
    const fine = data.levels[1];
    expect(fine.reach).toBeGreaterThanOrEqual(2);
    // Along the road and just off its edge: listed.
    for (const x of [0, 137, 399]) expect(cellSegments(data, 1, x, 0)).toContain(1);
    expect(cellSegments(data, 1, 200, fine.reach * 0.9)).toHaveLength(1);
    // Far from it, inside the grid: not.
    const far = buildSdfRoadData(
      [[line([0, 0, 0, 400, 0, 0]), line([0, 0, 300, 10, 0, 300])]],
      options,
    );
    expect(cellSegments(far, 1, 200, 300)).toEqual([]);
    expect(data.maxCellCount).toBe(1);
  });

  it('lists a cell top of the stack first', () => {
    const data = buildSdfRoadData(
      [
        [line([0, 0, 50, 10, 0, 50])],
        [line([0, 0, 0, 10, 0, 0])],
        [line([0, 0, 1, 10, 0, 1])],
      ].reverse(),
      { ...options, levels: [{ toleranceM: 0 }] },
    );
    const passes = cellSegments(data, 0, 5, 0).map((s) => data.segments[s * 8 + 7]);
    expect(passes).toEqual([...passes].sort());
    expect(passes.length).toBeGreaterThan(1);
  });

  it('bounds every block: occupied cells and their highest road', () => {
    const data = buildSdfRoadData([[line([0, 3, 0, 400, 7, 0])]], options);
    const l = data.levels[1];
    let occupied = 0;
    let top = -Infinity;
    for (let b = 0; b < l.blockCols * l.blockRows; b++) {
      occupied += data.cells[(l.blockBase + b) * 4];
      if (data.cells[(l.blockBase + b) * 4] > 0)
        top = Math.max(top, data.cells[(l.blockBase + b) * 4 + 3]);
    }
    let cellsListing = 0;
    for (let c = 0; c < l.cols * l.rows; c++)
      if (data.cells[(l.cellBase + c) * 4 + 1] > 0) cellsListing++;
    expect(occupied).toBe(cellsListing);
    expect(top).toBe(7);
  });
});
