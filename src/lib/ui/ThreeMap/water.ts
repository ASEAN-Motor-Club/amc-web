import * as THREE from 'three';
import {
  cameraViewMatrix,
  clamp,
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
  uniform,
  vec3,
  vec4,
} from 'three/tsl';
import type { Node } from 'three/webgpu';
import {
  WATER_FRESNEL_F0,
  WATER_GLINT_COLOR,
  WATER_GLINT_SHININESS,
  WATER_GLINT_STRENGTH,
  WATER_LAKE_PAINTS,
  WATER_LAKE_TOLERANCE,
  WATER_OCEAN_COLOR,
  WATER_OCEAN_TINT,
  WATER_OCEAN_TINT_STRENGTH,
  WATER_OCEAN_TOLERANCE,
  WATER_SKY_COLOR,
  WATER_SKY_STRENGTH,
} from './constants.ts';

/** The terrain material's node slots that turn water texels into a flat, reflective surface. */
export interface WaterNodes {
  colorNode: Node<'vec4'>;
  normalNode: Node<'vec3'>;
  emissiveNode: Node<'vec3'>;
}

/** World-space direction toward the sun, for the glint: the scene sets it from its sun light. */
export const waterSunDirection = uniform(new THREE.Vector3(0, 1, 0));

type Rgb = readonly [number, number, number];

const srgb = ([r, g, b]: Rgb) => vec3(r / 255, g / 255, b / 255);

/** 1 within `inner` of the colour line `from`..`to` (a single colour when equal), fading to 0
 * at `outer`. */
const colourMask = (
  c: Node<'vec3'>,
  from: Rgb,
  to: Rgb,
  { inner, outer }: { inner: number; outer: number },
) => {
  const a = srgb(from);
  const span = [to[0] - from[0], to[1] - from[1], to[2] - from[2]].map((v) => v / 255);
  const lengthSq = span[0] ** 2 + span[1] ** 2 + span[2] ** 2;
  let nearest: Node<'vec3'> = a;
  if (lengthSq > 0) {
    const d = vec3(span[0], span[1], span[2]);
    nearest = a.add(d.mul(clamp(dot(c.sub(a), d).div(lengthSq), 0, 1)));
  }
  return float(1).sub(smoothstep(inner, outer, distance(c, nearest)));
};

function buildWaterNodes(): WaterNodes {
  // Each material's own `map`: one node graph serves every patch. The renderer caches a
  // material's build by its nodes' ids, so a graph per patch would rebuild the shader per patch.
  const sample = materialReference('map', 'texture') as unknown as Node<'vec4'>;
  // The texture is sRGB, so the sample is linear; the reference colours are stored bytes. The
  // exact transfer matters: a 2.2 gamma is off by ~0.025 on dark colours like the lakes.
  const stored = sRGBTransferOETF(sample.rgb) as Node<'vec3'>;
  const ocean = colourMask(stored, WATER_OCEAN_COLOR, WATER_OCEAN_COLOR, WATER_OCEAN_TOLERANCE);
  const lake = WATER_LAKE_PAINTS.map(([from, to]) =>
    colourMask(stored, from, to, WATER_LAKE_TOLERANCE),
  ).reduce((a, b) => max(a, b));
  const water = max(ocean, lake);

  // Everything in view space, off a flat surface whatever the terrain mesh does.
  const up = cameraViewMatrix.mul(vec4(0, 1, 0, 0)).xyz.normalize();
  const toSun = cameraViewMatrix.mul(vec4(waterSunDirection, 0)).xyz.normalize();
  const toEye = positionViewDirection;
  // Schlick fresnel: the sky's reflection, faint from above and strong toward the horizon.
  const facing = max(dot(up, toEye), 0);
  const fresnel = mix(float(WATER_FRESNEL_F0), float(1), pow(float(1).sub(facing), 5));
  const sky = color(WATER_SKY_COLOR).mul(fresnel.mul(WATER_SKY_STRENGTH));
  // Blinn-Phong sun glint, bounded (unlike the standard specular at low roughness).
  const halfway = toSun.add(toEye).normalize();
  const glint = color(WATER_GLINT_COLOR).mul(
    pow(max(dot(up, halfway), 0), WATER_GLINT_SHININESS).mul(WATER_GLINT_STRENGTH),
  );

  return {
    colorNode: vec4(
      mix(sample.rgb, color(WATER_OCEAN_TINT), ocean.mul(WATER_OCEAN_TINT_STRENGTH)),
      1,
    ),
    normalNode: mix(normalView, up, water).normalize(),
    emissiveNode: sky.add(glint).mul(water),
  };
}

let shared: WaterNodes | undefined;

/**
 * Bakes water into the terrain from each patch's own colour texture (the material's `map`):
 * texels painted in the ocean or a lake colour are lit as a flat surface and get a fresnel sky
 * sheen and a sun glint, and the ocean is tinted like the translucent layer it replaces.
 * Everything else is untouched. Shared by every terrain material.
 */
export function waterNodes(): WaterNodes {
  return (shared ??= buildWaterNodes());
}
