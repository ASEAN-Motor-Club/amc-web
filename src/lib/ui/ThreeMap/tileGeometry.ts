import * as THREE from 'three';
import type { Renderer } from 'three/webgpu';
import { COLOR_MAX_ZOOM, SKIRT_FRACTION, SKIRT_MIN } from './constants.ts';
import { collinearRuns, greedyRects } from './greedyMesh.ts';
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

/**
 * Terrain patch over `leaf`, sampled from the height tile `raw` that covers `source` (the same
 * rect for a real tile; an ancestor's larger rect for a crop). A crop resamples the ancestor's
 * heights bilinearly over the leaf's footprint at full grid resolution and addresses the matching
 * sub-rectangle of the ancestor's colour texture through its UVs, so the patch shares the texture
 * and never overlaps its neighbours. The skirt hides the seam to a patch of another zoom.
 */
export function buildTileGeometry(
  rawHeights: Uint16Array,
  leaf: WorldRect,
  source: WorldRect = leaf,
): THREE.BufferGeometry {
  const haloSize = Math.round(Math.sqrt(rawHeights.length));
  if (haloSize * haloSize !== rawHeights.length) {
    throw new Error(`height tile is not square: ${rawHeights.length} samples`);
  }
  const innerSize = haloSize - 2;
  const flat = rawHeights.every((h) => h === rawHeights[0]);
  const N = flat ? 2 : innerSize;
  const mainCount = N * N;
  const skirtCount = 4 * N;
  const total = mainCount + skirtCount;
  const skirtDrop = Math.max(SKIRT_MIN, leaf.tileSize * SKIRT_FRACTION);

  const positions = new Float32Array(total * 3);
  const normals = new Float32Array(total * 3);
  const uvs = new Float32Array(total * 2);
  const baseGradX = new Float32Array(total);
  const baseGradZ = new Float32Array(total);

  const gridRaw = new Float64Array(mainCount);
  const sampleSpacing = source.tileSize / (innerSize - 1);
  const last = haloSize - 1;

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

  for (let row = 0; row < N; row++) {
    const v = row / (N - 1);
    const worldZ = leaf.worldZ0 + v * leaf.tileSize;
    const srcV = (worldZ - source.worldZ0) / source.tileSize;
    const hy = srcV * (innerSize - 1) + 1;
    for (let col = 0; col < N; col++) {
      const u = col / (N - 1);
      const worldX = leaf.worldX0 + u * leaf.tileSize;
      const srcU = (worldX - source.worldX0) / source.tileSize;
      const hx = srcU * (innerSize - 1) + 1;
      const idx = row * N + col;

      positions[idx * 3 + 0] = worldX;
      gridRaw[idx] = rawAt(hx, hy);
      positions[idx * 3 + 1] = rawHeightToWorldZMeters(gridRaw[idx]);
      positions[idx * 3 + 2] = worldZ;
      baseGradX[idx] = (heightAt(hx + 1, hy) - heightAt(hx - 1, hy)) / (2 * sampleSpacing);
      baseGradZ[idx] = (heightAt(hx, hy + 1) - heightAt(hx, hy - 1)) / (2 * sampleSpacing);
      uvs[idx * 2 + 0] = srcU;
      uvs[idx * 2 + 1] = srcV;
    }
  }

  const edges = [
    { base: mainCount + 0 * N, mainIndices: Array.from({ length: N }, (_, col) => col) },
    {
      base: mainCount + 1 * N,
      mainIndices: Array.from({ length: N }, (_, col) => (N - 1) * N + col),
    },
    { base: mainCount + 2 * N, mainIndices: Array.from({ length: N }, (_, row) => row * N) },
    {
      base: mainCount + 3 * N,
      mainIndices: Array.from({ length: N }, (_, row) => row * N + (N - 1)),
    },
  ];
  for (const edge of edges) {
    edge.mainIndices.forEach((mainIdx, i) => {
      const sIdx = edge.base + i;
      positions[sIdx * 3 + 0] = positions[mainIdx * 3 + 0];
      positions[sIdx * 3 + 1] = positions[mainIdx * 3 + 1] - skirtDrop;
      positions[sIdx * 3 + 2] = positions[mainIdx * 3 + 2];
      baseGradX[sIdx] = baseGradX[mainIdx];
      baseGradZ[sIdx] = baseGradZ[mainIdx];
      uvs[sIdx * 2 + 0] = uvs[mainIdx * 2 + 0];
      uvs[sIdx * 2 + 1] = uvs[mainIdx * 2 + 1];
    });
  }

  const indices: number[] = [];
  for (const { row, col, rows, cols } of greedyRects(gridRaw, N)) {
    const a = row * N + col;
    const b = a + cols;
    const c = a + rows * N;
    const d = c + cols;
    indices.push(a, c, b, b, c, d);
  }
  for (const edge of edges) {
    const edgeRaw = edge.mainIndices.map((idx) => gridRaw[idx]);
    for (const [i0, i1] of collinearRuns(edgeRaw)) {
      const m0 = edge.mainIndices[i0];
      const m1 = edge.mainIndices[i1];
      const s0 = edge.base + i0;
      const s1 = edge.base + i1;
      indices.push(m0, s0, m1, m1, s0, s1);
    }
  }

  for (let i = 0; i < baseGradX.length; i++) {
    const nx = -baseGradX[i];
    const nz = -baseGradZ[i];
    const len = Math.hypot(nx, 1, nz);
    normals[i * 3 + 0] = nx / len;
    normals[i * 3 + 1] = 1 / len;
    normals[i * 3 + 2] = nz / len;
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geometry.setIndex(indices);

  return geometry;
}
