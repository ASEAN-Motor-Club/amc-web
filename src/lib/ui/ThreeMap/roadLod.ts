import * as THREE from 'three';
import type { Polyline } from './worldLines.ts';

/**
 * Level of detail for the road network, a quadtree like the terrain's. Each level splits the
 * roads' bounding square into `cellsPerSide` x `cellsPerSide` cells (the same as the level above
 * or twice it) and holds every road simplified to `toleranceM` meters (Douglas-Peucker, in 3D so
 * hills keep their shape); the last level is usually the source points untouched. Cells stay
 * coarser than the tolerances halve, so a view draws a few big meshes rather than many small ones. Each frame `select` walks the tree from the root, skips cells outside the frustum,
 * and stops at the first level whose tolerance is under `tolerancePx` on screen at that cell -
 * so the whole island is a handful of coarse meshes and only what is near the camera is full
 * detail.
 *
 * A road crossing cells is cut into runs, each carrying one extra segment past both of its ends.
 * The joins at the cut are then drawn by both runs (the ribbon pass's stencil blends each pixel
 * once), and a neighbour at another level meets it without a gap.
 */
export interface LodLevel {
  toleranceM: number;
  /** Equal to the level above's, or twice it. */
  cellsPerSide: number;
}

export interface RoadLod {
  /** Every cell that has something to draw, by key; built once per `setRoads`. */
  cells: Map<string, LodCell>;
  /** Keys of the cells to draw this frame. */
  select: (view: LodView) => string[];
}

export interface LodCell {
  /** Lines per pass, in pass order; an empty list where the pass has nothing here. */
  passes: Polyline[][];
  /** The cell's lines' bounds (overlap segments included), before widening. */
  box: THREE.Box3;
}

export interface LodView {
  frustum: THREE.Frustum;
  cameraPosition: THREE.Vector3;
  /** Perspective: px per meter at 1 m depth; orthographic: px per meter everywhere. */
  pxPerWorld: number;
  perspective: boolean;
  /** The allowed simplification error on screen, px (same px as `pxPerWorld`). */
  tolerancePx: number;
  /** Meters every drawn line may reach past its points: its widest half-width plus the slab height,
   * given the px per meter at the cell. */
  reach: (pxPerMeter: number) => number;
}

/**
 * Douglas-Peucker in 3D: the fewest points (ends always kept) such that no dropped point lies
 * farther than `tolerance` from the simplified line. A closed line keeps its first point and the
 * loop is simplified as if it ended there too. `tolerance` 0 returns the points as they are.
 */
export function simplify(points: Float32Array, closed: boolean, tolerance: number): Float32Array {
  const n = points.length / 3;
  if (tolerance <= 0 || n <= 2) return points;
  const total = closed ? n + 1 : n;
  const at = (i: number) => (i % n) * 3;
  const keep = new Uint8Array(total);
  keep[0] = 1;
  keep[total - 1] = 1;
  const stack: [number, number][] = [[0, total - 1]];
  const limit = tolerance * tolerance;
  for (let span = stack.pop(); span; span = stack.pop()) {
    const [first, last] = span;
    let worst = -1;
    let worstDistance = limit;
    for (let i = first + 1; i < last; i++) {
      const d = segmentDistanceSq(points, at(i), at(first), at(last));
      if (d > worstDistance) {
        worst = i;
        worstDistance = d;
      }
    }
    if (worst < 0) continue;
    keep[worst] = 1;
    stack.push([first, worst], [worst, last]);
  }
  // A closed line's duplicate end (index n) is the first point again.
  const kept: number[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) kept.push(i);
  // A loop needs three points to stay a loop.
  if (closed && kept.length < 3) return points;
  const out = new Float32Array(kept.length * 3);
  kept.forEach((i, k) => out.set(points.subarray(i * 3, i * 3 + 3), k * 3));
  return out;
}

/** Squared distance from point p to segment a-b (offsets into `pt`). */
function segmentDistanceSq(pt: Float32Array, p: number, a: number, b: number): number {
  const abx = pt[b] - pt[a];
  const aby = pt[b + 1] - pt[a + 1];
  const abz = pt[b + 2] - pt[a + 2];
  const apx = pt[p] - pt[a];
  const apy = pt[p + 1] - pt[a + 1];
  const apz = pt[p + 2] - pt[a + 2];
  const lengthSq = abx * abx + aby * aby + abz * abz;
  const t =
    lengthSq > 0 ? Math.min(1, Math.max(0, (apx * abx + apy * aby + apz * abz) / lengthSq)) : 0;
  const dx = apx - t * abx;
  const dy = apy - t * aby;
  const dz = apz - t * abz;
  return dx * dx + dy * dy + dz * dz;
}

/** A square region: origin (x, z) and side, meters. */
export interface Square {
  x: number;
  z: number;
  size: number;
}

/**
 * The line cut into runs by the cell (of a `cellsPerSide` grid over `root`) each segment's middle
 * falls in, every run extended by one segment past both ends. A closed line inside one cell stays
 * closed. Cells are numbered `iz * cellsPerSide + ix`.
 */
export function splitByCell(
  line: Polyline,
  root: Square,
  cellsPerSide: number,
): Map<number, Polyline[]> {
  const { points } = line;
  const n = points.length / 3;
  const out = new Map<number, Polyline[]>();
  if (n < 2) return out;
  const closed = line.closed ?? false;
  const segments = closed ? n : n - 1;
  const index = (v: number) => Math.min(cellsPerSide - 1, Math.max(0, Math.floor(v)));
  const cellOf = (k: number): number => {
    const a = (k % n) * 3;
    const b = ((k + 1) % n) * 3;
    const x = ((points[a] + points[b]) / 2 - root.x) / root.size;
    const z = ((points[a + 2] + points[b + 2]) / 2 - root.z) / root.size;
    return index(z * cellsPerSide) * cellsPerSide + index(x * cellsPerSide);
  };
  const cells = Array.from({ length: segments }, (_, k) => cellOf(k));
  const add = (cell: number, polyline: Polyline) => {
    const list = out.get(cell);
    if (list) list.push(polyline);
    else out.set(cell, [polyline]);
  };
  if (cells.every((cell) => cell === cells[0])) {
    add(cells[0], line);
    return out;
  }
  // Walk runs of equal cells; a loop starts where the cell changes so no run wraps the seam.
  const start = closed
    ? cells.findIndex((cell, k) => cell !== cells[(k + segments - 1) % segments])
    : 0;
  let k = 0;
  while (k < segments) {
    const first = k;
    const cell = cells[(start + k) % segments];
    while (k < segments && cells[(start + k) % segments] === cell) k++;
    // Segments first-1 .. k (one past each end), clipped on an open line; points from the first
    // segment's start to the last one's end.
    const from = closed ? first - 1 : Math.max(0, first - 1);
    const to = closed ? k : Math.min(segments - 1, k);
    const count = to - from + 2;
    const run = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      const p = ((((start + from + i) % n) + n) % n) * 3;
      run.set(points.subarray(p, p + 3), i * 3);
    }
    // A run's own ends are the road's ends; a cut where the next run carries on gets no end wall.
    const ends = line.ends ?? [true, true];
    add(cell, {
      ...line,
      points: run,
      closed: false,
      ends: [!closed && from === 0 && ends[0], !closed && to === segments - 1 && ends[1]],
    });
  }
  return out;
}

const cellKey = (level: number, ix: number, iz: number) => `${level}:${ix}:${iz}`;

/** The quadtree over `lines` (one list per pass). */
export function createRoadLod(lines: Polyline[][], levels: readonly LodLevel[]): RoadLod {
  const bounds = new THREE.Box3();
  const _point = new THREE.Vector3();
  for (const pass of lines) {
    for (const { points } of pass) {
      for (let i = 0; i < points.length; i += 3) {
        bounds.expandByPoint(_point.fromArray(points, i));
      }
    }
  }
  const cells = new Map<string, LodCell>();
  if (bounds.isEmpty()) return { cells, select: () => [] };
  const size = Math.max(bounds.max.x - bounds.min.x, bounds.max.z - bounds.min.z, 1);
  const root: Square = { x: bounds.min.x, z: bounds.min.z, size };

  levels.forEach(({ toleranceM: tolerance, cellsPerSide: perSide }, level) => {
    lines.forEach((pass, p) => {
      for (const line of pass) {
        const simple = {
          ...line,
          points: simplify(line.points, line.closed ?? false, tolerance),
        };
        for (const [index, runs] of splitByCell(simple, root, perSide)) {
          const key = cellKey(level, index % perSide, Math.floor(index / perSide));
          let cell = cells.get(key);
          if (!cell) {
            cell = { passes: lines.map(() => []), box: new THREE.Box3() };
            cells.set(key, cell);
          }
          for (const run of runs) {
            cell.passes[p].push(run);
            for (let i = 0; i < run.points.length; i += 3) {
              cell.box.expandByPoint(_point.fromArray(run.points, i));
            }
          }
        }
      }
    });
  });

  const _box = new THREE.Box3();
  function select(view: LodView): string[] {
    const out: string[] = [];
    const visit = (level: number, ix: number, iz: number): void => {
      const { toleranceM, cellsPerSide } = levels[level];
      const side = size / cellsPerSide;
      // The cell's square at the roads' height range, plus whatever its runs reach past it.
      _box.min.set(root.x + ix * side, bounds.min.y, root.z + iz * side);
      _box.max.set(_box.min.x + side, bounds.max.y, _box.min.z + side);
      const key = cellKey(level, ix, iz);
      const cell = cells.get(key);
      if (cell) _box.union(cell.box);
      const distance = view.perspective
        ? Math.max(_box.distanceToPoint(view.cameraPosition), 1)
        : 1;
      const pxPerMeter = view.pxPerWorld / distance;
      _box.expandByScalar(view.reach(pxPerMeter));
      if (!view.frustum.intersectsBox(_box)) return;
      if (level === levels.length - 1 || toleranceM * pxPerMeter <= view.tolerancePx) {
        if (cell) out.push(key);
        return;
      }
      if (levels[level + 1].cellsPerSide === cellsPerSide) {
        visit(level + 1, ix, iz);
        return;
      }
      for (let k = 0; k < 4; k++) visit(level + 1, ix * 2 + (k & 1), iz * 2 + (k >> 1));
    };
    visit(0, 0, 0);
    return out;
  }

  return { cells, select };
}
