import { describe, expect, it } from 'vitest';
import { GROUND_LOOK } from '../../content/palette';
import { Feature, Ground, LEVEL_H, MAP_W } from '../../sim/types';
import { World } from '../../sim/world';
import { featurePlacement } from './nature';

describe('featurePlacement', () => {
  it('stands the model on the ground by its lowest point', () => {
    const w = World.empty();
    const i = 40 * MAP_W + 40;
    w.height[i] = 2;
    w.feature[i] = Feature.Tree;
    const p = featurePlacement(w, i, () => -0.05)!;
    expect(p.y).toBeCloseTo(2 * LEVEL_H + 0.05 * p.scale!, 6);
  });

  it('keeps rocks on rocky ground in clusters: whole blocks survive, about half of them', () => {
    const w = World.empty();
    const B = GROUND_LOOK.rockProps.block;
    let kept = 0, total = 0;
    const blocks = new Map<string, boolean[]>();
    for (let z = 0; z < 128; z++)
      for (let x = 0; x < 128; x++) {
        const i = z * MAP_W + x;
        w.ground[i] = Ground.Rock;
        w.feature[i] = Feature.Rock;
        const p = featurePlacement(w, i);
        total++;
        if (p) {
          kept++;
          // Leaning toward the block centre, but never off its own tile by more than half a tile.
          expect(Math.abs(p.x - (x + 0.5))).toBeLessThanOrEqual(GROUND_LOOK.rockProps.pull + 0.12 + 1e-9);
        }
        const key = `${Math.floor(x / B)},${Math.floor(z / B)}`;
        blocks.set(key, [...(blocks.get(key) ?? []), !!p]);
      }
    expect(kept / total).toBeGreaterThan(0.35);
    expect(kept / total).toBeLessThan(0.65);
    for (const flags of blocks.values()) expect(new Set(flags).size).toBe(1);
    // Rocks on grass are not thinned.
    const g = World.empty();
    g.feature[5] = Feature.Rock;
    expect(featurePlacement(g, 5)).not.toBeNull();
  });
});
