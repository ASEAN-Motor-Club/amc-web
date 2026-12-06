import * as THREE from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import { attribute, cameraProjectionMatrix, cameraViewMatrix, varying, vec4 } from 'three/tsl';
import { addDrape, prismIndices } from './drape.ts';
import type { GroundHeights } from './groundHeights.ts';
import { colorComponents, makeColor } from './poi.ts';
import {
  roundsForMaxEdge,
  subdivide,
  subdividePolyline,
  triangulate,
  type Triangulation,
  type XZ,
} from './polygons.ts';
import { createScreenLines, type ScreenLines } from './screenLines.ts';

/** Straight-alpha colour for vertex/instance attributes: linear light in a normal scene,
 * sRGB-encoded numbers in a display-referred one (see `colorComponents`). */
export type Rgba = [r: number, g: number, b: number, a: number];

/** A css/oklch colour string plus an alpha as the rgba the GPU buffers want. */
export function rgba(color: string, alpha: number, displayReferred: boolean): Rgba {
  const [r, g, b] = colorComponents(makeColor(color), displayReferred);
  return [r, g, b, alpha];
}

export interface PolygonSpec {
  /** Outer ring in world XZ meters (closing point optional). */
  ring: XZ[];
  fill: Rgba;
  stroke: Rgba;
}

export interface PolygonLayerOptions {
  scene: THREE.Scene;
  groundHeights: GroundHeights;
  /** Draw order of the fill; the stroke draws just above it. */
  renderOrder: number;
  strokeWidthCss: number;
  dash?: { dashCss: number; gapCss: number };
  /** Device px per CSS px, re-read through `setDpr`. */
  dpr: number;
  /** Called after any change to what the layer draws (the scene renders on demand). */
  invalidate: () => void;
}

export interface PolygonLayer {
  /** Replaces every polygon; geometry builds as ground data arrives (see `update`). */
  setPolygons: (specs: PolygonSpec[]) => void;
  setVisible: (visible: boolean) => void;
  /** Flat layers sit at y=0 (orthographic 2D); otherwise they drape over the terrain. */
  setFlat: (flat: boolean) => void;
  /** Builds the polygons whose ground tiles have arrived. Cheap when nothing is pending. */
  update: () => void;
  setDpr: (dpr: number) => void;
  /** Keeps the dashed outline continuous across its segments (call once per rendered frame). */
  syncDashPhase: ScreenLines['syncDashPhase'];
  dispose: () => void;
}

/** No fill/stroke segment is longer than this, so the layer can follow the terrain. */
const MAX_EDGE_M = 300;
/** Cap on triangle subdivision rounds (4^rounds triangles per source triangle). */
const MAX_ROUNDS = 3;
/** Ground-height fetches allowed per polygon (bounds how many tiles one feature pulls in). */
const MAX_TILES_PER_POLYGON = 4;
/** Overlays sit this far above the sampled ground (the same as area labels) - purely cosmetic
 * with depth testing off, but keeps a draped layer above terrain when a camera tilts. */
const GROUND_OFFSET_M = 2;
/** 3D: the draped volume reaches this far past the lowest and highest ground sampled under a
 * polygon, so peaks and dips between samples are painted too. */
const DRAPE_MARGIN_M = 150;
/** 3D: the outline is sampled this densely, so it follows the ground between the ring's corners. */
const OUTLINE_EDGE_M = 20;
/** 3D: the outline wins the depth test against ground up to this far in front of its samples (a
 * fixed amount plus a share of the camera distance, for coarser LOD far away); hills hide it. */
const OUTLINE_DEPTH_PULL = { meters: 8, perMeter: 0.01 } as const;

interface Entry {
  spec: PolygonSpec;
  fill: Triangulation;
  /** Stroke path: the ring closed back on its first point, split into short segments. */
  path: XZ[];
  /** Ground heights for fill points / path points; undefined until sampled. */
  fillY?: Float32Array;
  pathY?: Float32Array;
  /** 3D outline: the closed ring split finely, and its ground heights once sampled. */
  outline: XZ[];
  outlineY?: Float32Array;
  /** Sampling zoom, chosen once from the polygon's bounding box. */
  zoom: number;
}

export function createPolygonLayer(options: PolygonLayerOptions): PolygonLayer {
  const { scene, groundHeights, invalidate } = options;
  const group = new THREE.Group();
  group.visible = true;
  scene.add(group);

  const fillMaterial = new MeshBasicNodeMaterial({
    vertexColors: true,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    side: THREE.DoubleSide,
    fog: false,
  });
  const fillMesh = new THREE.Mesh(new THREE.BufferGeometry(), fillMaterial);
  fillMesh.renderOrder = options.renderOrder;
  fillMesh.frustumCulled = false;
  group.add(fillMesh);

  // ---- 3D: fill and outline painted onto the terrain inside volumes (drape.ts)
  const drape = new THREE.Group();
  group.add(drape);
  const drapeFillGeometry = new THREE.BufferGeometry();
  const drapeFillMaterials = addDrape(drape, {
    geometry: drapeFillGeometry,
    vertexNode: cameraProjectionMatrix
      .mul(cameraViewMatrix)
      .mul(vec4(attribute<'vec3'>('position'), 1)),
    colorNode: varying(attribute<'vec4'>('color')),
    renderOrder: options.renderOrder,
    step: 0.0001,
    mark: 0x10,
  });

  const strokeOptions = {
    renderOrder: options.renderOrder + 0.001,
    widthCss: options.strokeWidthCss,
    dpr: options.dpr,
    dash: options.dash,
  };
  const stroke: ScreenLines = createScreenLines(strokeOptions);
  group.add(stroke.mesh);
  // 3D: the very same screen-space line as 2D, laid on the ground and depth-tested against it.
  const groundStroke: ScreenLines = createScreenLines({
    ...strokeOptions,
    depthPull: OUTLINE_DEPTH_PULL,
  });
  group.add(groundStroke.mesh);

  /** The flat 2D layer, or the draped 3D one. */
  function applyMode(): void {
    fillMesh.visible = flat;
    stroke.mesh.visible = flat;
    drape.visible = !flat;
    groundStroke.mesh.visible = !flat;
  }

  let entries: Entry[] = [];
  let flat = false;
  /** True while polygons are still waiting for ground tiles (or were just replaced). */
  let stale = false;
  /** Entries or the flat/drape mode changed: the merged buffers must be rebuilt. */
  let rebuildNeeded = false;
  let builtReady = -1;
  applyMode();

  function prepare(spec: PolygonSpec): Entry {
    const base = triangulate(spec.ring);
    const fill = subdivide(base, roundsForMaxEdge(base, MAX_EDGE_M, MAX_ROUNDS));
    const path = subdividePolyline(spec.ring, MAX_EDGE_M, true);
    let minX = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxZ = -Infinity;
    for (const [x, z] of spec.ring) {
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minZ = Math.min(minZ, z);
      maxZ = Math.max(maxZ, z);
    }
    return {
      spec,
      fill,
      path,
      outline: subdividePolyline(spec.ring, OUTLINE_EDGE_M, true),
      zoom: groundHeights.zoomForBox(minX, minZ, maxX, maxZ, MAX_TILES_PER_POLYGON),
    };
  }

  function heightsReady(entry: Entry): boolean {
    if (flat) return true;
    // sampleMany() kicks the fetch for a missing tile and returns null: retry on a later update().
    entry.fillY ??=
      groundHeights.sampleMany(entry.fill.points, entry.zoom, GROUND_OFFSET_M) ?? undefined;
    if (!entry.fillY) return false;
    entry.pathY ??= groundHeights.sampleMany(entry.path, entry.zoom, GROUND_OFFSET_M) ?? undefined;
    if (!entry.pathY) return false;
    entry.outlineY ??= groundHeights.sampleMany(entry.outline, entry.zoom) ?? undefined;
    return entry.outlineY !== undefined;
  }

  /** Concatenates every ready entry into the fill geometry and the stroke segments. */
  function rebuild(): void {
    let vertexCount = 0;
    let indexCount = 0;
    let segmentCount = 0;
    const ready = entries.filter(heightsReady);
    for (const e of ready) {
      vertexCount += e.fill.points.length;
      indexCount += e.fill.indices.length;
      segmentCount += Math.max(e.path.length - 1, 0);
    }
    const positions = new Float32Array(vertexCount * 3);
    const colors = new Float32Array(vertexCount * 4);
    const indices = new Uint32Array(indexCount);
    const starts = new Float32Array(segmentCount * 3);
    const ends = new Float32Array(segmentCount * 3);
    const segColors = new Float32Array(segmentCount * 4);
    const distances = new Float32Array(segmentCount);

    let v = 0;
    let i = 0;
    let s = 0;
    for (const e of ready) {
      const base = v;
      for (let k = 0; k < e.fill.points.length; k++, v++) {
        positions.set(
          [e.fill.points[k][0], flat ? 0 : (e.fillY?.[k] ?? 0), e.fill.points[k][1]],
          v * 3,
        );
        colors.set(e.spec.fill, v * 4);
      }
      for (const index of e.fill.indices) indices[i++] = base + index;
      let travelled = 0;
      for (let k = 0; k + 1 < e.path.length; k++, s++) {
        const [ax, az] = e.path[k];
        const [bx, bz] = e.path[k + 1];
        starts.set([ax, flat ? 0 : (e.pathY?.[k] ?? 0), az], s * 3);
        ends.set([bx, flat ? 0 : (e.pathY?.[k + 1] ?? 0), bz], s * 3);
        segColors.set(e.spec.stroke, s * 4);
        distances[s] = travelled;
        travelled += Math.hypot(bx - ax, bz - az);
      }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 4));
    geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    fillMesh.geometry.dispose();
    fillMesh.geometry = geometry;
    stroke.setSegments(starts, ends, segColors, distances);
    if (!flat) rebuildDrape(ready);
    // A line set that outgrew its buffers comes back as a new, visible mesh.
    applyMode();
    invalidate();
  }

  /**
   * Each polygon as a prism spanning the ground sampled under it (plus a margin), painted where
   * the rendered terrain passes through; its outline the 2D stroke laid on the sampled ground.
   */
  function rebuildDrape(ready: Entry[]): void {
    const positions: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];
    const starts: number[] = [];
    const ends: number[] = [];
    const segColors: number[] = [];
    const distances: number[] = [];
    for (const e of ready) {
      const base = triangulate(e.spec.ring);
      if (base.indices.length === 0) continue;
      let low = Infinity;
      let high = -Infinity;
      for (const y of [...(e.fillY ?? []), ...(e.pathY ?? [])]) {
        low = Math.min(low, y);
        high = Math.max(high, y);
      }
      low -= DRAPE_MARGIN_M;
      high += DRAPE_MARGIN_M;
      const top: number[] = [];
      const bottom: number[] = [];
      for (const [y, ids] of [
        [high, top],
        [low, bottom],
      ] as const) {
        for (const [x, z] of base.points) {
          ids.push(positions.length / 3);
          positions.push(x, y, z);
          colors.push(...e.spec.fill);
        }
      }
      indices.push(...prismIndices(base.points, base.indices, top, bottom));
      // The outline path already ends on its first point.
      let travelled = 0;
      for (let k = 0; k + 1 < e.outline.length; k++) {
        const [ax, az] = e.outline[k];
        const [bx, bz] = e.outline[k + 1];
        starts.push(ax, e.outlineY?.[k] ?? 0, az);
        ends.push(bx, e.outlineY?.[k + 1] ?? 0, bz);
        segColors.push(...e.spec.stroke);
        distances.push(travelled);
        travelled += Math.hypot(bx - ax, bz - az);
      }
    }
    drapeFillGeometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    drapeFillGeometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 4));
    drapeFillGeometry.setIndex(indices);

    groundStroke.setSegments(
      Float32Array.from(starts),
      Float32Array.from(ends),
      Float32Array.from(segColors),
      Float32Array.from(distances),
    );
  }

  return {
    setPolygons(specs) {
      entries = specs.filter((spec) => spec.ring.length >= 3).map(prepare);
      stale = true;
      rebuildNeeded = true;
    },
    setVisible(visible) {
      group.visible = visible;
      invalidate();
    },
    setFlat(next) {
      if (flat === next) return;
      flat = next;
      applyMode();
      stale = true;
      rebuildNeeded = true;
    },
    update() {
      if (!stale) return;
      const ready = entries.reduce((n, e) => n + (heightsReady(e) ? 1 : 0), 0);
      // Rebuild when something changed or another polygon got its heights; keep polling until all have.
      if (rebuildNeeded || ready !== builtReady) {
        rebuild();
        builtReady = ready;
        rebuildNeeded = false;
      }
      stale = ready < entries.length;
    },
    syncDashPhase(camera, buffer) {
      if (flat) stroke.syncDashPhase(camera, buffer);
      else groundStroke.syncDashPhase(camera, buffer);
    },
    setDpr(next) {
      stroke.setDpr(next);
      groundStroke.setDpr(next);
      invalidate();
    },
    dispose() {
      scene.remove(group);
      fillMesh.geometry.dispose();
      fillMaterial.dispose();
      stroke.dispose();
      drapeFillGeometry.dispose();
      for (const material of drapeFillMaterials) material.dispose();
      groundStroke.dispose();
    },
  };
}
