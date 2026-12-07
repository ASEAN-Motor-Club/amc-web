import { describe, expect, it } from 'vitest';
import {
  buildSdfRoadData,
  levelForMetersPerPx,
  levelMaxMetersPerPx,
  levelMinMetersPerPx,
  toHalfBits,
  type SdfRoadData,
} from './sdfRoadData.ts';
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

interface Piece {
  ax: number;
  ay: number;
  az: number;
  bx: number;
  by: number;
  bz: number;
  halfWidth: number;
  pass: number;
}

const half = (bits: number) => {
  const exponent = (bits >> 10) & 0x1f;
  const mantissa = bits & 0x3ff;
  return exponent === 0 ? 0 : (1 + mantissa / 1024) * 2 ** (exponent - 15);
};

/** The pieces a level's cell at world (x, z) lists, unpacked as the shader does. */
function cellPieces(data: SdfRoadData, level: number, x: number, z: number): Piece[] {
  const l = data.levels[level];
  const ix = Math.floor((x - l.originX) / l.cellSize);
  const iz = Math.floor((z - l.originZ) / l.cellSize);
  const cell = (l.cellBase + iz * l.cols + ix) * 4;
  const [start, count] = [data.cells[cell], data.cells[cell + 1]];
  const x0 = l.originX + ix * l.cellSize - l.reach;
  const z0 = l.originZ + iz * l.cellSize - l.reach;
  const span = l.cellSize + 2 * l.reach;
  const spanY = Math.max(data.maxY - data.minY, 1e-3);
  const lo = (w: number) => (w & 0xffff) / 0xffff;
  const hi = (w: number) => (w >>> 16) / 0xffff;
  return Array.from({ length: count }, (_, i) => {
    const [a, b, y, misc] = data.entries.subarray((start + i) * 4, (start + i) * 4 + 4);
    return {
      ax: x0 + lo(a) * span,
      az: z0 + hi(a) * span,
      bx: x0 + lo(b) * span,
      bz: z0 + hi(b) * span,
      ay: data.minY + lo(y) * spanY,
      by: data.minY + hi(y) * spanY,
      halfWidth: half(misc & 0xffff),
      pass: half(misc >>> 16),
    };
  });
}

describe('levels', () => {
  it('ends a level where the coarser one above is within the tolerance', () => {
    expect(levelMaxMetersPerPx(options.levels, 1, 0.5, 4)).toBe(8);
    expect(levelMaxMetersPerPx(options.levels, 0, 0.5, 4)).toBe(4);
    expect(levelMinMetersPerPx(options.levels, 0, 0.5)).toBe(8);
    expect(levelMinMetersPerPx(options.levels, 1, 0.5)).toBe(0);
  });

  it('picks the level the shader picks', () => {
    expect(levelForMetersPerPx(options.levels, 20, 0.5)).toBe(0);
    expect(levelForMetersPerPx(options.levels, 4, 0.5)).toBe(1);
    expect(levelForMetersPerPx(options.levels, 0.1, 0.5)).toBe(1);
  });
});

describe('toHalfBits', () => {
  it('encodes half floats', () => {
    expect(toHalfBits(0)).toBe(0);
    expect(toHalfBits(1)).toBe(0x3c00);
    expect(toHalfBits(3.5)).toBe(0x4300);
    expect(toHalfBits(4)).toBe(0x4400);
    expect(half(toHalfBits(2.7))).toBeCloseTo(2.7, 2);
  });
});

describe('buildSdfRoadData', () => {
  it('packs each piece in one texel: ends, heights, half-width and pass', () => {
    const data = buildSdfRoadData(
      [[line([0, 0, 0, 50, 0, 1, 100, 0, 0])], [line([0, 5, 50, 100, 5, 50], 8)]],
      options,
    );
    // A bend: the middle point is 1 m off the chord, dropped at 4 m tolerance, kept at 0.
    expect(data.segmentCount).toBe(1 + 1 + 2 + 1);
    expect(data.minY).toBe(0);
    expect(data.maxY).toBe(5);
    const [piece] = cellPieces(data, 1, 70, 50);
    expect(piece.pass).toBe(1);
    expect(piece.halfWidth).toBe(4);
    expect(piece.ay).toBeCloseTo(5, 3);
    expect(piece.az).toBeCloseTo(50, 2);
    expect(piece.bz).toBeCloseTo(50, 2);
  });

  it('cuts a segment to each cell it crosses, along its own line', () => {
    const data = buildSdfRoadData([[line([0, 0, 0, 400, 40, 0])]], options);
    const l = data.levels[1];
    const pieces = cellPieces(data, 1, 200, 0);
    expect(pieces).toHaveLength(1);
    const [p] = pieces;
    // Within the cell widened by the reach, on the segment, with heights following along.
    const ix = Math.floor((200 - l.originX) / l.cellSize);
    const cellX = l.originX + ix * l.cellSize;
    expect(p.ax).toBeGreaterThanOrEqual(cellX - l.reach - 0.01);
    expect(p.bx).toBeLessThanOrEqual(cellX + l.cellSize + l.reach + 0.01);
    expect(p.bx - p.ax).toBeLessThan(l.cellSize + 2 * l.reach + 0.01);
    expect(p.ay).toBeCloseTo(p.ax / 10, 1);
    expect(p.by).toBeCloseTo(p.bx / 10, 1);
  });

  it('closes a loop back to its first point', () => {
    const data = buildSdfRoadData([[line([0, 0, 0, 10, 0, 0, 10, 0, 10], 2, true)]], {
      ...options,
      levels: [{ toleranceM: 0 }],
    });
    expect(data.segmentCount).toBe(3);
    // The closing segment runs from (10, 10) back to (0, 0): diagonal pieces.
    const diagonal = cellPieces(data, 0, 5, 5).filter((p) => Math.abs(p.ax - p.az) < 0.1);
    expect(diagonal.length).toBeGreaterThan(0);
  });

  it('lists a segment in every cell its drawn edge can reach, and only those', () => {
    const data = buildSdfRoadData([[line([0, 0, 0, 400, 0, 0])]], options);
    const fine = data.levels[1];
    expect(fine.reach).toBeGreaterThanOrEqual(2);
    for (const x of [0, 137, 399]) expect(cellPieces(data, 1, x, 0)).toHaveLength(1);
    expect(cellPieces(data, 1, 200, fine.reach * 0.9)).toHaveLength(1);
    const far = buildSdfRoadData(
      [[line([0, 0, 0, 400, 0, 0]), line([0, 0, 300, 10, 0, 300])]],
      options,
    );
    expect(cellPieces(far, 1, 200, 300)).toEqual([]);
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
    const passes = cellPieces(data, 0, 5, 0).map((p) => p.pass);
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
    expect(occupied).toBe(l.occupied.length / 3);
    expect(top).toBeCloseTo(7, 4);
  });

  it('covers the occupied cells with hull rectangles, each once', () => {
    const data = buildSdfRoadData(
      [[line([0, 0, 0, 400, 0, 0]), line([0, 2, 0, 0, 9, 300]), line([200, 0, 200, 260, 0, 260])]],
      options,
    );
    const l = data.levels[1];
    const covered = new Map<number, number>();
    for (let k = 0; k < l.hull.length; k += 6) {
      const [col, row, cols, rows, lo, hi] = l.hull.subarray(k, k + 6);
      expect(lo).toBeLessThanOrEqual(hi);
      for (let r = row; r < row + rows; r++)
        for (let c = col; c < col + cols; c++)
          covered.set(r * l.cols + c, (covered.get(r * l.cols + c) ?? 0) + 1);
    }
    const occupied = new Set<number>();
    for (let k = 0; k < l.occupied.length; k += 3) occupied.add(l.occupied[k]);
    expect(new Set(covered.keys())).toEqual(occupied);
    expect([...covered.values()].every((n) => n === 1)).toBe(true);
  });

  it('can leave out the dense cell table', () => {
    const lines = [[line([0, 0, 0, 400, 0, 0])]];
    const full = buildSdfRoadData(lines, options);
    const sparse = buildSdfRoadData(lines, { ...options, cellTable: false });
    expect(sparse.cells).toHaveLength(0);
    expect(Array.from(sparse.levels[1].occupied)).toEqual(Array.from(full.levels[1].occupied));
    expect(Array.from(sparse.entries)).toEqual(Array.from(full.entries));
  });
});
