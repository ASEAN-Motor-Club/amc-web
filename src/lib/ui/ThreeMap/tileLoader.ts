import type * as THREE from 'three';
import type { Renderer } from 'three/webgpu';
import { TILE_CACHE_MAX, TILE_LOAD_CANCEL_MS, TILE_LOAD_CONCURRENCY } from './constants.ts';
import { fetchHeightTile, loadColorTexture } from './tileGeometry.ts';

export function tileKey(z: number, x: number, y: number): string {
  return `${z}_${x}_${y}`;
}

export interface TileData {
  key: string;
  z: number;
  x: number;
  y: number;
  /** Absent for flat (2D) tiles. */
  rawHeights?: Uint16Array;
  texture: THREE.Texture;
}

export interface TileRequest {
  z: number;
  x: number;
  y: number;
  /** Lower loads first. */
  priority: number;
}

export interface TileLoader {
  /** The loaded tile, marking it recently used. */
  get: (key: string) => TileData | undefined;
  peek: (key: string) => TileData | undefined;
  /** Every loaded key; the set changes identity when `version` does. */
  keys: () => IterableIterator<string>;
  /** Bumped whenever a tile lands or is evicted. */
  readonly version: number;
  /**
   * Declares the tiles wanted right now with their priorities (the lowest priority seen for a key
   * wins). Anything not repeated stops being wanted: a queued load for it is dropped after
   * `TILE_LOAD_CANCEL_MS`, so a quick flick across the map does not leave a backlog of tiles the
   * camera already left.
   */
  want: (requests: Iterable<TileRequest>) => void;
  dispose: () => void;
}

interface Options {
  renderer: Renderer;
  loadingManager: THREE.LoadingManager;
  signal: AbortSignal;
  flat: boolean;
  /** Tiles at or below this zoom are never evicted. */
  pinnedZoom: number;
  /** Tiles that must stay resident (currently drawn). */
  isInUse: (key: string) => boolean;
  /** A tile finished loading. */
  onLoaded: () => void;
  /** A tile's GPU data is about to be freed; drop anything built from it. */
  onEvict: (key: string) => void;
}

interface Wanted extends TileRequest {
  key: string;
  lastWanted: number;
}

export function createTileLoader(opts: Options): TileLoader {
  const cache = new Map<string, TileData>();
  const wanted = new Map<string, Wanted>();
  const loading = new Set<string>();
  let version = 0;
  /** Timestamp of the latest `want`: entries older than it are leftovers and rank last. */
  let lastCall = 0;
  let disposed = false;

  function evictIfNeeded(): void {
    if (cache.size <= TILE_CACHE_MAX) return;
    // Map iteration order is least recently used first.
    for (const [key, data] of cache) {
      if (cache.size <= TILE_CACHE_MAX) break;
      if (data.z <= opts.pinnedZoom || wanted.has(key) || opts.isInUse(key)) continue;
      opts.onEvict(key);
      data.texture.dispose();
      cache.delete(key);
      version++;
    }
  }

  async function load(entry: Wanted): Promise<void> {
    const { key, z, x, y } = entry;
    loading.add(key);
    try {
      const [rawHeights, texture] = await Promise.all([
        opts.flat ? undefined : fetchHeightTile(z, x, y, opts.signal),
        loadColorTexture(z, x, y, opts.renderer, opts.loadingManager, opts.flat),
      ]);
      if (disposed) {
        texture.dispose();
        return;
      }
      cache.set(key, { key, z, x, y, rawHeights, texture });
      version++;
      evictIfNeeded();
      opts.onLoaded();
    } catch (err) {
      // Abort on dispose always rejects (fetch/image abort) - that is expected.
      if (!opts.signal.aborted) console.error(err);
    } finally {
      loading.delete(key);
      pump();
    }
  }

  const rank = (entry: Wanted): number =>
    entry.lastWanted === lastCall ? entry.priority : entry.priority + 1e9;

  function pump(): void {
    if (disposed || opts.signal.aborted) return;
    const now = performance.now();
    for (const [key, entry] of wanted) {
      if (cache.has(key)) {
        // Satisfied: forget it once it has also gone stale so `wanted` stays small.
        if (now - entry.lastWanted > TILE_LOAD_CANCEL_MS) wanted.delete(key);
      } else if (!loading.has(key) && now - entry.lastWanted > TILE_LOAD_CANCEL_MS) {
        wanted.delete(key);
      }
    }
    while (loading.size < TILE_LOAD_CONCURRENCY) {
      let best: Wanted | undefined;
      for (const entry of wanted.values()) {
        if (cache.has(entry.key) || loading.has(entry.key)) continue;
        if (!best || rank(entry) < rank(best)) best = entry;
      }
      if (!best) return;
      void load(best);
    }
  }

  return {
    get(key) {
      const data = cache.get(key);
      if (data) {
        cache.delete(key);
        cache.set(key, data);
      }
      return data;
    },
    peek: (key) => cache.get(key),
    keys: () => cache.keys(),
    get version() {
      return version;
    },
    want(requests) {
      const now = performance.now();
      lastCall = now;
      const seen = new Set<string>();
      for (const { z, x, y, priority } of requests) {
        const key = tileKey(z, x, y);
        const existing = wanted.get(key);
        if (existing) {
          // Re-ranked every call: this call's lowest priority, not the best ever seen.
          existing.priority = seen.has(key) ? Math.min(existing.priority, priority) : priority;
          existing.lastWanted = now;
        } else {
          wanted.set(key, { key, z, x, y, priority, lastWanted: now });
        }
        seen.add(key);
      }
      pump();
    },
    dispose() {
      disposed = true;
      for (const data of cache.values()) data.texture.dispose();
      cache.clear();
      wanted.clear();
    },
  };
}
