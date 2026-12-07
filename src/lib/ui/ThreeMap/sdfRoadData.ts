import { simplify } from './roadLod.ts';
import type { Polyline } from './worldLines.ts';

/**
 * The road network packed for the SDF road pass (`sdfRoads.ts`): no geometry, only segments in
 * float textures and, per LOD level, a uniform grid over the network listing the segments each
 * cell must test. A fragment finds its ground point, picks the level its pixel size allows, reads
 * the one cell under the point and tests that cell's segments - the distance to a segment, clamped
 * at its ends, is the road's SDF, so joins and the road's own ends come out round for free.
 *
 * Every segment is registered in each cell its xz bounds widened by the level's `reach` touch:
 * the widest drawn half-width (true width, or the hairline at the coarsest pixel the level is used
 * for), so a single cell lookup sees every segment that can colour the point.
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
}

export interface SdfRoadData {
  levels: SdfLevel[];
  /** 8 floats per segment: ax, ay, az, halfWidth, bx, by, bz, pass. */
  segments: Float32Array;
  /**
   * 4 floats per cell: first index in `indices`, count, min y, max y of its segments. After each
   * level's cells, its block bounds (iq's bounding volumes, one level up): 4 floats per block of
   * `blockCells` squared cells - how many of them list a segment, 0, 0, the highest segment end.
   * A 3D ray skips a whole block that is empty or that it crosses above.
   */
  cells: Float32Array;
  /** Segment numbers, cell by cell; within a cell, top of the stack (lowest pass) first. */
  indices: Float32Array;
  /** The most segments any cell lists (a bound on the per-fragment loop). */
  maxCellCount: number;
  /** Total segments over every level. */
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

export function buildSdfRoadData(passes: Polyline[][], options: SdfBuildOptions): SdfRoadData {
  const segments: number[] = [];
  const cells: number[] = [];
  const indices: number[] = [];
  const levels: SdfLevel[] = [];
  let maxCellCount = 0;
  let minY = Infinity;
  let maxY = -Infinity;
  let widestHalf = 0;
  for (const lines of passes)
    for (const line of lines) widestHalf = Math.max(widestHalf, line.width / 2);

  options.levels.forEach((spec, levelIndex) => {
    const first = segments.length / 8;
    let minX = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxZ = -Infinity;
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
          minX = Math.min(minX, points[a], points[b]);
          maxX = Math.max(maxX, points[a], points[b]);
          minZ = Math.min(minZ, points[a + 2], points[b + 2]);
          maxZ = Math.max(maxZ, points[a + 2], points[b + 2]);
          minY = Math.min(minY, points[a + 1], points[b + 1]);
          maxY = Math.max(maxY, points[a + 1], points[b + 1]);
        }
      }
    });
    const last = segments.length / 8;
    const hairline =
      (options.maxMinWidthCss / 2) *
      levelMaxMetersPerPx(options.levels, levelIndex, options.tolerancePx, options.maxMetersPerPx);
    // A pixel's width of slack for the anti-aliased fringe.
    const reach = Math.max(widestHalf, hairline) * 1.5;
    const cellSize = Math.max(options.minCellSize, reach * options.cellReaches);
    if (last === first) {
      levels.push({
        toleranceM: spec.toleranceM,
        originX: 0,
        originZ: 0,
        cellSize,
        cols: 1,
        rows: 1,
        cellBase: cells.length / 4,
        reach,
        blockBase: cells.length / 4 + 1,
        blockCols: 1,
        blockRows: 1,
      });
      cells.push(0, 0, 0, 0, 0, 0, 0, 0);
      return;
    }
    const originX = minX - reach;
    const originZ = minZ - reach;
    const cols = Math.max(1, Math.ceil((maxX + reach - originX) / cellSize));
    const rows = Math.max(1, Math.ceil((maxZ + reach - originZ) / cellSize));
    const lists: number[][] = Array.from({ length: cols * rows }, () => []);
    for (let s = first; s < last; s++) {
      const o = s * 8;
      const x0 = Math.min(segments[o], segments[o + 4]) - reach;
      const x1 = Math.max(segments[o], segments[o + 4]) + reach;
      const z0 = Math.min(segments[o + 2], segments[o + 6]) - reach;
      const z1 = Math.max(segments[o + 2], segments[o + 6]) + reach;
      const c0 = Math.max(0, Math.floor((x0 - originX) / cellSize));
      const c1 = Math.min(cols - 1, Math.floor((x1 - originX) / cellSize));
      const r0 = Math.max(0, Math.floor((z0 - originZ) / cellSize));
      const r1 = Math.min(rows - 1, Math.floor((z1 - originZ) / cellSize));
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          // Only cells the widened segment truly passes through, not its whole bounding box.
          if (
            segmentNearCell(
              segments,
              o,
              originX + c * cellSize,
              originZ + r * cellSize,
              cellSize,
              reach,
            )
          ) {
            lists[r * cols + c].push(s);
          }
        }
      }
    }
    const blockCols = Math.ceil(cols / options.blockCells);
    const blockRows = Math.ceil(rows / options.blockCells);
    const cellBase = cells.length / 4;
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
    });
    const passOf = (s: number) => segments[s * 8 + 7];
    for (const list of lists) {
      // Top of the stack first, so a pixel a higher pass covers can stop before the lower ones.
      list.sort((a, b) => passOf(a) - passOf(b) || a - b);
      let lo = Infinity;
      let hi = -Infinity;
      for (const s of list) {
        lo = Math.min(lo, segments[s * 8 + 1], segments[s * 8 + 5]);
        hi = Math.max(hi, segments[s * 8 + 1], segments[s * 8 + 5]);
      }
      cells.push(indices.length, list.length, list.length ? lo : 0, list.length ? hi : 0);
      maxCellCount = Math.max(maxCellCount, list.length);
      indices.push(...list);
    }
    const blocks = new Float32Array(blockCols * blockRows * 4);
    lists.forEach((list, c) => {
      if (list.length === 0) return;
      const b =
        (Math.floor(Math.floor(c / cols) / options.blockCells) * blockCols +
          Math.floor((c % cols) / options.blockCells)) *
        4;
      const top = cells[(cellBase + c) * 4 + 3];
      blocks[b + 3] = blocks[b] === 0 ? top : Math.max(blocks[b + 3], top);
      blocks[b] += 1;
    });
    cells.push(...blocks);
  });

  return {
    levels,
    segments: new Float32Array(segments),
    cells: new Float32Array(cells),
    indices: new Float32Array(indices),
    maxCellCount,
    segmentCount: segments.length / 8,
    minY: Number.isFinite(minY) ? minY : 0,
    maxY: Number.isFinite(maxY) ? maxY : 0,
  };
}

/** Whether the xz segment at `o` passes within `reach` of the square cell (x, z, size). */
function segmentNearCell(
  seg: number[],
  o: number,
  x: number,
  z: number,
  size: number,
  reach: number,
): boolean {
  // Distance from the cell's centre to the segment, against the cell's half-diagonal plus reach:
  // conservative (never misses), cheap, and drops most of a long diagonal segment's bounding box.
  const cx = x + size / 2;
  const cz = z + size / 2;
  const ax = seg[o];
  const az = seg[o + 2];
  const dx = seg[o + 4] - ax;
  const dz = seg[o + 6] - az;
  const lengthSq = dx * dx + dz * dz;
  const t =
    lengthSq > 0 ? Math.min(1, Math.max(0, ((cx - ax) * dx + (cz - az) * dz) / lengthSq)) : 0;
  const distance = Math.hypot(cx - ax - t * dx, cz - az - t * dz);
  return distance <= size * Math.SQRT1_2 + reach;
}
