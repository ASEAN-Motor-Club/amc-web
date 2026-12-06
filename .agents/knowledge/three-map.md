# 3D map module (`src/lib/ui/ThreeMap/`)

The map renderer: a Three.js port of the `mt-map-extract/script/terrain-viewer` standalone viewer
(the 3D view: the `static/map_tiles/719` color+height pyramids draped over a quadtree of 3D terrain
patches) plus a flat, north-up 2D view of the same scene that replaced OpenLayers. The mode toggle
is the `onToggleMapMode` button the wrapper renders above its zoom control. The current rules live in
`rule://three-map` and `rule://map`; this note keeps the module mechanics.

## File layout

- `constants.ts` — every tunable value (zoom inertia, LOD split threshold, load queue limits, look-up
  limits, skirt size, clip planes, ocean opacity). Two files (@ `lod.ts`, `tileManager.ts`, `tileGeometry.ts`,
  `scene.ts`, `groundPan.ts`) import only what they use.
- `heightmap.ts` — `TILES_META`, the static import of `src/lib/assets/data/tiles.json` converted
  from centimeters to meters (bundled by Vite, no fetch — unlike terrain-viewer). Plus
  `tileWorldRect` (tile grid → world rect centered on the map origin) and the raw-height→meters
  conversion (`(rawHeight - 32768) / 128`).
- `three-map-types.ts` — shared types: `TilesMeta`, `LeafTile`, `ActiveTile` (with `dataZ`),
  `RawTilesJson`.
- `lod.ts` — `selectLeafTiles()`: screen-space-error quadtree (render + prefetch leaves) and
  `balanceLeaves()`, the 2:1 restricted-quadtree pass.
- `tileGeometry.ts` — per-tile data fetch (`heights/<z>_<x>_<y>.bin`, `colors/<z>_<x>_<y>.avif`)
  and `buildTileGeometry()`: the resolution×resolution grid mesh from the height samples, plus a
  vertical skirt to hide LOD-boundary cracks and analytically-computed vertex normals.
- `tileLoader.ts` — prioritised, concurrency-limited tile loads and the LRU data cache.
- `leafCover.ts` — pure `resolveLeaf()`: per-leaf patches, cropping a coarse ancestor only where finer
  data is missing.
- `tileManager.ts` — LOD → request loads → resolve → mount/unmount; built patches are memoised.
- `scene.ts` — the whole scene: renderer (reversed-Z depth buffer), lights, ocean quad,
  `createCameraRig()` (OrbitControls + inertial exponential wheel-zoom), the ground-anchored
  pan, and the RAF loop that runs the tile tick on every camera move / landed tile.
- `groundPan.ts` — left-drag ground-anchored pan (raycast the grabbed terrain point under the
  cursor the whole drag) with a post-release fling.

## Tile pipeline

See `rule://three-map` ("Tile pipeline", "LOD selection", "View switch"): screen-space LOD with a
prefetch ring, a priority load queue over a pinned base layer, per-leaf cropped-ancestor fallback so
loaded high-res tiles never revert to coarse ones, reversed-Z depth with dynamic clip planes.

## Wiring into the app

- `src/lib/ui/ThreeMap/scene.ts` exports `createThreeMapScene(container)`; the Svelte wrapper
  (`src/lib/components/Map/Map/ThreeMapWrapper.svelte`) creates it in `onMount` and disposes it on
  unmount (`dispose()` cancels RAF, removes listeners, disposes the renderer).
- `Map.svelte` renders `ThreeMapWrapper` in both modes and flips its `view` prop (`'ortho'` 2D /
  `'perspective'` 3D); the wrapper cross-fades to a new scene on a switch (3D first glides top-down), carrying the viewport over.
  POI layers, vector overlays, the coordinate picker and the input callbacks are all wired there.

## Asset URLs

Tiles come from `static/map_tiles/{version}/` (`colors/` and `heights/`), the same directory the OL map
serves. The color dir is plural — `colors/`, not `color/` (a missed-plural 404 was the one real
port bug).
