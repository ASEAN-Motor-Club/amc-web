import * as THREE from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import {
  attribute,
  cameraNear,
  cameraPosition,
  cameraProjectionMatrix,
  cameraViewMatrix,
  length,
  max,
  normalize,
  uniform,
  varying,
  vec3,
  vec4,
  viewportSize,
} from 'three/tsl';

/**
 * Ribbons swept along polylines like Unreal's spline meshes: flat across (every cross-section
 * horizontal, at the spline's own height), so the ribbon lies on the ground like the road it draws.
 * Each segment is a straight quad on its own normal; arcs fill the wedges between quads at the
 * bends (round joins); the ends are cut square. The arcs are inscribed in the true round edge and
 * meet the quads' corners exactly - never full discs or polygons around every point, whose corners
 * poke past the edge at each point and make it crawl as the width changes with zoom.
 *
 * Only the width is resolved on the GPU: a vertex sits its unit horizontal `offset` times the
 * half-width from its point, where the half-width is the larger of the true half-width and half
 * the minimum CSS px converted to meters at that point's distance (`P[1][1] / w`, valid for both
 * cameras) - true to scale up close, a legible hairline far away. Edges are anti-aliased by the
 * renderer's MSAA.
 *
 * With `box` (3D) the road is a solid slab: the ribbon at the spline's height, the same footprint
 * again as a top face `box.height` reference half-widths above it, and vertical walls joining them along both
 * sides, around the outside of every bend and across the road's own ends. Where the rendered ground
 * rises over the spline and hides the ribbon, the top and walls still show, so the road reads
 * through coarse terrain. The height follows one reference road (`box.halfWidthM` up close, the
 * `box.minWidthCss` hairline far away), not each road's own width, so every road at a point is
 * equally tall and where roads meet their tops are flush: a narrow road never runs into the wall of
 * a wider, taller one. Every face is one flat colour, so only the slab's outline shows: faces inside
 * it (the walls on the inner side of a bend) cost triangles but change nothing.
 *
 * Every pixel is blended once per stencil mark (bit `4 + stencilBit`), so crossing roads, a ribbon
 * folding on a hairpin and the faces of one slab over each other never darken. Passes sharing a mark
 * blend each pixel once between them: the first drawn wins, so draw the top of the stack first.
 *
 * With `depthTest` every ribbon vertex is pulled toward the camera along its view ray (same pixel,
 * nearer depth) by `depthBias`, a constant plus a fraction of the distance, so the ribbon wins
 * against the coarser LOD meshes approximating the ground while hills still hide what is behind.
 *
 * With `depthPrepass` (3D) every mesh comes with a depth-only twin drawn at that earlier render
 * order: the passes' twins first write the nearest road surface of every pixel, then each pass
 * colours only where its own surface is that nearest one (the default less-or-equal test against
 * the same depth). Roads then hide each other by depth - a road in front of another's wall shows
 * its whole slab - and the stencil only settles exact ties. Where roads lie at one height (tops of
 * a junction) a higher pass gets a larger `depthBias`, so it is nearer and wins.
 */
export interface WorldLinesOptions {
  renderOrder: number;
  /** Device px per CSS px. */
  dpr: number;
  /** Narrowest drawn width in CSS px (the zoomed-out hairline). */
  minWidthCss: number;
  /** Depth-test against the terrain (3D). Off: the ribbon draws over everything below its order. */
  depthTest?: boolean;
  depthBias?: { meters: number; perMeter: number };
  /** With `depthTest`: also make each mesh's depth-only twin, drawn at this render order (before
   * every pass's colour) so the passes occlude each other by depth. */
  depthPrepass?: { renderOrder: number };
  /**
   * Draw a solid slab (3D), `height` times the drawn half-width of a reference road `halfWidthM`
   * wide, clamped to `minWidthCss` like the ribbons - the same for every road, so tops meet flush.
   * Tied to a drawn width, the top never moves more than about a width on screen from the ribbon,
   * however far away the road is.
   */
  box?: { height: number; halfWidthM: number; minWidthCss: number };
  /** This pass's stencil mark (0..3). Passes sharing it colour each pixel once between them (the
   * first drawn wins); a distinct mark blends independently of other passes. */
  stencilBit: number;
}

export interface Polyline {
  /** World xyz per point, meters. */
  points: Float32Array;
  /** Straight rgba (0..1). */
  color: readonly [number, number, number, number];
  /** True width, meters. */
  width: number;
  /** The last point connects back to the first. */
  closed?: boolean;
  /** Which ends of an open line are the road's own (true) rather than a cut where another piece
   * carries on (false): only the road's own ends get an end wall. Default: both. */
  ends?: readonly [start: boolean, end: boolean];
}

/** One draw pass of ribbons: a material shared by every mesh it makes. */
export interface RibbonPass {
  /** The meshes drawing these lines in this pass (with `depthPrepass`, its depth-only twin first,
   * sharing the geometry - dispose it once when dropping them), or none when none of the lines has
   * a segment to draw. */
  createMesh: (polylines: Polyline[]) => THREE.Mesh[];
  setDpr: (dpr: number) => void;
  /** Disposes the material; meshes are the caller's. */
  dispose: () => void;
}

/** Arc sides per full turn of a round join or cap. Arcs are inscribed in the true round edge and
 * end exactly on the segment quads' corners, so the outline never bulges past the road's edge. */
const ARC_SIDES_PER_TURN = 32;

/** One vertex of a polygon: the polyline point it hangs off and its unit horizontal offset. */
export interface Corner {
  point: number;
  ox: number;
  oz: number;
}

class Buffers {
  positions: Float32Array;
  offsets: Float32Array;
  halves: Float32Array;
  colors: Float32Array;
  /** 0 at the ribbon, 1 at the slab's top. */
  levels: Float32Array;
  indices: Uint32Array;
  v = 0;
  k = 0;

  constructor(vertexCount: number, indexCount: number) {
    this.positions = new Float32Array(vertexCount * 3);
    this.offsets = new Float32Array(vertexCount * 2);
    this.halves = new Float32Array(vertexCount);
    this.colors = new Float32Array(vertexCount * 4);
    this.levels = new Float32Array(vertexCount);
    this.indices = new Uint32Array(indexCount);
  }

  vertex({ line }: LineInfo, corner: Corner, level = 0): number {
    const { v } = this;
    this.levels[v] = level;
    const p = corner.point * 3;
    this.positions.set([line.points[p], line.points[p + 1], line.points[p + 2]], v * 3);
    this.offsets.set([corner.ox, corner.oz], v * 2);
    this.halves[v] = line.width / 2;
    this.colors.set(line.color, v * 4);
    return this.v++;
  }

  triangles(...ids: number[]): void {
    this.indices.set(ids, this.k);
    this.k += ids.length;
  }

  apply(geometry: THREE.BufferGeometry): void {
    geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    geometry.setAttribute('offset', new THREE.BufferAttribute(this.offsets, 2));
    geometry.setAttribute('halfWidth', new THREE.BufferAttribute(this.halves, 1));
    geometry.setAttribute('color', new THREE.BufferAttribute(this.colors, 4));
    geometry.setAttribute('level', new THREE.BufferAttribute(this.levels, 1));
    geometry.setIndex(new THREE.BufferAttribute(this.indices, 1));
  }
}

/** Horizontal unit normal of segment i→j (+90° from its direction, x toward z); undefined if degenerate. */
function segmentNormal(pt: Float32Array, i: number, j: number): [number, number] | undefined {
  const dx = pt[j * 3] - pt[i * 3];
  const dz = pt[j * 3 + 2] - pt[i * 3 + 2];
  const len = Math.hypot(dx, dz);
  return len > 1e-6 ? [-dz / len, dx / len] : undefined;
}

/** A segment's quad, corners in increasing angle (x toward z) around its middle. */
function segmentQuad(point: number, next: number, [nx, nz]: [number, number]): Corner[] {
  return [
    { point: next, ox: nx, oz: nz },
    { point, ox: nx, oz: nz },
    { point, ox: -nx, oz: -nz },
    { point: next, ox: -nx, oz: -nz },
  ];
}

/**
 * A pie slice around `point`: its centre, then the arc from angle `from` turning `sweep` radians
 * (|sweep| <= π, so it stays convex), corners in increasing angle like `segmentQuad`.
 */
function pie(point: number, from: number, sweep: number): Corner[] {
  const start = sweep < 0 ? from + sweep : from;
  const span = Math.abs(sweep);
  const sides = Math.max(1, Math.ceil((span / (Math.PI * 2)) * ARC_SIDES_PER_TURN));
  const corners: Corner[] = [{ point, ox: 0, oz: 0 }];
  for (let s = 0; s <= sides; s++) {
    const angle = start + (span * s) / sides;
    corners.push({ point, ox: Math.cos(angle), oz: Math.sin(angle) });
  }
  return corners;
}

const angleOf = ([x, z]: [number, number]): number => Math.atan2(z, x);
const wrapAngle = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));

export interface LineInfo {
  line: Polyline;
  n: number;
  /** Segment i's normal (from point i to i + 1); undefined where the two points coincide. */
  normals: ([number, number] | undefined)[];
  closed: boolean;
}

export function lineInfos(polylines: Polyline[]): LineInfo[] {
  return polylines.flatMap((line) => {
    if (line.points.length < 6) return [];
    const n = line.points.length / 3;
    const closed = line.closed ?? false;
    const segments = closed ? n : n - 1;
    const normals = Array.from({ length: segments }, (_, i) =>
      segmentNormal(line.points, i, (i + 1) % n),
    );
    return [{ line, n, normals, closed }];
  });
}

/** A bend at `point`: the normal turns from angle `from` by `turn` radians. */
interface Bend {
  point: number;
  from: number;
  turn: number;
}

/** Every point where the line turns, skipping coincident points; wraps when closed. */
function bends({ n, normals, closed }: LineInfo): Bend[] {
  const segments = normals.length;
  /** The nearest usable segment normal walking from segment `i` by `step`; wraps when closed. */
  const nearest = (i: number, step: number): [number, number] | undefined => {
    for (let k = 0; k < segments; k++) {
      const j = i + k * step;
      if (!closed && (j < 0 || j >= segments)) return undefined;
      const normal = normals[((j % segments) + segments) % segments];
      if (normal) return normal;
    }
    return undefined;
  };
  const out: Bend[] = [];
  for (let i = 0; i < n; i++) {
    const before = closed || i > 0 ? nearest(i - 1, -1) : undefined;
    const after = closed || i < n - 1 ? nearest(i, 1) : undefined;
    if (!before || !after) continue;
    const turn = wrapAngle(angleOf(after) - angleOf(before));
    if (Math.abs(turn) >= 1e-4) out.push({ point: i, from: angleOf(before), turn });
  }
  return out;
}

/**
 * The line's footprint as convex polygons: a quad per segment, and where segments meet the wedges
 * between their quads filled with arcs (a round join). Nothing at the open ends (butt ends) and
 * nothing around a lone point - no disc anywhere, so the edge has no bumps.
 */
export function footprint(info: LineInfo): Corner[][] {
  const { n, normals } = info;
  const polygons: Corner[][] = [];
  normals.forEach((normal, i) => {
    if (normal) polygons.push(segmentQuad(i, (i + 1) % n, normal));
  });
  // Fill the wedge on both sides; on the inner side it lies under the quads anyway.
  for (const { point, from, turn } of bends(info)) {
    polygons.push(pie(point, from, turn));
    polygons.push(pie(point, from + Math.PI, turn));
  }
  return polygons;
}

/**
 * The slab's wall edges, each raised from the ribbon to the top: both long edges of every segment,
 * the outer arc of every bend (a bend toward the normal's side has its outside on the other side),
 * and across the road at each of its own ends of an open line.
 */
export function boxEdges(info: LineInfo): [Corner, Corner][] {
  const { line, n, normals, closed } = info;
  const edges: [Corner, Corner][] = [];
  normals.forEach((normal, i) => {
    if (!normal) return;
    const [nx, nz] = normal;
    const next = (i + 1) % n;
    edges.push([
      { point: i, ox: nx, oz: nz },
      { point: next, ox: nx, oz: nz },
    ]);
    edges.push([
      { point: i, ox: -nx, oz: -nz },
      { point: next, ox: -nx, oz: -nz },
    ]);
  });
  for (const { point, from, turn } of bends(info)) {
    const [, ...arc] = pie(point, turn > 0 ? from + Math.PI : from, turn);
    for (let k = 0; k < arc.length - 1; k++) edges.push([arc[k], arc[k + 1]]);
  }
  if (!closed) {
    const [ownStart, ownEnd] = line.ends ?? [true, true];
    const first = normals.find((normal) => normal !== undefined);
    const last = normals.findLast((normal) => normal !== undefined);
    const across = (point: number, [nx, nz]: [number, number]): [Corner, Corner] => [
      { point, ox: nx, oz: nz },
      { point, ox: -nx, oz: -nz },
    ];
    if (ownStart && first) edges.push(across(0, first));
    if (ownEnd && last) edges.push(across(n - 1, last));
  }
  return edges;
}

/** The ribbon: the footprint polygons, each a triangle fan; with `box`, the top and the walls. */
function buildRibbon(infos: LineInfo[], box: boolean): Buffers {
  const shapes = infos.map((info) => ({
    info,
    polygons: footprint(info),
    edges: box ? boxEdges(info) : [],
  }));
  const faces = box ? 2 : 1;
  let vertexCount = 0;
  let indexCount = 0;
  for (const { polygons, edges } of shapes) {
    for (const { length: k } of polygons) {
      vertexCount += k * faces;
      indexCount += (k - 2) * 3 * faces;
    }
    vertexCount += edges.length * 4;
    indexCount += edges.length * 6;
  }
  const out = new Buffers(vertexCount, indexCount);
  for (const { info, polygons, edges } of shapes) {
    for (let level = 0; level < faces; level++) {
      for (const polygon of polygons) {
        const ids = polygon.map((corner) => out.vertex(info, corner, level));
        for (let t = 1; t < ids.length - 1; t++) out.triangles(ids[0], ids[t], ids[t + 1]);
      }
    }
    for (const [a, b] of edges) {
      const a0 = out.vertex(info, a, 0);
      const b0 = out.vertex(info, b, 0);
      const a1 = out.vertex(info, a, 1);
      const b1 = out.vertex(info, b, 1);
      out.triangles(a0, b0, a1, a1, b0, b1);
    }
  }
  return out;
}

export function createRibbonPass(options: WorldLinesOptions): RibbonPass {
  const dprU = uniform(options.dpr);
  const minWidthU = uniform(options.minWidthCss);
  const depthTest = options.depthTest ?? false;
  const bias = options.depthBias ?? { meters: 0, perMeter: 0 };
  const box = options.box;
  const mark = 0x10 << options.stencilBit;

  const center = attribute<'vec3'>('position');
  /** Unit horizontal direction from the point to this vertex, in half-widths (xz). */
  const offset = attribute<'vec2'>('offset');
  const halfWidthM = attribute<'float'>('halfWidth');
  const color = attribute<'vec4'>('color');

  const viewProj = cameraProjectionMatrix.mul(cameraViewMatrix);
  // Device px per meter at the point: P[1][1] * (viewport height / 2) / w (P times the view-space
  // up direction is P's second column); w clamped to the near plane behind the camera.
  const p11 = cameraProjectionMatrix.mul(vec4(0, 1, 0, 0)).y;
  const pxPerMeter = p11
    .mul(viewportSize.y)
    .mul(0.5)
    .div(max(viewProj.mul(vec4(center, 1)).w, cameraNear));
  const half = max(halfWidthM, minWidthU.mul(dprU).mul(0.5).div(pxPerMeter));
  // The ribbon at the spline (level 0), the slab's top above it (level 1): the same height for
  // every road at this distance, so roads meeting here have flush tops.
  const level = attribute<'float'>('level');
  const lift = box
    ? max(dprU.mul(box.minWidthCss / 2).div(pxPerMeter), box.halfWidthM).mul(box.height)
    : 0;
  let world = center.add(vec3(offset.x.mul(half), level.mul(lift), offset.y.mul(half)));
  if (depthTest) {
    const toEye = cameraPosition.sub(world);
    const pull = length(toEye).mul(bias.perMeter).add(bias.meters);
    world = world.add(normalize(toEye).mul(pull));
  }
  const material = new MeshBasicNodeMaterial({
    side: THREE.DoubleSide,
    depthTest,
    depthWrite: false,
    transparent: true,
    fog: false,
  });
  material.vertexNode = viewProj.mul(vec4(world, 1));
  material.colorNode = varying(color);
  material.stencilWrite = true;
  material.stencilFunc = THREE.NotEqualStencilFunc;
  material.stencilRef = mark;
  material.stencilFuncMask = mark;
  material.stencilZPass = THREE.ReplaceStencilOp;
  material.stencilWriteMask = mark;
  // Same vertex stage, so the twin's depth is exactly the colour pass's own.
  const depthMaterial =
    depthTest && options.depthPrepass
      ? new MeshBasicNodeMaterial({
          side: THREE.DoubleSide,
          depthTest: true,
          depthWrite: true,
          colorWrite: false,
          transparent: true,
          fog: false,
        })
      : undefined;
  if (depthMaterial) depthMaterial.vertexNode = material.vertexNode;

  return {
    createMesh(polylines) {
      const buffers = buildRibbon(lineInfos(polylines), box !== undefined);
      if (buffers.indices.length === 0) return [];
      const geometry = new THREE.BufferGeometry();
      buffers.apply(geometry);
      const meshFor = (meshMaterial: MeshBasicNodeMaterial, renderOrder: number) => {
        const mesh = new THREE.Mesh(geometry, meshMaterial);
        // The road layer culls whole cells itself; the GPU-side widening defeats three's bounds.
        mesh.frustumCulled = false;
        mesh.renderOrder = renderOrder;
        return mesh;
      };
      const mesh = meshFor(material, options.renderOrder);
      return depthMaterial && options.depthPrepass
        ? [meshFor(depthMaterial, options.depthPrepass.renderOrder), mesh]
        : [mesh];
    },
    setDpr(dpr) {
      dprU.value = dpr;
    },
    dispose() {
      material.dispose();
      depthMaterial?.dispose();
    },
  };
}
