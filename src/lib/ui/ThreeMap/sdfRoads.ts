import * as THREE from 'three';
import { MeshBasicNodeMaterial, ViewportDepthTextureNode, type Node } from 'three/webgpu';
import {
  Break,
  Fn,
  If,
  Loop,
  abs,
  attribute,
  cameraNear,
  cameraPosition,
  cameraProjectionMatrixInverse,
  cameraViewMatrix,
  cameraWorldMatrix,
  clamp,
  dot,
  float,
  floor,
  getViewPosition,
  int,
  ivec2,
  length,
  max,
  min,
  normalize,
  positionGeometry,
  positionLocal,
  positionWorld,
  screenUV,
  select,
  textureLoad,
  uniform,
  uniformArray,
  unpackHalf2x16,
  unpackUnorm2x16,
  vec2,
  vec3,
  vec4,
  viewportUV,
} from 'three/tsl';
import type { Road } from '#lib/data/road.ts';
import {
  ROAD_BOX,
  ROAD_DEPTH_BIAS,
  ROAD_DEPTH_RANK_STEP,
  ROAD_LOD_TOLERANCE_PX,
  ROAD_RENDER_ORDER,
  ROAD_SDF,
} from './constants.ts';
import { pxPerWorldUnit } from './poi.ts';
import type { RoadLayer } from './roads.ts';
import {
  buildSdfRoadData,
  levelForMetersPerPx,
  levelMaxMetersPerPx,
  levelMinMetersPerPx,
  type SdfLevel,
  type SdfRoadData,
} from './sdfRoadData.ts';
import type { Polyline } from './worldLines.ts';

/** Texels per row of the data textures. */
const TEXTURE_WIDTH = 2048;
/** The stencil bit the 3D hull marks; the drapes use the bits below it (`drape.ts`). */
const HULL_STENCIL_BIT = 0x80;
/** The hull draws just before the road pass. */
const HULL_RENDER_ORDER = ROAD_RENDER_ORDER - 0.002;

type FloatNode = Node<'float'>;
type Vec2Node = Node<'vec2'>;
type Vec3Node = Node<'vec3'>;

export interface SdfPassStyle {
  color: readonly [number, number, number, number];
  minWidthCss: number;
}

/**
 * The road network drawn without road geometry: the fragment stage finds the road under each
 * pixel from the segments themselves (`sdfRoadData.ts`). The distance from a point to a segment,
 * clamped at its ends, is the road's signed distance field: round joins and round ends come out of
 * the clamp for free, the edge is anti-aliased from the distance in pixels, and the width clamp to
 * a hairline is per pixel. Only pixels near a road run it:
 *
 * 2D: the zoom fixes the level for the whole view, so the layer draws one quad per cell of that
 * level that lists roads, carrying the cell's list. A fragment tests its ground point against the
 * list - one texel per segment - and composites the passes as it goes, top of the stack first,
 * stopping once a pass covers it whole.
 *
 * 3D: the level follows the distance, per pixel. A cheap pass first marks a stencil bit under the
 * boxes over each level's cells that list roads (depth-tested against the terrain, and only the
 * levels the box's distance can use), and one fullscreen triangle then shades the marked pixels.
 * Its ray runs from the camera to the terrain under it (read back from the depth buffer, the
 * terrain being opaque and drawn first) and walks the grid cells it crosses below the highest
 * road. Each segment is the mesh's slab (`ROAD_BOX`): its surface - level across, sloping along
 * it like the mesh ribbon - up to the lift above it. The ray meets the two planes analytically, and
 * the closest it comes to the segment between them gives the coverage, no farther than the terrain
 * plus `ROAD_DEPTH_BIAS` - so the top and walls show as the mesh's do, and a road the coarse
 * terrain buries up to the lift still shows. Bridges stay over
 * the valley, since the ray meets them first. Passes keep their nearest hit and coverage each and
 * composite front to back, so a lower road never shows through a higher one and folds never
 * darken.
 */
export function createSdfRoadLayer(options: {
  scene: THREE.Scene;
  dpr: number;
  displayReferred: boolean;
  flat: boolean;
  /** Per pass, top of the stack first. */
  styles: (displayReferred: boolean) => SdfPassStyle[];
  /** The roads as lines per pass, in world meters (flat: y = 0). */
  lines: (roads: Road[]) => Polyline[][];
  invalidate: () => void;
}): RoadLayer {
  const { scene, flat, invalidate } = options;
  const styles = options.styles(options.displayReferred);
  const passCount = styles.length;
  const dprU = uniform(options.dpr);
  /** Device px per meter: everywhere (orthographic) or at 1 m depth (perspective). */
  const pxPerWorldU = uniform(1);
  const passColors = uniformArray(
    styles.map(({ color }) => new THREE.Vector4(...color)),
    'vec4',
  );
  const passMinHalf = uniformArray(
    styles.map(({ minWidthCss }) => minWidthCss / 2),
    'float',
  );
  const maxMinWidthCss = Math.max(
    ...styles.map((style) => style.minWidthCss),
    ROAD_BOX.minWidthCss,
  );

  const group = new THREE.Group();
  scene.add(group);
  let data: SdfRoadData | undefined;
  let textures: THREE.DataTexture[] = [];
  let materials: MeshBasicNodeMaterial[] = [];
  /** Textures the shader owns besides the data (the depth copy). */
  let ownedTextures: THREE.Texture[] = [];
  /** 2D: one cell mesh per level, built on first use. */
  let cellMeshes: (THREE.Mesh | undefined)[] = [];
  let cellMaterial: MeshBasicNodeMaterial | undefined;
  /** 2D: the level the zoom picks, and its cell span. */
  const spanU = uniform(1);
  /** 3D: per level, the hull mesh and its boxes (min x, y, z, max x, y, z). */
  let hulls: {
    mesh: THREE.Mesh;
    boxes: Float32Array;
    front: THREE.Material;
    back: THREE.Material;
  }[] = [];

  function dataTexture(array: Float32Array | Uint32Array, integer: boolean): THREE.DataTexture {
    const texels = Math.max(1, array.length / 4);
    const height = Math.ceil(texels / TEXTURE_WIDTH);
    const padded = integer
      ? new Uint32Array(TEXTURE_WIDTH * height * 4)
      : new Float32Array(TEXTURE_WIDTH * height * 4);
    padded.set(array);
    const texture = new THREE.DataTexture(
      padded,
      TEXTURE_WIDTH,
      height,
      integer ? THREE.RGBAIntegerFormat : THREE.RGBAFormat,
      integer ? THREE.UnsignedIntType : THREE.FloatType,
    );
    texture.needsUpdate = true;
    textures.push(texture);
    return texture;
  }

  function clear(): void {
    for (const child of [...group.children]) {
      group.remove(child);
      if (child instanceof THREE.Mesh) child.geometry.dispose();
    }
    for (const material of materials) material.dispose();
    for (const texture of [...textures, ...ownedTextures]) texture.dispose();
    textures = [];
    materials = [];
    ownedTextures = [];
    cellMeshes = [];
    cellMaterial = undefined;
    hulls = [];
    data = undefined;
  }

  const texel = (i: FloatNode) =>
    ivec2(
      int(i.sub(floor(i.div(TEXTURE_WIDTH)).mul(TEXTURE_WIDTH))),
      int(floor(i.div(TEXTURE_WIDTH))),
    );

  /** The segment piece at entry `slot` of a cell whose packing square starts at `corner`. */
  function entryReader(entryTexture: THREE.DataTexture, minY: number, maxY: number) {
    const spanY = Math.max(maxY - minY, 1e-3);
    return (slot: FloatNode, corner: Vec2Node, span: FloatNode) => {
      const word = textureLoad(entryTexture, texel(slot));
      const a = (unpackUnorm2x16(word.x) as unknown as Vec2Node).mul(span).add(corner);
      const b = (unpackUnorm2x16(word.y) as unknown as Vec2Node).mul(span).add(corner);
      const y = (unpackUnorm2x16(word.z) as unknown as Vec2Node).mul(spanY).add(minY);
      const misc = unpackHalf2x16(word.w) as unknown as Vec2Node;
      return { a, b, ay: y.x, by: y.y, halfWidth: misc.x, pass: misc.y };
    };
  }

  /** Meters per CSS px of the view (2D) or at a view depth (3D, without `depth` the clamp). */
  const metersPerCssPx = (pxPerWorld: number, dpr: number, depth = 1) =>
    Math.min((depth * dpr) / pxPerWorld, ROAD_SDF.maxMetersPerPx);

  // ---- 2D ----

  function build2d(built: SdfRoadData): void {
    const entryTexture = dataTexture(built.entries, true);
    const entryAt = entryReader(entryTexture, built.minY, built.maxY);
    const cell = attribute<'vec4'>('sdfCell', 'vec4');

    const colorNode = Fn(() => {
      const q = positionWorld.xz;
      const start = floor(cell.x.add(0.5));
      const corner = cell.zw;
      const metersPerDevicePx = float(1).div(pxPerWorldU);
      const metersPerCss = metersPerDevicePx.mul(dprU).min(ROAD_SDF.maxMetersPerPx);
      const rgb = vec3(0, 0, 0).toVar();
      const alpha = float(0).toVar();
      /** What the passes composited so far leave uncovered. */
      const remaining = float(1).toVar();
      const pass = float(-1).toVar();
      const cover = float(0).toVar();
      // The cell lists top of the stack first: composite each pass under the ones before it.
      const flush = () => {
        const color = passColors.element(int(max(pass, 0))) as unknown as Node<'vec4'>;
        const weight = cover.mul(remaining).mul(color.w);
        rgb.addAssign(color.xyz.mul(weight));
        alpha.addAssign(weight);
        remaining.mulAssign(float(1).sub(cover));
      };
      Loop(int(floor(cell.y.add(0.5))), ({ i }) => {
        const seg = entryAt(start.add(float(i)), corner, spanU);
        If(seg.pass.notEqual(pass), () => {
          flush();
          cover.assign(0);
          pass.assign(seg.pass);
          // Covered whole by the passes above: nothing below can show.
          If(remaining.lessThan(0.001), () => {
            Break();
          });
        });
        const ab = seg.b.sub(seg.a);
        const t = clamp(dot(q.sub(seg.a), ab).div(max(dot(ab, ab), 1e-9)), 0, 1);
        const distance = length(q.sub(seg.a).sub(ab.mul(t)));
        const half = max(
          seg.halfWidth,
          (passMinHalf.element(int(seg.pass)) as unknown as FloatNode).mul(metersPerCss),
        );
        // Joins and junctions of one pass merge by max, so no join is ringed.
        cover.assign(
          max(cover, clamp(float(0.5).sub(distance.sub(half).div(metersPerDevicePx)), 0, 1)),
        );
      });
      flush();
      return vec4(rgb.div(max(alpha, 1e-6)), alpha);
    });

    cellMaterial = new MeshBasicNodeMaterial({
      depthTest: false,
      depthWrite: false,
      transparent: true,
      fog: false,
    });
    cellMaterial.colorNode = colorNode();
    materials.push(cellMaterial);
    cellMeshes = built.levels.map(() => undefined);
  }

  /** 2D: a quad per cell of `level` that lists roads, each carrying its list. */
  function cellMesh(built: SdfRoadData, levelIndex: number): THREE.Mesh {
    const level = built.levels[levelIndex];
    const occupied = level.occupied;
    const count = occupied.length / 3;
    const positions = new Float32Array(count * 12);
    const cellData = new Float32Array(count * 16);
    const index = new Uint32Array(count * 6);
    for (let k = 0; k < count; k++) {
      const c = occupied[k * 3];
      const x = level.originX + (c % level.cols) * level.cellSize;
      const z = level.originZ + Math.floor(c / level.cols) * level.cellSize;
      const s = level.cellSize;
      positions.set([x, 0, z, x, 0, z + s, x + s, 0, z + s, x + s, 0, z], k * 12);
      for (let v = 0; v < 4; v++)
        cellData.set(
          [occupied[k * 3 + 1], occupied[k * 3 + 2], x - level.reach, z - level.reach],
          k * 16 + v * 4,
        );
      index.set(
        [0, 1, 2, 0, 2, 3].map((i) => k * 4 + i),
        k * 6,
      );
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('sdfCell', new THREE.BufferAttribute(cellData, 4));
    geometry.setIndex(new THREE.BufferAttribute(index, 1));
    const mesh = new THREE.Mesh(geometry, cellMaterial);
    mesh.frustumCulled = false;
    mesh.renderOrder = ROAD_RENDER_ORDER;
    mesh.visible = false;
    group.add(mesh);
    return mesh;
  }

  // ---- 3D ----

  /** Meters a box rises past its roads: the lift of a road under coarse terrain, plus slack. */
  const liftAt = (cssPx: number) =>
    Math.max(cssPx * (ROAD_BOX.minWidthCss / 2), ROAD_BOX.halfWidthM) * ROAD_BOX.height + 1;

  function build3d(built: SdfRoadData): void {
    const entryTexture = dataTexture(built.entries, true);
    const cellTexture = dataTexture(built.cells, false);
    const entryAt = entryReader(entryTexture, built.minY, built.maxY);
    const { levels } = built;

    /** A per-level constant, baked into the shader: `pick(level, l => value)`. */
    const pick = (level: FloatNode, value: (l: SdfLevel) => number) =>
      levels.reduce<FloatNode>(
        (acc, l, k) => select(level.equal(float(k)), float(value(l)), acc),
        float(value(levels[0])),
      );

    const colorNode = Fn(() => {
      // Per pass: the nearest hit's sort key and its coverage.
      const keys = styles.map(() => float(1e30).toVar());
      const covers = styles.map(() => float(0).toVar());

      /**
       * Merge a hit into its pass. A pass is one colour, so it is drawn as one blob, like the
       * stencilled mesh: hits at different depths add up as a union, 1 - (1 - a)(1 - b), so the
       * soft edge of one road lying over another of the same pass never thins it - keeping only
       * the nearest hit draws a seam there, and rings at joins on slopes. Hits within
       * `ROAD_SDF.tieMeters` (plus a share of the distance) are one surface seen twice - a piece
       * listed in two cells, a road met by its plane and again under the terrain - and merge by
       * max, so an edge does not double. The pass sorts against the others by its nearest hit.
       */
      const record = (pass: FloatNode, key: FloatNode, cover: FloatNode) => {
        const tie = abs(key).mul(ROAD_SDF.tiePerMeter).add(ROAD_SDF.tieMeters);
        styles.forEach((_, p) => {
          const mine = pass.equal(float(p)).and(cover.greaterThan(0));
          const same = abs(key.sub(keys[p])).lessThanEqual(tie);
          const union = float(1).sub(float(1).sub(cover).mul(float(1).sub(covers[p])));
          covers[p].assign(select(mine, select(same, max(cover, covers[p]), union), covers[p]));
          keys[p].assign(select(mine, min(key, keys[p]), keys[p]));
        });
      };

      /** The level whose tolerance is within `ROAD_LOD_TOLERANCE_PX` at this pixel size. */
      const levelFor = (metersPerCss: FloatNode) => {
        const error = metersPerCss.mul(ROAD_LOD_TOLERANCE_PX);
        return levels.reduce<FloatNode>(
          (acc, l) => acc.add(select(float(l.toleranceM).greaterThan(error), float(1), float(0))),
          float(0),
        );
      };

      /** Cell (ix, iz) of `level`: [first entry, count, max y]; count 0 off the grid. */
      const cellAt = (level: FloatNode, ix: FloatNode, iz: FloatNode) => {
        const cols = pick(level, (l) => l.cols);
        const rows = pick(level, (l) => l.rows);
        const inside = ix
          .greaterThanEqual(0)
          .and(iz.greaterThanEqual(0))
          .and(ix.lessThan(cols))
          .and(iz.lessThan(rows));
        const index = pick(level, (l) => l.cellBase).add(
          clamp(iz, 0, rows.sub(1))
            .mul(cols)
            .add(clamp(ix, 0, cols.sub(1))),
        );
        const cell = textureLoad(cellTexture, texel(index));
        return { start: cell.x, count: select(inside, cell.y, float(0)), maxY: cell.w };
      };

      /** Block (bx, bz) of `level`: how many of its cells list roads (0 off the grid), highest road. */
      const blockAt = (level: FloatNode, bx: FloatNode, bz: FloatNode) => {
        const cols = pick(level, (l) => l.blockCols);
        const rows = pick(level, (l) => l.blockRows);
        const inside = bx
          .greaterThanEqual(0)
          .and(bz.greaterThanEqual(0))
          .and(bx.lessThan(cols))
          .and(bz.lessThan(rows));
        const index = pick(level, (l) => l.blockBase).add(
          clamp(bz, 0, rows.sub(1))
            .mul(cols)
            .add(clamp(bx, 0, cols.sub(1))),
        );
        const block = textureLoad(cellTexture, texel(index));
        return { occupied: select(inside, block.x, float(0)), maxY: block.w };
      };

      // The copy must match the framebuffer's depth exactly (the WebGL2 blit refuses any other
      // pair): reversed float depth with the stencil the renderer is created with.
      const depthCopy = new THREE.DepthTexture(1, 1, THREE.FloatType);
      depthCopy.format = THREE.DepthStencilFormat;
      ownedTextures.push(depthCopy);
      const depth = new ViewportDepthTextureNode(screenUV, null, depthCopy).x;
      const viewPos = getViewPosition(viewportUV, depth, cameraProjectionMatrixInverse);
      const terrain = cameraWorldMatrix.mul(vec4(viewPos, 1)).xyz;
      const origin = cameraPosition;
      const toTerrain = terrain.sub(origin);
      const terrainT = length(toTerrain);
      const dir = normalize(toTerrain);
      // View depth per meter along this ray: meters per device px at distance t is t * this / pxPerWorld.
      const depthPerT = viewPos.z.negate().div(max(terrainT, 1e-6));
      const metersPerDevicePxAt = (t: FloatNode) => t.mul(depthPerT).div(pxPerWorldU);
      const terrainPx = metersPerDevicePxAt(terrainT);
      const terrainCssPx = terrainPx.mul(dprU).min(ROAD_SDF.maxMetersPerPx);
      const bias = terrainT.mul(ROAD_DEPTH_BIAS.perMeter).add(ROAD_DEPTH_BIAS.meters);
      const endT = terrainT.add(bias);
      const lift = max(terrainCssPx.mul(ROAD_BOX.minWidthCss / 2), ROAD_BOX.halfWidthM).mul(
        ROAD_BOX.height,
      );
      // Start where the ray drops below the highest road (plus the lift).
      const top = float(built.maxY).add(lift);
      const startT = select(
        origin.y.greaterThan(top),
        select(dir.y.lessThan(-1e-6), origin.y.sub(top).div(dir.y.negate()), endT),
        float(0),
      ).toVar();

      // The terrain point decides the level: every road nearer the camera is finer than needed.
      const level = levelFor(terrainCssPx);
      const cellSize = pick(level, (l) => l.cellSize);
      const originX = pick(level, (l) => l.originX);
      const originZ = pick(level, (l) => l.originZ);
      const reach = pick(level, (l) => l.reach);
      const span = cellSize.add(reach.mul(2));
      const blockSize = cellSize.mul(ROAD_SDF.blockCells);
      // Horizontal view direction, and how much a ground pixel stretches along it.
      const viewXZ = dir.xz.div(max(length(dir.xz), 1e-6));
      const stretch = float(1).div(max(abs(dir.y), 1 / ROAD_SDF.maxFootprintStretch));
      const stretchSq = stretch.mul(stretch);

      /** Where the ray leaves the xz box [x0, x0 + size] x [z0, z0 + size] (it is inside it). */
      const safeDir = vec2(
        select(abs(dir.x).lessThan(1e-9), float(1e-9), dir.x),
        select(abs(dir.z).lessThan(1e-9), float(1e-9), dir.z),
      );
      const exitOf = (x0: FloatNode, z0: FloatNode, sizeX: FloatNode, sizeZ: FloatNode) => {
        const wallX = select(dir.x.greaterThanEqual(0), x0.add(sizeX), x0);
        const wallZ = select(dir.z.greaterThanEqual(0), z0.add(sizeZ), z0);
        return min(wallX.sub(origin.x).div(safeDir.x), wallZ.sub(origin.z).div(safeDir.y));
      };
      /** Where the ray enters that box, or 0 when it starts inside. */
      const entryOf = (x0: FloatNode, z0: FloatNode, sizeX: FloatNode, sizeZ: FloatNode) => {
        const wallX = select(dir.x.greaterThanEqual(0), x0, x0.add(sizeX));
        const wallZ = select(dir.z.greaterThanEqual(0), z0, z0.add(sizeZ));
        return max(max(wallX.sub(origin.x).div(safeDir.x), wallZ.sub(origin.z).div(safeDir.y)), 0);
      };
      const rayY = (t: FloatNode) => origin.y.add(dir.y.mul(t));

      // The level's whole grid bounds the network: clip the walk to it.
      const gridX = pick(level, (l) => l.cols).mul(cellSize);
      const gridZ = pick(level, (l) => l.rows).mul(cellSize);
      const walkEnd = min(endT, exitOf(originX, originZ, gridX, gridZ));
      const t = max(startT, entryOf(originX, originZ, gridX, gridZ)).toVar();
      /** The nearest hit so far that covers the pixel whole. */
      const nearestSolid = float(1e30).toVar();
      // A nearer road by less than the rank pull or a tie may still win: walk that much further.
      const slack = endT
        .mul(ROAD_DEPTH_RANK_STEP.perMeter)
        .add(ROAD_DEPTH_RANK_STEP.meters)
        .mul(passCount - 1)
        .add(endT.mul(ROAD_SDF.tiePerMeter).add(ROAD_SDF.tieMeters));
      const cols = pick(level, (l) => l.cols);
      const rows = pick(level, (l) => l.rows);
      const blockCells = ROAD_SDF.blockCells;
      // Grid traversal after Amanatides & Woo: the cell (ix, iz) is state, stepped across the
      // wall the ray leaves by, never found again from the position. Far from the origin a
      // nudge past a wall can move the point less than float precision across it, and a ray
      // nearly parallel to the wall then re-finds the same cell and crawls until its budget is
      // spent - a straight cut through the roads along the cell walls.
      const stepX = select(dir.x.greaterThanEqual(0), float(1), float(-1));
      const stepZ = select(dir.z.greaterThanEqual(0), float(1), float(-1));
      const forwardX = select(dir.x.greaterThanEqual(0), float(1), float(0));
      const forwardZ = select(dir.z.greaterThanEqual(0), float(1), float(0));
      /** Where the ray crosses the x wall it leaves column `ix` (or block column) by. */
      const wallX = (index: FloatNode, size: FloatNode) =>
        originX.add(index.add(forwardX).mul(size)).sub(origin.x).div(safeDir.x);
      const wallZ = (index: FloatNode, size: FloatNode) =>
        originZ.add(index.add(forwardZ).mul(size)).sub(origin.z).div(safeDir.y);
      const start = origin.add(dir.mul(t));
      const ix = clamp(floor(start.x.sub(originX).div(cellSize)), 0, cols.sub(1)).toVar();
      const iz = clamp(floor(start.z.sub(originZ).div(cellSize)), 0, rows.sub(1)).toVar();

      // March the grid front to back, two levels deep (iq's bounding volumes): a block of
      // `blockCells` squared cells is skipped in one step when it lists nothing or the ray
      // crosses it above its highest road; inside a live block, cell by cell. The first solid
      // hit ends the walk once its cell is done - every nearer hit lies in a cell already
      // walked (iq's min-distance early-out).
      Loop(ROAD_SDF.maxCellsPerRay, () => {
        If(t.greaterThanEqual(walkEnd), () => {
          Break();
        });
        const bx = floor(ix.div(blockCells));
        const bz = floor(iz.div(blockCells));
        const block = blockAt(level, bx, bz);
        const blockWallX = wallX(bx, blockSize);
        const blockWallZ = wallZ(bz, blockSize);
        const blockExit = min(min(blockWallX, blockWallZ), walkEnd);
        const blockLive = block.occupied
          .greaterThan(0)
          .and(min(rayY(t), rayY(blockExit)).lessThanEqual(block.maxY.add(lift)));
        If(blockLive.not(), () => {
          // Into the next block across the wall it leaves by; along the other axis, the cell
          // the ray is in there, kept inside this block's span.
          const there = origin.add(dir.mul(blockExit));
          If(blockWallX.lessThan(blockWallZ), () => {
            ix.assign(bx.add(forwardX).mul(blockCells).sub(float(1).sub(forwardX)));
            iz.assign(
              clamp(
                floor(there.z.sub(originZ).div(cellSize)),
                bz.mul(blockCells),
                bz.mul(blockCells).add(blockCells - 1),
              ),
            );
          }).Else(() => {
            iz.assign(bz.add(forwardZ).mul(blockCells).sub(float(1).sub(forwardZ)));
            ix.assign(
              clamp(
                floor(there.x.sub(originX).div(cellSize)),
                bx.mul(blockCells),
                bx.mul(blockCells).add(blockCells - 1),
              ),
            );
          });
          t.assign(blockExit);
        }).Else(() => {
          const cellX = originX.add(ix.mul(cellSize));
          const cellZ = originZ.add(iz.mul(cellSize));
          const cellWallX = wallX(ix, cellSize);
          const cellWallZ = wallZ(iz, cellSize);
          const cellExit = min(min(cellWallX, cellWallZ), walkEnd);
          const cell = cellAt(level, ix, iz);
          const corner = vec2(cellX, cellZ).sub(reach);
          // The slab's height at this distance (the mesh's, per vertex): one for the whole cell.
          const liftHere = max(
            metersPerDevicePxAt(t)
              .mul(dprU)
              .min(ROAD_SDF.maxMetersPerPx)
              .mul(ROAD_BOX.minWidthCss / 2),
            ROAD_BOX.halfWidthM,
          )
            .mul(ROAD_BOX.height)
            .toVar();
          If(min(rayY(t), rayY(cellExit)).lessThanEqual(cell.maxY.add(lift)), () => {
            Loop(int(cell.count), ({ i }) => {
              const seg = entryAt(cell.start.add(float(i)), corner, span);
              const ab = seg.b.sub(seg.a);
              const along = ab.div(max(dot(ab, ab), 1e-9));
              const rise = seg.by.sub(seg.ay);
              const minHalf = passMinHalf.element(int(seg.pass)) as unknown as FloatNode;
              const rank = float(passCount - 1).sub(seg.pass);
              const keyOf = (t: FloatNode) =>
                t.sub(
                  rank.mul(t.mul(ROAD_DEPTH_RANK_STEP.perMeter).add(ROAD_DEPTH_RANK_STEP.meters)),
                );
              const coverAt = (point: Vec3Node, t: FloatNode) => {
                const s = clamp(dot(point.xz.sub(seg.a), along), 0, 1);
                const fromRoad = point.xz.sub(seg.a).sub(ab.mul(s));
                const distance = length(fromRoad);
                // The hairline is the mesh's: half the minimum CSS width at this depth, on the
                // ground - foreshortened on screen near the horizon as the mesh ribbon is.
                const half = max(seg.halfWidth, minHalf.mul(metersPerDevicePxAt(t)).mul(dprU));
                // The pixel's ground footprint along the SDF gradient: one pixel across the
                // view, stretched by 1 / sin(elevation) along it (capped). Coverage is the share
                // of that footprint the road's cross-section fills (a box filter), so a road
                // thinner than a pixel there fades out rather than breaking up.
                const gradient = fromRoad.div(max(distance, 1e-6));
                const c = dot(gradient, viewXZ);
                const footprint = metersPerDevicePxAt(t).mul(
                  c.mul(c).mul(stretchSq.sub(1)).add(1).sqrt(),
                );
                const filled = min(distance.add(footprint.mul(0.5)), half).sub(
                  max(distance.sub(footprint.mul(0.5)), half.negate()),
                );
                return {
                  cover: clamp(filled.div(footprint), 0, 1),
                  half,
                };
              };
              // The slab, as the mesh draws it: the road's surface (y = a.y + rise * dot(xz -
              // a.xz, along), level across) up to `liftHere` above it, within the drawn half-width
              // of the segment. The ray lies between the two planes over [ta, tb]; the closest its
              // ground track there comes to the segment is the slab's distance from the ray - inside
              // the half-width it crossed the top or a wall - and anti-aliases its outline.
              const c0 = origin.y.sub(seg.ay).sub(rise.mul(dot(origin.xz.sub(seg.a), along)));
              const denom = dir.y.sub(rise.mul(dot(dir.xz, along)));
              const parallel = abs(denom).lessThan(1e-9);
              const safeDenom = select(parallel, float(1e-9), denom);
              const tBottom = c0.negate().div(safeDenom);
              const tTop = liftHere.sub(c0).div(safeDenom);
              const within = c0.greaterThanEqual(0).and(c0.lessThanEqual(liftHere));
              const ta = max(
                select(parallel, select(within, startT, float(1e30)), min(tBottom, tTop)),
                startT,
              );
              const tb = min(
                select(parallel, select(within, endT, float(-1e30)), max(tBottom, tTop)),
                endT,
              );
              If(ta.lessThanEqual(tb), () => {
                const q0 = origin.xz.add(dir.xz.mul(ta));
                const dq = dir.xz.mul(tb.sub(ta));
                const dqSq = max(dot(dq, dq), 1e-12);
                /** Horizontal distance from the track at u (0..1 over [ta, tb]) to the segment. */
                const distanceAt = (u: FloatNode) => {
                  const p = q0.add(dq.mul(u)).sub(seg.a);
                  return length(p.sub(ab.mul(clamp(dot(p, along), 0, 1))));
                };
                const projected = (point: Vec2Node) =>
                  clamp(dot(point.sub(q0), dq).div(dqSq), 0, 1);
                // The closest pair of two segments: where they cross, or an end of one against
                // the other.
                const cross = (x: Vec2Node, y: Vec2Node) => x.x.mul(y.y).sub(x.y.mul(y.x));
                const crossing = cross(dq, ab);
                const uCross = clamp(
                  cross(seg.a.sub(q0), ab).div(
                    select(abs(crossing).lessThan(1e-12), float(1e-12), crossing),
                  ),
                  0,
                  1,
                );
                const d0 = distanceAt(float(0));
                const uMin = float(0).toVar();
                const dMin = d0.toVar();
                for (const u of [float(1), projected(seg.a), projected(seg.b), uCross]) {
                  const d = distanceAt(u);
                  If(d.lessThan(dMin), () => {
                    dMin.assign(d);
                    uMin.assign(u);
                  });
                }
                const tMin = ta.add(tb.sub(ta).mul(uMin));
                const hit = coverAt(origin.add(dir.mul(tMin)), tMin);
                // Where the ray enters the slab, for the depth order: the distance is convex along
                // the track, so it reaches the half-width no later than along the chord.
                const uEntry = select(
                  d0.greaterThan(hit.half),
                  uMin.mul(d0.sub(hit.half).div(max(d0.sub(dMin), 1e-6))),
                  float(0),
                );
                const tEntry = ta.add(tb.sub(ta).mul(clamp(uEntry, 0, uMin)));
                record(seg.pass, keyOf(tEntry), hit.cover);
                nearestSolid.assign(
                  select(
                    hit.cover.greaterThanEqual(0.999),
                    min(nearestSolid, tEntry),
                    nearestSolid,
                  ),
                );
              });
            });
          });
          If(nearestSolid.add(slack).lessThanEqual(cellExit), () => {
            Break();
          });
          If(cellWallX.lessThan(cellWallZ), () => {
            ix.addAssign(stepX);
          }).Else(() => {
            iz.addAssign(stepZ);
          });
          t.assign(cellExit);
        });
      });

      // Front to back: each pass is hidden by the coverage of every pass in front of it.
      let rgb: Vec3Node = vec3(0, 0, 0);
      let alpha: FloatNode = float(0);
      styles.forEach((style, p) => {
        let visibleShare: FloatNode = float(1);
        styles.forEach((_, q) => {
          if (q === p) return;
          const inFront = q < p ? keys[q].lessThanEqual(keys[p]) : keys[q].lessThan(keys[p]);
          visibleShare = visibleShare.mul(select(inFront, float(1).sub(covers[q]), float(1)));
        });
        const weight = covers[p].mul(visibleShare).mul(style.color[3]);
        rgb = rgb.add(vec3(style.color[0], style.color[1], style.color[2]).mul(weight));
        alpha = alpha.add(weight);
      });
      return vec4(rgb.div(max(alpha, 1e-6)), alpha);
    });

    // Shade only the pixels the hull marked, and clear the mark for the drapes after.
    const material = new MeshBasicNodeMaterial({
      depthTest: false,
      depthWrite: false,
      transparent: true,
      fog: false,
    });
    material.vertexNode = vec4(positionGeometry.xy, 0, 1);
    material.colorNode = colorNode();
    material.stencilWrite = true;
    material.stencilFunc = THREE.EqualStencilFunc;
    material.stencilRef = HULL_STENCIL_BIT;
    material.stencilFuncMask = HULL_STENCIL_BIT;
    material.stencilWriteMask = HULL_STENCIL_BIT;
    material.stencilZPass = THREE.ZeroStencilOp;
    materials.push(material);
    // One triangle over the whole viewport, in clip space.
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3),
    );
    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    mesh.renderOrder = ROAD_RENDER_ORDER;
    group.add(mesh);

    buildHulls(built);
  }

  /**
   * 3D: per level, boxes over its cells that list roads, from the lowest road less the lift to
   * the highest plus it. Their pixels get the stencil mark - front faces depth-tested against the
   * terrain, each vertex pulled toward the camera by the depth bias so a road just behind the
   * ground still counts; or, with the camera inside a box, back faces untested. A box marks only
   * when its distance can pick its level (with a factor 2 of slack each way), so the big coarse
   * boxes near the camera and the fine ones far away mark nothing.
   */
  function buildHulls(built: SdfRoadData): void {
    const box = attribute<'vec4'>('sdfBox', 'vec4');
    const band = attribute<'vec2'>('sdfBand', 'vec2');
    const toCamera = cameraPosition.sub(positionLocal);
    const distance = length(toCamera);
    const pull = min(
      distance.mul(ROAD_DEPTH_BIAS.perMeter).add(ROAD_DEPTH_BIAS.meters),
      max(distance.sub(cameraNear.mul(2)), 0),
    );
    // View depth of the box's centre, and the meters per CSS px at its nearest and farthest.
    const centreDepth = cameraViewMatrix.mul(vec4(box.xyz, 1)).z.negate();
    const cssPerDepth = dprU.div(pxPerWorldU);
    const nearest = max(centreDepth.sub(box.w), 0).mul(cssPerDepth);
    const farthest = centreDepth
      .add(box.w)
      .mul(1 + ROAD_DEPTH_BIAS.perMeter)
      .add(ROAD_DEPTH_BIAS.meters)
      .mul(cssPerDepth);
    const used = nearest.lessThan(band.y.mul(2)).and(farthest.greaterThan(band.x.mul(0.5)));
    const positionNode = select(
      used,
      positionLocal.add(toCamera.div(max(distance, 1e-6)).mul(pull)),
      box.xyz,
    );

    const hullMaterial = (side: THREE.Side) => {
      const material = new MeshBasicNodeMaterial({
        side,
        depthTest: side === THREE.FrontSide,
        depthWrite: false,
        colorWrite: false,
        transparent: true,
        fog: false,
      });
      material.positionNode = positionNode;
      material.stencilWrite = true;
      material.stencilFunc = THREE.AlwaysStencilFunc;
      material.stencilRef = HULL_STENCIL_BIT;
      material.stencilWriteMask = HULL_STENCIL_BIT;
      material.stencilZPass = THREE.ReplaceStencilOp;
      materials.push(material);
      return material;
    };
    const hullFront = hullMaterial(THREE.FrontSide);
    const hullBack = hullMaterial(THREE.BackSide);

    hulls = built.levels.map((level, i) => {
      const lo = levelMinMetersPerPx(ROAD_SDF.levels, i, ROAD_LOD_TOLERANCE_PX);
      const hi =
        i === 0
          ? 1e9
          : levelMaxMetersPerPx(ROAD_SDF.levels, i, ROAD_LOD_TOLERANCE_PX, ROAD_SDF.maxMetersPerPx);
      const lift = liftAt(Math.min(hi, ROAD_SDF.maxMetersPerPx));
      const rects = level.hull;
      const count = rects.length / 6;
      const boxes = new Float32Array(count * 6);
      const positions = new Float32Array(count * 24);
      const boxData = new Float32Array(count * 32);
      const bandData = new Float32Array(count * 16);
      const index = new Uint32Array(count * 36);
      for (let k = 0; k < count; k++) {
        const [col, row, cols, rows, yLo, yHi] = rects.subarray(k * 6, k * 6 + 6);
        const x0 = level.originX + col * level.cellSize;
        const z0 = level.originZ + row * level.cellSize;
        const x1 = x0 + cols * level.cellSize;
        const z1 = z0 + rows * level.cellSize;
        const y0 = yLo - lift;
        const y1 = yHi + lift;
        boxes.set([x0, y0, z0, x1, y1, z1], k * 6);
        for (let v = 0; v < 8; v++) {
          positions.set([v & 1 ? x1 : x0, v & 2 ? y1 : y0, v & 4 ? z1 : z0], k * 24 + v * 3);
          boxData.set(
            [
              (x0 + x1) / 2,
              (y0 + y1) / 2,
              (z0 + z1) / 2,
              Math.hypot(x1 - x0, y1 - y0, z1 - z0) / 2,
            ],
            k * 32 + v * 4,
          );
          bandData.set([lo, hi], k * 16 + v * 2);
        }
        // Wound outward (counter-clockwise seen from outside).
        index.set(
          BOX_FACES.map((corner) => k * 8 + corner),
          k * 36,
        );
      }
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geometry.setAttribute('sdfBox', new THREE.BufferAttribute(boxData, 4));
      geometry.setAttribute('sdfBand', new THREE.BufferAttribute(bandData, 2));
      geometry.setIndex(new THREE.BufferAttribute(index, 1));
      const mesh = new THREE.Mesh(geometry, hullFront);
      mesh.frustumCulled = false;
      mesh.renderOrder = HULL_RENDER_ORDER;
      group.add(mesh);
      return { mesh, boxes, front: hullFront, back: hullBack };
    });
  }

  function build(built: SdfRoadData): void {
    data = built;
    if (flat) build2d(built);
    else build3d(built);
  }

  const cameraPos = new THREE.Vector3();

  return {
    setRoads(roads) {
      clear();
      const built = buildSdfRoadData(options.lines(roads), {
        levels: ROAD_SDF.levels,
        tolerancePx: ROAD_LOD_TOLERANCE_PX,
        maxMinWidthCss,
        maxMetersPerPx: ROAD_SDF.maxMetersPerPx,
        cellReaches: flat ? ROAD_SDF.flat.cellReaches : ROAD_SDF.cellReaches,
        minCellSize: flat ? ROAD_SDF.flat.minCellSizeM : ROAD_SDF.minCellSizeM,
        blockCells: ROAD_SDF.blockCells,
        cellTable: !flat,
      });
      if (built.segmentCount > 0) build(built);
      invalidate();
    },
    setVisible(next) {
      group.visible = next;
      invalidate();
    },
    setDpr(next) {
      dprU.value = next;
      invalidate();
    },
    update(camera, bufferHeight) {
      pxPerWorldU.value = pxPerWorldUnit(camera, bufferHeight);
      if (!data || !group.visible) return;
      if (flat) {
        const levelIndex = levelForMetersPerPx(
          ROAD_SDF.levels,
          metersPerCssPx(pxPerWorldU.value, dprU.value),
          ROAD_LOD_TOLERANCE_PX,
        );
        const level = data.levels[levelIndex];
        spanU.value = level.cellSize + 2 * level.reach;
        cellMeshes[levelIndex] ??= cellMesh(data, levelIndex);
        cellMeshes.forEach((mesh, i) => {
          if (mesh) mesh.visible = i === levelIndex;
        });
        return;
      }
      // A box around the camera has no front face to mark with: mark its level from behind.
      camera.getWorldPosition(cameraPos);
      const margin = (camera as THREE.PerspectiveCamera).near * 4 + 1;
      for (const hull of hulls) {
        hull.mesh.material = containsPoint(hull.boxes, cameraPos, margin) ? hull.back : hull.front;
      }
    },
    dispose() {
      clear();
      scene.remove(group);
    },
  };
}

/** A box's 12 triangles over corners numbered x + 2y + 4z, wound outward. */
const BOX_FACES = [
  // -x, +x
  0, 4, 6, 0, 6, 2, 1, 3, 7, 1, 7, 5,
  // -y, +y
  0, 1, 5, 0, 5, 4, 2, 6, 7, 2, 7, 3,
  // -z, +z
  0, 2, 3, 0, 3, 1, 4, 5, 7, 4, 7, 6,
];

/** Whether `p` lies inside any box (min x, y, z, max x, y, z), each grown by `margin`. */
function containsPoint(boxes: Float32Array, p: THREE.Vector3, margin: number): boolean {
  for (let o = 0; o < boxes.length; o += 6) {
    if (
      p.x >= boxes[o] - margin &&
      p.y >= boxes[o + 1] - margin &&
      p.z >= boxes[o + 2] - margin &&
      p.x <= boxes[o + 3] + margin &&
      p.y <= boxes[o + 4] + margin &&
      p.z <= boxes[o + 5] + margin
    )
      return true;
  }
  return false;
}
