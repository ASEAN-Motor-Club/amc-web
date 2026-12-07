import type * as THREE from 'three';
import {
  cameraViewMatrix,
  color,
  distance,
  float,
  max,
  mix,
  normalView,
  pow,
  smoothstep,
  texture,
  vec3,
  vec4,
} from 'three/tsl';
import type { Node } from 'three/webgpu';
import {
  TERRAIN_ROUGHNESS,
  WATER_LAKE_COLOR,
  WATER_LAKE_TOLERANCE,
  WATER_OCEAN_COLOR,
  WATER_OCEAN_TINT,
  WATER_OCEAN_TINT_STRENGTH,
  WATER_OCEAN_TOLERANCE,
  WATER_ROUGHNESS,
} from './constants.ts';

/** The terrain material's node slots that turn water texels into a glossy, flat surface. */
export interface WaterNodes {
  colorNode: Node<'vec4'>;
  roughnessNode: Node<'float'>;
  normalNode: Node<'vec3'>;
}

const srgb = ([r, g, b]: readonly [number, number, number]) => vec3(r / 255, g / 255, b / 255);

/** 1 at `target` (within `inner`), fading to 0 at `outer`. */
const colourMask = (
  c: Node<'vec3'>,
  target: readonly [number, number, number],
  { inner, outer }: { inner: number; outer: number },
) => float(1).sub(smoothstep(inner, outer, distance(c, srgb(target))));

/**
 * Bakes water reflectivity into a terrain patch from its own colour texture: texels painted in the
 * ocean or lake colour get `WATER_ROUGHNESS` and a straight-up normal (one coherent sun glint),
 * and the ocean is tinted like the translucent layer it replaces. Everything else stays matte.
 */
export function waterNodes(map: THREE.Texture): WaterNodes {
  const sample = texture(map);
  // The texture is sRGB, so the sample is linear; the reference colours are stored bytes.
  const stored = pow(sample.rgb, vec3(1 / 2.2));
  const ocean = colourMask(stored, WATER_OCEAN_COLOR, WATER_OCEAN_TOLERANCE);
  const lake = colourMask(stored, WATER_LAKE_COLOR, WATER_LAKE_TOLERANCE);
  const water = max(ocean, lake);
  const up = cameraViewMatrix.mul(vec4(0, 1, 0, 0)).xyz.normalize();
  return {
    colorNode: vec4(
      mix(sample.rgb, color(WATER_OCEAN_TINT), ocean.mul(WATER_OCEAN_TINT_STRENGTH)),
      1,
    ),
    roughnessNode: mix(float(TERRAIN_ROUGHNESS), float(WATER_ROUGHNESS), water),
    normalNode: mix(normalView, up, water).normalize(),
  };
}
