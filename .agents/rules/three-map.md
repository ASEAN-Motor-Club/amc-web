---
description: The map renderer (three.js) — the 2D orthographic and 3D perspective views, the tile pipelines, camera rigs, instanced POI dots and labels, vector overlays, game-to-world coordinates, and the ThreeMapWrapper bridge.
globs:
  - src/lib/ui/ThreeMap/**
  - src/lib/components/Map/Map/ThreeMapWrapper.svelte
---

# Map renderer (three.js)

The whole in-game map is one renderer with two views, chosen at scene creation
(`createThreeMapScene(container, { view })`) and fixed for the scene's lifetime:

- **`ortho` (2D, the default)** — a flat, north-up map. One unlit quad per tile of a single zoom,
  colour AVIF only (no `.bin` height fetches, no skirts, no water shading, no lights), OL's pan/zoom
  limits and tile colour grading. Pixel-faithful to the OpenLayers map it replaced.
- **`perspective` (3D)** — the tilting terrain: the same `static/map_tiles/{version}` colour+height
  pyramids draped over a quadtree of 3D terrain patches (a port of
  `mt-map-extract/script/terrain-viewer`).

Everything else — dots, labels, area names, zones, delivery lines, the picker pointer, hover/click
— is shared by both views and camera-agnostic. The mode toggle is the `onToggleMapMode` prop the
wrapper renders as an icon button above the zoom control; the wrapper hands over to a new scene when
`view` changes (see "View switch" below and `rule://map`). Picture-in-picture is 2D only: the
wrapper takes `pipActive`/`enterPip` and shows the PiP button only in the ortho view.

Follow map.md's one-way data flow for everything around this module; this rule covers only the
things unique to the renderer.

## Layering

- `components/Map/Map/ThreeMapWrapper.svelte` — the only Svelte boundary. Turns app data into
  per-type `PoiInput` `$derived`s and pushes them with one `setPoisFor(PointType, …)` `$effect` per
  type (so a churning source like live players never disturbs other types' markers); owns the
  hover/click/right-click/pick bridge, selection centring and lock-follow, and the control stack.
- `ui/ThreeMap/scene.ts` — the entry point: renderer, camera rig (`perspectiveRig.ts` or
  `orthoRig.ts` behind the `CameraRig` interface in `cameraRig.ts`), tile manager, POI manager,
  overlays, RAF loop. Everything it creates needs a matching step in its returned `dispose()`.
- `lod.ts`, `tileGeometry.ts`, `tileManager.ts`, `flatTiles.ts`, `groundPan.ts`, `poi.ts`,
  `poiManager.ts`, `screenQuads.ts`, `screenLines.ts`, `coords.ts`, `view.ts`, `orthoView.ts`,
  `heightmap.ts`, `groundHeights.ts`, `areaLabels.ts`, `constants.ts` — one concern each, described
  below.

## Views and the zoom scale

A view is described by `MapViewState` (`view.ts`): a px-space centre (0..`MAP_REAL_SIZE`, y up) and
an OL-style fractional zoom. `metersPerCssPx(zoom)` = `MAP_REAL_SIZE / 256 / 100 / 2^zoom` is the
2D scale (zoom 0 = the whole map across one 256 px tile); the 3D camera reports the zoom whose
scale equals its visible ground height over the canvas height, so a view survives a 2D↔3D switch.

**Ortho rig (`orthoRig.ts`, maths in `orthoView.ts`)** reproduces OL's `View`:

- opens on the whole map at zoom 1; max zoom 8; min zoom `orthoMinZoom` (the view extent — the
  map plus one map size on every side — across the viewport width; 0.69 at 1236 px, 0 at 756 px);
  the viewport may pan to the extent edge (the void shows `ORTHO_BACKGROUND`), no further;
- wheel/trackpad zoom is inertial toward the cursor with 3D's wheel constants; zoom buttons and
  double click (shift = out) step one whole zoom level and land exactly on it; two-finger pinch
  zooms and pans; shift-drag draws a box zoom; left-drag pans through the shared `groundPan`;
- `animateTo({x, z, zoom?}, seconds)` is OL's `animate`: eased, cancelled by a drag or wheel,
  and a 0-second call mid-glide only retargets the centre (lock-follow of a moving player);
- **keyboard pan/zoom is deliberately absent**: OL's keyboard interactions never worked in this app
  (the viewport had no `tabindex`, so arrows/+ did nothing - verified), and there is no
  accessible-name story for a focusable canvas. Add them only together with that.

**Tile zoom and tiers (2D)**: the drawn tile zoom is `flatTileZoom(viewZoom)` = round(zoom) within
`FLAT_MIN_TILE_ZOOM`..`COLOR_MAX_ZOOM` (5); deeper views magnify the z5 tiles with plain bilinear
filtering (like OL). The resident-delivery layer (`RESIDENT_MIN_COVER_Z`) and the area-name tiers
(`AREA_NAME_TIERS`) key off the **view zoom, exclusive** (`zoom > 5`, `> 3`, `> 4` — OL's layer
`minZoom`), in 3D off the covering tile's zoom (`>=`). `setViewZoom()` switches them.

**Colour pipeline (2D)**: the ortho scene is **display-referred**: `renderer.outputColorSpace` is
linear, so there is no output pass and no half-float framebuffer; translucent layers blend on
sRGB-encoded values exactly like OL's canvas did. So every colour fed to it is an encoded number
(`colorComponents(color, displayReferred)`, `makeDisplayColor`), baked canvases are `NoColorSpace`
(`ViewportScale.displayReferred` tells the texture makers), and flat tiles apply OL's
`exposure: 0.5, gamma: 1.5` to the raw bytes (`clamp((exposure + 1) * c)`, `pow(c, 1/gamma)`).
The 3D scene keeps the linear pipeline with the output transform.

## Constants

Every numeric tunable lives in `constants.ts` (zoom inertia factors, LOD ring multipliers,
altitude cap bounds, skirt floor margin, `POI_CONFIG`). Adding a knob means adding it there
— don't hardcode a magic number next to a callsite.

## Tile pipeline (tileManager.ts, tileLoader.ts, leafCover.ts)

`updateVisibleTiles()` runs on every camera move and every landed tile (`loadVersion`), plus an idle
heartbeat every `TILE_UPDATE_INTERVAL_MS`:

1. **LOD** — `selectLeafTiles(camera, meta, viewHeightPx)` returns `render` (leaves touching the real
   frustum) and `prefetch` (leaves only in a `PREFETCH_FRUSTUM_SCALE`-wider frustum).
2. **Load** — `tileLoader.want()` takes every wanted tile with a priority: the base layer
   (z ≤ `BASE_PRELOAD_ZOOM`, pinned, always resident) first, then the ancestors of render leaves, then
   render leaves nearest the target first, then prefetch. At most `TILE_LOAD_CONCURRENCY` run; a
   queued tile nobody re-requested for `TILE_LOAD_CANCEL_MS` is dropped; loaded tiles live in an LRU of
   `TILE_CACHE_MAX` that never evicts base tiles, wanted tiles or tiles a mounted patch draws from.
3. **Resolve & mount** — `resolveLeaf()` (`leafCover.ts`, pure) turns each render leaf into patches.

**The per-leaf invariant (replaces "swap when all four children loaded").** A loaded high-res tile is
never replaced by a coarser one. A leaf draws its own tile if loaded; else, if finer descendants are
loaded, each child resolves on its own; else a **crop** of the nearest loaded ancestor over just that
footprint (`buildTileGeometry(raw, leafRect, sourceRect)` resamples the ancestor's heights and
addresses the matching sub-rectangle of its shared texture). Footprints never overlap, so a tile landing
only sharpens its own square. Crops are disposed when they leave the screen; real patches stay built
until their data is evicted. 2D (flat) keeps its exact-cover rule: translucent quads must not overlap.

Skirts hide the seams between patches of
different zoom. Every skirt ends at one flat floor, `meta.minZ - SKIRT_FLOOR_MARGIN` (a per-tile depth would
stair-step along the map edge). A skirt on a seam between tiles is wound to face out of the tile and leans outward under
the neighbour, `SKIRT_FLARE` metres per metre of drop over its first `SKIRT_KNEE` metres, then hangs vertically: a ray
slipping through a hairline T-junction gap lands on a lit face instead of grazing a wall (dark, back-facing) - do not
make it a plain vertical drop, and do not lean it the full depth (it pokes slabs out past steep coasts). Only seams to a
patch of another zoom lean: `markSeams` (`leafCover.ts`) flags each patch edge whose neighbour has another leaf zoom or
data zoom (or is missing) into `Patch.lean` and the patch key, so a patch is rebuilt when a neighbour's level changes
(the stale build is disposed). Two patches of one leaf zoom and one data zoom share their edge vertices exactly: no crack,
and a lean there shows as a slab of stretched edge texels wherever the neighbour's ground falls away faster than the lean
(every downhill seam) - keep those vertical. Skirts on the map border (`SkirtSpec.bounds`) stay one vertical wall. The quadtree is balanced 2:1 so those seams are at most one level apart. `ActiveTile`
has `z/x/y` (the footprint) and `dataZ` (the zoom of the data drawn): tier gates (resident dots, area
names) key off `dataZ`. Whatever changes tile-tick ordering must keep `poiManager.syncCovers()` running
immediately after `updateVisibleTiles()` (see `refreshVisibleTiles` in scene.ts).

## LOD selection (lod.ts)

Centre-biased screen-space error: a node splits while its projected edge exceeds `LOD_SPLIT_PX`, where
its distance is camera-to-orbit-target plus `CENTRE_LOD_FALLOFF` x the node's distance from the target. The
ground under the screen centre gets the finest tiles and detail falls off in rings around it, whatever the
tilt (plain camera-distance error piles detail at the bottom of the screen). `balanceLeaves()`
then enforces the 2:1 rule. Frustum-culled nodes never render; per-marker coverage logic follows the
mounted patches (`activeTiles`), not a recomputation of the LOD walk.

## Camera & controls (scene.ts + groundPan.ts)

`OrbitControls` is deliberately hobbled: `{ LEFT: null, MIDDLE: DOLLY, RIGHT: ROTATE }`,
`enablePan = false`, `enableZoom = false`. Custom drivers replace the defaults:

- **Wheel** — inertial exponential zoom. The wheel handler accumulates into a log-distance value
  applied per frame as `distance *= exp(zoomLog)`, damped (uniform scroll feel at every zoom).
  Mouse-wheel detents use a different factor than trackpad drips (split at
  `WHEEL_NOTCH_DELTA_Y`). Positive deltaY zooms out. Zoom +/- buttons feed
  `stepBy(ZOOM_BUTTON_LOG_STEP)` so clicks glide — never teleport `camera.position`.
- **Left-drag** — ground-anchored pan (`groundPan.ts`): raycasts the grabbed terrain point under
  the cursor for the whole drag; release seeds a decaying fling. `LEFT: null` exists precisely
  because this takes over left-drag.
- **Touch** — one finger pans through `groundPan` and never rotates. A second finger cancels that
  pan (`groundPan` tracks its own pointer and ignores every other, so two fingers never fight over
  the map) and the pinch takes over. 3D (`perspectiveRig`; OrbitControls' touches are off) runs two
  mutually exclusive modes, locked by the first clear movement (`TOUCH_GESTURE_LOCK_PX`) until a
  finger lifts, like Google Maps: spread zooms and a twist rotates the map WITH the fingers (grab
  semantics, camera azimuth `+theta`), or dragging both fingers vertically tilts (up = toward the
  horizon, the inverse of a grab). Applied straight from finger deltas through `orbitBy`. 2D
  (`orthoRig`) pinch zooms and pans.
- Rotate speed and the look-up cap (`maxPolarAngle`) lerp with the zoom fraction in
  `CameraRig.update(dt)`.

Renderer is `WebGPURenderer` with a **reversed-Z depth buffer** in 3D (never the logarithmic one: it
leaves dark crack lines along tile edges and ridges). The perspective rig sets `near`/`far` every frame
from the camera's height above the highest terrain and the distance to the farthest map corner
(`updateClipPlanes`), so precision is spent where the camera is. There is no water layer: the terrain
material bakes water from its own colour texture (`water.ts`): texels near the ocean or a lake colour
(`WATER_*` in `constants.ts`, the stored sRGB bytes; inland water has several paints that shade across a range - rivers greener, lake middles bluer -
so a lake paint is a chain of colours, not a point; re-audit every z5 tile when changing them; a place painted like water that is not, such as the
Dragstrip, goes in `WATER_EXCLUDED_AREAS`) are lit as a flat
glossy surface: the sun glint is the standard specular at `WATER_ROUGHNESS`, plus a fresnel sky sheen
in the emissive slot. One shared node graph reads each material's `map` (`materialReference`): the renderer caches a
material's build by node ids, so per-patch nodes rebuild the shader for every patch. The debug
tile-level tint detaches those nodes. `renderer.setAnimationLoop` drives ticks, the node-material update
pass, and awaits async backend init (WebGL2 fallback when WebGPU is missing); `dispose()`
cancels it.

**Rendering is on demand.** The loop ticks every frame (inertia, servo, tile ticks) but only
calls `renderer.render` when `dirty`. OrbitControls' `change` event (raised by every
`controls.update()` that moved the camera: drags, damping, zoom, ground pan, selection glide)
sets it; tile mount/unmount and every `poiManager` / `areaLabels` write call the `invalidate`
callback they are constructed with; the scene exposes `invalidate()` for outside mutators (the
track editor calls it after every gate edit). Anything async that changes what is drawn must
invalidate when it lands, and anything new that animates on its own must keep invalidating
while it runs — an idle map issues zero GPU frames. The camera target is clamped to the map
rect (`mapRect.ts`) each tick; nothing is drawn past the terrain tiles.

Resizes are applied immediately by one `ResizeObserver` (and a `devicePixelRatio` watcher,
`dpr.ts`, since browser zoom / a monitor move fires no resize) and rendered synchronously —
`setSize` clears the canvas — so never resize the renderer anywhere else.

**Canvas vs view (`viewRect.ts`).** The canvas and the view are two rectangles. The canvas is the
container's box and is what `setSize` sizes; the **view** is its top-left part that is actually
drawn: `setViewRect` writes it into the renderer's viewport and everything reads it back from
there (`getViewBufferSize` for device px, `getViewCssSize` for CSS px) or from `scene.viewSize`.
Camera aspect, the ortho rig's size and zoom centre, pointer NDC (`groundPan`, the wrapper's picker
and hover-follow), the pick grid, label pixel snapping and `viewportScale` use the view, never
`domElement.clientWidth` / `getBoundingClientRect().width`. The screen-space shaders measure
`viewportSize`, not `screenSize`, for the same reason. By default the view is the whole canvas;
`createThreeMapScene(container, { viewportElement })` makes it track another element instead, so a
layout that animates the visible area (the map sidebar sliding open) costs one camera-aspect +
viewport update and a synchronous render per frame, with no `setSize` and no rebuild of the
DPR-baked atlases and label canvases (`onResize` runs those only when the canvas or the ratio
changed). `setViewRect` stores the viewport as a whole device-pixel count plus a 1e-3 px sliver
because three floors `viewport * pixelRatio` while the shaders read the unfloored product.

## POIs (poi.ts + poiManager.ts)

- All dot/label styling ports 1:1 from the OL layers: `POI_CONFIG[pointType]` plus
  `POI_DELIVERY_RESIDENT/_JOB_SOURCE/_JOB_DEST` and `POI_HOUSE_VACANT` variants is the
  single source of truth. Colors come from `#lib/tw-var.ts` — including oklch strings, which
  `THREE.Color` cannot parse: always via `makeColor`/`convertOklchToHex` (culori) from `poi.ts`.
  Each style also carries optional `hover`/`selected` color overrides, ported 1:1 from the
  OL layers' `hover`/`selected` attribute switches.
- Dots are **one instanced screen-space quad mesh per distinct palette** (`dotPaletteKey` = fill|
  stroke|strokeWidth, `screenQuads.ts`). The vertex stage (`MeshBasicNodeMaterial.vertexNode`)
  projects each world anchor with whatever camera renders, rounds the centre to the drawing-buffer
  pixel grid and adds a fixed device-pixel corner offset — no fov maths, so perspective and
  orthographic cameras behave the same and the dot never straddles pixels. Each palette's dot
  texture is a **three-cell atlas** (`PoiState`: normal | hover | selected) built by
  `makeDotAtlasTexture` (even side, `NearestFilter`) at device size; the per-instance state
  attribute shifts the sampled cell. Instance attributes are anchor, opacity (0 clips the slot
  away) and state. Capacity starts at `MIN_CAPACITY` and doubles on demand (`ensureCapacity`
  rebuilds the mesh). Groups draw in OL's layer order through `renderOrder` (delivery < house <
  player < teleport < pin, `DOT_LAYER_RANK`). Mutations happen only through `setPoisFor`
  (buffers) and `setMarkerState` (a single state slot) — writing those buffers anywhere else
  desyncs slot bookkeeping (layer toggles add/remove markers through `setPoisFor`; there is no
  separate visibility setter). A DPR change redraws the atlases (`setViewport`).
- Hover/selected paint is driven by the wrapper: it resolves each marker's state with OL's
  precedence (hover > selected > normal) and applies it via `poiManager.setMarkerState`;
  the selection effect re-applies on its type's marker-set changes so re-created markers
  regain the selected paint.
- Dots never depth-test (`depthTest: false`, `renderOrder: 1+`), so ordinary raycasting cannot hit
  them. Hit-testing goes through `pick(x, y)` (canvas CSS px): projected dots live in a
  screen-space hash grid (`pickGrid.ts`) rebuilt only when the camera, canvas size or marker layout
  changed, so each pick is a few cell lookups; the topmost drawn dot under the pointer wins.
  Extend `pick()`; never add real 3D raycasts against dots.
- Labels cannot instance — one `makeTextSprite` Sprite per labelled marker, anchored bottom-centre
  on its dot (the glyph lift is baked into the canvas). Crispness: the canvas is rasterised at
  device size with an even width, sampled with `NearestFilter`, and every rendered frame
  `snapLabelToPixelGrid` (poi.ts) moves the quad via `sprite.center` so its corners land on whole
  drawing-buffer pixels — derived from the actual buffer size, so fractional DPRs work.
- Resident delivery points draw only within the finest LOD ring: `draws()` gates them on their
  covering tile reaching `RESIDENT_MIN_COVER_Z`.

## House models up close (houseModels.ts, both views)

Once the camera is within `HOUSE_MODEL_SHOW_DISTANCE_M` of a house marker (out again past
`HOUSE_MODEL_HIDE_DISTANCE_M`, at most `HOUSE_MODEL_MAX_SHOWN`, nearest first), the house's own
buildings stand in for its dot: the wrapper hands the visible house markers to `setHouses` and a
`HouseModelLoader` (`Map.svelte`: the house viewer's query through the shared `QueryClient`, so
`/house/<key>` and the map share one cache) to `setLoader`. Each GLB loads once per scene and is
cloned per building at `gameCoordToWorld(location)` with `ueRotatorToThreeQuaternion` - the map's
world has the house viewer's axes, so its conversions apply unchanged. Base-colour textures are
external WebPs shared across GLBs; like the house viewer, keep the first `Texture` per name so
each image is uploaded once for the whole map. No plot slab: the terrain is
the ground.

- **Dot and label**: `poiManager.setReplaced(id, true)` hides both (re-asserted every tick, since a
  toggled layer re-creates the marker). The marker leaves the pick grid; `pick()` falls back to
  `setModelPick` (a raycast against the shown houses' meshes, AABB-prefiltered) so hover and click
  on the building behave like the dot. A dot under the pointer still wins. No label up close: one
  floating over the building read badly.
- **2D** (`flat`): houses show from view zoom `HOUSE_MODEL_FLAT_MIN_ZOOM` (out below
  `HOUSE_MODEL_FLAT_HIDE_ZOOM`) within the view's half-diagonal of its centre, and look like the
  flat map: as coarse as its z5 tiles and evenly lit. They live in a scene of their own, lit only by
  an `AmbientLight` (`HOUSE_FLAT_AMBIENT_INTENSITY`, Lambert copies of the materials: no direction,
  so no shading or shadow), each group lowered so its plot sits on y = 0. That scene is rendered
  straight down into a render target with ONE pixel per z5 colour texel (`HOUSE_FLAT_TILE_PX` per
  tile, `HOUSE_FLAT_SAMPLES` MSAA, linear half-float), its box snapped outward to the tiles' texel
  grid, and a quad on the map shows it with the tiles' bilinear filtering
  (`HOUSE_MODEL_FLAT_RENDER_ORDER`: over the roads, under delivery lines and dots). The quad
  un-premultiplies the MSAA coverage and sRGB-encodes, since the flat map is display-referred. Its
  UV is flipped: three samples render targets the same way up on every backend, and the plane's
  v runs the other way once laid flat. The texture is redrawn only when the houses on show change
  (`renderFlat`, same triggers as the shadow fit); panning and zooming cost nothing. Picking still
  raycasts the real meshes in the house scene.
- **Shadows (3D)**: the renderer's shadow map is on, the terrain patches `receiveShadow` and the
  sun casts for the scene's whole life. Never toggle `castShadow` per house: that recompiles every
  receiving material (all terrain patches) in one frame — the original zoom-in lag spike. The shadow
  map does not auto-update; it is redrawn (`needsUpdate`) only when the shown set or a bound
  changes, with the shadow camera fitted to the shown houses' bounds plus the shadow the tallest
  one throws (`HOUSE_SHADOW_MAX_REACH_M`), so panning does not shimmer and costs nothing.
- **No compile on reveal**: a house attaches to the scene only once all its GLBs have loaded and
  `renderer.compileAsync` has built its pipelines (`entry.ready`); until then its dot stays. The 2D
  quad is hidden by zero scale, never `visible = false`, so it compiles on the first frame.

## Ground overlays (groundHeights + areaLabels)

Everything here drapes over the terrain and draws UNDER the POI dots/labels (transparent,
`depthTest: false`, `renderOrder: 0` — the ground itself renders in the opaque pass first, so
"behind every other layer except ground" is exactly this).
Exception: delivery lines are straight chords between their end points' ground heights (only the
two ends are sampled) and never follow the terrain between them.

- `groundHeights.ts` owns the height-tile fetches for overlays, separate from tileManager's
  cache (tileManager evicts fine tiles outside the camera ring; overlays sit in fixed places).
  `sample()` returns null while the tile loads and kicks the fetch — callers re-sample on a
  later frame and mount only complete geometry. `zoomForBox()` bounds tile fetches per feature.
- `areaLabels.ts` ports OL's `areaNameLayers`: one `makeTextSprite` per area at the ring's
  interior point (`ringInteriorPoint` in coords.ts), OL's per-flag weight/size/fill and
  `AREA_NAME_TIERS` gating on the covering tile's z (recomputed in `syncCovers()`, called
  from `refreshVisibleTiles` right after `updateVisibleTiles()` like `poiManager.syncCovers`).
  `setTexts()` re-applies localized text — the wrapper re-runs it on locale changes.

## Vector overlays (polygonLayer + screenLines)

Shortcut zones, area bounds and delivery lines are ports of OL's vector layers, drawn with two
camera-agnostic pieces:

- `screenLines.ts` — instanced constant-pixel-width line segments with anti-aliased round caps and an
  optional dash pattern whose phase flows with the `time` node. Everything is measured in device px
  in the vertex/fragment stage, so width, dash length and flow speed read the same at any zoom,
  tilt or DPR, and alpha blends normally (three's `Line2NodeMaterial` blends by re-reading the
  framebuffer and its dashes are in world units, so it is not used). A segment with an end behind
  the camera is dropped, not trimmed.
- `polygonLayer.ts` — triangulates rings once (`polygons.ts`: `ShapeUtils`, holes supported,
  midpoint subdivision capped at `MAX_EDGE_M`). Heights come from `groundHeights.sampleMany`;
  geometry for a polygon builds once its ground tiles are cached (`update()` polls, like
  `areaLabels`). 2D (`setFlat(true)`): a vertex-coloured fill at y=0 stroked through
  `ScreenLines`. 3D: **draped** (`drape.ts`) - each polygon is a prism spanning the sampled ground
  ± `DRAPE_MARGIN_M`, painted onto the terrain inside it, so the fill is exact to the rendered
  ground and blends once where hills fold over each other. Never go back to a depth-test-off fill
  at sampled heights: it floats off the terrain between samples and double-blends wherever it
  folds. The outline is the very same `ScreenLines` as 2D (round-capped, screen-px dashes) over
  the ring sampled every `OUTLINE_EDGE_M` at ground height, depth-tested with `depthPull`
  (`OUTLINE_DEPTH_PULL`: each end pulled toward the camera so it wins against LOD ground near it
  while hills hide it). Do not paint the outline as a draped wall: a vertical slab cut by a slope
  gives square dash ends and a width that swells wherever the ground faces the camera.
- `drape.ts` — the stencil shadow-volume (z-fail) painter shared by both: count passes (back faces
  behind the scene +1, front faces −1, low four stencil bits), then a paint pass over the volume's
  back faces with depth test off where the count is non-zero, which also resets it. Volumes must
  be closed and wound outward (`prismIndices`).
- Draw order mirrors OL's layer array through `renderOrder`: roads (0.1-0.13) < delivery lines (0.5) < dots (1.0+) <
  shortcut zones (1.5) < POI labels (2) < picker pointer (2.1) < area bounds (2.15) < area names
  (2.2); constants in `constants.ts` (`*_RENDER_ORDER`, widths, dashes, opacities - copy them from
  the OL style objects, never invent).
- Nothing here is clickable: overlays never enter `pick()`, so polygons cannot swallow clicks.
- A layer that animates by itself (the delivery lines' flow) reports it through
  `onAnimatingChange`; the scene's `animating` set keeps it drawing while any animation runs and
  renders nothing once the set is empty. Reduced motion freezes the flow (`setFlow(0)`).

## Road network (roads.ts + worldLines.ts)

The game's own road splines (`out_road.json`, from mt-map-extract's `RoadExtractor`: every
`MotorTownRoad` evaluated to a polyline in game cm with its `kind` and width), drawn the way the
in-game map draws them. `#lib/data/road.ts` fetches the file once (`?url`, never bundled);
`Map.svelte` loads it on mount and passes `roadData`, toggled by `mapState.road`.

- `worldLines.ts` — a **flat ribbon** swept along the spline like an Unreal spline mesh: every
  cross-section horizontal at the spline's height, one straight quad per segment on its own normal
  plus arcs filling the wedges between quads at each bend (`footprint`: round joins - no mitres,
  they spike on hairpins); the ends are cut square, no caps. The arcs are inscribed in the true
  round edge and end on the quads' corners; never put a disc or polygon at every point (or a cap
  at the ends), its corners poke past the edge and read as dots that crawl as the width changes.
  Width is a **ground width in meters**, clamped in the vertex stage to a minimum CSS px
  (`ROAD_MIN_WIDTH_CSS`; screen scale `P[1][1] * viewportHeight / 2 / w`, valid for both cameras).
  Edges are anti-aliased by the renderer's MSAA, not an SDF
  fringe. Do not go back to screen-facing capsules: under perspective they bead and their edges
  bite into rising ground.
- One `createRibbonPass` (one material, one colour) per family, top of the stack first: track >
  paved (grey) > gravel > dirt (yellow) > mud/off-road (amber); tracks are one violet band, no
  casing. Translucent (`ROAD_OPACITY`) yet every pixel shows one road only: all passes share one
  stencil mark (`0x10`) and draw top first (`renderOrder`), each colouring a pixel only where the
  mark is unset and setting it, so a lower road never shows through a higher one at a junction and
  crossings and hairpin folds blend once. Do not go back to a mark per pass drawn bottom-up: the
  higher translucent road then lets the lower one show through. The renderer is created with
  `stencil: true`.
- 3D adds a **depth prepass** (`WorldLinesOptions.depthPrepass`, `ROAD_DEPTH_PREPASS_RENDER_ORDER`):
  each road mesh has a depth-only twin sharing its geometry and vertex stage, drawn before every
  pass's colour, so each pass colours only where its own surface is the nearest road surface. Roads
  then hide each other by depth (a dirt road in front of an asphalt wall shows its whole slab), and
  the stencil only settles exact ties. Where roads lie at one height (junction tops) the higher pass
  wins by a larger depth pull, `ROAD_DEPTH_RANK_STEP` per rank. Without it, top-first colour order
  alone let a farther, higher road's wall claim pixels a nearer road should cover. Overlays drawn
  later that depth-test (polygon outlines, drapes) now meet road tops too; their pulls are larger.
- 3D: the ribbon sits at the spline heights (+`ROAD_GROUND_OFFSET_M`), depth-tested, pulled toward
  the camera by `ROAD_DEPTH_BIAS` (constant + share of the distance). On its own it vanishes
  wherever the rendered terrain rises over the spline, so each road is a **box**: the ribbon, a top
  face `ROAD_BOX.height` of a reference road's drawn half-width above it, and walls between them along both edges,
  the outer arc of every bend and the road's own square ends (`boxEdges`; attribute `level`: 0
  ribbon, 1 top). One flat colour and the stencil mark make it read as one solid, so faces inside
  the box cost nothing visible and there are no layers to show at the ends. Runs cut by the LOD
  grid carry `Polyline.ends` so cuts get no end wall. The lift follows the drawn width of one
  reference road (`ROAD_BOX`: 3.5 m half-width, the paved hairline far away), which grows with
  distance once clamped, like LOD error. Every road shares it, so tops meet flush at junctions; do
  not size it by each road's own width - a narrow road then runs into the wall of a wider, taller one. Do not go back to stacked shells (copies of the
  ribbon): more triangles, and the stack shows at ends and on side slopes. Do not go back to
  painting the road onto the ground through a drape volume: the painted ground and the ribbon at
  spline height do not line up on slopes, and the edge steps and smears. Keep the box low (0.6
  half-width now); taller and the road reads as a raised wall.
  2D: flat ribbon at y=0, no depth test, no box.
- 3D blends in linear light, 2D on sRGB-encoded values, so the same alpha makes a pale road far
  more opaque in 3D. `roadColor` rescales the 3D alpha (`linearLightAlpha`) to give the 2D result
  over `ROAD_GROUND_REFERENCE_SRGB`. Keep tuning `ROAD_OPACITY` against 2D.
- **LOD** (`roadLod.ts`, mobile budget): a quadtree over the network's bounds. Each of
  `ROAD_LOD_LEVELS` holds every road simplified (3D Douglas-Peucker) to `toleranceM`, cut into a
  `cellsPerSide` grid (refining every other level, so a view is a few meshes per pass). Every
  rendered frame `roads.update(camera, bufferHeight)` walks it, skips cells outside the frustum
  (padded by the widest drawn half-width and the box height), and stops at the first level whose
  tolerance is within `ROAD_LOD_TOLERANCE_PX` at the cell's nearest point. A cell's meshes are
  built the first time it is drawn and kept. Roads crossing cells are cut into runs that each carry
  one extra segment past both ends; the stencil blends the overlap once and the joins at the cut
  stay round, also against a neighbour at another level. Do not prune the walk by empty cells:
  simplified segments can fall in a different parent than their source points.
  Measured (1600x1100, dpr 1.25): whole island in 2D ~57k road triangles in 6 draws (was ~220k);
  3D ~190k as a box (~230k with 3 stacked shells, ~1.3M with 5 shells as separate meshes).

## SDF roads (sdfRoads.ts + sdfRoadData.ts) - the desktop renderer

`ROAD_RENDERER` (`constants.ts`) picks between it and the mesh network above; its default `auto`
(`roadRenderer.ts`, three-free so UI code can call it) draws the mesh on phones and tablets (`userAgentData.mobile` or a
coarse primary pointer) and the SDF elsewhere, because on a phone the SDF costs 1.5-3x the mesh's
GPU time in every view. `?roads=mesh|sdf` on the URL overrides it (the dev harness also loads the
road data only when `roads=` is given). In dev builds the POI panel's "SDF roads" toggle
(`mapState.debugSdfRoads`, defaulting to `roadRenderer()`) swaps it live: `createRoadLayer`
returns a `SwitchableRoadLayer` whose `setRenderer` disposes the layer and rebuilds the other
from the last roads, visibility and DPR it was given. Same passes, colours, widths and hairlines; no road
triangles at all: the fragment stage finds the road under the pixel, and only pixels near a road
run it.

- **Data** (`buildSdfRoadData`, pure, ~200 ms once in `setRoads`): per `ROAD_SDF.levels` level
  (coarse to fine, Douglas-Peucker via `roadLod.simplify`) a uniform xz **grid** (spatial
  subdivision). A segment is registered in each cell whose square widened by the segment's own
  reach (half-width or the level's coarsest hairline, x1.5) it crosses, and each cell keeps its
  **own copy of the clipped piece**, packed in one RGBA32UI texel relative to the cell widened by
  the level's widest `reach`: ends as unorm16 pairs, heights unorm16 over the network's y range,
  half-width and pass as halves. One fetch per segment and no index indirection; the cut ends lie
  outside the reach of every point of the cell, and a piece never covers more than its segment.
  Lists are top of the stack first (one numeric sort of cell/pass/segment keys - no per-entry
  objects). Cells are sized from the 90th-percentile road, not the widest. 3D also gets the dense
  cell table (first, count, min y, max y) and **blocks** of `blockCells`^2 cells (occupied count,
  highest road); 2D (`cellTable: false`, finer `ROAD_SDF.flat` cells) only needs each level's
  `occupied` list. `hull`: greedy rectangles over the occupied cells, with their height range.
- **Distance** to a segment clamped at its ends is the SDF: joins and the road's own ends are round
  for free, and the edge is anti-aliased from the distance in pixels (no MSAA needed). A pass is one
  colour, so it is one blob like the stencilled mesh: in 3D its hits at different depths merge as a
  union, 1 - (1 - a)(1 - b), and hits within `tieMeters` (one surface seen twice) by max. Keeping
  only the nearest hit instead lets the soft edge of one road thin another of the same pass behind
  it - seams across overlaps and rings at joins on slopes. In 2D one pass merges by max. Passes
  composite front to back, each hidden by the coverage of those in front (2D: stack order).
- **Level**: the coarsest whose tolerance is within `ROAD_LOD_TOLERANCE_PX` - `levelForMetersPerPx`
  on the CPU must agree with the shader's `levelFor`.
- **2D**: the zoom fixes the level for the view, so the layer draws one quad per occupied cell of
  it (built on first use), each carrying its list (first, count, corner) as attributes: no level
  select and no cell lookup per pixel, and empty cells are never shaded. The loop composites a
  pass when the next starts (the list is sorted) and stops once the passes so far cover the pixel.
- **3D**: the level follows the terrain distance per pixel, so shading is a fullscreen triangle,
  gated by a stencil bit (`0x80`; the drapes use the low bits and test with masks) that a cheap
  colourless pass sets under each level's hull boxes (occupied rectangles from the lowest road
  minus the lift to the highest plus it). The boxes are depth-tested front faces, each vertex pulled
  toward the camera along its own ray by `ROAD_DEPTH_BIAS` (same pixel, nearer depth) so a road just
  behind the ground still marks; a level whose box holds the camera marks with untested back faces
  instead (`update`). A box marks only if its distance can pick its level (factor 2 slack each way,
  in the vertex stage: a culled box collapses to its centre) - otherwise the big coarse boxes would
  mark everything near the camera. The SDF pass clears the bit as it shades. Terrain depth comes
  from a copy of the depth buffer (`ViewportDepthTextureNode` with a `DepthTexture` of `FloatType`
  and `DepthStencilFormat` - it must match the reversed-depth + stencil framebuffer or the WebGL2
  blit fails). The ray from the camera to the terrain (+`ROAD_DEPTH_BIAS`) is clipped to the grid
  and marched front to back two levels deep, after iq's bounding volumes
  (iquilezles.org/articles/sdfbounding): a block that is empty or that the ray crosses above its
  highest road (+ lift) is skipped in one step; inside a live block, cell by cell, again skipping
  cells it crosses above. The cell is DDA state (Amanatides-Woo: step `ix`/`iz` across the wall
  crossed first; after a block skip, the neighbour across its wall, clamped into that block) -
  never re-derived from `origin + dir * (t + nudge)`: kilometres from the origin a nudge moves the
  point less than float precision across a wall the ray runs nearly along, the same cell comes
  back, and the ray crawls until `maxCellsPerRay` runs out (straight cuts through roads). Each
  segment is the mesh's slab (`ROAD_BOX`): its surface (level across, sloped along) up to the
  lift above it, the lift taken at the cell's distance. The ray's stretch between the two planes
  is met analytically; the closest its ground track comes to the segment (closest pair of two
  segments) gives the coverage and AA, and the entry point along it the depth key - so the top
  and walls show like the mesh's, and a road coarse terrain buries up to the lift still shows.
  Ends are round, not cut square like the mesh's: where a wider road ends on a narrower one its
  cap pokes out of the far side as a small knob. The first hit covering the pixel whole ends the march after its cell
  (min-distance early-out, with slack for the rank pull and ties). Do not march cell by cell
  without the blocks: grazing rays run out of `maxCellsPerRay` before far roads. The hairline is the
  mesh's (half the minimum CSS width at the depth, on the ground), so near the horizon it
  foreshortens like the ribbon. Only the AA footprint is stretched by 1/sin(elevation) along the
  SDF gradient (capped at `maxFootprintStretch`), and coverage is a box filter over it: a road
  thinner than a pixel fades instead of breaking up. Stretching the hairline too kept far roads at
  full width on screen - visibly bolder than the mesh's.
- Measured, road GPU ms over no roads, mesh / sdf. Android phone (WebGL2, 688x760): 2D island
  0.9 / 2.2, 2D town 0.7 / 1.5, 3D overhead 5.3 / 17.0, 3D tilted 10.4 / 17.0, 3D near the ground
  9.4 / 15.9 (before the per-cell pieces, 2D quads and 3D stencil gate, the 2D SDF cost 5.5 and 4.3 ms). 3D
  stays near 16 ms whatever the view, which points at a fixed cost - likely the mid-pass depth
  copy, which makes a tiling GPU store and reload the frame - rather than the march; it is unprofiled.
  SwiftShader frame ms (494x279): 2D island 4.5 / 5.8, 2D town 5.0 / 7.8, 3D overhead 21 / 29,
  3D tilted 53 / 28, 3D near the ground 39 / 28.

## App bridge (the wrapper)

Pointer input exits as `onHover` / `onClick` / `onRightClick` / `onPick` carrying a plain `MapFeature`
(`pointType` + `info`, from `components/Map/Map/types.ts`) or `undefined` for empty map; `Map.svelte`'s
tooltip, panels and click semantics are written against that. Pointer coordinates passed upward are
container-relative, not client. A press is a click only on release without a 5 px move (a drag pans);
touch has no hover, so a tap resolves its pick on release, and the tapped dot's tooltip follows it while
the map moves (hidden while a finger pans, dropped when the dot leaves the view). Mouse hover is
re-resolved at the pointer every rendered frame the map moves under it (cleared while a drag pans).
Only delivery, house, player and teleport dots are pickable; pins are display-only.

The scene lives in a `$effect` keyed on `view`: switching it disposes the old scene (releasing its
WebGL context) and creates the new one at `carriedView`, the old scene's `getViewState()`. The component
also exports `getViewState()`.

Selection arrives as the URL-driven `selection` prop. A _new_ lock glides the marker to the screen
centre — 2D: `ortho.animateTo` also zooms to 5 like OL's `centerOn`; 3D: the `selectionPan` servo (below)
keeps zoom and orbit. A locked **player or pin** is then followed on every reconcile (`markerRevision`
makes the effect re-run after each `setPoisFor`; `markerById` itself is not reactive); houses and
deliveries are centred once. A drag past the click threshold sets `lockBroken` until the selection id
changes.

3D selection glide: raycast the screen-centre ray onto a horizontal plane at the marker's world height,
then translate camera AND `controls.target` by the same XZ delta, which preserves orbit/zoom by
construction (`ui/ThreeMap/selectionPan.ts`, `panTo`/`update`). Never "animate" by lerping toward a
target while also moving the plane you measure against, and guard against parallel-to-plane rays
(`remainingDistance()` holds instead of stepping toward garbage).

## View switch (wrapper + rig)

Like Google Maps: `showView()` first awaits `scene.prepareForSwitch()` — in 3D `animateToTopDown`
eases azimuth to north-up, polar angle to 0 and distance to the 2D-equivalent scale over
`SWITCH_GLIDE_S` (a drag or wheel cancels it) — then creates the new scene at `previous.getViewState()`
as a hidden, absolutely stacked canvas, awaits `next.whenReady()` (first frame with every visible leaf
at its own resolution, 2.5 s timeout), fades it in over `MAP_FADE_MS`, and only then disposes the old
scene. `three`, the pointer bridge and every data effect move to the new scene as soon as it exists;
the toggle is disabled for the duration. Reduced motion skips the glide and the fade but still holds
the old frame until the new one is ready.

## Asset URLs

Tiles serve from `static/map_tiles/{version}/colors/` and `heights/` (the 2D view fetches only
`colors/`). The color dir is plural — `colors/`, not `color/` (a missed plural was the one real
port bug).

## Debug overlays (dev builds, 3D only)

Three toggles at the bottom of the POI menu (`PoiType.DebugWireframe` / `DebugTileLevel` / `DebugStats`, gated by `dev`
like `areaBound`) call `tileManager.setDebug()`. Wireframe draws terrain patches as lines (grid density
per LOD, skirts). Tile level colours each patch (flat, texture off) by `ActiveTile.dataZ` (`TILE_LEVEL_COLORS`, `debugTint.ts`);
each patch footprint is outlined (white, red for a crop); a patch that is a crop of a coarser ancestor (`dataZ < z`) is darker, so stand-ins while tiles load
are visible. Those two only change materials, never the tile set. Stats shows a bottom-centre overlay
(`debugStats.ts`): camera position/target/rotation, orbit azimuth/tilt/distance, terrain and frame triangles, draw calls,
and a `jump` line to paste back into the console. In dev the wrapper also sets `window.__map`: `__map.stats()` returns the last frame's triangle and draw counts, `__map.pose()` returns
the exact `CameraPose` (orbit target in world meters, azimuth/tilt in degrees, distance; 2D reports the top-down 3D
camera at the same scale), `__map.jump(pose)` puts the camera there at once (`scene.jumpTo` → `CameraRig.jumpTo`,
stopping glides and zoom inertia; 2D takes only target and scale). Use it to reproduce a view exactly - screenshots,
bug reports, before/after comparisons.

Terrain meshes are built by one pipeline (`tileGeometry.ts`): pick the quads, then build only the vertices they
and the skirt use. `greedyRects` (`greedyMesh.ts`) merges a rectangle only while every vertex it covers _and the four
axis neighbours of each_ (what the normals are differenced from) lie exactly on one plane, compared with `===` on the
raw 16-bit samples: no tolerance. So heights and lighting match the unmerged mesh exactly, merged edges stay
collinear with finer neighbours (the border merges, no cracks), and skirt quads span runs of an edge whose height and
gradient are exactly linear (`collinearRuns`). A tile whose samples are all equal is the same pipeline with one quad
(four corners plus four skirt quads). Crops (bilinear, off the integer lattice) are not merged unless flat. The debug
outline reads the border from `geometry.userData.outline`.
