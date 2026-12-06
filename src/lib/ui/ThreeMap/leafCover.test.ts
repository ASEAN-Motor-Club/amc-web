import { describe, expect, it } from 'vitest';
import {
  ancestorKeys,
  markSeams,
  nearestLoaded,
  patchBase,
  resolveLeaf,
  type Patch,
} from './leafCover.ts';
import type { LoadedTiles } from './leafCover.ts';

function tiles(keys: string[]): LoadedTiles {
  const has = new Set(keys);
  const desc = new Set<string>();
  for (const key of keys) {
    const [z, x, y] = key.split('_').map(Number);
    for (const a of ancestorKeys(z, x, y)) desc.add(a);
  }
  return { has: (k) => has.has(k), hasDescendant: (k) => desc.has(k) };
}

describe('resolveLeaf', () => {
  it('draws a loaded leaf from its own tile', () => {
    const out: Patch[] = [];
    const loaded = tiles(['1_0_0', '3_2_2']);
    expect(resolveLeaf(loaded, 5, [3, 2, 2], '1_0_0', out)).toBe(true);
    expect(out.map((p) => p.src)).toEqual(['3_2_2']);
  });

  it('crops the nearest loaded ancestor when nothing finer is loaded', () => {
    const out: Patch[] = [];
    const loaded = tiles(['1_0_0', '2_0_0']);
    const ancestor = nearestLoaded(loaded, 4, 1, 1);
    expect(ancestor).toBe('2_0_0');
    expect(resolveLeaf(loaded, 5, [4, 1, 1], ancestor, out)).toBe(false);
    expect(out).toEqual([{ key: '4_1_1<2_0_0', leaf: [4, 1, 1], src: '2_0_0' }]);
  });

  it('keeps loaded children sharp and crops only the missing ones', () => {
    // z2 leaf (0,0); three of its four z3 children are loaded, (1,1) is not.
    const loaded = tiles(['1_0_0', '3_0_0', '3_1_0', '3_0_1']);
    const out: Patch[] = [];
    const ancestor = nearestLoaded(loaded, 2, 0, 0);
    expect(resolveLeaf(loaded, 5, [2, 0, 0], ancestor, out)).toBe(false);
    const bySrc = Object.fromEntries(out.map((p) => [p.leaf.join('_'), p.src]));
    expect(bySrc).toEqual({
      '3_0_0': '3_0_0',
      '3_1_0': '3_1_0',
      '3_0_1': '3_0_1',
      '3_1_1': '1_0_0',
    });
  });

  it('produces non-overlapping footprints that tile the leaf exactly', () => {
    const loaded = tiles(['1_0_0', '4_0_0', '4_1_1']);
    const out: Patch[] = [];
    resolveLeaf(loaded, 5, [2, 0, 0], '1_0_0', out);
    // Area in z5 cells: every patch footprint, summed, equals the leaf's.
    const cells = out.reduce((sum, p) => sum + 4 ** (5 - p.leaf[0]), 0);
    expect(cells).toBe(4 ** (5 - 2));
  });

  it('draws nothing for a leaf with no data at all', () => {
    const out: Patch[] = [];
    expect(resolveLeaf(tiles([]), 5, [3, 0, 0], undefined, out)).toBe(false);
    expect(out).toEqual([]);
  });
});

describe('markSeams', () => {
  const own = (z: number, x: number, y: number): Patch => {
    const key = `${z}_${x}_${y}`;
    return { key: `${key}<${key}`, leaf: [z, x, y], src: key };
  };

  it('leans only the edges that meet another zoom or nothing', () => {
    // Two zoom-4 leaves side by side; west of them a zoom-3 leaf.
    const [a, b] = markSeams([own(4, 2, 2), own(4, 3, 2), own(3, 0, 1)]);
    // a: north, south and west have no zoom-4 neighbour; east is b.
    expect(a.lean).toEqual([true, true, true, false]);
    expect(b.lean).toEqual([true, true, false, true]);
    expect(a.key).toBe('4_2_2<4_2_2|1110');
    expect(patchBase(a.key)).toBe('4_2_2<4_2_2');
  });

  it('leans between two leaves of one zoom drawn from data of different zooms', () => {
    const crop: Patch = { key: '4_3_2<3_1_1', leaf: [4, 3, 2], src: '3_1_1' };
    const [a] = markSeams([own(4, 2, 2), crop]);
    expect(a.lean?.[3]).toBe(true);
  });
});
