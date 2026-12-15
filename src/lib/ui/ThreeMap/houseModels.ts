import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { Renderer } from 'three/webgpu';
import type { Vector3 } from '#lib/types/index.ts';
import type { HouseBuildingRotation } from '#lib/api/houseViewer.ts';
import { ueRotatorToThreeQuaternion } from '#lib/components/HouseViewer/coords.ts';
import type { TilesMeta } from './three-map-types.ts';
import { gameCoordToWorld } from './coords.ts';
import {
  HOUSE_MODEL_HIDE_DISTANCE_M,
  HOUSE_MODEL_MAX_SHOWN,
  HOUSE_MODEL_SHOW_DISTANCE_M,
  HOUSE_SHADOW_MAP_SIZE,
  HOUSE_SHADOW_MAX_REACH_M,
  HOUSE_SHADOW_NORMAL_BIAS,
} from './constants.ts';
import type { PoiManager } from './poiManager.ts';
import { getViewCssSize } from './viewRect.ts';

/** One placed building of a house, as the house viewer endpoint gives it. */
export interface HouseModelBuilding {
  /** Unreal world location, cm. */
  location: Vector3;
  rotation: HouseBuildingRotation;
  /** Absolute URL of the building's GLB (glTF space: meters, Y-up). */
  modelUrl: string;
}

/** Fetches a house's buildings; rejects when it has none to show or the request failed. */
export type HouseModelLoader = (id: string) => Promise<HouseModelBuilding[]>;

/** A house that may be drawn: its marker id (the housing key) and plot. */
export interface HouseModelSite {
  id: string;
  /** Plot centre, game cm - the marker's own coordinate. */
  coord: Vector3;
}

export interface HouseModelLayer {
  /** The houses whose markers are on the map; only these can show a model. */
  setHouses: (sites: HouseModelSite[]) => void;
  setLoader: (loader: HouseModelLoader | undefined) => void;
  /** Every tick, camera matrices current: picks the houses near the camera, loads and shows them
   * and fits the shadow. Invalidates when anything it draws changed. */
  update: () => void;
  /** Housing key of the model under canvas CSS px `x`, `y` (y down), if any. */
  pick: (x: number, y: number) => string | undefined;
  dispose: () => void;
}

interface HouseEntry {
  site: HouseModelSite;
  /** Plot centre, world meters. */
  anchor: THREE.Vector3;
  status: 'idle' | 'loading' | 'ready' | 'failed';
  buildings: HouseModelBuilding[];
  /** Clones of the loaded building models; attached to the scene while the house is near. */
  group: THREE.Group;
  /** World-space AABB of every opaque mesh (shadow fit, pick prefilter); empty until a building
   * lands. */
  worldBounds: THREE.Box3;
  near: boolean;
}

const hasModel = (entry: HouseEntry): boolean => !entry.worldBounds.isEmpty();

/**
 * The houses' own buildings, drawn on the 3D map once the camera comes close: each near house's
 * placement is fetched once through the injected loader (the house viewer's endpoint and cache),
 * every distinct GLB is loaded once per scene and cloned per building, at its game position.
 * While a house shows, its dot and label are hidden (`PoiManager.setReplaced`) and the sun casts
 * shadows from a box fitted to the houses on show.
 */
export function createHouseModelLayer({
  scene,
  meta,
  camera,
  renderer,
  sun,
  poiManager,
  invalidate,
}: {
  scene: THREE.Scene;
  meta: TilesMeta;
  camera: THREE.PerspectiveCamera;
  renderer: Renderer;
  sun: THREE.DirectionalLight;
  poiManager: PoiManager;
  invalidate: () => void;
}): HouseModelLayer {
  const root = new THREE.Group();
  root.name = 'houseModels';
  scene.add(root);

  const entries = new Map<string, HouseEntry>();
  let loader: HouseModelLoader | undefined;
  let disposed = false;

  // ---- models: one load per URL for the scene's lifetime; clones share geometry/materials. ----
  const gltfLoader = new GLTFLoader();
  const models = new Map<string, Promise<GLTF>>();
  const loaded: GLTF[] = [];

  function model(url: string): Promise<GLTF> {
    let promise = models.get(url);
    if (!promise) {
      promise = gltfLoader.loadAsync(url).then((gltf) => {
        loaded.push(gltf);
        gltf.scene.traverse((object) => {
          if (!(object instanceof THREE.Mesh)) return;
          // Like the house viewer: translucent helpers (parking bays' interaction boxes) cast none.
          object.castShadow = !(object.material as THREE.Material).transparent;
          object.receiveShadow = true;
        });
        return gltf;
      });
      models.set(url, promise);
    }
    return promise;
  }

  function entryFor(site: HouseModelSite): HouseEntry {
    const [x, y, z] = gameCoordToWorld(site.coord, meta);
    return {
      site,
      anchor: new THREE.Vector3(x, y, z),
      status: 'idle',
      buildings: [],
      group: new THREE.Group(),
      worldBounds: new THREE.Box3(),
      near: false,
    };
  }

  const _box = new THREE.Box3();

  /** World bounds of every opaque mesh of the house. */
  function measure(entry: HouseEntry): void {
    entry.group.updateMatrixWorld(true);
    entry.worldBounds.makeEmpty();
    entry.group.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      // Translucent helpers (parking bays' interaction boxes) are not part of what you see.
      if ((object.material as THREE.Material).transparent) return;
      const geometry = object.geometry as THREE.BufferGeometry;
      if (!geometry.boundingBox) geometry.computeBoundingBox();
      if (!geometry.boundingBox) return;
      _box.copy(geometry.boundingBox).applyMatrix4(object.matrixWorld);
      entry.worldBounds.union(_box);
    });
  }

  function build(entry: HouseEntry): void {
    for (const url of new Set(entry.buildings.map((b) => b.modelUrl))) {
      model(url)
        .then((gltf) => {
          if (disposed) return;
          for (const building of entry.buildings) {
            if (building.modelUrl !== url) continue;
            const instance = gltf.scene.clone();
            const [x, y, z] = gameCoordToWorld(building.location, meta);
            instance.position.set(x, y, z);
            instance.quaternion.copy(ueRotatorToThreeQuaternion(building.rotation));
            entry.group.add(instance);
          }
          measure(entry);
          shadowDirty = true;
          if (entry.group.parent) invalidate();
        })
        .catch(() => {
          // A building without a model stays missing; the rest of the house still shows.
        });
    }
  }

  function load(entry: HouseEntry): void {
    if (!loader) return;
    entry.status = 'loading';
    loader(entry.site.id)
      .then((buildings) => {
        if (disposed) return;
        entry.buildings = buildings;
        entry.status = 'ready';
        build(entry);
      })
      .catch(() => {
        if (disposed) return;
        // Unknown house, network or server error: keep the dot for this scene's lifetime.
        entry.status = 'failed';
      });
  }

  function setHouses(sites: HouseModelSite[]): void {
    const wanted = new Set<string>();
    for (const site of sites) {
      wanted.add(site.id);
      if (!entries.has(site.id)) entries.set(site.id, entryFor(site));
    }
    for (const [id, entry] of entries) {
      if (wanted.has(id)) continue;
      // Its marker is gone (layer toggled off, filtered out): drop the model with it.
      if (entry.group.parent) {
        root.remove(entry.group);
        shadowDirty = true;
        invalidate();
      }
      entries.delete(id);
    }
  }

  // ---- shadows: only while a house shows; the box hugs the houses on show. ----
  renderer.shadowMap.enabled = true;
  sun.shadow.mapSize.set(HOUSE_SHADOW_MAP_SIZE, HOUSE_SHADOW_MAP_SIZE);
  sun.shadow.normalBias = HOUSE_SHADOW_NORMAL_BIAS;
  const sunDirection = sun.position.clone().sub(sun.target.position).normalize();
  const sunElevation = Math.asin(THREE.MathUtils.clamp(sunDirection.y, -1, 1));
  let shadowDirty = false;
  const _union = new THREE.Box3();
  const _centre = new THREE.Vector3();
  const _sphere = new THREE.Sphere();

  function fitShadow(): void {
    shadowDirty = false;
    _union.makeEmpty();
    for (const entry of entries.values()) {
      if (entry.group.parent && hasModel(entry)) _union.union(entry.worldBounds);
    }
    if (_union.isEmpty()) {
      sun.castShadow = false;
      return;
    }
    _union.getCenter(_centre);
    _union.getBoundingSphere(_sphere);
    const height = _union.max.y - _union.min.y;
    // Room for the shadow the tallest house throws past the box on the low side of the sun.
    const reach =
      _sphere.radius +
      Math.min(height / Math.tan(Math.max(sunElevation, 0.05)), HOUSE_SHADOW_MAX_REACH_M);
    // Only the light's direction matters; sitting it `reach` × 3 out keeps near/far around the box.
    sun.target.position.copy(_centre);
    sun.position.copy(_centre).addScaledVector(sunDirection, reach * 3);
    sun.target.updateMatrixWorld();
    sun.updateMatrixWorld();
    const shadowCamera = sun.shadow.camera;
    shadowCamera.left = -reach;
    shadowCamera.right = reach;
    shadowCamera.top = reach;
    shadowCamera.bottom = -reach;
    shadowCamera.near = reach;
    shadowCamera.far = reach * 5;
    shadowCamera.updateProjectionMatrix();
    sun.castShadow = true;
  }

  // ---- per tick ----
  const _cameraPos = new THREE.Vector3();
  const nearList: { entry: HouseEntry; distance: number }[] = [];

  function update(): void {
    if (entries.size === 0) return;
    camera.updateMatrixWorld();
    camera.getWorldPosition(_cameraPos);

    nearList.length = 0;
    for (const entry of entries.values()) {
      const distance = entry.anchor.distanceTo(_cameraPos);
      const limit = entry.near ? HOUSE_MODEL_HIDE_DISTANCE_M : HOUSE_MODEL_SHOW_DISTANCE_M;
      if (distance < limit) nearList.push({ entry, distance });
      else entry.near = false;
    }
    nearList.sort((a, b) => a.distance - b.distance);
    for (let i = 0; i < nearList.length; i++) {
      const { entry } = nearList[i];
      entry.near = i < HOUSE_MODEL_MAX_SHOWN;
    }

    for (const entry of entries.values()) {
      if (entry.near && entry.status === 'idle') load(entry);
      const attached = entry.group.parent === root;
      if (entry.near !== attached) {
        if (entry.near) root.add(entry.group);
        else root.remove(entry.group);
        shadowDirty = true;
        invalidate();
      }
      // Re-asserted every tick: a toggled layer re-creates the marker un-replaced.
      poiManager.setReplaced(entry.site.id, entry.near && hasModel(entry));
    }
    if (shadowDirty) fitShadow();
  }

  // ---- picking: the shown houses' meshes, nearest hit. ----
  const raycaster = new THREE.Raycaster();
  const _ndc = new THREE.Vector2();
  const _view = new THREE.Vector2();
  const _hits: THREE.Intersection[] = [];

  function pick(x: number, y: number): string | undefined {
    getViewCssSize(renderer, _view);
    if (_view.x === 0 || _view.y === 0) return undefined;
    _ndc.set((x / _view.x) * 2 - 1, 1 - (y / _view.y) * 2);
    raycaster.setFromCamera(_ndc, camera);
    let best: { id: string; distance: number } | undefined;
    for (const entry of entries.values()) {
      if (entry.group.parent !== root || !hasModel(entry)) continue;
      if (!raycaster.ray.intersectsBox(entry.worldBounds)) continue;
      _hits.length = 0;
      raycaster.intersectObject(entry.group, true, _hits);
      if (_hits.length === 0) continue;
      const hit = _hits[0];
      if (!best || hit.distance < best.distance) {
        best = { id: entry.site.id, distance: hit.distance };
      }
    }
    return best?.id;
  }

  return {
    setHouses,
    setLoader(next) {
      // Houses that came near before there was a loader are still `idle`: the next tick loads them.
      loader = next;
    },
    update,
    pick,
    dispose() {
      disposed = true;
      scene.remove(root);
      sun.castShadow = false;
      entries.clear();
      // Clones share their source's geometry and materials: freeing the sources frees them.
      for (const gltf of loaded) disposeObject(gltf.scene);
      loaded.length = 0;
      models.clear();
    },
  };
}

function disposeObject(root: THREE.Object3D): void {
  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    (object.geometry as THREE.BufferGeometry).dispose();
    const materials = Array.isArray(object.material) ? object.material : [object.material];
    for (const material of materials as THREE.Material[]) {
      for (const value of Object.values(material)) {
        if (value instanceof THREE.Texture) value.dispose();
      }
      material.dispose();
    }
  });
}
