import {
  cameraViewMatrix,
  clamp,
  color,
  distance,
  dot,
  float,
  materialReference,
  max,
  min,
  mix,
  normalView,
  positionViewDirection,
  positionWorld,
  pow,
  smoothstep,
  step,
  sRGBTransferOETF,
  vec3,
  vec4,
} from 'three/tsl';
import type { Node } from 'three/webgpu';
import {
  WATER_FLAT_NORMAL_BY,
  WATER_FRESNEL_F0,
  WATER_EXCLUDED_AREAS,
  WATER_LAKE_PAINTS,
  WATER_LAKE_TOLERANCE,
  WATER_OCEAN_COLOR,
  WATER_OCEAN_TINT,
  WATER_OCEAN_TINT_STRENGTH,
  WATER_OCEAN_TOLERANCE,
  WATER_SKY_COLOR,
  WATER_SKY_STRENGTH,
  TERRAIN_ROUGHNESS,
  WATER_ROUGHNESS,
} from './constants.ts';
import { gamePlaneToWorldXZ } from './coords.ts';
import type { TilesMeta } from './three-map-types.ts';

/** The terrain material's node slots that turn water texels into a flat, reflective surface. */
export interface WaterNodes {
  colorNode: Node<'vec4'>;
  roughnessNode: Node<'float'>;
  normalNode: Node<'vec3'>;
  emissiveNode: Node<'vec3'>;
}

type Rgb = readonly [number, number, number];

const srgb = ([r, g, b]: Rgb) => vec3(r / 255, g / 255, b / 255);

/** Distance from `c` to the colour segment `from`..`to` (a single colour when equal). */
const segmentDistance = (c: Node<'vec3'>, from: Rgb, to: Rgb): Node<'float'> => {
  const a = srgb(from);
  const span = [to[0] - from[0], to[1] - from[1], to[2] - from[2]].map((v) => v / 255);
  const lengthSq = span[0] ** 2 + span[1] ** 2 + span[2] ** 2;
  if (lengthSq === 0) return distance(c, a);
  const d = vec3(span[0], span[1], span[2]);
  return distance(c, a.add(d.mul(clamp(dot(c.sub(a), d).div(lengthSq), 0, 1))));
};

/** 1 within `inner` of the colour chain `paint` (one colour or more), fading to 0 at `outer`. */
const colourMask = (
  c: Node<'vec3'>,
  paint: readonly Rgb[],
  { inner, outer }: { inner: number; outer: number },
) => {
  let dist = segmentDistance(c, paint[0], paint[0]);
  for (let i = 1; i < paint.length; i++) {
    const link = segmentDistance(c, paint[i - 1], paint[i]);
    dist = i === 1 ? link : min(dist, link);
  }
  return float(1).sub(smoothstep(inner, outer, dist));
};

function buildWaterNodes(meta: TilesMeta): WaterNodes {
  // Each material's own `map`: one node graph serves every patch. The renderer caches a
  // material's build by its nodes' ids, so a graph per patch would rebuild the shader per patch.
  const sample = materialReference('map', 'texture') as unknown as Node<'vec4'>;
  // The texture is sRGB, so the sample is linear; the reference colours are stored bytes. The
  // exact transfer matters: a 2.2 gamma is off by ~0.025 on dark colours like the lakes.
  const stored = sRGBTransferOETF(sample.rgb) as Node<'vec3'>;
  const ocean = colourMask(stored, [WATER_OCEAN_COLOR], WATER_OCEAN_TOLERANCE);
  const lake = WATER_LAKE_PAINTS.map((paint) =>
    colourMask(stored, paint, WATER_LAKE_TOLERANCE),
  ).reduce((a, b) => max(a, b));
  let water: Node<'float'> = max(ocean, lake);
  for (const area of WATER_EXCLUDED_AREAS) {
    const [x0, z0] = gamePlaneToWorldXZ(area.minX, area.minY, meta);
    const [x1, z1] = gamePlaneToWorldXZ(area.maxX, area.maxY, meta);
    const { x, z } = positionWorld;
    const inside = step(Math.min(x0, x1), x)
      .mul(step(x, Math.max(x0, x1)))
      .mul(step(Math.min(z0, z1), z))
      .mul(step(z, Math.max(z0, z1)));
    water = water.mul(float(1).sub(inside));
  }

  // Everything in view space, off a flat surface whatever the terrain mesh does.
  const up = cameraViewMatrix.mul(vec4(0, 1, 0, 0)).xyz.normalize();
  const toEye = positionViewDirection;
  // Schlick fresnel: the sky's reflection, faint from above and strong toward the horizon.
  const facing = max(dot(up, toEye), 0);
  const fresnel = mix(float(WATER_FRESNEL_F0), float(1), pow(float(1).sub(facing), 5));
  const sky = color(WATER_SKY_COLOR).mul(fresnel.mul(WATER_SKY_STRENGTH));

  return {
    colorNode: vec4(
      mix(sample.rgb, color(WATER_OCEAN_TINT), ocean.mul(WATER_OCEAN_TINT_STRENGTH)),
      1,
    ),
    // The sun glint: the standard specular off the flat surface at a low roughness.
    roughnessNode: mix(float(TERRAIN_ROUGHNESS), float(WATER_ROUGHNESS), water),
    // Any trace of water faces straight up: a partial tilt (the shallow coastal blend, a pond's
    // rim) on the stepped seabed lights up like a tilted mirror.
    normalNode: mix(normalView, up, smoothstep(0, WATER_FLAT_NORMAL_BY, water)).normalize(),
    emissiveNode: sky.mul(water),
  };
}

const shared = new WeakMap<TilesMeta, WaterNodes>();

/**
 * Bakes water into the terrain from each patch's own colour texture (the material's `map`):
 * texels painted in the ocean or a lake colour are lit as a flat, glossy surface (a sun glint)
 * with a fresnel sky sheen, and the ocean is tinted like the translucent layer it replaces.
 * `WATER_EXCLUDED_AREAS` are never water. Everything else is untouched. Shared by every terrain material.
 */
export function waterNodes(meta: TilesMeta): WaterNodes {
  let nodes = shared.get(meta);
  if (!nodes) shared.set(meta, (nodes = buildWaterNodes(meta)));
  return nodes;
}
