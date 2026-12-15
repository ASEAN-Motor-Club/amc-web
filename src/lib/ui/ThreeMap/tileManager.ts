import * as THREE from 'three';
import { MeshStandardNodeMaterial, type Renderer } from 'three/webgpu';
import type { MapControls } from './cameraRig.ts';
import {
  BASE_PRELOAD_ZOOM,
  MIN_RENDER_ZOOM,
  SKIRT_FLARE,
  SKIRT_FLOOR_MARGIN,
  SKIRT_KNEE,
  TERRAIN_ROUGHNESS,
} from './constants.ts';
import {
  createFlatTileFactory,
  flatTileZoom,
  selectFlatTiles,
  type FlatTileFactory,
} from './flatTiles.ts';
import { tileWorldRect } from './heightmap.ts';
import { selectLeafTiles } from './lod.ts';
import { buildTileGeometry } from './tileGeometry.ts';
import {
  ancestorKeys,
  markSeams,
  nearestLoaded,
  patchBase,
  resolveLeaf,
  type LoadedTiles,
  type Patch,
} from './leafCover.ts';
import { buildEdgeOutline, tileLevelColor } from './debugTint.ts';
import { createTileLoader, tileKey, type TileData, type TileRequest } from './tileLoader.ts';
import type { TilesMeta, ActiveTile, LeafTile } from './three-map-types.ts';
import { waterNodes, type WaterNodes } from './water.ts';

/** What the manager builds: lit 3D terrain patches picked by the screen-space quadtree LOD, or -
 * for the 2D view - one flat, unlit quad per tile of a single zoom (no height fetches, no skirts). */
export type TileMode =
  | { kind: 'terrain'; camera: THREE.PerspectiveCamera; viewHeight: () => number }
  | { kind: 'flat'; camera: THREE.OrthographicCamera; zoom: () => number };

export interface TileManager {
  tileGroup: THREE.Group;
  /** Mounted patches. For terrain a patch covers one leaf (or part of one) with the sharpest data
   * available; `z/x/y` is the footprint, `dataZ` the zoom of the data actually drawn. */
  activeTiles: ReadonlyMap<string, ActiveTile>;
  updateVisibleTiles: () => void;
  /** Bumps whenever a tile lands or is evicted: the scene re-runs the tile update on a change. */
  readonly loadVersion: number;
  /** Triangles in the mounted patches (skirts included): the debug readout's terrain count. */
  readonly terrainTriangles: number;
  /** True once every visible leaf is drawn from its own data (nothing left to sharpen). */
  readonly settled: boolean;
  /** Debug overlays (3D): wireframe terrain and/or a tint by the zoom of each patch's data. */
  setDebug: (flags: { wireframe: boolean; tileLevel: boolean }) => void;
  /** Frees every cached texture and built geometry/material (GPU resources). */
  dispose: () => void;
}

interface Built {
  tile: ActiveTile;
  /** The data tile the patch was built from; evicting it disposes the patch. */
  src: string;
  /** A crop of a coarser ancestor: disposed when it leaves the screen (cheap to rebuild). */
  crop: boolean;
}

export function createTileManager(
  scene: THREE.Scene,
  meta: TilesMeta,
  renderer: Renderer,
  controls: MapControls,
  signal: AbortSignal,
  loadingManager: THREE.LoadingManager,
  /** Called whenever the set of mounted tiles changes - the scene renders on demand. */
  invalidate: () => void,
  mode: TileMode,
): TileManager {
  const flat = mode.kind === 'flat';
  const flatFactory = flat ? createFlatTileFactory(meta) : undefined;
  const tileGroup = new THREE.Group();
  scene.add(tileGroup);

  const built = new Map<string, Built>();
  const activeTiles = new Map<string, ActiveTile>();
  /** Data tiles the mounted patches draw from: protected from eviction. */
  let inUse = new Set<string>();
  /** Keys that have at least one loaded descendant, rebuilt when the loaded set changes. */
  let descendantKeys = new Set<string>();
  let descendantVersion = -1;
  let settled = false;
  let debugWireframe = false;
  let debugTileLevel = false;

  function disposeBuilt(key: string): void {
    const b = built.get(key);
    if (!b) return;
    removeEdge(b.tile.mesh);
    b.tile.geometry?.dispose();
    b.tile.material.dispose();
    built.delete(key);
  }

  const loader = createTileLoader({
    renderer,
    loadingManager,
    signal,
    flat,
    pinnedZoom: flat ? 0 : BASE_PRELOAD_ZOOM,
    isInUse: (key) => inUse.has(key),
    onLoaded: invalidate,
    onEvict(key) {
      for (const [patchKey, b] of [...built]) if (b.src === key) disposeBuilt(patchKey);
    },
  });

  const loaded: LoadedTiles = {
    has: (key) => loader.peek(key) !== undefined,
    hasDescendant: (key) => descendantKeys.has(key),
  };

  function rebuildDescendantKeys(): void {
    if (descendantVersion === loader.version) return;
    descendantVersion = loader.version;
    descendantKeys = new Set();
    for (const key of loader.keys()) {
      const [z, x, y] = key.split('_').map(Number);
      for (const parent of ancestorKeys(z, x, y)) descendantKeys.add(parent);
    }
  }

  function centreDistance(z: number, x: number, y: number, tx: number, tz: number): number {
    const { worldX0, worldZ0, tileSize } = tileWorldRect(meta, z, x, y);
    return Math.hypot(worldX0 + tileSize / 2 - tx, worldZ0 + tileSize / 2 - tz);
  }

  /** Requests a leaf and its coarser ancestors. Ancestors rank ahead of the leaves so a fallback
   * exists first; within a tier the nearest-to-centre tile loads first. */
  function requestLeaf(
    out: TileRequest[],
    [z, x, y]: LeafTile,
    leafTier: number,
    ancestorTier: number,
    minZoom: number,
  ): void {
    const d = centreDistance(z, x, y, controls.target.x, controls.target.z);
    out.push({ z, x, y, priority: leafTier + d });
    let az = z;
    let ax = x;
    let ay = y;
    while (az > minZoom) {
      az--;
      ax >>= 1;
      ay >>= 1;
      out.push({ z: az, x: ax, y: ay, priority: az <= BASE_PRELOAD_ZOOM ? az : ancestorTier + d });
    }
  }

  // ---------------------------------------------------------------- terrain

  /** Debug footprint outlines, one per patch while the tile level mode is on. */
  const edges = new Map<THREE.Mesh, THREE.LineSegments>();

  function removeEdge(mesh: THREE.Mesh): void {
    const edge = edges.get(mesh);
    if (!edge) return;
    mesh.remove(edge);
    edge.geometry.dispose();
    (edge.material as THREE.Material).dispose();
    edges.delete(mesh);
  }

  /** Adds or removes the patch's footprint outline to match the tile level flag. */
  function syncEdge(tile: ActiveTile): void {
    if (!debugTileLevel) {
      removeEdge(tile.mesh);
      return;
    }
    if (edges.has(tile.mesh) || !tile.geometry) return;
    const { tileSize } = tileWorldRect(meta, tile.z, tile.x, tile.y);
    // White for a tile's own data, red for a crop standing in for it.
    const edge = buildEdgeOutline(
      tile.geometry,
      tile.dataZ < tile.z ? 0xff2020 : 0xffffff,
      tileSize,
    );
    tile.mesh.add(edge);
    edges.set(tile.mesh, edge);
  }

  /** Applies the debug flags to a terrain patch's material (no rebuild needed). */
  function applyDebug(tile: ActiveTile): void {
    const material = tile.material;
    if (!(material instanceof MeshStandardNodeMaterial)) return;
    if (material.wireframe !== debugWireframe) {
      material.wireframe = debugWireframe;
      material.needsUpdate = true;
    }
    // Level colours replace the texture (a multiply on dark terrain is unreadable), and the
    // water nodes with it: they sample the texture themselves and own the emissive slot.
    const map = debugTileLevel ? null : tile.texture;
    if (material.map !== map) {
      const nodes: Partial<WaterNodes> = debugTileLevel ? {} : waterNodes(meta);
      material.map = map;
      material.colorNode = nodes.colorNode ?? null;
      material.roughnessNode = nodes.roughnessNode ?? null;
      material.normalNode = nodes.normalNode ?? null;
      material.emissiveNode = nodes.emissiveNode ?? null;
      material.needsUpdate = true;
    }
    // Emissive on a black base: the scene's strong lights would wash a lit colour out.
    syncEdge(tile);
    if (debugTileLevel) {
      tileLevelColor(tile.dataZ, tile.z, material.emissive);
      material.color.setHex(0x000000);
    } else {
      material.emissive.setHex(0x000000);
      material.color.setHex(0xffffff);
    }
  }

  function buildTerrainPatch(patch: Patch): Built | undefined {
    const data = loader.get(patch.src);
    if (!data?.rawHeights) return undefined;
    const [lz, lx, ly] = patch.leaf;
    const leafRect = tileWorldRect(meta, lz, lx, ly);
    const srcRect = tileWorldRect(meta, data.z, data.x, data.y);
    const geometry = buildTileGeometry(data.rawHeights, leafRect, srcRect, {
      floorY: meta.minZ - SKIRT_FLOOR_MARGIN,
      flare: SKIRT_FLARE,
      knee: SKIRT_KNEE,
      bounds: tileWorldRect(meta, 0, 0, 0),
      lean: patch.lean,
    });
    // Colour, roughness, normal and emissive come from the shared water nodes, which sample `map`
    // (applyDebug attaches both).
    const material = new MeshStandardNodeMaterial({
      roughness: TERRAIN_ROUGHNESS,
      metalness: 0,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(geometry, material);
    // House models up close cast onto the ground (houseModels.ts); the terrain itself casts none.
    mesh.receiveShadow = true;
    const tile: ActiveTile = {
      mesh,
      geometry,
      material,
      texture: data.texture,
      z: lz,
      x: lx,
      y: ly,
      dataZ: data.z,
    };
    applyDebug(tile);
    return { tile, src: patch.src, crop: patch.src !== tileKey(lz, lx, ly) };
  }

  function buildFlatPatch(factory: FlatTileFactory, patch: Patch, data: TileData): Built {
    const { mesh, material } = factory.build(data.texture, data.z, data.x, data.y);
    return {
      tile: {
        mesh,
        geometry: null,
        material,
        texture: data.texture,
        z: data.z,
        x: data.x,
        y: data.y,
        dataZ: data.z,
      },
      src: patch.src,
      crop: false,
    };
  }

  function updateTerrain(m: Extract<TileMode, { kind: 'terrain' }>): Patch[] {
    const { render, prefetch } = selectLeafTiles(m.camera, meta, m.viewHeight(), controls.target);

    const requests: TileRequest[] = [];
    // The base layer first: some ancestor of everything is always drawable.
    for (let z = MIN_RENDER_ZOOM; z <= BASE_PRELOAD_ZOOM; z++) {
      const grid = 1 << z;
      for (let y = 0; y < grid; y++) {
        for (let x = 0; x < grid; x++) requests.push({ z, x, y, priority: z });
      }
    }
    for (const leaf of render) requestLeaf(requests, leaf, 2e6, 1e6, MIN_RENDER_ZOOM);
    for (const leaf of prefetch) requestLeaf(requests, leaf, 3e6, 3e6, MIN_RENDER_ZOOM);
    loader.want(requests);

    rebuildDescendantKeys();
    const patches: Patch[] = [];
    let allOwn = true;
    for (const leaf of render) {
      const ancestor = nearestLoaded(loaded, leaf[0], leaf[1], leaf[2]);
      allOwn = resolveLeaf(loaded, meta.maxZoom, leaf, ancestor, patches) && allOwn;
    }
    settled = allOwn;
    return markSeams(patches);
  }

  // ------------------------------------------------------------------- flat

  function contains(
    outer: { worldX0: number; worldZ0: number; tileSize: number },
    inner: { worldX0: number; worldZ0: number; tileSize: number },
  ): boolean {
    const e = 1e-9;
    return (
      outer.worldX0 - e <= inner.worldX0 &&
      inner.worldX0 + inner.tileSize - e <= outer.worldX0 + outer.tileSize &&
      outer.worldZ0 - e <= inner.worldZ0 &&
      inner.worldZ0 + inner.tileSize - e <= outer.worldZ0 + outer.tileSize
    );
  }

  /** The 2D cover: the desired tiles, or - where one is missing - the finest loaded ancestor, never
   * both (flat tiles are translucent quads that must not overlap). */
  function computeFlatCover(desired: LeafTile[]): { cover: Set<string>; complete: boolean } {
    const desiredKeys = new Set(desired.map(([z, x, y]) => tileKey(z, x, y)));
    const rects = desired.map(([z, x, y]) => tileWorldRect(meta, z, x, y));
    const zooms = desired.map(([z]) => z);
    let complete = true;

    function choose(z: number, x: number, y: number): Set<string> {
      const key = tileKey(z, x, y);
      if (desiredKeys.has(key)) {
        if (loader.peek(key)) return new Set([key]);
        complete = false;
        return new Set();
      }
      const children = new Set<string>();
      let allCovered = true;
      for (let dy = 0; dy < 2; dy++) {
        for (let dx = 0; dx < 2; dx++) {
          const cz = z + 1;
          const cx = x * 2 + dx;
          const cy = y * 2 + dy;
          const cr = tileWorldRect(meta, cz, cx, cy);
          if (!rects.some((r, i) => zooms[i] >= cz && contains(cr, r))) continue;
          const childCover = choose(cz, cx, cy);
          if (childCover.size === 0) allCovered = false;
          for (const k of childCover) children.add(k);
        }
      }
      if (allCovered) return children;
      if (loader.peek(key)) return new Set([key]);
      return new Set();
    }

    const cover = choose(0, 0, 0);
    return { cover, complete };
  }

  function updateFlat(m: Extract<TileMode, { kind: 'flat' }>): Patch[] {
    const leaves = selectFlatTiles(m.camera, meta, flatTileZoom(m.zoom()));
    const requests: TileRequest[] = [];
    for (const leaf of leaves) requestLeaf(requests, leaf, 2e6, 1e6, MIN_RENDER_ZOOM);
    loader.want(requests);
    const { cover, complete } = computeFlatCover(leaves);
    settled = complete;
    return [...cover].map((key) => {
      const [z, x, y] = key.split('_').map(Number);
      return { key: `${key}<${key}`, leaf: [z, x, y] as LeafTile, src: key };
    });
  }

  // ------------------------------------------------------------------ mount

  function updateVisibleTiles(): void {
    const patches = mode.kind === 'flat' ? updateFlat(mode) : updateTerrain(mode);
    const next = new Map(patches.map((p) => [p.key, p]));
    let changed = false;

    for (const [key, tile] of [...activeTiles]) {
      if (next.has(key)) continue;
      tileGroup.remove(tile.mesh);
      activeTiles.delete(key);
      if (built.get(key)?.crop) disposeBuilt(key);
      changed = true;
    }
    for (const [key, patch] of next) {
      if (activeTiles.has(key)) continue;
      let entry = built.get(key);
      if (!entry) {
        const data = loader.get(patch.src);
        if (!data) continue;
        entry = flatFactory ? buildFlatPatch(flatFactory, patch, data) : buildTerrainPatch(patch);
        if (!entry) continue;
        built.set(key, entry);
      }
      tileGroup.add(entry.tile.mesh);
      activeTiles.set(key, entry.tile);
      changed = true;
    }
    // A patch rebuilt for new seams replaces its old build: drop the unmounted variants.
    const bases = new Set([...next.keys()].map(patchBase));
    for (const key of [...built.keys()]) {
      if (!next.has(key) && bases.has(patchBase(key))) disposeBuilt(key);
    }
    inUse = new Set(patches.map((p) => p.src));
    if (changed) invalidate();
  }

  return {
    tileGroup,
    activeTiles,
    updateVisibleTiles,
    setDebug({ wireframe, tileLevel }) {
      if (wireframe === debugWireframe && tileLevel === debugTileLevel) return;
      debugWireframe = wireframe;
      debugTileLevel = tileLevel;
      for (const { tile } of built.values()) applyDebug(tile);
      invalidate();
    },
    get loadVersion() {
      return loader.version;
    },
    get settled() {
      return settled;
    },
    get terrainTriangles() {
      let count = 0;
      for (const tile of activeTiles.values()) {
        count += (tile.geometry?.index?.count ?? 6) / 3;
      }
      return count;
    },
    dispose() {
      loader.dispose();
      for (const key of [...built.keys()]) disposeBuilt(key);
      flatFactory?.dispose();
      activeTiles.clear();
    },
  };
}
