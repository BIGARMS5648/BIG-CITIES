import { describe, expect, test } from 'vitest';
import { Ctrl, Dir, Zone, roadKey, tileIdx, type RoadPiece, type RoadTypeId } from '../types';
import { testWorld } from '../roads/testWorld';
import { RESERVED_ROUNDABOUT } from '../roads/network';
import type { World } from '../world';
import { accessValid, fitLot, frontTiles, hasLot, lotCandidates, lotTiles, relinkAccess, strandsBackTile } from './lots';

/** Puts a flat piece of `type` on (x, z) of the map at terrain level of that tile (or q). */
function put(w: World, idx: number, type: RoadTypeId = 'street', extra: Partial<RoadPiece> = {}): void {
  const q = extra.q ?? 2 * w.height[idx];
  w.roads.set(roadKey(idx, q), { idx, q, type, conn: 0b1010, exits: 0b1010, ramp: 0, rampDir: Dir.N, ctrl: Ctrl.None, ...extra });
}
const zoneRect = (w: World, x0: number, z0: number, x1: number, z1: number, zone: Zone) => {
  for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) w.zone[tileIdx(x, z)] = zone;
};

// A street along row 2 of a 8×6 drawing (map rows 102), zoned ResLow above and below.
function street() {
  const m = testWorld(`
    ........
    ........
    ........
    ........
    ........
    ........`);
  for (let x = 0; x < 8; x++) put(m.w, m.idx(x, 2));
  zoneRect(m.w, m.x0, m.z0, m.x0 + 7, m.z0 + 1, Zone.ResLow);
  zoneRect(m.w, m.x0, m.z0 + 3, m.x0 + 7, m.z0 + 5, Zone.ResLow);
  return m;
}

describe('lots', () => {
  test('a lot faces the road: rot is the side the road is on, access is the piece in front of the first front tile', () => {
    const m = street();
    const south = fitLot(m.w, m.idx(3, 1), Dir.S, 2, 1)!; // above the street, facing south
    expect(south).toMatchObject({ x: m.x0 + 3, z: m.z0 + 1, w: 2, d: 1, rot: Dir.S, zone: Zone.ResLow, access: roadKey(m.idx(3, 2), 0) });
    const north = fitLot(m.w, m.idx(3, 3), Dir.N, 1, 1)!; // below the street, facing north
    expect(north).toMatchObject({ x: m.x0 + 3, z: m.z0 + 3, rot: Dir.N, access: roadKey(m.idx(3, 2), 0) });
    expect(fitLot(m.w, m.idx(3, 1), Dir.N, 1, 1)).toBeNull(); // no road on that side
    expect(fitLot(m.w, m.idx(3, 0), Dir.S, 1, 1)).toBeNull(); // two rows away from the road
  });

  test('a lot two deep extends away from the road; tiles deeper than any lot stay without one', () => {
    const m = street();
    m.w.zone.fill(0);
    zoneRect(m.w, m.x0, m.z0 + 3, m.x0 + 7, m.z0 + 5, Zone.Industry);
    const lot = fitLot(m.w, m.idx(0, 3), Dir.N, 3, 2)!;
    expect(lotTiles(lot)).toEqual([m.idx(0, 3), m.idx(1, 3), m.idx(2, 3), m.idx(0, 4), m.idx(1, 4), m.idx(2, 4)]);
    expect(hasLot(m.w, m.idx(0, 5))).toBe(false); // the third row is served by no road
  });

  test('every front tile must be served; every lot tile free, same zone and level', () => {
    const m = street();
    m.w.roads.delete(roadKey(m.idx(4, 2), 0));
    expect(fitLot(m.w, m.idx(3, 1), Dir.S, 2, 1)).toBeNull(); // second front tile has no road
    expect(fitLot(m.w, m.idx(2, 1), Dir.S, 2, 1)).not.toBeNull();
    m.w.zone[m.idx(1, 1)] = Zone.ComLow;
    expect(fitLot(m.w, m.idx(0, 1), Dir.S, 2, 1)).toBeNull(); // mixed zones
    m.w.height[m.idx(6, 1)] = 1;
    expect(fitLot(m.w, m.idx(5, 1), Dir.S, 2, 1)).toBeNull(); // mixed levels
    expect(fitLot(m.w, m.idx(6, 1), Dir.S, 1, 1)).toBeNull(); // level 1 is not served by a level-0 road
    m.w.buildingAt[m.idx(7, 3)] = 9;
    expect(fitLot(m.w, m.idx(7, 3), Dir.N, 1, 1)).toBeNull();
    m.w.reserved[m.idx(6, 3)] = RESERVED_ROUNDABOUT;
    expect(fitLot(m.w, m.idx(6, 3), Dir.N, 1, 1)).toBeNull();
    m.w.water[m.idx(5, 3)] = 3;
    expect(fitLot(m.w, m.idx(5, 3), Dir.N, 1, 1)).toBeNull();
    put(m.w, m.idx(4, 3), 'street', { q: 6 }); // a bridge deck above the tile
    expect(fitLot(m.w, m.idx(4, 3), Dir.N, 1, 1)).toBeNull();
  });

  test('unowned tiles never take a lot', () => {
    const m = testWorld('...\n...', { x0: 142, z0: 100 }); // columns 142..144 straddle the start parcel edge (x 143 | 144)
    for (let x = 0; x < 3; x++) put(m.w, m.idx(x, 0));
    zoneRect(m.w, 142, 101, 144, 101, Zone.ResLow);
    expect(hasLot(m.w, m.idx(1, 1))).toBe(true);
    expect(hasLot(m.w, m.idx(2, 1))).toBe(false);
  });

  test('ramps, bridges, highways and roundabout rings do not serve lots', () => {
    const m = street();
    put(m.w, m.idx(1, 2), 'highway');
    expect(hasLot(m.w, m.idx(1, 1))).toBe(false);
    m.w.roads.delete(roadKey(m.idx(2, 2), 0));
    put(m.w, m.idx(2, 2), 'street', { ramp: 1, rampDir: Dir.E, conn: 0b1010 });
    expect(hasLot(m.w, m.idx(2, 1))).toBe(false);
    m.w.reserved[m.idx(5, 3)] = RESERVED_ROUNDABOUT; // (4..6, 2..4) would be its ring: (5, 2) becomes a ring tile
    expect(hasLot(m.w, m.idx(5, 1))).toBe(false);
  });

  test('a corner tile facing two roads prefers the lower Dir; candidates list the largest size first', () => {
    const m = testWorld('....\n....\n....\n....');
    for (let z = 0; z < 4; z++) put(m.w, m.idx(0, z));
    for (let x = 0; x < 4; x++) put(m.w, m.idx(x, 0));
    zoneRect(m.w, m.x0 + 1, m.z0 + 1, m.x0 + 3, m.z0 + 3, Zone.ResLow);
    const c = lotCandidates(m.w, m.idx(1, 1));
    // 2×1 would strand (2, 2) facing N or W; 1×1 facing N leaves (1, 2), which the west street serves.
    expect(c.map((l) => [l.w, l.d, l.rot])).toEqual([[2, 2, Dir.N], [1, 2, Dir.N], [1, 1, Dir.N]]);
    const west = lotCandidates(m.w, m.idx(1, 2));
    expect(west.map((l) => [l.w, l.d, l.rot])).toEqual([[2, 2, Dir.W], [1, 2, Dir.W]]);
    expect(frontTiles(west[0])).toEqual([m.idx(1, 2), m.idx(1, 3)]);
  });

  test('access check and re-link stay on the same front row', () => {
    const m = street();
    const lot = fitLot(m.w, m.idx(3, 1), Dir.S, 2, 1)!;
    const b = { id: 1, def: 'res.low.2x1.1', ...lot, level: 1 as const, state: 'active' as const, progress: 1 };
    expect(accessValid(m.w, b)).toBe(true);
    m.w.roads.delete(roadKey(m.idx(3, 2), 0));
    expect(accessValid(m.w, b)).toBe(false);
    expect(relinkAccess(m.w, b)).toBe(roadKey(m.idx(4, 2), 0));
    m.w.roads.delete(roadKey(m.idx(4, 2), 0));
    expect(relinkAccess(m.w, b)).toBe(-1);
  });

  describe('stranded back tiles', () => {
    /** A street on row 0 and `deep` zoned rows below it (and a street below those when `twoStreets`). */
    function block(deep: number, twoStreets: boolean) {
      const m = testWorld(Array.from({ length: deep + 2 }, () => '......').join('\n'));
      for (let x = 0; x < 6; x++) put(m.w, m.idx(x, 0));
      if (twoStreets) for (let x = 0; x < 6; x++) put(m.w, m.idx(x, deep + 1));
      zoneRect(m.w, m.x0, m.z0 + 1, m.x0 + 5, m.z0 + deep, Zone.ResLow);
      return m;
    }

    test('a depth-1 lot strands a free, same-zone back tile that no other road serves', () => {
      const m = block(4, true);
      expect(strandsBackTile(m.w, fitLot(m.w, m.idx(2, 1), Dir.N, 1, 1)!)).toBe(true);
      expect(strandsBackTile(m.w, fitLot(m.w, m.idx(2, 1), Dir.N, 2, 1)!)).toBe(true);
      expect(strandsBackTile(m.w, fitLot(m.w, m.idx(2, 1), Dir.N, 1, 2)!)).toBe(false); // depth 2 never strands
      expect(lotCandidates(m.w, m.idx(2, 1)).map((l) => [l.w, l.d])).toEqual([[2, 2], [1, 2]]);
    });

    test('back tiles that are served, built, zoned otherwise or on another level are not stranded', () => {
      const two = block(2, true); // the back row is served by the second street
      expect(strandsBackTile(two.w, fitLot(two.w, two.idx(2, 1), Dir.N, 1, 1)!)).toBe(false);
      const strip = block(1, false); // only the front row is zoned
      expect(lotCandidates(strip.w, strip.idx(2, 1)).map((l) => [l.w, l.d])).toEqual([[2, 1], [1, 1]]);
      const m = block(4, true);
      m.w.buildingAt[m.idx(2, 2)] = 5;
      expect(strandsBackTile(m.w, fitLot(m.w, m.idx(2, 1), Dir.N, 1, 1)!)).toBe(false);
      m.w.zone[m.idx(3, 2)] = Zone.ComLow;
      expect(strandsBackTile(m.w, fitLot(m.w, m.idx(3, 1), Dir.N, 1, 1)!)).toBe(false);
      m.w.height[m.idx(4, 2)] = 1;
      expect(strandsBackTile(m.w, fitLot(m.w, m.idx(4, 1), Dir.N, 1, 1)!)).toBe(false);
      put(m.w, m.idx(5, 2)); // the tile behind column 5 is a road: nothing to strand
      expect(strandsBackTile(m.w, fitLot(m.w, m.idx(5, 1), Dir.N, 1, 1)!)).toBe(false);
    });

    test('a back tile served from its side is not stranded', () => {
      const m = block(4, true);
      put(m.w, m.idx(0, 2)); // a side street stub at column 0, row 2
      expect(strandsBackTile(m.w, fitLot(m.w, m.idx(1, 1), Dir.N, 1, 1)!)).toBe(false);
    });

    test('when every fitting lot would strand, the unfiltered lots are offered', () => {
      const m = block(4, true);
      // Only depth-1 sizes (no table has that today, see lotCandidates): both strand row 2.
      const lots = lotCandidates(m.w, m.idx(2, 1), undefined, [[2, 1], [1, 1]]);
      expect(lots.map((l) => [l.w, l.d, l.rot])).toEqual([[2, 1, Dir.N], [1, 1, Dir.N]]);
      expect(lots.every((l) => strandsBackTile(m.w, l))).toBe(true);
    });
  });
});
