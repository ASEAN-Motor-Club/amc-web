import { simplify } from './roadLod.ts';
import type { Polyline } from './worldLines.ts';

/**
 * The road network packed for the SDF road pass (`sdfRoads.ts`): no geometry, only segments in a
 * texture and, per LOD level, a uniform grid over the network listing the segments each cell must
 * test. A fragment finds its ground point, picks the level its pixel size allows, reads the one
 * cell under the point and tests that cell's segments - the distance to a segment, clamped at its
 * ends, is the road's SDF, so joins and the road's own ends come out round for free.
 *
 * A segment is registered in every cell whose square widened by the level's `reach` it crosses -
 * the widest drawn half-width (true width, or the hairline at the coarsest pixel the level is used
 * for) - so a single cell lookup sees every segment that can colour a point of the cell. Each cell
 * keeps its own copy of the piece inside that widened square, packed in one texel relative to it
 * (`SDF_ENTRY_WORDS`): one fetch per segment, and 16 bits are plenty for a span of a few cells.
 * The cut ends lie `reach` outside the cell, so no point of the cell is near enough to see them as
 * road ends, and a piece is part of its segment, so it never covers more than the segment would.
 */
export interface SdfLevel {
  /** Douglas-Peucker tolerance of this level's segments, meters (0: the source points). */
  toleranceM: number;
  /** Grid origin (min x, min z), meters. */
  originX: number;
  originZ: number;
  cellSize: number;
  cols: number;
  rows: number;
  /** This level's first cell in `cells`. */
  cellBase: number;
  /** Meters a segment's drawn edge may reach past its centreline at this level. */
  reach: number;
  /** The bounds over `blockCells` x `blockCells` cells: their first texel in `cells`, and grid. */
  blockBase: number;
  blockCols: number;
  blockRows: number;
  /**
   * Rectangles of cells that list roads, 6 numbers each: first col, first row, cols, rows, lowest
   * and highest road in them. Bounds for drawing only near roads.
   */
  hull: Float32Array;
  /** The cells that list roads, 3 numbers each: cell (row * cols + col), first entry, count. */
  occupied: Uint32Array;
}

/** 32-bit words per packed segment entry (one RGBA32UI texel). */
export const SDF_ENTRY_WORDS = 4;

export interface SdfRoadData {
  levels: SdfLevel[];
  /**
   * The cells' segment lists, entry after entry, 4 words each:
   * - x, y: the piece's ends a and b as 16-bit unorm pairs (low half x, high half z) over the
   *   cell widened by `reach` - from (cell x - reach, cell z - reach), `cellSize + 2 reach` wide;
   * - z: a.y and b.y as 16-bit unorm over [`minY`, `maxY`];
   * - w: half-width (low) and pass (high) as half floats.
   */
  entries: Uint32Array;
  /**
   * 4 floats per cell: its first entry, entry count, min y, max y of its segments. After each
   * level's cells, its block bounds (iq's bounding volumes, one level up): 4 floats per block of
   * `blockCells` squared cells - how many of them list a segment, 0, 0, the highest segment end.
   * A 3D ray skips a whole block that is empty or that it crosses above.
   */
  cells: Float32Array;
  /** The most segments any cell lists (a bound on the per-fragment loop). */
  maxCellCount: number;
  /** Total segments over every level (before splitting into cells). */
  segmentCount: number;
  /** Lowest and highest segment end, meters (the height band a 3D ray must cross). */
  minY: number;
  maxY: number;
}

export interface SdfLevelSpec {
  toleranceM: number;
}

export interface SdfBuildOptions {
  /** Coarse to fine; the last is usually tolerance 0. */
  levels: readonly SdfLevelSpec[];
  /** The allowed simplification error on screen, CSS px (picks the level per pixel). */
  tolerancePx: number;
  /** The widest zoomed-out hairline of any pass, CSS px. */
  maxMinWidthCss: number;
  /** The coarsest pixel the first level is drawn at, meters per CSS px (the shader clamps to it). */
  maxMetersPerPx: number;
  /** A cell is this many reaches wide (bigger: fewer cells, more segments per cell). */
  cellReaches: number;
  /** Smallest cell, meters. */
  minCellSize: number;
  /** Cells per side of a bounding block. */
  blockCells: number;
  /**
   * Build the dense cell and block table (`cells`) a 3D ray walks; without it `cells` is empty
   * and a level's cells are only in `occupied` (2D draws one quad per occupied cell).
   */
  cellTable?: boolean;
}

/**
 * Meters per CSS px at which `levels[i]` stops being coarse enough and `levels[i - 1]` takes
 * over: a level is used while its tolerance is no more than `tolerancePx` on screen.
 */
export function levelMaxMetersPerPx(
  levels: readonly SdfLevelSpec[],
  i: number,
  tolerancePx: number,
  maxMetersPerPx: number,
): number {
  return i === 0 ? maxMetersPerPx : levels[i - 1].toleranceM / tolerancePx;
}

/** Meters per CSS px below which `levels[i]` is finer than needed and `levels[i + 1]` is used. */
export function levelMinMetersPerPx(
  levels: readonly SdfLevelSpec[],
  i: number,
  tolerancePx: number,
): number {
  return i === levels.length - 1 ? 0 : levels[i].toleranceM / tolerancePx;
}

/**
 * The level the shader picks at this pixel size: the coarsest whose tolerance is within
 * `tolerancePx` on screen.
 */
export function levelForMetersPerPx(
  levels: readonly SdfLevelSpec[],
  metersPerCssPx: number,
  tolerancePx: number,
): number {
  const error = metersPerCssPx * tolerancePx;
  return levels.reduce((count, l) => count + (l.toleranceM > error ? 1 : 0), 0);
}

const UNORM16 = 0xffff;
const f32 = new Float32Array(1);
const u32 = new Uint32Array(f32.buffer);

/** IEEE half-float bits of a finite value (round to nearest; flushes tiny values to zero). */
export function toHalfBits(value: number): number {
  f32[0] = value;
  const bits = u32[0];
  const sign = (bits >>> 16) & 0x8000;
  const exponent = ((bits >>> 23) & 0xff) - 127 + 15;
  const mantissa = bits & 0x7fffff;
  if (exponent >= 31) return sign | 0x7bff;
  if (exponent <= 0) return sign;
  const half = (exponent << 10) | (mantissa >>> 13);
  // Round half up on the dropped bits; a carry into the exponent is still the right value.
  return sign | (half + ((mantissa >>> 12) & 1));
}

const unorm = (value: number, lo: number, span: number) =>
  Math.round(Math.min(1, Math.max(0, (value - lo) / span)) * UNORM16);

export function buildSdfRoadData(passes: Polyline[][], options: SdfBuildOptions): SdfRoadData {
  // Every level's segments first, to fix the height range the entries are packed over.
  let minY = Infinity;
  let maxY = -Infinity;
  let widestHalf = 0;
  const halves: number[] = [];
  for (const lines of passes)
    for (const line of lines) {
      widestHalf = Math.max(widestHalf, line.width / 2);
      halves.push(line.width / 2);
    }
  halves.sort((a, b) => a - b);
  const typicalHalf = halves.length ? halves[Math.floor((halves.length - 1) * 0.9)] : 0;
  const levelSegments = options.levels.map((spec) => {
    const segments: number[] = [];
    passes.forEach((lines, pass) => {
      for (const line of lines) {
        const points = simplify(line.points, line.closed ?? false, spec.toleranceM);
        const n = points.length / 3;
        const count = line.closed && n > 2 ? n : n - 1;
        for (let i = 0; i < count; i++) {
          const a = i * 3;
          const b = ((i + 1) % n) * 3;
          segments.push(
            points[a],
            points[a + 1],
            points[a + 2],
            line.width / 2,
            points[b],
            points[b + 1],
            points[b + 2],
            pass,
          );
          minY = Math.min(minY, points[a + 1], points[b + 1]);
          maxY = Math.max(maxY, points[a + 1], points[b + 1]);
        }
      }
    });
    return segments;
  });
  if (!Number.isFinite(minY)) minY = maxY = 0;
  const spanY = Math.max(maxY - minY, 1e-3);

  const entries: number[] = [];
  /** Each level's cells then blocks, joined at the end. */
  const cellChunks: Float32Array[] = [];
  let cellTexels = 0;
  const levels: SdfLevel[] = [];
  let maxCellCount = 0;
  let segmentCount = 0;

  options.levels.forEach((spec, levelIndex) => {
    const segments = levelSegments[levelIndex];
    const count = segments.length / 8;
    segmentCount += count;
    const hairline =
      (options.maxMinWidthCss / 2) *
      levelMaxMetersPerPx(options.levels, levelIndex, options.tolerancePx, options.maxMetersPerPx);
    // A pixel's width of slack for the anti-aliased fringe. Each segment registers within its
    // own reach; the cells are sized for the typical road, and pack the widest.
    const reach = Math.max(widestHalf, hairline) * 1.5;
    const typicalReach = Math.max(typicalHalf, hairline) * 1.5;
    const cellSize = Math.max(options.minCellSize, typicalReach * options.cellReaches);
    if (count === 0) {
      levels.push({
        toleranceM: spec.toleranceM,
        originX: 0,
        originZ: 0,
        cellSize,
        cols: 1,
        rows: 1,
        cellBase: cellTexels,
        reach,
        blockBase: cellTexels + 1,
        blockCols: 1,
        blockRows: 1,
        hull: new Float32Array(0),
        occupied: new Uint32Array(0),
      });
      cellChunks.push(new Float32Array(8));
      cellTexels += 2;
      return;
    }
    let minX = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxZ = -Infinity;
    for (let o = 0; o < segments.length; o += 8) {
      minX = Math.min(minX, segments[o], segments[o + 4]);
      maxX = Math.max(maxX, segments[o], segments[o + 4]);
      minZ = Math.min(minZ, segments[o + 2], segments[o + 6]);
      maxZ = Math.max(maxZ, segments[o + 2], segments[o + 6]);
    }
    const originX = minX - reach;
    const originZ = minZ - reach;
    const cols = Math.max(1, Math.ceil((maxX + reach - originX) / cellSize));
    const rows = Math.max(1, Math.ceil((maxZ + reach - originZ) / cellSize));
    const span = cellSize + 2 * reach;
    const segmentCountHere = segments.length / 8;
    const passCount = Math.max(1, passes.length);
    const clipped = new Float64Array(6);
    /** The segment's own reach: its half-width or the hairline, plus the fringe. */
    const ownReach = (o: number) => Math.max(segments[o + 3], hairline) * 1.5;
    /** Clips segment `o` to cell `cell`'s square widened by its own reach, into `clipped`. */
    const clipTo = (o: number, cell: number) => {
      const clipAt = reach - ownReach(o);
      return clipSegment(
        segments,
        o,
        originX + (cell % cols) * cellSize - reach + clipAt,
        originZ + Math.floor(cell / cols) * cellSize - reach + clipAt,
        span - 2 * clipAt,
        clipped,
      );
    };
    // Every (cell, segment) pair as one sort key - cell, then pass (top of the stack first, so a
    // pixel a higher pass covers can stop before the lower ones), then segment - so one numeric
    // sort lays out every list, with no per-entry objects.
    const keys: number[] = [];
    for (let o = 0; o < segments.length; o += 8) {
      const own = ownReach(o);
      const c0 = Math.max(
        0,
        Math.floor((Math.min(segments[o], segments[o + 4]) - own - originX) / cellSize),
      );
      const c1 = Math.min(
        cols - 1,
        Math.floor((Math.max(segments[o], segments[o + 4]) + own - originX) / cellSize),
      );
      const r0 = Math.max(
        0,
        Math.floor((Math.min(segments[o + 2], segments[o + 6]) - own - originZ) / cellSize),
      );
      const r1 = Math.min(
        rows - 1,
        Math.floor((Math.max(segments[o + 2], segments[o + 6]) + own - originZ) / cellSize),
      );
      const tail = segments[o + 7] * segmentCountHere + o / 8;
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          const cell = r * cols + c;
          if (clipTo(o, cell)) keys.push(cell * passCount * segmentCountHere + tail);
        }
      }
    }
    const sorted = Float64Array.from(keys).sort();
    const blockCols = Math.ceil(cols / options.blockCells);
    const blockRows = Math.ceil(rows / options.blockCells);
    const cellBase = cellTexels;
    const withTable = options.cellTable ?? true;
    const chunk = new Float32Array(withTable ? (cols * rows + blockCols * blockRows) * 4 : 0);
    const blocks = chunk.subarray(cols * rows * 4);
    const occupiedList: number[] = [];
    const occupied = new Uint8Array(cols * rows);
    const cellLo = new Float64Array(cols * rows);
    const cellHi = new Float64Array(cols * rows);
    const perCell = passCount * segmentCountHere;
    for (let k = 0; k < sorted.length;) {
      const cell = Math.floor(sorted[k] / perCell);
      const first = entries.length / SDF_ENTRY_WORDS;
      let lo = Infinity;
      let hi = -Infinity;
      for (; k < sorted.length && Math.floor(sorted[k] / perCell) === cell; k++) {
        const o = (sorted[k] % segmentCountHere) * 8;
        clipTo(o, cell);
        const x0 = originX + (cell % cols) * cellSize - reach;
        const z0 = originZ + Math.floor(cell / cols) * cellSize - reach;
        entries.push(
          (unorm(clipped[0], x0, span) | (unorm(clipped[2], z0, span) << 16)) >>> 0,
          (unorm(clipped[3], x0, span) | (unorm(clipped[5], z0, span) << 16)) >>> 0,
          (unorm(clipped[1], minY, spanY) | (unorm(clipped[4], minY, spanY) << 16)) >>> 0,
          (toHalfBits(segments[o + 3]) | (toHalfBits(segments[o + 7]) << 16)) >>> 0,
        );
        lo = Math.min(lo, clipped[1], clipped[4]);
        hi = Math.max(hi, clipped[1], clipped[4]);
      }
      const count = entries.length / SDF_ENTRY_WORDS - first;
      occupied[cell] = 1;
      cellLo[cell] = lo;
      cellHi[cell] = hi;
      occupiedList.push(cell, first, count);
      maxCellCount = Math.max(maxCellCount, count);
      if (!withTable) continue;
      chunk.set([first, count, lo, hi], cell * 4);
      const b =
        (Math.floor(Math.floor(cell / cols) / options.blockCells) * blockCols +
          Math.floor((cell % cols) / options.blockCells)) *
        4;
      blocks[b + 3] = blocks[b] === 0 ? hi : Math.max(blocks[b + 3], hi);
      blocks[b] += 1;
    }
    cellChunks.push(chunk);
    cellTexels += chunk.length / 4;
    levels.push({
      toleranceM: spec.toleranceM,
      originX,
      originZ,
      cellSize,
      cols,
      rows,
      cellBase,
      reach,
      blockBase: cellBase + cols * rows,
      blockCols,
      blockRows,
      hull: hullRects(occupied, cols, rows, cellLo, cellHi),
      occupied: new Uint32Array(occupiedList),
    });
  });

  return {
    levels,
    entries: new Uint32Array(entries),
    cells: concat(cellChunks, cellTexels * 4),
    maxCellCount,
    segmentCount,
    minY,
    maxY,
  };
}

function concat(chunks: Float32Array[], length: number): Float32Array {
  const out = new Float32Array(length);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

/**
 * Clips the xz segment at `o` to the square (x0, z0, size), y following along. Writes the piece's
 * ends (ax, ay, az, bx, by, bz) to `out`; false when the segment misses the square.
 */
function clipSegment(
  seg: number[],
  o: number,
  x0: number,
  z0: number,
  size: number,
  out: Float64Array,
): boolean {
  const ax = seg[o];
  const az = seg[o + 2];
  const dx = seg[o + 4] - ax;
  const dz = seg[o + 6] - az;
  let t0 = 0;
  let t1 = 1;
  // Liang-Barsky against the four sides.
  for (const [p, q] of [
    [-dx, ax - x0],
    [dx, x0 + size - ax],
    [-dz, az - z0],
    [dz, z0 + size - az],
  ]) {
    if (p === 0) {
      if (q < 0) return false;
      continue;
    }
    const r = q / p;
    if (p < 0) t0 = Math.max(t0, r);
    else t1 = Math.min(t1, r);
    if (t0 > t1) return false;
  }
  const ay = seg[o + 1];
  const dy = seg[o + 5] - ay;
  out[0] = ax + dx * t0;
  out[1] = ay + dy * t0;
  out[2] = az + dz * t0;
  out[3] = ax + dx * t1;
  out[4] = ay + dy * t1;
  out[5] = az + dz * t1;
  return true;
}

/**
 * Greedy rectangles over the cells that list roads: runs along each row, then a run merged down
 * into the rows below while they hold the same run. Few rectangles, each with its height range.
 */
function hullRects(
  occupied: Uint8Array,
  cols: number,
  rows: number,
  lo: Float64Array,
  hi: Float64Array,
): Float32Array {
  const out: number[] = [];
  /** Open rectangles by "col0,col1": [index in out]. */
  let open = new Map<string, number>();
  for (let r = 0; r < rows; r++) {
    const next = new Map<string, number>();
    let c = 0;
    while (c < cols) {
      if (!occupied[r * cols + c]) {
        c++;
        continue;
      }
      const start = c;
      let runLo = Infinity;
      let runHi = -Infinity;
      while (c < cols && occupied[r * cols + c]) {
        runLo = Math.min(runLo, lo[r * cols + c]);
        runHi = Math.max(runHi, hi[r * cols + c]);
        c++;
      }
      const key = `${start},${c}`;
      const at = open.get(key);
      if (at !== undefined) {
        out[at + 3] += 1;
        out[at + 4] = Math.min(out[at + 4], runLo);
        out[at + 5] = Math.max(out[at + 5], runHi);
        next.set(key, at);
      } else {
        next.set(key, out.length);
        out.push(start, r, c - start, 1, runLo, runHi);
      }
    }
    open = next;
  }
  return new Float32Array(out);
}
