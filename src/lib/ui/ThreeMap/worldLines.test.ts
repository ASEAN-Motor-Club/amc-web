import { describe, expect, it } from 'vitest';
import { boxEdges, footprint, lineInfos, type Corner } from './worldLines.ts';

/** Footprint vertices in world xz for a half-width of 1. */
function outline(points: number[], closed = false): [number, number][] {
  const [info] = lineInfos([
    { points: Float32Array.from(points), color: [1, 1, 1, 1], width: 2, closed },
  ]);
  return footprint(info).flatMap((polygon: Corner[]) =>
    polygon.map(({ point, ox, oz }): [number, number] => [
      points[point * 3] + ox,
      points[point * 3 + 2] + oz,
    ]),
  );
}

/** Distance from (x, z) to the polyline - what a round-joined stroke of half-width 1 covers. */
function distanceToLine(points: number[], [x, z]: [number, number], closed: boolean): number {
  let best = Infinity;
  const n = points.length / 3;
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const j = (i + 1) % n;
    const [ax, az, bx, bz] = [points[i * 3], points[i * 3 + 2], points[j * 3], points[j * 3 + 2]];
    const [dx, dz] = [bx - ax, bz - az];
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz)));
    best = Math.min(best, Math.hypot(x - ax - t * dx, z - az - t * dz));
  }
  return best;
}

describe('footprint', () => {
  const zigzag = [0, 0, 0, 10, 0, 0, 12, 0, 6, 20, 0, 3, 20, 0, -8];

  it('never reaches past the round-joined edge (no bumps at the points)', () => {
    for (const closed of [false, true]) {
      for (const vertex of outline(zigzag, closed)) {
        expect(distanceToLine(zigzag, vertex, closed)).toBeLessThanOrEqual(1 + 1e-6);
      }
    }
  });

  it('cuts the ends square (no caps)', () => {
    const vertices = outline(zigzag);
    expect(vertices.every(([x]) => x >= -1e-6)).toBe(true);
    expect(vertices.every(([, z]) => z >= -8 - 1e-6)).toBe(true);
  });

  it('fills the outer side of a bend with an arc on the round edge', () => {
    const vertices = outline([0, 0, 0, 10, 0, 0, 10, 0, 10]);
    // The outer corner of a right-angle bend at (10, 0) is at 45 degrees out from it.
    const r = Math.SQRT1_2;
    expect(vertices.some(([x, z]) => Math.hypot(x - 10 - r, z + r) < 1e-6)).toBe(true);
  });

  it('skips repeated points', () => {
    const vertices = outline([0, 0, 0, 0, 0, 0, 5, 0, 0]);
    expect(vertices.length).toBe(4);
    expect(vertices.every(([x, z]) => Number.isFinite(x) && Number.isFinite(z))).toBe(true);
  });
});

describe('boxEdges', () => {
  const info = (points: number[], extra: { closed?: boolean; ends?: [boolean, boolean] } = {}) =>
    lineInfos([{ points: Float32Array.from(points), color: [1, 1, 1, 1], width: 2, ...extra }])[0];
  /** An edge's two ends in world xz for a half-width of 1. */
  const xz = (points: number[], edge: [Corner, Corner]) =>
    edge.map(({ point, ox, oz }) => [points[point * 3] + ox, points[point * 3 + 2] + oz]);

  it('walls both sides of a straight line and both of its own ends', () => {
    const points = [0, 0, 0, 10, 0, 0];
    const edges = boxEdges(info(points)).map((edge) => xz(points, edge));
    expect(edges).toEqual([
      [
        [0, 1],
        [10, 1],
      ],
      [
        [0, -1],
        [10, -1],
      ],
      [
        [0, 1],
        [0, -1],
      ],
      [
        [10, 1],
        [10, -1],
      ],
    ]);
  });

  it('walls the outside of a bend along its arc, never the inside', () => {
    // East, then a left turn to +z: the outside of the corner at (10, 0) lies toward -z.
    const points = [0, 0, 0, 10, 0, 0, 10, 0, 10];
    const arc = boxEdges(info(points, { ends: [false, false] }))
      .slice(4)
      .flatMap((edge) => xz(points, edge));
    expect(arc.length).toBeGreaterThan(0);
    for (const [x, z] of arc) {
      expect(Math.hypot(x - 10, z)).toBeCloseTo(1);
      expect(x).toBeGreaterThanOrEqual(10 - 1e-9);
      expect(z).toBeLessThanOrEqual(1e-9);
    }
  });

  it('skips a cut end and the ends of a closed line', () => {
    const across = (edges: [Corner, Corner][]) =>
      edges.filter(([a, b]) => a.point === b.point && a.ox === -b.ox).length;
    expect(across(boxEdges(info([0, 0, 0, 10, 0, 0], { ends: [false, true] })))).toBe(1);
    expect(across(boxEdges(info([0, 0, 0, 10, 0, 0, 10, 0, 10], { closed: true })))).toBe(0);
  });
});
