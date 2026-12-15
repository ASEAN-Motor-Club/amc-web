import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import {
  MeshBasicNodeMaterial,
  MeshLambertNodeMaterial,
  type Node,
  type Renderer,
} from 'three/webgpu';
import { max, sRGBTransferOETF, texture, uv, vec4 } from 'three/tsl';
import type { Vector3 } from '#lib/types/index.ts';
import type { HouseBuildingRotation } from '#lib/api/houseViewer.ts';
import { ueRotatorToThreeQuaternion } from '#lib/components/HouseViewer/coords.ts';
import type { TilesMeta } from './three-map-types.ts';
import { gameCoordToWorld } from './coords.ts';
import {
  COLOR_MAX_ZOOM,
  HOUSE_FLAT_AMBIENT_INTENSITY,
  HOUSE_FLAT_MAX_TEXTURE_PX,
  HOUSE_FLAT_SAMPLES,
  HOUSE_FLAT_TILE_PX,
  HOUSE_MODEL_FLAT_HIDE_ZOOM,
  HOUSE_MODEL_FLAT_MIN_ZOOM,
  HOUSE_MODEL_FLAT_RENDER_ORDER,
  HOUSE_MODEL_HIDE_DISTANCE_M,
  HOUSE_MODEL_MAX_SHOWN,
  HOUSE_MODEL_SHOW_DISTANCE_M,
  HOUSE_SHADOW_MAP_SIZE,
  HOUSE_SHADOW_MAX_REACH_M,
  HOUSE_SHADOW_NORMAL_BIAS,
} from './constants.ts';
import { metersPerCssPx } from './view.ts';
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
  /** Every model has landed and the house's shaders are compiled: it may be shown. Until then it
   * stays off the scene (and its dot stays), so it never pops in piece by piece or compiles
   * pipelines on the frame it appears. */
  ready: boolean;
  near: boolean;
}

const hasModel = (entry: HouseEntry): boolean => entry.ready && !entry.worldBounds.isEmpty();

/**
 * The houses' own buildings, drawn once the camera comes close: each near house's placement is
 * fetched once through the injected loader (the house viewer's endpoint and cache), every distinct
 * GLB is loaded once per scene and cloned per building, at its game position. While a house shows,
 * its dot and label are hidden (`PoiManager.setReplaced`). In 3D the sun casts shadows from a box
 * fitted to the houses on show.
 *
 * The 2D view (`flat`) is an unlit map of z5 colour tiles, magnified with bilinear filtering, and
 * the houses there match it: they live in a scene of their own, lit by an ambient light only (no
 * direction, so no shading and no shadow - those made them stand out of the flat map), and are
 * rendered from straight above into a small texture with ONE pixel per z5 tile texel, aligned to
 * the tiles' texel grid. A quad on the map shows that texture with the tiles' filtering, so a house
 * is exactly as coarse as the ground under it. The texture is redrawn only when the houses on show
 * change (one appears, goes, or a model lands); panning and zooming cost nothing.
 */
export function createHouseModelLayer({
  scene,
  meta,
  camera,
  renderer,
  sun,
  poiManager,
  invalidate,
  flat,
}: {
  scene: THREE.Scene;
  meta: TilesMeta;
  camera: THREE.PerspectiveCamera | THREE.OrthographicCamera;
  renderer: Renderer;
  /** 3D: the sun, which casts the houses' shadows. 2D draws unlit, with none. */
  sun: THREE.DirectionalLight | undefined;
  poiManager: PoiManager;
  invalidate: () => void;
  /** The 2D view: its zoom and the point it looks at. Houses then show by zoom, not distance. */
  flat?: { zoom: () => number; target: THREE.Vector3 };
}): HouseModelLayer {
  const root = new THREE.Group();
  root.name = 'houseModels';
  // 2D: the houses are drawn into a texture from a scene of their own (see `renderFlat`).
  const houseScene = flat ? new THREE.Scene() : scene;
  houseScene.add(root);
  if (flat) {
    houseScene.add(new THREE.AmbientLight(0xffffff, HOUSE_FLAT_AMBIENT_INTENSITY));
  }

  const entries = new Map<string, HouseEntry>();
  let loader: HouseModelLoader | undefined;
  let disposed = false;

  // ---- models: one load per URL for the scene's lifetime; clones share geometry/materials. ----
  const gltfLoader = new GLTFLoader();
  const models = new Map<string, Promise<GLTF>>();
  const loaded: GLTF[] = [];
  // The exporter externalises shared textures (`/api/houses/textures/tex-<hash>.webp`) and
  // GLTFLoader makes a Texture per GLB, named after its URL: keep the first one so each image is
  // uploaded once across every house on the map, as the house viewer does.
  const sharedTextures = new Map<string, THREE.Texture>();

  function shareTexture(texture: THREE.Texture): THREE.Texture {
    if (!texture.name) return texture;
    const cached = sharedTextures.get(texture.name);
    if (!cached) {
      sharedTextures.set(texture.name, texture);
      return texture;
    }
    if (cached !== texture) texture.dispose();
    return cached;
  }

  function model(url: string): Promise<GLTF> {
    let promise = models.get(url);
    if (!promise) {
      promise = gltfLoader.loadAsync(url).then((gltf) => {
        loaded.push(gltf);
        gltf.scene.traverse((object) => {
          if (!(object instanceof THREE.Mesh)) return;
          const material = object.material as THREE.Material;
          const textured = material as THREE.MeshStandardMaterial;
          if (textured.map) textured.map = shareTexture(textured.map);
          // Like the house viewer: translucent helpers (parking bays' interaction boxes) cast none.
          object.userData.helper = material.transparent;
          object.castShadow = !material.transparent;
          object.receiveShadow = true;
          if (flat) object.material = flatMaterial(material);
        });
        return gltf;
      });
      models.set(url, promise);
    }
    return promise;
  }

  /**
   * 2D: a Lambert copy of the material, for the houses' own scene whose only light is an ambient
   * one (no direction, so no shading or shadow: as flat as the tiles, just brighter than the bare
   * texture). It writes linear colour into the house texture; the map quad encodes it.
   */
  function flatMaterial(source: THREE.Material): MeshLambertNodeMaterial {
    const lit = source as THREE.MeshStandardMaterial;
    const material = new MeshLambertNodeMaterial({
      map: lit.map,
      alphaMap: lit.alphaMap,
      color: lit.color,
      opacity: lit.opacity,
      alphaTest: lit.alphaTest,
      side: lit.side,
      vertexColors: lit.vertexColors,
    });
    material.transparent = lit.transparent;
    material.depthWrite = lit.depthWrite;
    source.dispose();
    material.fog = false;
    material.toneMapped = false;
    return material;
  }

  function entryFor(site: HouseModelSite): HouseEntry {
    const [x, y, z] = gameCoordToWorld(site.coord, meta);
    const group = new THREE.Group();
    // 2D: the plot's ground on the map plane.
    if (flat) group.position.y = -y;
    return {
      site,
      anchor: new THREE.Vector3(x, y, z),
      status: 'idle',
      buildings: [],
      group,
      worldBounds: new THREE.Box3(),
      ready: false,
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
      if (object.userData.helper) return;
      const geometry = object.geometry as THREE.BufferGeometry;
      if (!geometry.boundingBox) geometry.computeBoundingBox();
      if (!geometry.boundingBox) return;
      _box.copy(geometry.boundingBox).applyMatrix4(object.matrixWorld);
      entry.worldBounds.union(_box);
    });
  }

  /**
   * Places every building once all their models settled (a building whose model failed stays
   * missing; the rest of the house still shows), then compiles the house's pipelines off the
   * frame (`compileAsync`) before it is marked ready. Compiling on first draw stalled the map.
   */
  async function build(entry: HouseEntry): Promise<void> {
    const urls = [...new Set(entry.buildings.map((b) => b.modelUrl))];
    const settled = await Promise.allSettled(urls.map((url) => model(url)));
    if (disposed) return;
    urls.forEach((url, i) => {
      const result = settled[i];
      if (result.status !== 'fulfilled') return;
      for (const building of entry.buildings) {
        if (building.modelUrl !== url) continue;
        const instance = result.value.scene.clone();
        const [x, y, z] = gameCoordToWorld(building.location, meta);
        instance.position.set(x, y, z);
        instance.quaternion.copy(ueRotatorToThreeQuaternion(building.rotation));
        entry.group.add(instance);
      }
    });
    measure(entry);
    try {
      await renderer.compileAsync(entry.group, flat ? flatCamera : camera, houseScene);
    } catch {
      // Compiling ahead is an optimisation only; the first draw compiles whatever is missing.
    }
    // Disposed, or the house left the map meanwhile.
    if (entries.get(entry.site.id) !== entry) return;
    entry.ready = true;
  }

  function load(entry: HouseEntry): void {
    if (!loader) return;
    entry.status = 'loading';
    loader(entry.site.id)
      .then((buildings) => {
        if (disposed) return;
        entry.buildings = buildings;
        entry.status = 'ready';
        void build(entry);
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

  // ---- shadows (3D): the box hugs the houses on show. ----
  // The sun casts for the scene's whole life: turning `castShadow` on when the first house
  // appeared recompiled every terrain patch's pipeline on that frame (a long stall). The houses and
  // the sun never move, so the map is drawn only when the set of houses changes, not every frame;
  // with none on show it holds no casters and costs one lookup per ground pixel.
  if (sun) {
    renderer.shadowMap.enabled = true;
    sun.shadow.mapSize.set(HOUSE_SHADOW_MAP_SIZE, HOUSE_SHADOW_MAP_SIZE);
    sun.shadow.normalBias = HOUSE_SHADOW_NORMAL_BIAS;
    sun.shadow.autoUpdate = false;
    sun.shadow.needsUpdate = true;
    sun.castShadow = true;
  }
  const sunDirection = sun
    ? sun.position.clone().sub(sun.target.position).normalize()
    : new THREE.Vector3(0, 1, 0);
  const sunElevation = Math.asin(THREE.MathUtils.clamp(sunDirection.y, -1, 1));
  let shadowDirty = false;
  /** 2D: the house texture needs redrawing (same triggers as the shadow fit). */
  let flatDirty = false;
  const _union = new THREE.Box3();
  const _centre = new THREE.Vector3();
  const _sphere = new THREE.Sphere();

  function fitShadow(): void {
    shadowDirty = false;
    flatDirty = true;
    if (!sun) return;
    _union.makeEmpty();
    for (const entry of entries.values()) {
      if (entry.group.parent && hasModel(entry)) _union.union(entry.worldBounds);
    }
    // Redrawn once for the new set (an empty one clears it).
    sun.shadow.needsUpdate = true;
    if (_union.isEmpty()) return;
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
  }

  // ---- per tick ----
  const _cameraPos = new THREE.Vector3();
  const _viewCss = new THREE.Vector2();
  const nearList: { entry: HouseEntry; distance: number }[] = [];

  /** Whether a house may show and how near it is, or undefined when it may not. 3D: distance to
   * the camera. 2D: the view must be zoomed in far enough and the house on (or by) the screen. */
  function nearness(entry: HouseEntry): number | undefined {
    if (!flat) {
      const distance = entry.anchor.distanceTo(_cameraPos);
      const limit = entry.near ? HOUSE_MODEL_HIDE_DISTANCE_M : HOUSE_MODEL_SHOW_DISTANCE_M;
      return distance < limit ? distance : undefined;
    }
    const zoom = flat.zoom();
    if (zoom < (entry.near ? HOUSE_MODEL_FLAT_HIDE_ZOOM : HOUSE_MODEL_FLAT_MIN_ZOOM)) {
      return undefined;
    }
    const distance = Math.hypot(entry.anchor.x - flat.target.x, entry.anchor.z - flat.target.z);
    // Half the view's diagonal plus a plot's reach, so a house slides in already drawn.
    const halfDiagonal = (Math.hypot(_viewCss.x, _viewCss.y) / 2) * metersPerCssPx(zoom);
    return distance < halfDiagonal + HOUSE_SHADOW_MAX_REACH_M ? distance : undefined;
  }

  function update(): void {
    if (entries.size === 0) return;
    camera.updateMatrixWorld();
    camera.getWorldPosition(_cameraPos);
    getViewCssSize(renderer, _viewCss);

    nearList.length = 0;
    for (const entry of entries.values()) {
      const distance = nearness(entry);
      if (distance !== undefined) nearList.push({ entry, distance });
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
      const show = entry.near && entry.ready;
      if (show !== attached) {
        if (show) root.add(entry.group);
        else root.remove(entry.group);
        shadowDirty = true;
        invalidate();
      }
      // Re-asserted every tick: a toggled layer re-creates the marker un-replaced.
      poiManager.setReplaced(entry.site.id, entry.near && hasModel(entry));
    }
    if (shadowDirty) fitShadow();
    if (flat && flatDirty) renderFlat();
  }

  // ---- 2D: the houses at the z5 tiles' resolution. ----
  /** World meters per z5 colour texel: the flat map's finest ground detail. */
  const texel = meta.widthMeters / (2 ** COLOR_MAX_ZOOM * HOUSE_FLAT_TILE_PX);
  let flatTarget: THREE.RenderTarget | undefined;
  let flatQuad: THREE.Mesh<THREE.PlaneGeometry, MeshBasicNodeMaterial> | undefined;
  const flatCamera = new THREE.OrthographicCamera();
  // Straight down, north (-Z) up: the texture's top row is the northern edge.
  flatCamera.up.set(0, 0, -1);
  if (flat) {
    flatTarget = new THREE.RenderTarget(1, 1, {
      samples: HOUSE_FLAT_SAMPLES,
      type: THREE.HalfFloatType,
      depthBuffer: true,
    });
    const houses = flatTarget.texture;
    // Like the flat tiles: bilinear, no mipmaps.
    houses.minFilter = THREE.LinearFilter;
    houses.magFilter = THREE.LinearFilter;
    houses.generateMipmaps = false;
    // three samples render targets the same way up on every backend: row 0 is the camera's bottom
    // (south) edge, and the plane's v runs the other way once laid flat.
    const sample = texture(houses, uv().flipY());
    const material = new MeshBasicNodeMaterial({
      transparent: true,
      depthTest: false,
      depthWrite: false,
      fog: false,
      toneMapped: false,
    });
    // The texture holds linear colour, premultiplied by the coverage MSAA resolved against the
    // clear: un-premultiply, then encode like everything else on the display-referred flat map.
    const rgb = sample.rgb.div(max(sample.a, 1e-4));
    material.colorNode = vec4(sRGBTransferOETF(rgb) as Node<'vec3'>, sample.a);
    flatQuad = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), material);
    flatQuad.renderOrder = HOUSE_MODEL_FLAT_RENDER_ORDER;
    // Hidden by zero size, never `visible = false`: it is then drawn (as nothing) from the first
    // frame, so its pipeline is built with the map's instead of stalling the first house.
    flatQuad.scale.set(0, 1, 0);
    scene.add(flatQuad);
  }
  const _clear = new THREE.Color();
  const _flatUnion = new THREE.Box3();

  function renderFlat(): void {
    flatDirty = false;
    if (!flatTarget || !flatQuad) return;
    _flatUnion.makeEmpty();
    for (const entry of entries.values()) {
      if (entry.group.parent === root && hasModel(entry)) _flatUnion.union(entry.worldBounds);
    }
    flatQuad.scale.set(0, 1, 0);
    invalidate();
    if (_flatUnion.isEmpty()) return;
    // Snap the box outward to the z5 texel grid, so every texture pixel is one ground texel.
    const halfW = meta.widthMeters / 2;
    const halfH = meta.heightMeters / 2;
    const x0 = Math.floor((_flatUnion.min.x + halfW) / texel) * texel - halfW;
    const x1 = Math.ceil((_flatUnion.max.x + halfW) / texel) * texel - halfW;
    const z0 = Math.floor((_flatUnion.min.z + halfH) / texel) * texel - halfH;
    const z1 = Math.ceil((_flatUnion.max.z + halfH) / texel) * texel - halfH;
    const cols = Math.round((x1 - x0) / texel);
    const rows = Math.round((z1 - z0) / texel);
    if (cols > HOUSE_FLAT_MAX_TEXTURE_PX || rows > HOUSE_FLAT_MAX_TEXTURE_PX) return;
    const width = x1 - x0;
    const depth = z1 - z0;
    const cx = (x0 + x1) / 2;
    const cz = (z0 + z1) / 2;
    flatTarget.setSize(cols, rows);
    Object.assign(flatCamera, {
      left: -width / 2,
      right: width / 2,
      top: depth / 2,
      bottom: -depth / 2,
      near: 1,
      far: _flatUnion.max.y - _flatUnion.min.y + 2,
    });
    flatCamera.position.set(cx, _flatUnion.max.y + 1, cz);
    flatCamera.lookAt(cx, _flatUnion.min.y, cz);
    flatCamera.updateProjectionMatrix();
    flatCamera.updateMatrixWorld();

    renderer.getClearColor(_clear);
    const clearAlpha = renderer.getClearAlpha();
    const previous = renderer.getRenderTarget();
    renderer.setClearColor(0x000000, 0);
    renderer.setRenderTarget(flatTarget);
    renderer.render(houseScene, flatCamera);
    renderer.setRenderTarget(previous);
    renderer.setClearColor(_clear, clearAlpha);

    flatQuad.position.set(cx, 0, cz);
    flatQuad.scale.set(width, 1, depth);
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
      houseScene.remove(root);
      if (flatQuad) {
        scene.remove(flatQuad);
        flatQuad.geometry.dispose();
        flatQuad.material.dispose();
      }
      flatTarget?.dispose();
      if (sun) sun.castShadow = false;
      entries.clear();
      // Clones share their source's geometry and materials: freeing the sources frees them.
      for (const gltf of loaded) disposeObject(gltf.scene);
      loaded.length = 0;
      sharedTextures.clear();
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
