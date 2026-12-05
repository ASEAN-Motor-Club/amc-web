import { describe, expect, it } from 'vitest';
import { greedyRects } from './greedyMesh.ts';

const N = 44;
const grid = (f: (row: number, col: number) => number): Float32Array => {
  const h = new Float32Array(N * N);
  for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) h[r * N + c] = f(r, c);
  return h;
};
const area = (rects: { rows: number; cols: number }[]): number =>
  rects.reduce((sum, r) => sum + r.rows * r.cols, 0);

describe('greedyRects', () => {
  it('collapses a flat grid to one interior block plus the unmerged border ring', () => {
    const rects = greedyRects(
      grid(() => 12),
      N,
      0.1,
    );
    const cells = N - 1;
    const border = 4 * cells - 4;
    expect(rects).toHaveLength(border + 1);
    expect(rects.find((r) => r.rows > 1)).toEqual({
      row: 1,
      col: 1,
      rows: cells - 2,
      cols: cells - 2,
    });
  });

  it('also merges a uniform slope (planar, not just flat)', () => {
    const rects = greedyRects(
      grid((r, c) => 2 * r + 0.5 * c),
      N,
      0.05,
    );
    expect(rects.length).toBeLessThan(4 * (N - 1));
  });

  it('keeps rough ground at full resolution', () => {
    const rects = greedyRects(
      grid((r, c) => ((r * 7 + c * 13) % 5) * 3),
      N,
      0.1,
    );
    expect(rects).toHaveLength((N - 1) * (N - 1));
  });

  it('covers every cell exactly once and keeps all border cells single', () => {
    const bump = grid((r, c) => (r > 15 && r < 25 && c > 10 && c < 30 ? 4 : 0));
    const rects = greedyRects(bump, N, 0.1);
    expect(area(rects)).toBe((N - 1) * (N - 1));
    const seen = new Uint8Array((N - 1) * (N - 1));
    for (const { row, col, rows, cols } of rects) {
      for (let r = row; r < row + rows; r++) {
        for (let c = col; c < col + cols; c++) {
          expect(seen[r * (N - 1) + c]++).toBe(0);
        }
      }
      const onBorder = row === 0 || col === 0 || row + rows === N - 1 || col + cols === N - 1;
      if (onBorder) expect(rows * cols).toBe(1);
    }
  });

  it('keeps every merged vertex within eps of its rectangle plane', () => {
    const eps = 0.1;
    const h = grid((r, c) => 0.02 * Math.sin(r * 0.7) + (r > 30 ? 5 : 0) + c * 0.01);
    for (const { row, col, rows, cols } of greedyRects(h, N, eps)) {
      if (rows * cols === 1) continue;
      const h00 = h[row * N + col];
      const dCol = h[row * N + col + 1] - h00;
      const dRow = h[(row + 1) * N + col] - h00;
      for (let r = row; r <= row + rows; r++) {
        for (let c = col; c <= col + cols; c++) {
          expect(
            Math.abs(h[r * N + c] - (h00 + (c - col) * dCol + (r - row) * dRow)),
          ).toBeLessThanOrEqual(eps + 1e-6);
        }
      }
    }
  });
});
