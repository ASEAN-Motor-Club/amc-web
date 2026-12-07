import * as THREE from 'three';
import type { Road, RoadKind } from '#lib/data/road.ts';
import {
  colorAmber200,
  colorGray300,
  colorStone300,
  colorViolet300,
  colorYellow100,
} from '#lib/tw-var.ts';
import {
  ROAD_DEPTH_BIAS,
  ROAD_DEPTH_RANK_STEP,
  ROAD_DEPTH_PREPASS_RENDER_ORDER,
  ROAD_GROUND_OFFSET_M,
  ROAD_GROUND_REFERENCE_SRGB,
  ROAD_LOD_LEVELS,
  ROAD_LOD_TOLERANCE_PX,
  ROAD_MIN_WIDTH_CSS,
  ROAD_OPACITY,
  ROAD_RENDER_ORDER,
  ROAD_BOX,
} from './constants.ts';
import { gameCoordToWorld } from './coords.ts';
import { makeColor, pxPerWorldUnit } from './poi.ts';
import { rgba, type Rgba } from './polygonLayer.ts';
import type { TilesMeta } from './three-map-types.ts';
import { createRoadLod, type RoadLod } from './roadLod.ts';
import { roadRenderer, type RoadRenderer } from './roadRenderer.ts';
import { createSdfRoadLayer } from './sdfRoads.ts';
import { createRibbonPass, type Polyline } from './worldLines.ts';

export interface RoadLayer {
  setRoads: (roads: Road[]) => void;
  /** Whole layer on/off (the POI toggle). */
  setVisible: (visible: boolean) => void;
  setDpr: (dpr: number) => void;
  /** Picks the cells to draw for this camera; call before every render. */
  update: (camera: THREE.Camera, bufferHeight: number) => void;
  dispose: () => void;
}

const CM_PER_M = 100;

/** Road families, top of the stack first: race courses over tarmac over gravel over dirt over
 * mud and off-road trails. */
const enum Pass {
  Track,
  Paved,
  Gravel,
  Dirt,
  Rough,
}

interface PassStyle {
  kinds: RoadKind[];
  color: (displayReferred: boolean) => Rgba;
  minWidthCss: number;
}

/**
 * The in-game map's road palette: pale grey tarmac, pale yellow dirt, darker trails, and race
 * courses in violet. The AI racing line (`raceline`) is
 * not a road the game draws on its map.
 */
const PASSES: Record<Pass, PassStyle> = {
  [Pass.Track]: {
    kinds: ['track'],
    color: (d) => roadColor(colorViolet300, ROAD_OPACITY.track, d),
    minWidthCss: ROAD_MIN_WIDTH_CSS.track,
  },
  [Pass.Paved]: {
    kinds: ['paved'],
    color: (d) => roadColor(colorGray300, ROAD_OPACITY.road, d),
    minWidthCss: ROAD_MIN_WIDTH_CSS.paved,
  },
  [Pass.Gravel]: {
    kinds: ['gravel'],
    color: (d) => roadColor(colorStone300, ROAD_OPACITY.road, d),
    minWidthCss: ROAD_MIN_WIDTH_CSS.unpaved,
  },
  [Pass.Dirt]: {
    kinds: ['dirt'],
    color: (d) => roadColor(colorYellow100, ROAD_OPACITY.road, d),
    minWidthCss: ROAD_MIN_WIDTH_CSS.unpaved,
  },
  [Pass.Rough]: {
    kinds: ['mud', 'offroad'],
    color: (d) => roadColor(colorAmber200, ROAD_OPACITY.road, d),
    minWidthCss: ROAD_MIN_WIDTH_CSS.unpaved,
  },
};

const srgbDecode = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const srgbEncode = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);

/**
 * The alpha that, blended in linear light over the reference ground, gives what `alpha` gives on
 * the display-referred 2D canvas, matched on luminance. A pale road over darker ground needs less
 * (0.7 becomes about 0.58 for the pale yellow), so 3D roads read as translucent as 2D ones.
 */
export function linearLightAlpha(color: THREE.Color, alpha: number): number {
  const luminance = 0.2126 * color.r + 0.7152 * color.g + 0.0722 * color.b;
  const ground = srgbDecode(ROAD_GROUND_REFERENCE_SRGB);
  if (Math.abs(luminance - ground) < 1e-3) return alpha;
  const blended = alpha * srgbEncode(luminance) + (1 - alpha) * ROAD_GROUND_REFERENCE_SRGB;
  return Math.min(1, Math.max(0, (srgbDecode(blended) - ground) / (luminance - ground)));
}

/** `rgba`, with the alpha rescaled for the linear-light 3D scene (`linearLightAlpha`). */
function roadColor(color: string, alpha: number, displayReferred: boolean): Rgba {
  const [r, g, b] = rgba(color, alpha, displayReferred);
  return [r, g, b, displayReferred ? alpha : linearLightAlpha(makeColor(color), alpha)];
}

/** Draw order, top of the stack first: each pass only colours pixels no earlier one has. */
const PASS_ORDER = [Pass.Track, Pass.Paved, Pass.Gravel, Pass.Dirt, Pass.Rough] as const;

/** One pass's roads as world-space lines (flat: at y = 0, else lifted off the ground). */
function passLines(
  style: PassStyle,
  roads: Road[],
  meta: TilesMeta,
  flat: boolean,
  displayReferred: boolean,
): Polyline[] {
  const color = style.color(displayReferred);
  return roads
    .filter((road) => style.kinds.includes(road.kind))
    .map((road) => ({
      points: toWorld(road.points, meta, flat),
      color,
      width: road.width / CM_PER_M,
      closed: road.closed,
    }));
}

function toWorld(points: number[], meta: TilesMeta, flat: boolean): Float32Array {
  const out = new Float32Array(points.length);
  for (let i = 0; i < points.length; i += 3) {
    const [x, y, z] = gameCoordToWorld({ x: points[i], y: points[i + 1], z: points[i + 2] }, meta);
    out[i] = x;
    out[i + 1] = flat ? 0 : y + ROAD_GROUND_OFFSET_M;
    out[i + 2] = z;
  }
  return out;
}

interface RoadLayerOptions {
  scene: THREE.Scene;
  meta: TilesMeta;
  dpr: number;
  /** Buffer colours are sRGB-encoded numbers (the 2D scene) rather than linear light. */
  displayReferred: boolean;
  /** The flat 2D view: everything at y=0, no depth test. */
  flat: boolean;
  invalidate: () => void;
  /** Which renderer draws the roads; default `ROAD_RENDERER` or `?roads=` (benchmarks pin it). */
  renderer?: RoadRenderer;
}

/** The road layer, whichever renderer draws it, with a switch between the two (the debug toggle). */
export interface SwitchableRoadLayer extends RoadLayer {
  readonly renderer: RoadRenderer;
  /** Rebuilds the layer with the other renderer, keeping its roads, visibility and DPR. */
  setRenderer: (renderer: RoadRenderer) => void;
}

/**
 * The road network over the map (`createRendererLayer`), drawn by the SDF pass or the mesh; the
 * renderer can be swapped at run time, which rebuilds the layer from the last roads it was given.
 */
export function createRoadLayer(options: RoadLayerOptions): SwitchableRoadLayer {
  let renderer = options.renderer ?? roadRenderer();
  let dpr = options.dpr;
  let visible = true;
  let roads: Road[] | null = null;
  let layer = createRendererLayer({ ...options, renderer });
  return {
    get renderer() {
      return renderer;
    },
    setRenderer(next) {
      if (next === renderer) return;
      renderer = next;
      layer.dispose();
      layer = createRendererLayer({ ...options, dpr, renderer });
      layer.setVisible(visible);
      if (roads) layer.setRoads(roads);
      options.invalidate();
    },
    setRoads(next) {
      roads = next;
      layer.setRoads(next);
    },
    setVisible(next) {
      visible = next;
      layer.setVisible(next);
    },
    setDpr(next) {
      dpr = next;
      layer.setDpr(next);
    },
    update: (camera, bufferHeight) => layer.update(camera, bufferHeight),
    dispose: () => layer.dispose(),
  };
}

/**
 * The road network over the map, drawn the way the game's own map does: every road a ribbon swept
 * along its spline at its real width, never thinner than a hairline (`worldLines.ts`). In 3D the
 * ribbons lie at the spline heights the game placed them at and are depth-tested against the
 * terrain, and occlude each other by depth through a depth-only prepass (a road in front of
 * another's wall shows its whole slab); in 2D they lie flat. Translucent like the game's, yet every pixel shows one road only:
 * the passes draw top of the stack first and share one stencil mark, so a pixel any road has
 * coloured is never blended again - a lower road never shows through a higher one at a junction,
 * and crossings and folds never darken.
 *
 * The roads sit in a quadtree (`roadLod.ts`): each frame draws only the cells in view, each
 * simplified no further than `ROAD_LOD_TOLERANCE_PX` on screen, one mesh per cell and pass built
 * the first time it is needed.
 */
function createRendererLayer(options: RoadLayerOptions & { renderer: RoadRenderer }): RoadLayer {
  const { scene, meta, displayReferred, flat, invalidate } = options;
  if (options.renderer === 'sdf') {
    return createSdfRoadLayer({
      scene,
      dpr: options.dpr,
      displayReferred,
      flat,
      invalidate,
      styles: (d) =>
        PASS_ORDER.map((pass) => ({
          color: PASSES[pass].color(d),
          minWidthCss: PASSES[pass].minWidthCss,
        })),
      lines: (roads) =>
        PASS_ORDER.map((pass) => passLines(PASSES[pass], roads, meta, flat, displayReferred)),
    });
  }
  let dpr = options.dpr;
  const box = flat ? undefined : ROAD_BOX;
  const passes = PASS_ORDER.map((pass, i) => ({
    style: PASSES[pass],
    ribbon: createRibbonPass({
      renderOrder: ROAD_RENDER_ORDER + i * 0.01,
      dpr,
      minWidthCss: PASSES[pass].minWidthCss,
      depthTest: !flat,
      // Higher in the stack, nearer: where roads lie at one height the higher one wins by depth.
      depthBias: {
        meters: ROAD_DEPTH_BIAS.meters + (PASS_ORDER.length - 1 - i) * ROAD_DEPTH_RANK_STEP.meters,
        perMeter:
          ROAD_DEPTH_BIAS.perMeter + (PASS_ORDER.length - 1 - i) * ROAD_DEPTH_RANK_STEP.perMeter,
      },
      depthPrepass: flat ? undefined : { renderOrder: ROAD_DEPTH_PREPASS_RENDER_ORDER },
      box,
      // One mark for every pass: drawn top first, a lower pass skips what a higher one covered.
      stencilBit: 0,
    }),
  }));
  const group = new THREE.Group();
  scene.add(group);
  let lod: RoadLod | undefined;
  /** Built meshes per cell key, one per pass that has lines there; kept once built. */
  const meshes = new Map<string, THREE.Mesh[]>();
  let shown: string[] = [];
  let widestHalfM = 0;
  const widestMinCss = Math.max(...passes.map(({ style }) => style.minWidthCss));
  // The slab's reference road is no wider than the widest drawn one, so its top lifts by no more.
  const topLift = 1 + (box?.height ?? 0);

  function clearMeshes(): void {
    for (const list of meshes.values()) {
      for (const mesh of list) group.remove(mesh);
      // A mesh and its depth twin share one geometry.
      for (const geometry of new Set(list.map((mesh) => mesh.geometry))) geometry.dispose();
    }
    meshes.clear();
    shown = [];
  }

  function meshesFor(key: string): THREE.Mesh[] {
    let list = meshes.get(key);
    const cell = lod?.cells.get(key);
    if (!list && cell) {
      list = passes.flatMap(({ ribbon }, p) => ribbon.createMesh(cell.passes[p]));
      for (const mesh of list) {
        mesh.visible = false;
        group.add(mesh);
      }
      meshes.set(key, list);
    }
    return list ?? [];
  }

  const _frustum = new THREE.Frustum();
  const _viewProj = new THREE.Matrix4();
  const _cameraPosition = new THREE.Vector3();

  return {
    setRoads(roads) {
      clearMeshes();
      const lines = passes.map(({ style }) => passLines(style, roads, meta, flat, displayReferred));
      widestHalfM = Math.max(0, ...lines.flat().map((line) => line.width / 2));
      lod = createRoadLod(lines, ROAD_LOD_LEVELS);
      invalidate();
    },
    setVisible(visible) {
      group.visible = visible;
      invalidate();
    },
    setDpr(next) {
      dpr = next;
      for (const { ribbon } of passes) ribbon.setDpr(dpr);
      invalidate();
    },
    update(camera, bufferHeight) {
      if (!lod || !group.visible) return;
      _viewProj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      // Same planes as the terrain LOD (`lod.ts`) - only the sides matter here.
      _frustum.setFromProjectionMatrix(_viewProj);
      const keys = lod.select({
        frustum: _frustum,
        cameraPosition: camera.getWorldPosition(_cameraPosition),
        pxPerWorld: pxPerWorldUnit(camera, bufferHeight),
        perspective: camera instanceof THREE.PerspectiveCamera,
        tolerancePx: ROAD_LOD_TOLERANCE_PX * dpr,
        // The widest ribbon (true width, or the hairline far away) and the slab over it.
        reach: (pxPerMeter) =>
          Math.max(widestHalfM, (widestMinCss * dpr) / 2 / pxPerMeter) * topLift,
      });
      for (const key of shown) for (const mesh of meshes.get(key) ?? []) mesh.visible = false;
      for (const key of keys) for (const mesh of meshesFor(key)) mesh.visible = true;
      shown = keys;
    },
    dispose() {
      clearMeshes();
      scene.remove(group);
      for (const { ribbon } of passes) ribbon.dispose();
    },
  };
}
