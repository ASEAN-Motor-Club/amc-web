import {
  colorAmber200,
  colorAmber300,
  colorAmber400,
  colorAmber950,
  colorBlue500,
  colorBlue600,
  colorCyan200,
  colorCyan300,
  colorCyan400,
  colorCyan500,
  colorCyan600,
  colorCyan950,
  colorEmerald200,
  colorEmerald400,
  colorEmerald500,
  colorEmerald950,
  colorGray950,
  colorGreen500,
  colorGreen600,
  colorOrange300,
  colorOrange500,
  colorOrange600,
  colorRed200,
  colorRed400,
  colorRed500,
  colorRed950,
  colorViolet200,
  colorViolet400,
  colorViolet950,
  colorWhite,
  colorYellow300,
  colorYellow500,
  colorYellow600,
  colorYellow950,
} from '#lib/tw-var.ts';

/** Perspective camera vertical field of view (deg). */
export const CAMERA_FOV_DEG = 55;
/** Farthest the 3D camera can sit from its target. Far enough to show the whole map at the 2D
 * view's lowest zoom (zoom 0 on a 700 px tall canvas is a ~58 km view), so a 2D -> 3D switch keeps
 * the scale at any zoom the 2D view allows. */
export const PERSPECTIVE_MAX_DISTANCE = 65_000;
/** Distance a fresh 3D scene opens at (the whole map), when no view is carried over. */
export const PERSPECTIVE_START_DISTANCE = 25_000;
/** Rotate speed and the look-up cap lerp from near to far over this distance, then hold. */
export const ROTATION_LERP_DISTANCE = 25_000;
/** Haze towards the sky colour; starts beyond the farthest camera so the map never washes out. */
export const FOG_NEAR = 70_000;
export const FOG_FAR = 200_000;
export const ROTATE_SPEED_NEAR = 0.15;
export const ROTATE_SPEED_FAR = 1.0;
/** Two-finger travel (CSS px) before the 3D gesture commits to tilt or zoom+rotate. */
export const TOUCH_GESTURE_LOCK_PX = 10;
/** Tilt per view-height of two-finger vertical drag (radians). */
export const TOUCH_TILT_RAD_PER_VIEW_HEIGHT = Math.PI;
export const ZOOM_LOG_PER_WHEEL_DELTA = 0.0012;

/** Factor for a discrete wheel DETENT (mouse wheel notch, |deltaY| >= 50 in one
 * event). Smaller than the gesture factor because a notch lands whole in the
 * inertial accumulator (~2.9x damping gain), while trackpad gestures drip in.
 * Net per notch: exp(0.00055 * 100 / 0.35) ~= x1.17. */
export const ZOOM_LOG_PER_WHEEL_NOTCH = 0.00055;
/** A wheel event counts as a detent at or above this |deltaY| (px). */
export const WHEEL_NOTCH_DELTA_Y = 50;

/** Zoom-button step in log-distance units, deliberately decoupled from
 * ZOOM_LOG_PER_WHEEL_DELTA: wheel deltas come straight from input hardware and
 * must stay hand-tunable without changing how far one +/- click steps.
 * Negative zooms in, matching the wheel's positive-deltaY-zooms-out sign. */
export const ZOOM_BUTTON_LOG_STEP = -0.2;
export const ZOOM_DAMPING_FACTOR = 0.35;

// ---- orthographic (2D) view ----

/** OL's view: opens on the whole map at zoom 1, never zooms in past 8. */
export const ORTHO_INITIAL_ZOOM = 1;
export const ORTHO_MAX_ZOOM = 8;
/** Zoom-button step in the 2D view: one whole zoom level per click, like OL's +/- control. */
export const ORTHO_ZOOM_BUTTON_LOG_STEP = -Math.LN2;
/** The 2D view may pan this many map sizes past each edge (OL's view extent); the void there
 * shows the background colour. */
export const ORTHO_PAN_MARGIN_MAPS = 1;
/** The 2D view shows tiles from this zoom up (OL's tile source `minZoom`); coarser views scale them. */
export const FLAT_MIN_TILE_ZOOM = 2;
/** The 2D view's background, OL's `bg-[lab(...)]` on the map element - what shows past the map. */
export const ORTHO_BACKGROUND = 'lab(47.888% -2.821 -32.915)';
/** OL's tile layer style `exposure: 0.5, gamma: 1.5`, applied to the tile colours as stored
 * (sRGB bytes): `clamp((exposure + 1) * c, 0, 1)` then `pow(c, 1 / gamma)`. */
export const FLAT_TILE_EXPOSURE = 0.5;
export const FLAT_TILE_GAMMA = 1.5;
/** Flat tiles draw before everything else (they are the ground; nothing depth-tests). */
export const FLAT_TILE_RENDER_ORDER = -10;
export const PAN_DAMPING_FACTOR = 0.35;
export const PAN_FLING_SAMPLE_MS = 90;
/** Selection glide: fixed easing duration centering a selected POI, matching
 * the 2D map's 600ms view animation. Under a one-meter snap gap the flight is
 * skipped and the residual consumed instantly. */
export const SELECTION_PAN_DURATION_S = 0.6;
export const SELECTION_PAN_SNAP_EPSILON = 1;
/** Coarsest tile zoom that exists on disk (the pyramid has no z0). */
export const MIN_RENDER_ZOOM = 1;
export const COLOR_MAX_ZOOM = 5;
/** A terrain quadtree node splits while its projected edge exceeds this many CSS px
 * (a 256 px colour tile then maps at most ~1.5 texels per px before the finer level takes over). */
export const LOD_SPLIT_PX = 384;
/** Centre bias of the LOD: a node's effective distance is the camera-to-target distance plus this
 * many times its distance from the orbit target, so detail is finest under the screen centre and
 * falls off in rings (1 = a ring per ~1.75 tile widths of that zoom), not toward the camera. */
export const CENTRE_LOD_FALLOFF = 1;
/** The prefetch walk widens the camera's field of view by this factor so tiles load before a pan
 * reaches them. */
export const PREFETCH_FRUSTUM_SCALE = 1.5;
/** Terrain tiles at or below this zoom are loaded at scene start and never evicted: some ancestor
 * is always drawable, so the map never shows a hole. */
export const BASE_PRELOAD_ZOOM = 2;
/** Concurrent tile loads (colour + heights count as one). */
export const TILE_LOAD_CONCURRENCY = 6;
/** A queued or running load that left both the render and prefetch sets is cancelled after this. */
export const TILE_LOAD_CANCEL_MS = 1000;
/** Loaded tiles kept resident (LRU over tiles that are not mounted and not in the base layer). */
export const TILE_CACHE_MAX = 300;
export const LOOK_UP_ANGLE_FAR_DEG = 60;
export const LOOK_UP_ANGLE_NEAR_DEG = 90;
/** Every skirt ends at one flat floor this far (metres) below the lowest terrain, so the map edge
 * is a level block whatever the zoom of the tiles along it. */
export const SKIRT_FLOOR_MARGIN = 50;
/** A skirt on a seam between tiles leans outward under the neighbour by this many metres per metre
 * of drop, but only over its first `SKIRT_KNEE` metres, then hangs vertically to the floor. The lean
 * puts a lit face under any hairline gap so a ray slipping through lands on it instead of grazing
 * the seam. Only seams to a patch of another zoom lean (`markSeams`): wherever the neighbour's
 * ground falls away faster than the lean, the leaning part shows above it as a slab of stretched
 * edge texels, and between patches of one zoom there is no crack to cover. Map-border skirts and
 * same-zoom seams hang vertically. */
export const SKIRT_FLARE = 1.5;
export const SKIRT_KNEE = 25;
/** Dynamic near plane: this fraction of the camera's height above the ground, clamped. */
export const NEAR_PLANE_ALTITUDE_FRACTION = 0.15;
export const NEAR_PLANE_MIN = 2;
export const NEAR_PLANE_MAX = 1500;
/** Roughness of dry 3D terrain: matte, no visible sun highlight. */
export const TERRAIN_ROUGHNESS = 0.95;
/**
 * Water is found per texel from the colour tiles (`water.ts`): the ocean and lakes are painted in
 * near-flat colours no land uses. Colours are the stored sRGB bytes; each mask is 1 within
 * `inner` and fades to 0 at `outer` (sRGB distance, 0..√3), which absorbs AVIF noise and gives the
 * shallow coastal blend a soft edge. Lake tolerances are tighter: dark forest edges sit close by.
 */
export const WATER_OCEAN_COLOR = [27, 55, 92] as const;
export const WATER_OCEAN_TOLERANCE = { inner: 0.05, outer: 0.12 } as const;
/**
 * Inland water paints, each a chain of stored colours (a texel matches by its distance to the
 * nearest link). The dark-green lakes run from the rivers' greener (6,28,15) through the shore's
 * (2,22,16) to the bluer deep middle (2,21,30); the teal quarry ponds run from (2,32,40) in the
 * core to (8,46,48) at the rim. Checked over every z5 tile: no pond is left with an unshaded
 * middle or rim, and nothing on land matches.
 */
export const WATER_LAKE_PAINTS = [
  [
    [6, 28, 15],
    [2, 22, 16],
    [2, 21, 30],
  ],
  [
    [2, 32, 40],
    [8, 46, 48],
  ],
] as const;
/** Tight: the dark rows of the solar farm, (8,16,16), sit 0.033 from the lake line. */
export const WATER_LAKE_TOLERANCE = { inner: 0.015, outer: 0.035 } as const;
/**
 * Areas (game cm, the x/y of `gameCoordToWorld`) where nothing is water whatever its paint: places
 * painted in colours that match a water paint. The Dragstrip's dark asphalt and blue trim do.
 */
export const WATER_EXCLUDED_AREAS = [
  { name: 'Dragstrip', minX: 344_700, maxX: 434_800, minY: 1_106_000, maxY: 1_137_000 },
] as const;
/** Water's normal is straight up once its mask reaches this (blending from 0): any trace of water
 * is a flat surface. */
export const WATER_FLAT_NORMAL_BY = 0.1;
/** Water roughness: the sun glint is the standard specular at this roughness. */
export const WATER_ROUGHNESS = 0.2;
/** The ocean is tinted toward this colour by this much (the look of the old translucent ocean
 * layer over the stored navy); lakes keep their own colour. */
export const WATER_OCEAN_TINT = 0x2f7fa8;
export const WATER_OCEAN_TINT_STRENGTH = 0.35;
/** Sky reflected by water (emissive, linear-working colour), scaled by Schlick fresnel from
 * `WATER_FRESNEL_F0` (real water's) straight down to 1 at grazing angles: dark water from above
 * keeps its paint, and brightens toward the horizon. */
export const WATER_SKY_COLOR = 0x8fb8e0;
export const WATER_FRESNEL_F0 = 0.02;
export const WATER_SKY_STRENGTH = 0.8;
/** Duration of the 3D -> 2D camera reset and of the canvas cross-fade (ms). */
export const SWITCH_GLIDE_S = 0.6;
export const MAP_FADE_MS = 250;

/**
 * Time of day the 3D map is lit at, as milliseconds since local midnight
 * (1 h = 3 600 000 ms). The sun's azimuth/elevation are derived from it by
 * `motorTownSun()` in `sun.ts`, which reproduces the game's frozen solar arc —
 * change this one number to relight the map.
 *
 * 08:00 = 28 800 000 · 14:00 = 50 400 000 · 16:00 = 57 600 000
 */
export const TIME_OF_DAY_MS = 57_600_000;
export const SUN_DISTANCE = 20000;
export const TILE_UPDATE_INTERVAL_MS = 150;

// ---- house models up close (houseModels.ts, both views) ----

/** A house's buildings load and replace its dot once the camera is this close to the plot. */
export const HOUSE_MODEL_SHOW_DISTANCE_M = 350;
/** ...and go again past this (hysteresis, so a house on the edge does not flicker). */
export const HOUSE_MODEL_HIDE_DISTANCE_M = 420;
/** 2D: houses show from this view zoom (~0.67 m per CSS px: a 30 m plot is ~45 px)... */
export const HOUSE_MODEL_FLAT_MIN_ZOOM = 7;
/** ...and go again below this one (hysteresis). */
export const HOUSE_MODEL_FLAT_HIDE_ZOOM = 6.75;
/** 2D draw order: over the roads (0.1-0.13), under delivery lines (0.5) and dots (1+). */
export const HOUSE_MODEL_FLAT_RENDER_ORDER = 0.3;
/** 2D: the ambient light the houses are lit by (the only light of their own scene, see houseModels.ts).
 * Lambert reflects ambient irradiance × albedo / π, so π shows the bare texture; above it brightens. */
export const HOUSE_FLAT_AMBIENT_INTENSITY = Math.PI * 1.4;
/** 2D: side of a z5 colour tile in texels; the houses are drawn at one pixel per texel. */
export const HOUSE_FLAT_TILE_PX = 256;
/** 2D: MSAA samples for the house texture, so its edges blend like the tiles' downsampled ones. */
export const HOUSE_FLAT_SAMPLES = 4;
/** 2D: largest house texture side; a spread of houses wider than this (~5.5 km) is not drawn. */
export const HOUSE_FLAT_MAX_TEXTURE_PX = 2048;
/** At most this many houses are drawn at once, nearest first (GPU memory, shadow box size). */
export const HOUSE_MODEL_MAX_SHOWN = 12;
/** Shadow map side for the house shadows; the box is fitted to the houses on show. */
export const HOUSE_SHADOW_MAP_SIZE = 2048;
/** Pushes shadow lookups off the surface along its normal (acne on walls and terrain). */
export const HOUSE_SHADOW_NORMAL_BIAS = 0.05;
/** Longest shadow the box makes room for beyond the houses, meters (low sun). */
export const HOUSE_SHADOW_MAX_REACH_M = 60;

// ---- track editor overlays (EditorThreeMap) ----

/** Waypoint dots are visible from far away and fade out as the camera closes in, like an
 * in-game waypoint; the gate (semi-transparent face + opaque edges) fades in over the
 * same range (fully drawn inside GATE_FADE_NEAR_M, gone beyond GATE_FADE_FAR_M). */
export const GATE_FADE_NEAR_M = 250;
export const GATE_FADE_FAR_M = 1200;
/** Opacity of the gate box faces at zero distance (the 12-edge frame is opaque). */
export const GATE_FACE_OPACITY = 0.35;
/** X-ray pass (drawn only where terrain/props occlude the gate): the face and edge
 * frame render at these reduced opacities, like the game's see-through players. */
export const GATE_XRAY_FACE_OPACITY = 0.1;
export const GATE_XRAY_EDGE_OPACITY = 0.3;
/** The waypoint connector renders as a flat ribbon this many meters wide (a plain
 * GL line is always 1px). In front of terrain it draws at TRACK_LINE_OPACITY; occluded
 * segments get an x-ray pass at TRACK_LINE_XRAY_OPACITY instead of vanishing. */
export const TRACK_LINE_WIDTH_M = 5;
export const TRACK_LINE_OPACITY = 0.2;
export const TRACK_LINE_XRAY_OPACITY = 0.08;
/** The track editor's 3D view lets you zoom closer than the main map (gates are ~1 m). */
export const TRACK_EDITOR_MIN_DISTANCE_M = 2;
/** Screen-space (CSS px) half-width of the gate pick area, measured across the gate. */
export const TRACK_GATE_PICK_RADIUS_PX = 14;

// ---- ground overlays (area labels) ----

/** Overlay meshes drape this far above the sampled ground so they never z-fight it. */
export const OVERLAY_GROUND_OFFSET_M = 2;

/** Area names appear by hierarchy as the map zooms in: zones always, LargeArea/RaceTrack
 * from cover zoom 3, SmallArea/unnamed only from cover zoom 4 (OL's areaNameTiers). */
export const AREA_NAME_TIERS: { minCoverZ: number; flags: Record<string, boolean> }[] = [
  { minCoverZ: 0, flags: { Zone: true } },
  { minCoverZ: 3, flags: { LargeArea: true, RaceTrack: true } },
  { minCoverZ: 4, flags: { SmallArea: true, '': true } },
];
/** Faint on purpose: the names cover most of the map, they should not compete with POIs. */
export const AREA_NAME_TEXT_OPACITY = 0.6;
export const AREA_NAME_STROKE_OPACITY = 0.4;

// ---- road network (roads.ts, worldLines.ts) ----

/** Roads lie right on the ground, under every other overlay: its five passes take 0.1..0.14. */
export const ROAD_RENDER_ORDER = 0.1;
/** Narrowest drawn width per road family, CSS px: the zoomed-out hairline of the game's map. */
export const ROAD_MIN_WIDTH_CSS = { unpaved: 1.5, paved: 2, track: 2.5 } as const;
/** Like the game's map, roads let the ground show through; race courses read a little stronger. */
export const ROAD_OPACITY = { road: 0.7, track: 0.85 } as const;
/**
 * The ground a 3D road is tuned against, as an sRGB-encoded grey: the 3D scene blends in linear
 * light, where a pale road at the 2D alpha reads far more opaque than on the 2D canvas (which
 * blends encoded values), so 3D alphas are rescaled to give the 2D result over this ground.
 */
export const ROAD_GROUND_REFERENCE_SRGB = 0.35;
/** Lift above the road spline so the line clears the terrain mesh it was flattened into. */
export const ROAD_GROUND_OFFSET_M = 0.5;
/** 3D depth pull toward the camera: a fixed amount plus a share of the distance, so a road wins
 * the depth test against coarse LOD terrain far away while hills still hide what is behind them. */
export const ROAD_DEPTH_BIAS = { meters: 2, perMeter: 0.004 } as const;
/**
 * Extra pull per rank up the road stack (track over paved over gravel over dirt over mud): where
 * roads lie at one height, as at a junction, the higher one is nearer by this and wins the depth
 * prepass. Enough to beat the spline-height noise between two roads seen at a grazing angle; a
 * lower road truly in front by more still hides the higher one.
 */
export const ROAD_DEPTH_RANK_STEP = { meters: 0.3, perMeter: 0.001 } as const;
/** 3D: the roads' depth-only prepass, before every road pass's colour (`ROAD_RENDER_ORDER`). */
export const ROAD_DEPTH_PREPASS_RENDER_ORDER = 0.095;
/**
/**
 * 3D roads are solid slabs (`WorldLinesOptions.box`): the ribbon at the spline, a top face above it
 * and walls between, `height` drawn half-widths of a reference road tall - the typical 7 m road,
 * clamped to the paved hairline far away. One height for every road, so where roads meet their
 * tops are flush (sized by each road's own width, a 7 m dirt road ran into the wall of an 18 m
 * highway half as tall again). The drawn half-width grows with distance once clamped, as the
 * terrain LOD gets coarser, so the slab rises over coarse ground far away and stays low up close.
 * Taller reads as a raised wall.
 */
export const ROAD_BOX = { height: 0.6, halfWidthM: 3.5, minWidthCss: 2 } as const;
/**
 * Road quadtree levels, root first (`roadLod.ts`): each keeps the network to `toleranceM` of the
 * source spline (the last is the source itself) in a grid of `cellsPerSide` squared cells over
 * the network's bounds. The grid refines every other level, so a view draws a few meshes per pass.
 */
export const ROAD_LOD_LEVELS = [
  { toleranceM: 8, cellsPerSide: 1 },
  { toleranceM: 4, cellsPerSide: 2 },
  { toleranceM: 2, cellsPerSide: 2 },
  { toleranceM: 1, cellsPerSide: 4 },
  { toleranceM: 0, cellsPerSide: 4 },
] as const;
/** How far a simplified road may stray on screen, CSS px: a level is used once its tolerance
 * covers no more than this at the cell. */
export const ROAD_LOD_TOLERANCE_PX = 0.5;
/**
 * Which road renderer draws the network: `sdf` (`sdfRoads.ts`, no geometry - the fragment stage
 * finds the road from the segments), `mesh` (`roads.ts` + `worldLines.ts`, ribbons and slabs), or
 * `auto`: the mesh on phones and tablets, the SDF elsewhere. On an Android phone (WebGL2) the SDF
 * pass cost 1.5-2.4x the mesh's GPU time in 2D and 1.6-3x in 3D, where its depth copy and
 * fullscreen march dominate. `?roads=mesh` / `?roads=sdf` on the page URL overrides it.
 */
export const ROAD_RENDERER: 'sdf' | 'mesh' | 'auto' = 'auto';
/**
 * The SDF road pass (`sdfRoadData.ts`, `sdfRoads.ts`). `levels`: coarse to fine, each the network
 * simplified to `toleranceM`, with a grid whose cells are `cellReaches` times the level's typical
 * reach (no smaller than `minCellSizeM`) - a pixel picks the coarsest level within
 * `ROAD_LOD_TOLERANCE_PX` and tests the segments the one cell under it lists. 2D uses `flat`'s
 * finer cells: it never reads the dense cell table, so only the segment copies grow. 3D keeps
 * coarser cells so its table (16 bytes a cell, empty ones included) stays a few MB.
 * `maxMetersPerPx`: the coarsest pixel the hairline is sized for (about the whole map at 2D zoom
 * 0); farther out it thins. `blockCells`: cells per side of a bounding block the 3D ray skips in
 * one step. `maxCellsPerRay`: the most blocks and cells a 3D ray visits, front to back.
 * `maxFootprintStretch`: 3D, the most a pixel's ground footprint stretches along the view at grazing
 * angles (1 / sin elevation) for anti-aliasing; more smears roads near the horizon.
 * `tieMeters` + `tiePerMeter` x distance: hits of one pass this close are one surface (coverage merges).
 */
export const ROAD_SDF = {
  levels: [
    { toleranceM: 32 },
    { toleranceM: 16 },
    { toleranceM: 8 },
    { toleranceM: 4 },
    { toleranceM: 2 },
    { toleranceM: 1 },
    { toleranceM: 0 },
  ],
  maxMetersPerPx: 172,
  cellReaches: 4,
  minCellSizeM: 24,
  flat: { cellReaches: 2, minCellSizeM: 8 },
  blockCells: 8,
  maxCellsPerRay: 48,
  maxFootprintStretch: 6,
  tieMeters: 0.25,
  tiePerMeter: 0.0005,
} as const;

// ---- vector overlays (ports of OL's area-bound, shortcut-zone and delivery-line layers) ----

/** Draw order, bottom to top, matching OL's layer array: delivery lines under the dots (1.0+),
 * shortcut zones over them, then labels (2), the picker (2.1), area bounds and area names. */
export const DELIVERY_LINE_RENDER_ORDER = 0.5;
export const SHORTCUT_ZONE_RENDER_ORDER = 1.5;
export const AREA_BOUND_RENDER_ORDER = 2.15;

/** Debug area outlines: translucent fill over a 1px solid outline of the same colour. */
export const AREA_BOUND_FILL_OPACITY = 0.15;
export const AREA_BOUND_STROKE_WIDTH_CSS = 1;

/** Shortcut zones: faint red fill, 2px red dashed outline [4,6], 8px name (0.5rem). */
export const SHORTCUT_ZONE_FILL_OPACITY = 0.12;
export const SHORTCUT_ZONE_STROKE_WIDTH_CSS = 2;
export const SHORTCUT_ZONE_DASH_CSS = { dashCss: 4, gapCss: 6 };
export const SHORTCUT_ZONE_LABEL_SIZE_CSS = 8;

/** Delivery lines: dash geometry and travel speed are screen pixels, so the flow reads the
 * same at any zoom. Lines run origin -> destination and the pattern walks downstream. */
export const DELIVERY_FLOW_DASH_WIDTH = 2;
export const DELIVERY_FLOW_DASH_LENGTH = 6;
export const DELIVERY_FLOW_DASH_GAP = 4;
export const DELIVERY_FLOW_DASH_SPEED = 6;
export const DELIVERY_LINE_OPACITY = 0.75;

/** Per-state color overrides for a dot - OL switches fill (lighter on hover, darker when
 * selected) and stroke (white when selected, except job dots) off the `hover`/`selected`
 * feature attributes. Absent fields fall back to the base dot. */
export interface PoiDotStateOverride {
  fill?: string;
  stroke?: string;
}

/** How a POI dot renders - maps directly from the OL map's circle style. */
export interface PoiDotStyle {
  /** Dot fill color. */
  fill: string;
  /** Dot outline color. */
  stroke: string;
  /** Dot diameter in CSS px (OL circle radius * 2). */
  diameterPx: number;
  /** Outline thickness in CSS px (OL circle-stroke-width). */
  strokeWidth?: number;
  /** Hover colors (OL's `hover` attribute switch). */
  hover?: PoiDotStateOverride;
  /** Selected colors (OL's `selected` attribute switch). */
  selected?: PoiDotStateOverride;
}

/** Label styling for a POI type, matching OL's label styles:
 * - sizeCss: on-screen text height in px (OL font: 0.5rem=8, 0.6rem=10, 0.75rem=12)
 */
export interface PoiLabelConfig {
  sizeCss: number;
  /** Distance from the dot to the glyph centre, in px (OL's text `offsetY`, sign dropped). */
  offsetCss: number;
}

/** Everything a POI type renders with - the single source of truth for the 3D map. */
export interface PoiTypeConfig {
  dot: PoiDotStyle;
  label: PoiLabelConfig;
}

/** olRadius * 2 - OL's circle-radius is a CSS px radius. */
const dotSize = (olRadius: number) => olRadius * 2;

export const POI_CONFIG: Record<number, PoiTypeConfig> = {
  // Delivery - no text label in OL
  0: {
    dot: {
      fill: colorYellow500,
      stroke: colorYellow950,
      diameterPx: dotSize(6),
      hover: { fill: colorYellow300 },
      selected: { fill: colorYellow600, stroke: colorWhite },
    },
    label: { sizeCss: 0, offsetCss: 0 },
  },
  // House - 600 0.6rem, offset -12
  1: {
    dot: {
      fill: colorCyan500,
      stroke: colorCyan950,
      diameterPx: dotSize(6),
      hover: { fill: colorCyan300 },
      selected: { fill: colorCyan600, stroke: colorWhite },
    },
    label: { sizeCss: 10, offsetCss: 12 },
  },
  // Player - 600 0.75rem, offset -12
  2: {
    dot: {
      fill: colorEmerald400,
      stroke: colorEmerald950,
      diameterPx: dotSize(4),
      hover: { fill: colorEmerald200 },
      selected: { fill: colorEmerald500, stroke: colorWhite },
    },
    label: { sizeCss: 12, offsetCss: 12 },
  },
  // Pin - 600 0.75rem, offset -14
  3: {
    dot: {
      fill: colorRed400,
      stroke: colorRed950,
      diameterPx: dotSize(5),
      hover: { fill: colorRed200 },
      selected: { fill: colorRed500, stroke: colorWhite },
    },
    label: { sizeCss: 12, offsetCss: 14 },
  },
  // Teleport - 600 0.5rem, offset -12; OL's teleport style has no selected switch
  4: {
    dot: {
      fill: colorViolet400,
      stroke: colorViolet950,
      diameterPx: dotSize(5),
      hover: { fill: colorViolet200 },
    },
    label: { sizeCss: 8, offsetCss: 12 },
  },
};

/** Delivery-point variants, mirroring the OL delivery layer:
 * - RESIDENT: amber, one radius smaller (min zoom 5)
 * - JOB_SOURCE (jobs=1): orange fill, green stroke, thicker outline
 * - JOB_DEST (jobs=2): orange fill, blue stroke, thicker outline */
export const POI_DELIVERY_RESIDENT: PoiDotStyle = {
  fill: colorAmber300,
  stroke: colorAmber950,
  diameterPx: dotSize(5),
  hover: { fill: colorAmber200 },
  selected: { fill: colorAmber400, stroke: colorWhite },
};
export const POI_DELIVERY_JOB_SOURCE: PoiDotStyle = {
  fill: colorOrange500,
  stroke: colorGreen600,
  diameterPx: dotSize(6),
  strokeWidth: 2,
  hover: { fill: colorOrange300 },
  selected: { fill: colorOrange600, stroke: colorGreen500 },
};
export const POI_DELIVERY_JOB_DEST: PoiDotStyle = {
  fill: colorOrange500,
  stroke: colorBlue600,
  diameterPx: dotSize(6),
  strokeWidth: 2,
  hover: { fill: colorOrange300 },
  selected: { fill: colorOrange600, stroke: colorBlue500 },
};

/** The coordinate picker's pointer: a white dot that reads on any map colour (OL's `pickLayer`
 * circle: radius 6, 2px dark stroke, zIndex 10 - above dots and POI labels). */
export const POI_PICK_MARKER: PoiDotStyle = {
  fill: colorWhite,
  stroke: colorGray950,
  diameterPx: dotSize(6),
  strokeWidth: 2,
};
export const PICK_MARKER_RENDER_ORDER = 2.1;
/** Area names draw above the picker, like OL's layer order (picker, bounds, then area names). */
export const AREA_LABEL_RENDER_ORDER = 2.2;

/** Vacant house variant, mirroring the OL house layer's `vacant` switch (the POI menu's
 * vacant-only dot color). */
export const POI_HOUSE_VACANT: PoiDotStyle = {
  fill: colorCyan300,
  stroke: colorCyan950,
  diameterPx: dotSize(6),
  hover: { fill: colorCyan200 },
  selected: { fill: colorCyan400, stroke: colorWhite },
};

/** House whose depot is nearly out of stock - the OL house layer's red outline
 * (`severe` attribute) at the same thickness. */
export const POI_HOUSE_SEVERE: PoiDotStyle = {
  fill: colorCyan500,
  stroke: colorRed500,
  diameterPx: dotSize(6),
  strokeWidth: 2,
  hover: { fill: colorCyan300 },
  selected: { fill: colorCyan600, stroke: colorWhite },
};

/** Debug "tile level" tint, indexed by the zoom of the data a patch draws (z0 unused). */
export const TILE_LEVEL_COLORS: readonly number[] = [
  0xffffff, 0xff4d4d, 0xff9f40, 0xffe14d, 0x5ce65c, 0x4da6ff,
];
/** A patch that stands in for its own tile (a crop of a coarser ancestor) is this much darker. */
export const TILE_LEVEL_CROP_DARKEN = 0.45;
