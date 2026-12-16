// Test support: small hand-built worlds drawn in ASCII. Not used by the game.
import { World } from '../world';
import { Feature, START_PARCEL, Water, Zone, tileIdx, type TileIndex } from '../types';

export interface TestMap {
  w: World;
  /** Tile index of map-local coordinates (relative to the drawing's top-left corner). */
  idx(x: number, z: number): TileIndex;
  x0: number;
  z0: number;
}

/**
 * Draws `ascii` onto an empty world with its top-left corner at (x0, z0) (default: inside the
 * start parcel, which is the only owned parcel unless `owned` says otherwise). Tiles outside the
 * drawing are level-0 land. One character per tile, rows separated by newlines, spaces ignored:
 * - `0`..`7`: land at that level (`.` = level 0)
 * - `~`: water at level 0
 * - `B`: level-0 land with a building (buildingAt = 1)
 * - `T`: level-0 land with a tree
 * - `Z`: level-0 land zoned ResLow
 */
export function testWorld(ascii: string, opts: { x0?: number; z0?: number; owned?: readonly number[] } = {}): TestMap {
  const x0 = opts.x0 ?? 100, z0 = opts.z0 ?? 100;
  const w = World.empty();
  for (const p of opts.owned ?? [START_PARCEL]) w.owned[p] = 1;
  const rows = ascii.split('\n').map((r) => r.replace(/\s+/g, '')).filter((r) => r.length > 0);
  rows.forEach((row, z) => {
    [...row].forEach((ch, x) => {
      const i = tileIdx(x0 + x, z0 + z);
      if (ch >= '0' && ch <= '7') w.height[i] = Number(ch);
      else if (ch === '~') w.water[i] = Water.Lake;
      else if (ch === 'B') w.buildingAt[i] = 1;
      else if (ch === 'T') w.feature[i] = Feature.Tree;
      else if (ch === 'Z') w.zone[i] = Zone.ResLow;
      else if (ch !== '.') throw new Error(`testWorld: unknown tile '${ch}'`);
    });
  });
  return { w, idx: (x, z) => tileIdx(x0 + x, z0 + z), x0, z0 };
}
