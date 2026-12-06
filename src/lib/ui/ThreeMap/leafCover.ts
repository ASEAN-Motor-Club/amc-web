import { MIN_RENDER_ZOOM } from './constants.ts';
import type { LeafTile } from './three-map-types.ts';
import { tileKey } from './tileLoader.ts';

/** One drawn patch: `leaf` is the footprint it covers, `src` the tile whose data it shows. */
export interface Patch {
  key: string;
  leaf: LeafTile;
  src: string;
  /** Per edge (north, south, west, east): does the neighbour across it draw a different mesh
   * along it (another leaf zoom or data zoom, or none)? Only those seams lean their skirt. */
  lean?: SeamLean;
}

export type SeamLean = readonly [north: boolean, south: boolean, west: boolean, east: boolean];

/**
 * Marks each patch's edges that border a patch of another zoom (leaf or data) and folds the marks
 * into its key, so a patch is rebuilt when a neighbour's level changes. Two patches of one leaf
 * zoom drawn from data of one zoom share their edge vertices exactly: no crack to cover, and a
 * leaning skirt there only pokes out above ground that falls away faster than its lean.
 */
export function markSeams(patches: Patch[]): Patch[] {
  const dataZoom = new Map(
    patches.map((p) => [tileKey(...p.leaf), Number(p.src.split('_')[0])] as const),
  );
  return patches.map((patch) => {
    const [z, x, y] = patch.leaf;
    const own = dataZoom.get(tileKey(z, x, y));
    const across = (dx: number, dy: number) => dataZoom.get(tileKey(z, x + dx, y + dy)) !== own;
    const lean: SeamLean = [across(0, -1), across(0, 1), across(-1, 0), across(1, 0)];
    return { ...patch, key: `${patch.key}|${lean.map(Number).join('')}`, lean };
  });
}

/** A patch key without its seam marks: the same leaf drawn from the same data. */
export const patchBase = (key: string): string => key.split('|')[0];

export interface LoadedTiles {
  /** Is this tile's data loaded? */
  has: (key: string) => boolean;
  /** Does this tile have at least one loaded descendant? */
  hasDescendant: (key: string) => boolean;
}

/** Every ancestor key of a tile, nearest first, down to the pyramid's coarsest zoom. */
export function ancestorKeys(z: number, x: number, y: number): string[] {
  const keys: string[] = [];
  while (z > MIN_RENDER_ZOOM) {
    z--;
    x >>= 1;
    y >>= 1;
    keys.push(tileKey(z, x, y));
  }
  return keys;
}

/** The sharpest loaded tile at or above (coarser than) a node. */
export function nearestLoaded(
  loaded: LoadedTiles,
  z: number,
  x: number,
  y: number,
): string | undefined {
  for (;;) {
    const key = tileKey(z, x, y);
    if (loaded.has(key)) return key;
    if (z <= MIN_RENDER_ZOOM) return undefined;
    z--;
    x >>= 1;
    y >>= 1;
  }
}

/**
 * Resolves a visible leaf into patches drawn from the sharpest data available: its own tile if
 * loaded; otherwise, if some finer descendants are loaded, each child is resolved on its own
 * (loaded children stay sharp, the rest crop the ancestor over just their own footprint);
 * otherwise one crop of `ancestor` over the node. Footprints never overlap, so nothing z-fights
 * or flickers when a tile lands. Returns whether everything came from tiles at their own zoom.
 */
export function resolveLeaf(
  loaded: LoadedTiles,
  maxZoom: number,
  [z, x, y]: LeafTile,
  ancestor: string | undefined,
  out: Patch[],
): boolean {
  const key = tileKey(z, x, y);
  if (loaded.has(key)) {
    out.push({ key: `${key}<${key}`, leaf: [z, x, y], src: key });
    return true;
  }
  if (z < maxZoom && loaded.hasDescendant(key)) {
    let own = true;
    for (let dy = 0; dy < 2; dy++) {
      for (let dx = 0; dx < 2; dx++) {
        own = resolveLeaf(loaded, maxZoom, [z + 1, x * 2 + dx, y * 2 + dy], ancestor, out) && own;
      }
    }
    return own;
  }
  if (ancestor) out.push({ key: `${key}<${ancestor}`, leaf: [z, x, y], src: ancestor });
  return false;
}
