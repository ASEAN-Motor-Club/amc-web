/** A block of grid cells drawn as one quad: `rows` x `cols` cells starting at cell (row, col). */
export interface QuadRect {
  row: number;
  col: number;
  rows: number;
  cols: number;
}

/**
 * Greedy quad merge of a terrain height grid. `padded` is the `(n + 2)` x `(n + 2)` raw 16-bit
 * sample tile (a one-sample halo around the `n` x `n` grid vertices), so the grid vertex
 * `(row, col)` is `padded[(row + 1) * (n + 2) + col + 1]` and the halo is `-1` / `n`.
 *
 * Scans cells row-major; from each free cell it grows a rectangle (first right, then down) while
 * every vertex it covers - and the four axis neighbours of each, which are what the vertex normals
 * are differenced from - lies exactly on the plane through the starting cell's first three
 * corners. Each rectangle is then two triangles instead of two per cell.
 *
 * Comparison is `===` on integers (every product and sum here is exact), so there is no tolerance
 * of any kind, and the merged mesh is the unmerged one exactly: heights match everywhere, and
 * because the neighbours are on the plane too, every vertex normal the rectangle drops equals the
 * plane normal its corners carry, so lighting matches as well. A merged edge runs straight through
 * the collinear vertices a finer neighbour keeps, so the border merges and seams still line up.
 */
export function greedyRects(padded: ArrayLike<number>, n: number): QuadRect[] {
  const pad = n + 2;
  const cells = n - 1;
  const rects: QuadRect[] = [];
  const done = new Uint8Array(cells * cells);
  const emit = (r0: number, c0: number, rows: number, cols: number): void => {
    rects.push({ row: r0, col: c0, rows, cols });
    if (rows === 1 && cols === 1) {
      done[r0 * cells + c0] = 1;
      return;
    }
    for (let r = r0; r < r0 + rows; r++) done.fill(1, r * cells + c0, r * cells + c0 + cols);
  };

  // The plane under test, set per start cell; `on` is hoisted so no closure is made per cell.
  let row = 0;
  let col = 0;
  let h00 = 0;
  let dCol = 0;
  let dRow = 0;
  /** Is grid vertex (vr, vc), halo included, on the start cell's plane? */
  const on = (vr: number, vc: number): boolean =>
    padded[(vr + 1) * pad + vc + 1] === h00 + (vc - col) * dCol + (vr - row) * dRow;

  for (row = 0; row < cells; row++) {
    for (col = 0; col < cells; col++) {
      if (done[row * cells + col]) continue;
      h00 = padded[(row + 1) * pad + col + 1];
      dCol = padded[(row + 1) * pad + col + 2] - h00;
      dRow = padded[(row + 2) * pad + col + 1] - h00;

      if (!(
        on(row + 1, col + 1) &&
        on(row - 1, col) &&
        on(row - 1, col + 1) &&
        on(row + 2, col) &&
        on(row + 2, col + 1) &&
        on(row, col - 1) &&
        on(row + 1, col - 1) &&
        on(row, col + 2) &&
        on(row + 1, col + 2)
      )) {
        emit(row, col, 1, 1);
        continue;
      }

      let rows = 1;
      let cols = 1;
      for (;;) {
        // Right: the new vertex column is already checked as the old right neighbour column.
        const c2 = col + cols + 2;
        if (col + cols >= cells) break;
        let ok = on(row - 1, col + cols + 1) && on(row + rows + 1, col + cols + 1);
        for (let r = row; ok && r <= row + rows; r++) ok = on(r, c2);
        for (let r = row; ok && r < row + rows; r++) ok = !done[r * cells + col + cols];
        if (!ok) break;
        cols++;
      }
      for (;;) {
        const r2 = row + rows + 2;
        if (row + rows >= cells) break;
        let ok = on(row + rows + 1, col - 1) && on(row + rows + 1, col + cols + 1);
        for (let c = col; ok && c <= col + cols; c++) ok = on(r2, c);
        for (let c = col; ok && c < col + cols; c++) ok = !done[(row + rows) * cells + c];
        if (!ok) break;
        rows++;
      }
      emit(row, col, rows, cols);
    }
  }
  return rects;
}

/**
 * 1D version for a tile edge: splits the vertices into runs `[start, end]` of indices over which
 * `values` (raw samples at equal spacing along the edge) are exactly linear and every `constant`
 * array (e.g. the gradients the normals come from) does not change, so a skirt along the edge needs
 * one quad per run instead of one per sample. Runs share their end vertices and span at least one
 * segment.
 */
export function collinearRuns(
  values: ArrayLike<number>,
  ...constant: ArrayLike<number>[]
): [number, number][] {
  const runs: [number, number][] = [];
  const last = values.length - 1;
  let start = 0;
  while (start < last) {
    const step = values[start + 1] - values[start];
    const held = (i: number): boolean => constant.every((c) => c[i] === c[start]);
    let end = start + 1;
    while (end < last && values[end + 1] - values[end] === step && held(end) && held(end + 1))
      end++;
    runs.push([start, end]);
    start = end;
  }
  return runs;
}
