import { describe, expect, it } from 'vitest';
import { collinearRuns, greedyRects } from './greedyMesh.ts';

const N = 44;
const PAD = N + 2;
/** Raw sample tile with a one-sample halo: `f(row, col)` for row, col in -1..N. */
const padded = (f: (row: number, col: number) => number): Float64Array => {
  const h = new Float64Array(PAD * PAD);
  for (let r = -1; r <= N; r++) for (let c = -1; c <= N; c++) h[(r + 1) * PAD + c + 1] = f(r, c);
  return h;
};
const at = (h: Float64Array, r: number, c: number): number => h[(r + 1) * PAD + c + 1];
const area = (rects: { rows: number; cols: number }[]): number =>
  rects.reduce((sum, r) => sum + r.rows * r.cols, 0);

describe('greedyRects', () => {
  it('collapses a flat tile to a single quad, border included', () => {
    expect(
      greedyRects(
        padded(() => 12),
        N,
      ),
    ).toEqual([{ row: 0, col: 0, rows: N - 1, cols: N - 1 }]);
  });

  it('merges a uniform slope exactly', () => {
    expect(
      greedyRects(
        padded((r, c) => 2 * r + 5 * c),
        N,
      ),
    ).toHaveLength(1);
  });

  it('does not merge anything that is not planar, by even one raw unit', () => {
    expect(
      greedyRects(
        padded((r, c) => ((r * 7 + c * 13) % 5) * 3),
        N,
      ),
    ).toHaveLength((N - 1) * (N - 1));
    expect(
      greedyRects(
        padded((r, c) => (r * c) % 2),
        N,
      ).length,
    ).toBeGreaterThan((N - 1) * (N - 1) * 0.9);
  });

  it('keeps the cells around a step single: normals are differenced across them', () => {
    // A cliff along column 20: cells whose axis neighbours cross it cannot merge into the plateau.
    const rects = greedyRects(
      padded((_r, c) => (c > 20 ? 100 : 0)),
      N,
    );
    const cliff = rects.filter((q) => q.col <= 21 && q.col + q.cols >= 20);
    for (const q of cliff) expect(q.cols).toBeLessThanOrEqual(1);
    expect(rects.some((q) => q.cols > 1)).toBe(true);
  });

  it('covers every cell exactly once', () => {
    const bump = padded((r, c) => (r > 15 && r < 25 && c > 10 && c < 30 ? 4 : 0));
    const rects = greedyRects(bump, N);
    expect(area(rects)).toBe((N - 1) * (N - 1));
    const seen = new Uint8Array((N - 1) * (N - 1));
    for (const { row, col, rows, cols } of rects) {
      for (let r = row; r < row + rows; r++) {
        for (let c = col; c < col + cols; c++) expect(seen[r * (N - 1) + c]++).toBe(0);
      }
    }
  });

  it('keeps every vertex of a merged rectangle, and its axis neighbours, exactly on its plane', () => {
    const h = padded(
      (r, c) => (r > 30 ? 5 : 0) + (c > 20 ? c * 4 : 0) + (r === 10 && c === 10 ? 3 : 0),
    );
    for (const { row, col, rows, cols } of greedyRects(h, N)) {
      if (rows * cols === 1) continue; // a lone cell keeps its own two triangles
      const h00 = at(h, row, col);
      const dCol = at(h, row, col + 1) - h00;
      const dRow = at(h, row + 1, col) - h00;
      const plane = (r: number, c: number): number => h00 + (c - col) * dCol + (r - row) * dRow;
      for (let r = row; r <= row + rows; r++) {
        for (let c = col; c <= col + cols; c++) expect(at(h, r, c)).toBe(plane(r, c));
      }
      for (let c = col; c <= col + cols; c++) {
        expect(at(h, row - 1, c)).toBe(plane(row - 1, c));
        expect(at(h, row + rows + 1, c)).toBe(plane(row + rows + 1, c));
      }
      for (let r = row; r <= row + rows; r++) {
        expect(at(h, r, col - 1)).toBe(plane(r, col - 1));
        expect(at(h, r, col + cols + 1)).toBe(plane(r, col + cols + 1));
      }
    }
  });
});

describe('collinearRuns', () => {
  it('turns a flat or evenly sloped edge into one run', () => {
    expect(collinearRuns(Array.from({ length: 44 }, () => 7))).toEqual([[0, 43]]);
    expect(collinearRuns(Array.from({ length: 44 }, (_, i) => 3 * i))).toEqual([[0, 43]]);
  });

  it('breaks at every change of slope and shares the break vertex', () => {
    expect(collinearRuns([0, 0, 0, 5, 10, 10])).toEqual([
      [0, 2],
      [2, 4],
      [4, 5],
    ]);
  });

  it('also breaks where a constant-per-run array changes', () => {
    const flat = [0, 0, 0, 0, 0, 0];
    expect(collinearRuns(flat, [1, 1, 1, 2, 2, 2])).toEqual([
      [0, 2],
      [2, 3],
      [3, 5],
    ]);
  });

  it('covers every segment once', () => {
    const v = [3, 9, 1, 1, 1, 4, 8, 12, 12];
    const runs = collinearRuns(v);
    expect(runs[0][0]).toBe(0);
    expect(runs[runs.length - 1][1]).toBe(v.length - 1);
    for (let i = 1; i < runs.length; i++) expect(runs[i][0]).toBe(runs[i - 1][1]);
  });
});
