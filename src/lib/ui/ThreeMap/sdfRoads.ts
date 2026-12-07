import * as THREE from 'three';
import { MeshBasicNodeMaterial, ViewportDepthTextureNode, type Node } from 'three/webgpu';
import {
  Break,
  Fn,
  If,
  Loop,
  abs,
  cameraPosition,
  cameraProjectionMatrixInverse,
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
  screenUV,
  select,
  textureLoad,
  uniform,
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
import { buildSdfRoadData, type SdfRoadData } from './sdfRoadData.ts';
import type { Polyline } from './worldLines.ts';

/** Texels per row of the data textures. */
const TEXTURE_WIDTH = 2048;

type FloatNode = Node<'float'>;
type Vec3Node = Node<'vec3'>;

export interface SdfPassStyle {
  color: readonly [number, number, number, number];
  minWidthCss: number;
}

/**
 * The road network drawn without road geometry: one fullscreen triangle whose fragment stage finds
 * the road under each pixel from the segments themselves (`sdfRoadData.ts`). The distance from a
 * point to a segment, clamped at its ends, is the road's signed distance field: round joins and
 * round ends come out of the clamp for free, the edge is anti-aliased from the distance in pixels,
 * and the width clamp to a hairline is per pixel.
 *
 * 2D: the pixel's ground point (y = 0) is tested against the segments of its grid cell.
 *
 * 3D: the pixel's ray runs from the camera to the terrain under it (read back from the depth
 * buffer, the terrain being opaque and drawn first) and walks the grid cells it crosses below the
 * highest road. Each segment's surface - level across, sloping along it like the mesh ribbon - is a
 * plane, so the ray meets it analytically; the hit counts inside the drawn half-width and no
 * farther than the terrain plus `ROAD_DEPTH_BIAS`. A road the coarse terrain covers is still drawn
 * where the ground lies no more than the old slab's lift (`ROAD_BOX`) above its surface. Bridges
 * stay over the valley, since the ray meets them first.
 *
 * Passes blend like the stencil did, without one: every pass keeps its nearest hit and coverage,
 * and the pixel composites them front to back where each pass's coverage hides what is behind it
 * (in 2D, top of the stack first), so a lower road never shows through a higher one and folds
 * never darken.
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
  const dprU = uniform(options.dpr);
  /** Device px per meter: everywhere (orthographic) or at 1 m depth (perspective). */
  const pxPerWorldU = uniform(1);

  let mesh: THREE.Mesh | undefined;
  let material: MeshBasicNodeMaterial | undefined;
  let textures: THREE.DataTexture[] = [];
  /** Textures the shader owns besides the data (the depth copy). */
  const ownedTextures: THREE.Texture[] = [];
  let visible = true;

  function dataTexture(data: Float32Array, channels: 1 | 4): THREE.DataTexture {
    const texels = Math.max(1, data.length / channels);
    const height = Math.ceil(texels / TEXTURE_WIDTH);
    const padded = new Float32Array(TEXTURE_WIDTH * height * channels);
    padded.set(data);
    const texture = new THREE.DataTexture(
      padded,
      TEXTURE_WIDTH,
      height,
      channels === 4 ? THREE.RGBAFormat : THREE.RedFormat,
      THREE.FloatType,
    );
    texture.needsUpdate = true;
    textures.push(texture);
    return texture;
  }

  function clear(): void {
    if (mesh) {
      scene.remove(mesh);
      mesh.geometry.dispose();
    }
    material?.dispose();
    for (const texture of textures) texture.dispose();
    for (const texture of ownedTextures.splice(0)) texture.dispose();
    mesh = undefined;
    material = undefined;
    textures = [];
  }

  function build(data: SdfRoadData): void {
    const segmentTexture = dataTexture(data.segments, 4);
    const cellTexture = dataTexture(data.cells, 4);
    const indexTexture = dataTexture(data.indices, 1);
    const { levels } = data;
    const passCount = styles.length;

    const texel = (i: FloatNode) =>
      ivec2(
        int(i.sub(floor(i.div(TEXTURE_WIDTH)).mul(TEXTURE_WIDTH))),
        int(floor(i.div(TEXTURE_WIDTH))),
      );
    /** A per-level constant, baked into the shader: `pick(level, l => value)`. */
    const pick = (level: FloatNode, value: (l: (typeof levels)[number]) => number) =>
      levels.reduce<FloatNode>(
        (acc, l, k) => select(level.equal(float(k)), float(value(l)), acc),
        float(value(levels[0])),
      );
    const perPass = (pass: FloatNode, value: (p: number) => number) =>
      styles.reduce<FloatNode>(
        (acc, _, p) => select(pass.equal(float(p)), float(value(p)), acc),
        float(value(0)),
      );

    const colorNode = Fn(() => {
      const viewPosAt = (depth: FloatNode) =>
        getViewPosition(viewportUV, depth, cameraProjectionMatrixInverse);
      // Per pass: the nearest hit's sort key and its coverage.
      const keys = styles.map(() => float(1e30).toVar());
      const covers = styles.map(() => float(0).toVar());

      /**
       * Keep a pass's nearest surface. Hits within `ROAD_SDF.tieMeters` (plus a share of the
       * distance) of it are the same road surface - the neighbouring segment at a join, the other
       * road at a junction - so their coverage merges by max instead of the first one winning,
       * which would ring every join with the first segment's anti-aliased end.
       */
      const record = (pass: FloatNode, key: FloatNode, cover: FloatNode) => {
        const tie = abs(key).mul(ROAD_SDF.tiePerMeter).add(ROAD_SDF.tieMeters);
        styles.forEach((_, p) => {
          const mine = pass.equal(float(p)).and(cover.greaterThan(0));
          const nearer = mine.and(key.lessThan(keys[p].sub(tie)));
          const same = mine.and(abs(key.sub(keys[p])).lessThanEqual(tie));
          covers[p].assign(select(nearer, cover, select(same, max(cover, covers[p]), covers[p])));
          keys[p].assign(select(nearer.or(same), min(key, keys[p]), keys[p]));
        });
      };

      /** The level whose tolerance is within `ROAD_LOD_TOLERANCE_PX` at this pixel size. */
      const levelFor = (metersPerCssPx: FloatNode) => {
        const error = metersPerCssPx.mul(ROAD_LOD_TOLERANCE_PX);
        return levels.reduce<FloatNode>(
          (acc, l) => acc.add(select(float(l.toleranceM).greaterThan(error), float(1), float(0))),
          float(0),
        );
      };

      /** Cell (ix, iz) of `level`: [first index, count, min y, max y]; count 0 off the grid. */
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

      const segmentAt = (indexSlot: FloatNode) => {
        const s = textureLoad(indexTexture, texel(indexSlot)).x;
        const a = textureLoad(segmentTexture, texel(s.mul(2)));
        const b = textureLoad(segmentTexture, texel(s.mul(2).add(1)));
        return { a: a.xyz, halfWidth: a.w, b: b.xyz, pass: b.w };
      };

      if (flat) {
        // Orthographic: the ground point is the same at any depth.
        const ground = cameraWorldMatrix.mul(vec4(viewPosAt(float(0.5)), 1)).xyz;
        const q = ground.xz;
        const metersPerDevicePx = float(1).div(pxPerWorldU);
        const metersPerCssPx = metersPerDevicePx.mul(dprU).min(ROAD_SDF.maxMetersPerPx);
        const level = levelFor(metersPerCssPx);
        const ix = floor(
          q.x.sub(pick(level, (l) => l.originX)).div(pick(level, (l) => l.cellSize)),
        );
        const iz = floor(
          q.y.sub(pick(level, (l) => l.originZ)).div(pick(level, (l) => l.cellSize)),
        );
        const cell = cellAt(level, ix, iz);
        /** The highest pass that covers the pixel whole: nothing below it can show. */
        const solidPass = float(1e9).toVar();
        Loop(int(cell.count), ({ i }) => {
          const seg = segmentAt(cell.start.add(float(i)));
          // The cell lists top of the stack first: past the covering pass, everything is hidden.
          If(seg.pass.greaterThan(solidPass), () => {
            Break();
          });
          const ab = seg.b.xz.sub(seg.a.xz);
          const t = clamp(dot(q.sub(seg.a.xz), ab).div(max(dot(ab, ab), 1e-9)), 0, 1);
          const distance = length(q.sub(seg.a.xz).sub(ab.mul(t)));
          const half = max(
            seg.halfWidth,
            perPass(seg.pass, (p) => styles[p].minWidthCss / 2).mul(metersPerCssPx),
          );
          const cover = clamp(float(0.5).sub(distance.sub(half).div(metersPerDevicePx)), 0, 1);
          // The stack order is the key: top first.
          record(seg.pass, seg.pass, cover);
          solidPass.assign(
            select(cover.greaterThanEqual(0.999), min(solidPass, seg.pass), solidPass),
          );
        });
      } else {
        // The copy must match the framebuffer's depth exactly (the WebGL2 blit refuses any other
        // pair): reversed float depth with the stencil the renderer is created with.
        const depthCopy = new THREE.DepthTexture(1, 1, THREE.FloatType);
        depthCopy.format = THREE.DepthStencilFormat;
        ownedTextures.push(depthCopy);
        const depth = new ViewportDepthTextureNode(screenUV, null, depthCopy).x;
        const viewPos = viewPosAt(depth);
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
        const top = float(data.maxY).add(lift);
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
          return max(
            max(wallX.sub(origin.x).div(safeDir.x), wallZ.sub(origin.z).div(safeDir.y)),
            0,
          );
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
        const nudge = cellSize.mul(1e-3);

        // March the grid front to back, two levels deep (iq's bounding volumes): a block of
        // `blockCells` squared cells is skipped in one step when it lists nothing or the ray
        // crosses it above its highest road; inside a live block, cell by cell. The first solid
        // hit ends the walk once its cell is done - every nearer hit lies in a cell already
        // walked (iq's min-distance early-out).
        Loop(ROAD_SDF.maxCellsPerRay, () => {
          If(t.greaterThanEqual(walkEnd), () => {
            Break();
          });
          const here = origin.add(dir.mul(t.add(nudge)));
          const ix = floor(here.x.sub(originX).div(cellSize));
          const iz = floor(here.z.sub(originZ).div(cellSize));
          const bx = floor(ix.div(ROAD_SDF.blockCells));
          const bz = floor(iz.div(ROAD_SDF.blockCells));
          const block = blockAt(level, bx, bz);
          const blockExit = min(
            exitOf(
              originX.add(bx.mul(blockSize)),
              originZ.add(bz.mul(blockSize)),
              blockSize,
              blockSize,
            ),
            walkEnd,
          );
          const blockLive = block.occupied
            .greaterThan(0)
            .and(min(rayY(t), rayY(blockExit)).lessThanEqual(block.maxY.add(lift)));
          If(blockLive.not(), () => {
            t.assign(blockExit);
          }).Else(() => {
            const cellExit = min(
              exitOf(
                originX.add(ix.mul(cellSize)),
                originZ.add(iz.mul(cellSize)),
                cellSize,
                cellSize,
              ),
              walkEnd,
            );
            const cell = cellAt(level, ix, iz);
            If(min(rayY(t), rayY(cellExit)).lessThanEqual(cell.maxY.add(lift)), () => {
              Loop(int(cell.count), ({ i }) => {
                const seg = segmentAt(cell.start.add(float(i)));
                const ab = seg.b.xz.sub(seg.a.xz);
                const along = ab.div(max(dot(ab, ab), 1e-9));
                const rise = seg.b.y.sub(seg.a.y);
                const minHalf = perPass(seg.pass, (p) => styles[p].minWidthCss / 2);
                const rank = float(passCount - 1).sub(seg.pass);
                const keyOf = (t: FloatNode) =>
                  t.sub(
                    rank.mul(t.mul(ROAD_DEPTH_RANK_STEP.perMeter).add(ROAD_DEPTH_RANK_STEP.meters)),
                  );
                const coverAt = (point: Vec3Node, t: FloatNode) => {
                  const s = clamp(dot(point.xz.sub(seg.a.xz), along), 0, 1);
                  const fromRoad = point.xz.sub(seg.a.xz).sub(ab.mul(s));
                  const distance = length(fromRoad);
                  // The pixel's ground footprint along the SDF gradient: one pixel across the
                  // view, stretched by 1 / sin(elevation) along it (capped), so a road seen
                  // edge-on keeps its minimum width and its anti-aliasing on screen.
                  const gradient = fromRoad.div(max(distance, 1e-6));
                  const c = dot(gradient, viewXZ);
                  const footprint = metersPerDevicePxAt(t).mul(
                    c.mul(c).mul(stretchSq.sub(1)).add(1).sqrt(),
                  );
                  const half = max(seg.halfWidth, minHalf.mul(footprint).mul(dprU));
                  return {
                    cover: clamp(float(0.5).sub(distance.sub(half).div(footprint)), 0, 1),
                    surfaceY: seg.a.y.add(rise.mul(s)),
                  };
                };
                // The ray against the segment's plane: y = a.y + rise * dot(xz - a.xz, along).
                const denom = dir.y.sub(rise.mul(dot(dir.xz, along)));
                const t = seg.a.y
                  .add(rise.mul(dot(origin.xz.sub(seg.a.xz), along)))
                  .sub(origin.y)
                  .div(select(abs(denom).lessThan(1e-9), float(1e-9), denom));
                If(t.greaterThanEqual(startT).and(t.lessThanEqual(endT)), () => {
                  const hit = coverAt(origin.add(dir.mul(t)), t);
                  record(seg.pass, keyOf(t), hit.cover);
                  nearestSolid.assign(
                    select(hit.cover.greaterThanEqual(0.999), min(nearestSolid, t), nearestSolid),
                  );
                });
                // Covered by coarse terrain: the ground lies over the road surface, within the lift.
                const under = coverAt(terrain, terrainT);
                const above = terrain.y.sub(under.surfaceY);
                If(above.greaterThanEqual(-0.05).and(above.lessThanEqual(lift)), () => {
                  record(seg.pass, keyOf(terrainT), under.cover);
                });
              });
            });
            If(nearestSolid.add(slack).lessThanEqual(cellExit), () => {
              Break();
            });
            t.assign(cellExit);
          });
        });
      }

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

    material = new MeshBasicNodeMaterial({
      depthTest: false,
      depthWrite: false,
      transparent: true,
      fog: false,
    });
    // One triangle over the whole viewport, in clip space.
    material.vertexNode = vec4(positionGeometry.xy, 0, 1);
    material.colorNode = colorNode();
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3),
    );
    mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    mesh.renderOrder = ROAD_RENDER_ORDER;
    mesh.visible = visible;
    scene.add(mesh);
  }

  return {
    setRoads(roads) {
      clear();
      const data = buildSdfRoadData(options.lines(roads), {
        levels: ROAD_SDF.levels,
        tolerancePx: ROAD_LOD_TOLERANCE_PX,
        maxMinWidthCss: Math.max(...styles.map((style) => style.minWidthCss), ROAD_BOX.minWidthCss),
        maxMetersPerPx: ROAD_SDF.maxMetersPerPx,
        cellReaches: ROAD_SDF.cellReaches,
        minCellSize: ROAD_SDF.minCellSizeM,
        blockCells: ROAD_SDF.blockCells,
      });
      if (data.segmentCount > 0) build(data);
      invalidate();
    },
    setVisible(next) {
      visible = next;
      if (mesh) mesh.visible = next;
      invalidate();
    },
    setDpr(next) {
      dprU.value = next;
      invalidate();
    },
    update(camera, bufferHeight) {
      pxPerWorldU.value = pxPerWorldUnit(camera, bufferHeight);
    },
    dispose() {
      clear();
    },
  };
}
