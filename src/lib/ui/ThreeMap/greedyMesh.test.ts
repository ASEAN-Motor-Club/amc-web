import { describe, expect, it } from 'vitest';
import { collinearRuns, greedyRects } from './greedyMesh.ts';

const N = 44;
const grid = (f: (row: number, col: number) => number): Float32Array => {
  const h = new Float32Array(N * N);
  for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) h[r * N + c] = f(r, c);
  return h;
};
const area = (rects: { rows: number; cols: number }[]): number =>
  rects.reduce((sum, r) => sum + r.rows * r.cols, 0);

describe('greedyRects', () => {
  it('collapses a flat grid to a single quad, border included', () => {
    expect(
      greedyRects(
        grid(() => 12),
        N,
      ),
    ).toEqual([{ row: 0, col: 0, rows: N - 1, cols: N - 1 }]);
  });

  it('merges a uniform slope exactly', () => {
    expect(
      greedyRects(
        grid((r, c) => 2 * r + 0.5 * c),
        N,
      ),
    ).toHaveLength(1);
  });

  it('does not merge anything that is not planar, by even one raw unit', () => {
    const rects = greedyRects(
      grid((r, c) => ((r * 7 + c * 13) % 5) * 3),
      N,
    );
    expect(rects).toHaveLength((N - 1) * (N - 1));
    const gentle = greedyRects(
      grid((r, c) => (r * c) % 2),
      N,
    );
    expect(gentle.length).toBeGreaterThan((N - 1) * (N - 1) * 0.9);
  });

  it('covers every cell exactly once', () => {
    const bump = grid((r, c) => (r > 15 && r < 25 && c > 10 && c < 30 ? 4 : 0));
    const rects = greedyRects(bump, N);
    expect(area(rects)).toBe((N - 1) * (N - 1));
    const seen = new Uint8Array((N - 1) * (N - 1));
    for (const { row, col, rows, cols } of rects) {
      for (let r = row; r < row + rows; r++) {
        for (let c = col; c < col + cols; c++) expect(seen[r * (N - 1) + c]++).toBe(0);
      }
    }
  });

  it('reproduces every grid height exactly', () => {
    const h = grid(
      (r, c) => (r > 30 ? 5 : 0) + (c > 20 ? c * 0.5 : 0) + (r === 10 && c === 10 ? 3 : 0),
    );
    for (const { row, col, rows, cols } of greedyRects(h, N)) {
      if (rows * cols === 1) continue; // a lone cell keeps its own two triangles
      const h00 = h[row * N + col];
      const dCol = h[row * N + col + 1] - h00;
      const dRow = h[(row + 1) * N + col] - h00;
      for (let r = row; r <= row + rows; r++) {
        for (let c = col; c <= col + cols; c++) {
          expect(h[r * N + c]).toBe(h00 + (c - col) * dCol + (r - row) * dRow);
        }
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

  it('covers every segment once', () => {
    const v = [3, 9, 1, 1, 1, 4, 8, 12, 12];
    const runs = collinearRuns(v);
    expect(runs[0][0]).toBe(0);
    expect(runs[runs.length - 1][1]).toBe(v.length - 1);
    for (let i = 1; i < runs.length; i++) expect(runs[i][0]).toBe(runs[i - 1][1]);
  });
});
