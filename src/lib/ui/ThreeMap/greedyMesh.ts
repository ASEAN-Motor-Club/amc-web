/** A block of grid cells drawn as one quad: `rows` x `cols` cells starting at cell (row, col). */
export interface QuadRect {
  row: number;
  col: number;
  rows: number;
  cols: number;
}

/**
 * Greedy quad merge of a terrain height grid (`n` x `n` vertices, `heights[row * n + col]`, so
 * `(n - 1)^2` cells). Scans cells row-major; from each free cell it grows a rectangle (first right,
 * then down) for as long as every vertex it would cover lies on the plane through the starting
 * cell's first three corners. Each rectangle is then two triangles instead of two per cell.
 *
 * Only exactly planar cells merge, compared with `===` on the raw 16-bit samples (integers, so every
 * product and sum here is exact: no tolerance of any kind). The merged mesh is therefore the same
 * surface as the unmerged one: heights match everywhere, and a merged edge runs straight through the
 * collinear vertices a finer neighbour keeps, so the border merges too and seams still line up.
 */
export function greedyRects(heights: ArrayLike<number>, n: number): QuadRect[] {
  const cells = n - 1;
  const rects: QuadRect[] = [];
  const done = new Uint8Array(cells * cells);
  const emit = (row: number, col: number, rows: number, cols: number): void => {
    rects.push({ row, col, rows, cols });
    for (let r = row; r < row + rows; r++) done.fill(1, r * cells + col, r * cells + col + cols);
  };

  for (let row = 0; row < cells; row++) {
    for (let col = 0; col < cells; col++) {
      if (done[row * cells + col]) continue;
      const h00 = heights[row * n + col];
      const dCol = heights[row * n + col + 1] - h00;
      const dRow = heights[(row + 1) * n + col] - h00;
      const onPlane = (vr: number, vc: number): boolean =>
        heights[vr * n + vc] === h00 + (vc - col) * dCol + (vr - row) * dRow;
      if (!onPlane(row + 1, col + 1)) {
        emit(row, col, 1, 1);
        continue;
      }
      let cols = 1;
      while (
        col + cols < cells &&
        !done[row * cells + col + cols] &&
        onPlane(row, col + cols + 1) &&
        onPlane(row + 1, col + cols + 1)
      ) {
        cols++;
      }
      let rows = 1;
      while (row + rows < cells) {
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

/**
 * 1D version for a tile edge: splits `values` (raw samples at equal spacing along the edge) into
 * runs `[start, end]` of vertex indices over which the values are exactly linear, so a skirt (or any
 * strip) along the edge needs one quad per run instead of one per sample. Runs share their end
 * vertices and always span at least one segment.
 */
export function collinearRuns(values: ArrayLike<number>): [number, number][] {
  const runs: [number, number][] = [];
  const last = values.length - 1;
  let start = 0;
  while (start < last) {
    const step = values[start + 1] - values[start];
    let end = start + 1;
    while (end < last && values[end + 1] - values[end] === step) end++;
    runs.push([start, end]);
    start = end;
  }
  return runs;
}
