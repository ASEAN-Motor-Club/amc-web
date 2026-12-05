/** A block of grid cells drawn as one quad: `rows` x `cols` cells starting at cell (row, col). */
export interface QuadRect {
  row: number;
  col: number;
  rows: number;
  cols: number;
}

/**
 * Greedy quad merge of a terrain height grid (`n` x `n` vertices, `heights[row * n + col]`, so
 * `(n - 1)^2` cells). Scans cells row-major; from each free interior cell it grows a rectangle
 * (first right, then down) for as long as every vertex it would cover stays within `eps` metres of
 * the plane through the starting cell's first three corners. Each rectangle is then two triangles
 * instead of two per cell, so planar ground - a flat field, a road, a smooth slope - collapses to a
 * handful of triangles while rough ground stays at full resolution.
 *
 * The outermost ring of cells is never merged: every border vertex stays in the mesh, so the edge
 * still matches same-zoom neighbours vertex for vertex and the skirt hangs from the same line. Where
 * a merged rectangle meets a smaller cell its edge spans extra grid vertices (a T-junction); those
 * vertices are within `eps` of the rectangle's plane by construction, so the step is at most `eps`.
 */
export function greedyRects(heights: ArrayLike<number>, n: number, eps: number): QuadRect[] {
  const cells = n - 1;
  const rects: QuadRect[] = [];
  const done = new Uint8Array(cells * cells);
  const isBorder = (row: number, col: number): boolean =>
    row === 0 || col === 0 || row === cells - 1 || col === cells - 1;
  const emit = (row: number, col: number, rows: number, cols: number): void => {
    rects.push({ row, col, rows, cols });
    for (let r = row; r < row + rows; r++) done.fill(1, r * cells + col, r * cells + col + cols);
  };

  for (let row = 0; row < cells; row++) {
    for (let col = 0; col < cells; col++) {
      if (done[row * cells + col]) continue;
      if (isBorder(row, col)) {
        emit(row, col, 1, 1);
        continue;
      }
      const h00 = heights[row * n + col];
      const dCol = heights[row * n + col + 1] - h00;
      const dRow = heights[(row + 1) * n + col] - h00;
      const onPlane = (vr: number, vc: number): boolean =>
        Math.abs(heights[vr * n + vc] - (h00 + (vc - col) * dCol + (vr - row) * dRow)) <= eps;
      if (!onPlane(row + 1, col + 1)) {
        emit(row, col, 1, 1);
        continue;
      }
      let cols = 1;
      while (
        col + cols < cells - 1 &&
        !done[row * cells + col + cols] &&
        onPlane(row, col + cols + 1) &&
        onPlane(row + 1, col + cols + 1)
      ) {
        cols++;
      }
      let rows = 1;
      while (row + rows < cells - 1) {
        const r = row + rows;
        let ok = true;
        for (let c = col; c < col + cols && ok; c++) {
          ok = !done[r * cells + c] && onPlane(r + 1, c + 1);
        }
        if (!ok || !onPlane(r + 1, col)) break;
        rows++;
      }
      emit(row, col, rows, cols);
    }
  }
  return rects;
}
