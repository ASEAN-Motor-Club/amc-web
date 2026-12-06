import { describe, expect, it } from 'vitest';
import { rawHeightToWorldZMeters } from './heightmap.ts';
import { buildTileGeometry } from './tileGeometry.ts';

const HALO = 46;
const N = HALO - 2;
const SIZE = 1000;
const rect = { worldX0: 5000, worldZ0: 7000, tileSize: SIZE };
const SPACING = SIZE / (N - 1);
const FLOOR = -400;
const FLARE = 1.5;
const KNEE = 25;
interface Rect {
  worldX0: number;
  worldZ0: number;
  tileSize: number;
}
/** A map with `rect` well inside it: every edge of the tile is a seam to a neighbour. */
const seams = {
  floorY: FLOOR,
  flare: FLARE,
  knee: KNEE,
  bounds: { worldX0: 0, worldZ0: 0, tileSize: 20000 },
};
/** The tile is the whole map: every edge is on the map border. */
const border = (leaf: Rect) => ({ floorY: FLOOR, flare: FLARE, knee: KNEE, bounds: leaf });

/** Halo tile of `f(row, col)` in raw units, rows/cols counted from the halo corner. */
const tile = (f: (row: number, col: number) => number): Uint16Array => {
  const raw = new Uint16Array(HALO * HALO);
  for (let r = 0; r < HALO; r++) for (let c = 0; c < HALO; c++) raw[r * HALO + c] = f(r, c);
  return raw;
};

/** Plateau, uniform slope, a cliff and rough ground side by side. */
const mixed = tile((r, c) => {
  if (r < 12) return 30000;
  if (r < 24) return 30000 + 6 * c + 2 * r;
  if (r < 32) return c < 20 ? 30000 : 31500;
  return 30000 + ((r * 7 + c * 13) % 5) * 90;
});

/** The unmerged reference: height and the normal differenced from the halo, per grid vertex. */
function reference(raw: Uint16Array, row: number, col: number) {
  const at = (r: number, c: number): number => rawHeightToWorldZMeters(raw[r * HALO + c]);
  const r = row + 1;
  const c = col + 1;
  const nx = -(at(r, c + 1) - at(r, c - 1)) / (2 * SPACING);
  const nz = -(at(r + 1, c) - at(r - 1, c)) / (2 * SPACING);
  const len = Math.hypot(nx, 1, nz);
  return { y: at(r, c), normal: [nx / len, 1 / len, nz / len] };
}

/** Index of the main (non-degenerate from above) triangles' vertices as grid coordinates. */
function gridTriangles(geometry: ReturnType<typeof buildTileGeometry>) {
  const position = geometry.getAttribute('position');
  const index = geometry.index?.array ?? [];
  const col = (v: number): number =>
    Math.round(((position.getX(v) - rect.worldX0) / SIZE) * (N - 1));
  const row = (v: number): number =>
    Math.round(((position.getZ(v) - rect.worldZ0) / SIZE) * (N - 1));
  const out: { v: number; c: number; r: number }[][] = [];
  for (let i = 0; i < index.length; i += 3) {
    const t = [index[i], index[i + 1], index[i + 2]].map((v) => ({ v, c: col(v), r: row(v) }));
    const det = (t[1].r - t[2].r) * (t[0].c - t[2].c) + (t[2].c - t[1].c) * (t[0].r - t[2].r);
    if (det !== 0) out.push(t); // skirt triangles are vertical: no area seen from above
  }
  return out;
}

describe('buildTileGeometry', () => {
  it('matches the unmerged surface and lighting at every grid vertex', () => {
    const raw = mixed;
    const geometry = buildTileGeometry(raw, rect, rect, border(rect));
    const position = geometry.getAttribute('position');
    const normal = geometry.getAttribute('normal');
    const covered = new Uint8Array(N * N);
    for (const [p0, p1, p2] of gridTriangles(geometry)) {
      const det = (p1.r - p2.r) * (p0.c - p2.c) + (p2.c - p1.c) * (p0.r - p2.r);
      for (let r = Math.min(p0.r, p1.r, p2.r); r <= Math.max(p0.r, p1.r, p2.r); r++) {
        for (let c = Math.min(p0.c, p1.c, p2.c); c <= Math.max(p0.c, p1.c, p2.c); c++) {
          const l0 = ((p1.r - p2.r) * (c - p2.c) + (p2.c - p1.c) * (r - p2.r)) / det;
          const l1 = ((p2.r - p0.r) * (c - p2.c) + (p0.c - p2.c) * (r - p2.r)) / det;
          const l2 = 1 - l0 - l1;
          if (l0 < -1e-9 || l1 < -1e-9 || l2 < -1e-9) continue;
          covered[r * N + c] = 1;
          const want = reference(raw, r, c);
          const y = l0 * position.getY(p0.v) + l1 * position.getY(p1.v) + l2 * position.getY(p2.v);
          expect(Math.abs(y - want.y)).toBeLessThan(1e-4); // float32 vertex storage only
          const got = [normal.getX, normal.getY, normal.getZ].map(
            (get) =>
              l0 * get.call(normal, p0.v) +
              l1 * get.call(normal, p1.v) +
              l2 * get.call(normal, p2.v),
          );
          for (let k = 0; k < 3; k++) expect(Math.abs(got[k] - want.normal[k])).toBeLessThan(1e-6);
        }
      }
    }
    expect(covered.every((c) => c === 1)).toBe(true);
    // The plateau and the slope really did merge, so the checks above ran on merged quads.
    expect((geometry.index?.count ?? 0) / 3).toBeLessThan(2 * (N - 1) * (N - 1) * 0.6);
  });

  it('draws smooth ground with far fewer triangles than rough ground', () => {
    const slope = tile((_r, c) => 30000 + c * 4);
    const rough = tile((r, c) => 30000 + ((r * 7 + c * 13) % 5) * 800);
    const smooth = (buildTileGeometry(slope, rect, rect, border(rect)).index?.count ?? 0) / 3;
    const bumpy = (buildTileGeometry(rough, rect, rect, border(rect)).index?.count ?? 0) / 3;
    expect(smooth).toBeLessThan(bumpy / 50);
  });

  it('builds a flat tile through the same path: its four corners plus four skirt quads', () => {
    const geometry = buildTileGeometry(
      tile(() => 32768),
      rect,
      rect,
      border(rect),
    );
    expect(geometry.getAttribute('position').count).toBe(12);
    expect((geometry.index?.count ?? 0) / 3).toBe(2 + 4 * 2);
  });

  it('records the footprint border for the debug outline', () => {
    const outline = buildTileGeometry(
      tile(() => 32768),
      rect,
      rect,
      border(rect),
    ).userData.outline as number[];
    expect(outline).toHaveLength(8); // one run per edge, two vertex indices each
  });

  it('a crop of a flat ancestor is flat too, and a rough one keeps every cell', () => {
    const half = { worldX0: 5000, worldZ0: 7000, tileSize: SIZE / 2 };
    const flatCrop = buildTileGeometry(
      tile(() => 32768),
      half,
      rect,
      border(half),
    );
    expect(flatCrop.getAttribute('position').count).toBe(12);
    const roughCrop = buildTileGeometry(mixed, half, rect, border(half));
    expect((roughCrop.index?.count ?? 0) / 3).toBeGreaterThan(2 * (N - 1) * (N - 1));
  });

  it('ends every skirt at the one shared floor, whatever the tile size', () => {
    const half = { worldX0: 5000, worldZ0: 7000, tileSize: SIZE / 2 };
    const tall = { worldX0: 0, worldZ0: 0, tileSize: SIZE * 8 };
    for (const [raw, leaf, source, spec] of [
      [tile(() => 32768), rect, rect, border(rect)],
      [mixed, rect, rect, seams],
      [mixed, half, rect, seams],
      [mixed, tall, tall, border(tall)],
    ] as const) {
      const geometry = buildTileGeometry(raw, leaf, source, spec);
      const position = geometry.getAttribute('position');
      const ys = Array.from({ length: position.count }, (_, i) => position.getY(i));
      expect(Math.min(...ys)).toBe(FLOOR);
      expect(ys.filter((y) => y === FLOOR).length).toBeGreaterThanOrEqual(8);
      expect(Math.max(...ys)).toBeGreaterThan(FLOOR);
    }
  });

  it('winds every skirt wall to face out of the tile on all four edges', () => {
    const geometry = buildTileGeometry(mixed, rect, rect, border(rect));
    const position = geometry.getAttribute('position');
    const index = geometry.index?.array ?? [];
    const cx = rect.worldX0 + SIZE / 2;
    const cz = rect.worldZ0 + SIZE / 2;
    let walls = 0;
    for (let i = 0; i < index.length; i += 3) {
      const [a, b, c] = [index[i], index[i + 1], index[i + 2]];
      const p = (v: number): number[] => [position.getX(v), position.getY(v), position.getZ(v)];
      const [pa, pb, pc] = [p(a), p(b), p(c)];
      const e1 = pb.map((v, k) => v - pa[k]);
      const e2 = pc.map((v, k) => v - pa[k]);
      const n = [
        e1[1] * e2[2] - e1[2] * e2[1],
        e1[2] * e2[0] - e1[0] * e2[2],
        e1[0] * e2[1] - e1[1] * e2[0],
      ];
      if (Math.hypot(n[0], n[2]) < 1e-9 * Math.hypot(...n) || Math.hypot(...n) === 0) continue;
      if (Math.abs(n[1]) > 1e-9 * Math.hypot(...n)) continue; // not a vertical wall
      walls++;
      const mid = [(pa[0] + pb[0] + pc[0]) / 3 - cx, (pa[2] + pb[2] + pc[2]) / 3 - cz];
      expect(n[0] * mid[0] + n[2] * mid[1]).toBeGreaterThan(0);
    }
    expect(walls).toBeGreaterThanOrEqual(8);
  });

  it('leans seam skirts outward under the neighbour, over the knee only, and keeps map-border skirts vertical', () => {
    const flat = tile(() => 32768);
    const extent = (spec: typeof seams, pick: 'x' | 'z') => {
      const position = buildTileGeometry(flat, rect, rect, spec).getAttribute('position');
      const values = Array.from({ length: position.count }, (_, i) =>
        pick === 'x' ? position.getX(i) : position.getZ(i),
      );
      return [Math.min(...values), Math.max(...values)];
    };
    const lean = KNEE * FLARE;
    expect(extent(seams, 'x')).toEqual([rect.worldX0 - lean, rect.worldX0 + SIZE + lean]);
    expect(extent(seams, 'z')).toEqual([rect.worldZ0 - lean, rect.worldZ0 + SIZE + lean]);
    expect(extent(border(rect), 'x')).toEqual([rect.worldX0, rect.worldX0 + SIZE]);
    expect(extent(border(rect), 'z')).toEqual([rect.worldZ0, rect.worldZ0 + SIZE]);
    // Seam skirt: 4 corners + (knee and floor vertex per run end) on 4 edges; border: floor vertex only.
    expect(buildTileGeometry(flat, rect, rect, seams).getAttribute('position').count).toBe(
      4 + 4 * 2 * 2,
    );
    expect(buildTileGeometry(flat, rect, rect, border(rect)).getAttribute('position').count).toBe(
      4 + 4 * 2,
    );
  });

  it('hangs a seam skirt vertically on edges not marked to lean', () => {
    const flat = tile(() => 32768);
    // Only the east edge leans.
    const position = buildTileGeometry(flat, rect, rect, {
      ...seams,
      lean: [false, false, false, true],
    }).getAttribute('position');
    const xs = Array.from({ length: position.count }, (_, i) => position.getX(i));
    const zs = Array.from({ length: position.count }, (_, i) => position.getZ(i));
    expect([Math.min(...xs), Math.max(...xs)]).toEqual([
      rect.worldX0,
      rect.worldX0 + SIZE + KNEE * FLARE,
    ]);
    expect([Math.min(...zs), Math.max(...zs)]).toEqual([rect.worldZ0, rect.worldZ0 + SIZE]);
    // Three vertical walls (a floor vertex per run end) and one with a knee.
    expect(position.count).toBe(4 + 3 * 2 + 2 * 2);
  });
});
