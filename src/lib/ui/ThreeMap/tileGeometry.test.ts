import { describe, expect, it } from 'vitest';
import { buildTileGeometry } from './tileGeometry.ts';

const rect = { worldX0: 0, worldZ0: 0, tileSize: 1000 };
const HALO = 46;

describe('buildTileGeometry greedy merge', () => {
  it('draws a smooth slope with far fewer triangles than a rough surface', () => {
    const slope = new Uint16Array(HALO * HALO);
    const rough = new Uint16Array(HALO * HALO);
    for (let r = 0; r < HALO; r++) {
      for (let c = 0; c < HALO; c++) {
        slope[r * HALO + c] = 30000 + c * 4;
        rough[r * HALO + c] = 30000 + ((r * 7 + c * 13) % 5) * 800;
      }
    }
    const smooth = (buildTileGeometry(slope, rect).index?.count ?? 0) / 3;
    const bumpy = (buildTileGeometry(rough, rect).index?.count ?? 0) / 3;
    expect(smooth).toBeLessThan(bumpy / 10);
  });
});
