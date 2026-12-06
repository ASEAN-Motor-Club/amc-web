import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { TILE_LEVEL_COLORS } from './constants.ts';
import { tileLevelColor } from './debugTint.ts';

describe('tileLevelColor', () => {
  it('maps each data zoom to its ramp colour', () => {
    const c = new THREE.Color();
    for (let z = 1; z < TILE_LEVEL_COLORS.length; z++) {
      expect(tileLevelColor(z, z, c).getHex()).toBe(new THREE.Color(TILE_LEVEL_COLORS[z]).getHex());
    }
  });

  it('darkens a crop of a coarser ancestor', () => {
    const own = tileLevelColor(3, 3, new THREE.Color());
    const crop = tileLevelColor(3, 5, new THREE.Color());
    expect(crop.r).toBeLessThan(own.r);
    expect(crop.g).toBeLessThan(own.g);
  });

  it('clamps zooms outside the ramp', () => {
    const c = new THREE.Color();
    expect(tileLevelColor(99, 99, c).getHex()).toBe(
      new THREE.Color(TILE_LEVEL_COLORS.at(-1)).getHex(),
    );
  });
});
