import * as THREE from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import type { Node } from 'three/webgpu';

/**
 * Painting onto whatever is drawn inside a closed volume - an overlay draped on the terrain, exact
 * to the rendered ground at every LOD, and never double-blended where the ground folds.
 *
 * The stencil shadow-volume trick (z-fail): the volume's back faces that lie behind the scene count
 * up, its front faces behind the scene count down, so a pixel ends with a non-zero count exactly
 * when its visible surface is inside some volume. The paint mesh (the back faces again, which cover
 * every pixel of the volume even with the camera inside it) then colours those pixels once and
 * resets their count, so the next drape starts clean. Overlapping volumes simply add up.
 *
 * Stencil bits: the low four count faces (`COUNT_MASK`); painting replaces the whole value with the
 * caller's `mark`, a bit above them, which a later mesh of the same pass can test to skip pixels
 * already coloured. Needs a renderer created with `stencil: true`, and volumes wound outward.
 */
export const COUNT_MASK = 0x0f;

/** Render-order slots a drape takes (count back, count front, paint). */
export const DRAPE_STEPS = 3;

export interface DrapeOptions {
  geometry: THREE.BufferGeometry;
  /** Clip position of a volume vertex. */
  vertexNode: Node<'vec4'>;
  /** Paint colour (straight alpha). */
  colorNode: Node<'vec4'>;
  /** The first of `DRAPE_STEPS` render orders, spaced `step` apart. */
  renderOrder: number;
  step: number;
  /** Stencil value left on painted pixels; must have no `COUNT_MASK` bits. */
  mark: number;
}

/** Adds the drape's meshes to `group`; returns their materials for disposal. */
export function addDrape(group: THREE.Group, options: DrapeOptions): MeshBasicNodeMaterial[] {
  const steps: MeshBasicNodeMaterial[] = [];
  for (const [side, op] of [
    [THREE.BackSide, THREE.IncrementWrapStencilOp],
    [THREE.FrontSide, THREE.DecrementWrapStencilOp],
  ] as const) {
    const count = new MeshBasicNodeMaterial({ side, depthTest: true, colorWrite: false });
    count.stencilFunc = THREE.AlwaysStencilFunc;
    count.stencilZFail = op;
    count.stencilWriteMask = COUNT_MASK;
    steps.push(count);
  }
  const paint = new MeshBasicNodeMaterial({ side: THREE.BackSide, depthTest: false });
  paint.colorNode = options.colorNode;
  paint.stencilFunc = THREE.NotEqualStencilFunc;
  paint.stencilRef = options.mark;
  paint.stencilFuncMask = COUNT_MASK;
  paint.stencilZPass = THREE.ReplaceStencilOp;
  paint.stencilWriteMask = 0xff;
  steps.push(paint);

  steps.forEach((material, i) => {
    material.vertexNode = options.vertexNode;
    material.transparent = true;
    material.depthWrite = false;
    material.fog = false;
    material.stencilWrite = true;
    const mesh = new THREE.Mesh(options.geometry, material);
    mesh.frustumCulled = false;
    mesh.renderOrder = options.renderOrder + i * options.step;
    group.add(mesh);
  });
  return steps;
}

/**
 * Index list closing a horizontal polygon into a prism: `top` and `bottom` hold the vertex ids of
 * the same corners (any winding), `triangles` the polygon's triangulation as corner indices.
 * Every face is wound outward.
 */
export function prismIndices(
  corners: readonly (readonly [number, number])[],
  triangles: ArrayLike<number>,
  top: readonly number[],
  bottom: readonly number[],
): number[] {
  // Counter-clockwise in (x, z) means clockwise seen from above (+y): such a fan faces down.
  const cross = (a: number, b: number, c: number) =>
    (corners[b][0] - corners[a][0]) * (corners[c][1] - corners[a][1]) -
    (corners[b][1] - corners[a][1]) * (corners[c][0] - corners[a][0]);
  const out: number[] = [];
  for (let t = 0; t + 2 < triangles.length; t += 3) {
    const a = triangles[t];
    let [b, c] = [triangles[t + 1], triangles[t + 2]];
    if (cross(a, b, c) > 0) [b, c] = [c, b];
    // Now clockwise in (x, z): faces up as is, down reversed.
    out.push(top[a], top[b], top[c], bottom[a], bottom[c], bottom[b]);
  }
  let area = 0;
  for (let i = 0; i < corners.length; i++) {
    const j = (i + 1) % corners.length;
    area += corners[i][0] * corners[j][1] - corners[j][0] * corners[i][1];
  }
  for (let i = 0; i < corners.length; i++) {
    let [s, n] = [i, (i + 1) % corners.length];
    if (area < 0) [s, n] = [n, s];
    out.push(bottom[s], top[s], top[n], bottom[s], top[n], bottom[n]);
  }
  return out;
}
