import {
  cameraViewMatrix,
  color,
  distance,
  dot,
  float,
  materialReference,
  max,
  mix,
  normalView,
  positionViewDirection,
  pow,
  smoothstep,
  sRGBTransferOETF,
  vec3,
  vec4,
} from 'three/tsl';
import type { Node } from 'three/webgpu';
import {
  TERRAIN_ROUGHNESS,
  WATER_FRESNEL_F0,
  WATER_LAKE_COLOR,
  WATER_LAKE_TOLERANCE,
  WATER_OCEAN_COLOR,
  WATER_OCEAN_TINT,
  WATER_OCEAN_TINT_STRENGTH,
  WATER_OCEAN_TOLERANCE,
  WATER_ROUGHNESS,
  WATER_SKY_COLOR,
  WATER_SKY_STRENGTH,
} from './constants.ts';

/** The terrain material's node slots that turn water texels into a glossy, flat surface. */
export interface WaterNodes {
  colorNode: Node<'vec4'>;
  roughnessNode: Node<'float'>;
  normalNode: Node<'vec3'>;
  emissiveNode: Node<'vec3'>;
}

const srgb = ([r, g, b]: readonly [number, number, number]) => vec3(r / 255, g / 255, b / 255);

/** 1 at `target` (within `inner`), fading to 0 at `outer`. */
const colourMask = (
  c: Node<'vec3'>,
  target: readonly [number, number, number],
  { inner, outer }: { inner: number; outer: number },
) => float(1).sub(smoothstep(inner, outer, distance(c, srgb(target))));

function buildWaterNodes(): WaterNodes {
  // Each material's own `map`: one node graph serves every patch. The renderer caches a
  // material's build by its nodes' ids, so a graph per patch would rebuild the shader per patch.
  const sample = materialReference('map', 'texture') as unknown as Node<'vec4'>;
  // The texture is sRGB, so the sample is linear; the reference colours are stored bytes. The
  // exact transfer matters: a 2.2 gamma is off by ~0.025 on dark colours like the lakes.
  const stored = sRGBTransferOETF(sample.rgb) as Node<'vec3'>;
  const ocean = colourMask(stored, WATER_OCEAN_COLOR, WATER_OCEAN_TOLERANCE);
  const lake = colourMask(stored, WATER_LAKE_COLOR, WATER_LAKE_TOLERANCE);
  const water = max(ocean, lake);
  const up = cameraViewMatrix.mul(vec4(0, 1, 0, 0)).xyz.normalize();
  // Schlick fresnel off the flat surface: the sky's reflection, so water reads as water from
  // every angle, not only where it catches the sun.
  const facing = max(dot(up, positionViewDirection), 0);
  const fresnel = mix(float(WATER_FRESNEL_F0), float(1), pow(float(1).sub(facing), 5));
  return {
    colorNode: vec4(
      mix(sample.rgb, color(WATER_OCEAN_TINT), ocean.mul(WATER_OCEAN_TINT_STRENGTH)),
      1,
    ),
    roughnessNode: mix(float(TERRAIN_ROUGHNESS), float(WATER_ROUGHNESS), water),
    normalNode: mix(normalView, up, water).normalize(),
    emissiveNode: color(WATER_SKY_COLOR).mul(fresnel.mul(water).mul(WATER_SKY_STRENGTH)),
  };
}

let shared: WaterNodes | undefined;

/**
 * Bakes water reflectivity into the terrain from each patch's own colour texture (the material's
 * `map`): texels painted in the ocean or lake colour get `WATER_ROUGHNESS`, a straight-up normal
 * (one coherent sun glint) and a fresnel sky sheen, and the ocean is tinted like the translucent
 * layer it replaces. Everything else stays matte. Shared by every terrain material.
 */
export function waterNodes(): WaterNodes {
  return (shared ??= buildWaterNodes());
}
