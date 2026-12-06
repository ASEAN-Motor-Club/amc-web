import * as THREE from 'three';
import type { Renderer } from 'three/webgpu';
import { COLOR_MAX_ZOOM } from './constants.ts';
import { collinearRuns, greedyRects, type QuadRect } from './greedyMesh.ts';
import { rawHeightToWorldZMeters } from './heightmap.ts';

// Colour and height tiles are re-baked per game version; the directory name is the cache
// buster for Cloudflare, so both move together on a data refresh.
const COLOR_BASE_URL = '/map_tiles/720a/colors';
const HEIGHT_BASE_URL = '/map_tiles/720a/heights';

export async function fetchHeightTile(
  z: number,
  x: number,
  y: number,
  signal?: AbortSignal,
): Promise<Uint16Array> {
  const r = await fetch(`${HEIGHT_BASE_URL}/${z}_${x}_${y}.bin`, { signal });
  if (!r.ok) throw new Error(`height tile ${z}_${x}_${y}: HTTP ${r.status}`);
  return new Uint16Array(await r.arrayBuffer());
}

export function loadColorTexture(
  z: number,
  x: number,
  y: number,
  renderer: Renderer,
  manager?: THREE.LoadingManager,
  /** Flat (2D) tiles are sampled raw and un-mipmapped, like OL's WebGL tile layer. */
  flat = false,
): Promise<THREE.Texture> {
  const { promise, resolve, reject } = Promise.withResolvers<THREE.Texture>();
  const depth = Math.max(0, z - COLOR_MAX_ZOOM);
  const colorZ = z - depth;
  const colorX = x >> depth;
  const colorY = y >> depth;
  const frac = 1 / (1 << depth);
  const offX = (x - (colorX << depth)) * frac;
  const offY = (y - (colorY << depth)) * frac;
  new THREE.TextureLoader(manager).load(
    `${COLOR_BASE_URL}/${colorZ}_${colorX}_${colorY}.avif`,
    (texture) => {
      texture.flipY = false;
      if (flat) {
        // The flat material applies OL's exposure/gamma to the stored bytes and handles the
        // output transform itself, so no sRGB decode; plain bilinear filtering like OL.
        texture.colorSpace = THREE.NoColorSpace;
        texture.generateMipmaps = false;
        texture.minFilter = THREE.LinearFilter;
        texture.magFilter = THREE.LinearFilter;
      } else {
        texture.colorSpace = THREE.SRGBColorSpace;
        texture.anisotropy = renderer.getMaxAnisotropy();
      }
      if (depth > 0) {
        texture.repeat.set(frac, frac);
        texture.offset.set(offX, offY);
      }
      resolve(texture);
    },
    undefined,
    (err) => {
      const message = err instanceof Error ? err.message : String(err);
      reject(new Error(`color tile ${colorZ}_${colorX}_${colorY}.avif failed to load: ${message}`));
    },
  );
  return promise;
}

/** A square on the ground plane, world metres. */
export interface WorldRect {
  worldX0: number;
  worldZ0: number;
  tileSize: number;
}

/** How a tile's skirt hangs. */
export interface SkirtSpec {
  /** World height every skirt ends at (below the lowest terrain), so all tiles share one floor. */
  floorY: number;
  /** Metres a seam skirt leans outward per metre of drop; 0 is a vertical wall. */
  flare: number;
  /** The lean runs over this many metres of drop, then the skirt hangs straight down. */
  knee: number;
  /** The whole map: edges on its border stay vertical (nothing lies beyond them to lean under). */
  bounds: WorldRect;
  /** Which edges (north, south, west, east) lean; the rest hang vertically. Default: all. */
  lean?: readonly boolean[];
}

/**
 * Terrain patch over `leaf`, sampled from the height tile `raw` that covers `source` (the same
 * rect for a real tile; an ancestor's larger rect for a crop). A crop resamples the ancestor's
 * heights bilinearly over the leaf's footprint at full grid resolution and addresses the matching
 * sub-rectangle of the ancestor's colour texture through its UVs, so the patch shares the texture
 * and never overlaps its neighbours. The skirt hides the seam to a patch of another zoom.
 *
 * One pipeline for every tile: choose the quads (`greedyRects` merges exactly planar ground, a
 * tile whose samples are all equal is just the one quad covering it), then build only the vertices
 * those quads and the skirt need. A flat ocean tile is therefore four corners and four skirt quads,
 * not a special case. Only real tiles are merged: a crop's bilinear samples are not on the integer
 * lattice, so it keeps every cell unless it is flat.
 */
export function buildTileGeometry(
  rawHeights: Uint16Array,
  leaf: WorldRect,
  source: WorldRect,
  skirt: SkirtSpec,
): THREE.BufferGeometry {
  const haloSize = Math.round(Math.sqrt(rawHeights.length));
  if (haloSize * haloSize !== rawHeights.length) {
    throw new Error(`height tile is not square: ${rawHeights.length} samples`);
  }
  const innerSize = haloSize - 2;
  const N = innerSize;
  const cells = N - 1;
  const sampleSpacing = source.tileSize / (innerSize - 1);
  const last = haloSize - 1;
  const lattice =
    leaf.tileSize === source.tileSize &&
    leaf.worldX0 === source.worldX0 &&
    leaf.worldZ0 === source.worldZ0;

  /** Bilinear raw sample at fractional halo coordinates (an exact integer on the sample lattice). */
  function rawAt(hx: number, hy: number): number {
    const cx = Math.min(Math.max(hx, 0), last);
    const cy = Math.min(Math.max(hy, 0), last);
    const x0 = Math.min(Math.floor(cx), last - 1);
    const y0 = Math.min(Math.floor(cy), last - 1);
    const fx = cx - x0;
    const fy = cy - y0;
    const h00 = rawHeights[y0 * haloSize + x0];
    const h10 = rawHeights[y0 * haloSize + x0 + 1];
    const h01 = rawHeights[(y0 + 1) * haloSize + x0];
    const h11 = rawHeights[(y0 + 1) * haloSize + x0 + 1];
    return (h00 * (1 - fx) + h10 * fx) * (1 - fy) + (h01 * (1 - fx) + h11 * fx) * fy;
  }
  const heightAt = (hx: number, hy: number): number => rawHeightToWorldZMeters(rawAt(hx, hy));

  /** Halo coordinates of grid column/row `i`: the exact lattice for a real tile. */
  const haloOf = (i: number, leaf0: number, source0: number): number => {
    if (lattice) return i + 1;
    const world = leaf0 + (i / (N - 1)) * leaf.tileSize;
    return ((world - source0) / source.tileSize) * (innerSize - 1) + 1;
  };
  const hxOf = (col: number): number => haloOf(col, leaf.worldX0, source.worldX0);
  const hyOf = (row: number): number => haloOf(row, leaf.worldZ0, source.worldZ0);

  /** True when every sample the patch reads (bilinear taps and gradient taps) is equal. */
  function isFlat(): boolean {
    const x0 = Math.max(Math.floor(Math.min(hxOf(0), hxOf(N - 1))) - 1, 0);
    const x1 = Math.min(Math.ceil(Math.max(hxOf(0), hxOf(N - 1))) + 1, last);
    const y0 = Math.max(Math.floor(Math.min(hyOf(0), hyOf(N - 1))) - 1, 0);
    const y1 = Math.min(Math.ceil(Math.max(hyOf(0), hyOf(N - 1))) + 1, last);
    const first = rawHeights[y0 * haloSize + x0];
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) if (rawHeights[y * haloSize + x] !== first) return false;
    }
    return true;
  }

  // 1. The quads.
  const flat = isFlat();
  let rects: QuadRect[];
  if (flat) {
    rects = [{ row: 0, col: 0, rows: cells, cols: cells }];
  } else if (lattice) {
    rects = greedyRects(rawHeights, N);
  } else {
    rects = [];
    for (let row = 0; row < cells; row++) {
      for (let col = 0; col < cells; col++) rects.push({ row, col, rows: 1, cols: 1 });
    }
  }

  // 2. Only the vertices they need.
  const capacity = N * N + 8 * N;
  const positions = new Float32Array(capacity * 3);
  const uvs = new Float32Array(capacity * 2);
  const gradX = new Float32Array(capacity);
  const gradZ = new Float32Array(capacity);
  let count = 0;
  const mainIndex = new Int32Array(N * N).fill(-1);

  function mainVertex(row: number, col: number): number {
    const key = row * N + col;
    if (mainIndex[key] >= 0) return mainIndex[key];
    const id = count++;
    mainIndex[key] = id;
    const worldX = leaf.worldX0 + (col / (N - 1)) * leaf.tileSize;
    const worldZ = leaf.worldZ0 + (row / (N - 1)) * leaf.tileSize;
    const srcU = (worldX - source.worldX0) / source.tileSize;
    const srcV = (worldZ - source.worldZ0) / source.tileSize;
    const hx = hxOf(col);
    const hy = hyOf(row);
    positions[id * 3 + 0] = worldX;
    positions[id * 3 + 1] = heightAt(hx, hy);
    positions[id * 3 + 2] = worldZ;
    gradX[id] = (heightAt(hx + 1, hy) - heightAt(hx - 1, hy)) / (2 * sampleSpacing);
    gradZ[id] = (heightAt(hx, hy + 1) - heightAt(hx, hy - 1)) / (2 * sampleSpacing);
    uvs[id * 2 + 0] = srcU;
    uvs[id * 2 + 1] = srcV;
    return id;
  }

  const indices: number[] = [];
  for (const { row, col, rows, cols } of rects) {
    const a = mainVertex(row, col);
    const b = mainVertex(row, col + cols);
    const c = mainVertex(row + rows, col);
    const d = mainVertex(row + rows, col + cols);
    indices.push(a, c, b, b, c, d);
  }

  // 3. The skirt: one quad per run of an edge that stays exactly linear (a flat edge is one).
  const edgeCells: ((i: number) => [number, number])[] = [
    (i) => [0, i],
    (i) => [N - 1, i],
    (i) => [i, 0],
    (i) => [i, N - 1],
  ];
  // Outward direction (x, z) of each edge, and whether it lies on the map border.
  const BORDER = 1e-6;
  const east = leaf.worldX0 + leaf.tileSize;
  const south = leaf.worldZ0 + leaf.tileSize;
  const outward: [number, number, boolean][] = [
    [0, -1, leaf.worldZ0 <= skirt.bounds.worldZ0 + BORDER],
    [0, 1, south >= skirt.bounds.worldZ0 + skirt.bounds.tileSize - BORDER],
    [-1, 0, leaf.worldX0 <= skirt.bounds.worldX0 + BORDER],
    [1, 0, east >= skirt.bounds.worldX0 + skirt.bounds.tileSize - BORDER],
  ];
  const outline: number[] = [];
  // The first two edges (north row, then south row) and the last two (west, east column) run in
  // +x / +z; the north and east walls would then face into the tile, so they are wound the other way.
  const inward = [true, false, false, true];
  for (const [edgeIndex, cell] of edgeCells.entries()) {
    const [dirX, dirZ, border] = outward[edgeIndex];
    // A vertical wall on the map border and on seams to a patch with the very same edge.
    const onBorder = border || !(skirt.lean?.[edgeIndex] ?? true);
    let runs: [number, number][] = [[0, N - 1]];
    if (!flat) {
      const raw: number[] = [];
      const gx: number[] = [];
      const gz: number[] = [];
      for (let i = 0; i < N; i++) {
        const [row, col] = cell(i);
        const hx = hxOf(col);
        const hy = hyOf(row);
        raw.push(rawAt(hx, hy));
        gx.push((heightAt(hx + 1, hy) - heightAt(hx - 1, hy)) / (2 * sampleSpacing));
        gz.push((heightAt(hx, hy + 1) - heightAt(hx, hy - 1)) / (2 * sampleSpacing));
      }
      runs = collinearRuns(raw, gx, gz);
    }
    // Per main vertex: [knee, floor] skirt vertices. The knee leans out; the floor hangs under it.
    const skirtOf = new Map<number, [number, number]>();
    const copyAttributes = (to: number, from: number, x: number, y: number, z: number): void => {
      positions[to * 3 + 0] = x;
      positions[to * 3 + 1] = y;
      positions[to * 3 + 2] = z;
      gradX[to] = gradX[from];
      gradZ[to] = gradZ[from];
      uvs[to * 2 + 0] = uvs[from * 2 + 0];
      uvs[to * 2 + 1] = uvs[from * 2 + 1];
    };
    const skirtVertices = (m: number): [number, number] => {
      let pair = skirtOf.get(m);
      if (pair === undefined) {
        const x = positions[m * 3 + 0];
        const y = positions[m * 3 + 1];
        const z = positions[m * 3 + 2];
        const kneeDrop = onBorder ? 0 : Math.min(skirt.knee, y - skirt.floorY);
        const lean = kneeDrop * skirt.flare;
        // A border skirt has no lean, so no knee: it is one wall from the edge to the floor.
        let knee = -1;
        if (!onBorder) {
          knee = count++;
          copyAttributes(knee, m, x + dirX * lean, y - kneeDrop, z + dirZ * lean);
        }
        const floor = count++;
        copyAttributes(floor, m, x + dirX * lean, skirt.floorY, z + dirZ * lean);
        pair = [knee, floor];
        skirtOf.set(m, pair);
      }
      return pair;
    };
    /** A quad between two rows of vertices, wound so its front faces out of the tile. */
    const strip = (a0: number, a1: number, b0: number, b1: number): void => {
      if (inward[edgeIndex]) indices.push(a0, a1, b0, a1, b1, b0);
      else indices.push(a0, b0, a1, a1, b0, b1);
    };
    for (const [i0, i1] of runs) {
      const m0 = mainVertex(...cell(i0));
      const m1 = mainVertex(...cell(i1));
      const [k0, f0] = skirtVertices(m0);
      const [k1, f1] = skirtVertices(m1);
      if (onBorder) {
        // Nothing lies beyond the map edge to lean under: one vertical wall to the floor.
        strip(m0, m1, f0, f1);
      } else {
        strip(m0, m1, k0, k1);
        strip(k0, k1, f0, f1);
      }
      outline.push(m0, m1);
    }
  }

  const normals = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const nx = -gradX[i];
    const nz = -gradZ[i];
    const len = Math.hypot(nx, 1, nz);
    normals[i * 3 + 0] = nx / len;
    normals[i * 3 + 1] = 1 / len;
    normals[i * 3 + 2] = nz / len;
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions.slice(0, count * 3), 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs.slice(0, count * 2), 2));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geometry.setIndex(indices);
  // Footprint border as vertex-index pairs, for the debug outline.
  geometry.userData.outline = outline;

  return geometry;
}
