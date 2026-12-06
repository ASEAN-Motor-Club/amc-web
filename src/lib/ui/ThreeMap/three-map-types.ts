import type * as THREE from 'three';

export interface TilesMeta {
  widthMeters: number;
  heightMeters: number;
  /** World origin (game UE coords, meters) - the corner tiles.json calls origin*. */
  originXMeters: number;
  originYMeters: number;
  maxZoom: number;
  oceanLevelMeters: number | null;
  minZ: number;
  maxZ: number;
  tileInnerResolution: number;
  tileSampleCount: number;
  [key: string]: unknown;
}

export type LeafTile = readonly [z: number, x: number, y: number];

export interface ActiveTile {
  mesh: THREE.Mesh;
  /** The tile's own terrain geometry; null for flat tiles, which share one unit square. */
  geometry: THREE.BufferGeometry | null;
  material: THREE.Material;
  texture: THREE.Texture;
  /** The footprint this patch covers (the tile's own, or the leaf a crop fills). */
  z: number;
  x: number;
  y: number;
  /** Zoom of the data actually drawn: below `z` while a coarser ancestor stands in. */
  dataZ: number;
}

export interface RawTilesJson {
  maxZoom: number;
  tileInnerResolution: number;
  tileSampleCount: number;
  widthCm: number;
  heightCm: number;
  originXCm: number;
  originYCm: number;
  minZ: number;
  maxZ: number;
  oceanLevelCm: number | null;
}
