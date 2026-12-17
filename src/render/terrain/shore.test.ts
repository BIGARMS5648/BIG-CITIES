import { BufferGeometry, Color } from 'three';
import { describe, expect, it } from 'vitest';
import { WATER_LOOK } from '../../content/palette';
import { MAP_W, Water } from '../../sim/types';
import { World } from '../../sim/world';
import { buildChunkGeometry, type TerrainKit } from './chunks';
import { TerrainField } from './groundField';

// A kit without models: enough for cells on one level (no cliffs, no falls).
const kit = {
  pieces: {} as TerrainKit['pieces'],
  grass: new Color(0.1, 0.4, 0.05), sand: new Color(0.6, 0.5, 0.3), stone: new Color(0.4, 0.4, 0.4), cliff: new Color(0.4, 0.3, 0.2),
  water: { color: new Color(0.2, 0.4, 0.6), fallColor: new Color(0.5, 0.8, 0.9), stripe: new Float32Array() },
} as TerrainKit;

function build(tiles: [number, number][]) {
  const w = World.empty();
  w.height.fill(1);
  for (const [x, z] of tiles) w.water[z * MAP_W + x] = Water.River;
  const g = buildChunkGeometry(w, new TerrainField(w, kit), kit, 0, 0);
  return { terrain: g.terrain as BufferGeometry, water: g.water as BufferGeometry };
}

/** Interpolated water column at (x, z), from the water triangles covering it; null if none. */
function columnAt(water: BufferGeometry, x: number, z: number): number | null {
  const p = water.getAttribute('position'), a = water.getAttribute('aWater');
  for (let t = 0; t < p.count; t += 3) {
    const [ax, az, bx, bz, cx, cz] = [p.getX(t), p.getZ(t), p.getX(t + 1), p.getZ(t + 1), p.getX(t + 2), p.getZ(t + 2)];
    const d = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
    const l0 = ((bz - cz) * (x - cx) + (cx - bx) * (z - cz)) / d;
    const l1 = ((cz - az) * (x - cx) + (ax - cx) * (z - cz)) / d;
    const l2 = 1 - l0 - l1;
    if (l0 >= -1e-6 && l1 >= -1e-6 && l2 >= -1e-6) return l0 * a.getZ(t) + l1 * a.getZ(t + 1) + l2 * a.getZ(t + 2);
  }
  return null;
}

// A river one tile wide that steps diagonally (4-connected staircase) and one that only touches at corners.
const staircase: [number, number][] = [];
const diagonal: [number, number][] = [];
for (let k = 0; k < 8; k++) {
  staircase.push([3 + k, 3 + k], [4 + k, 3 + k]);
  diagonal.push([3 + k, 3 + k]);
}

describe('shore cells (marching squares on the tile centres)', () => {
  it('lays the water surface on the ground vertices (shared outline)', () => {
    const { terrain, water } = build(staircase);
    const key = (x: number, z: number) => `${x.toFixed(4)},${z.toFixed(4)}`;
    const ground = new Set<string>();
    const tp = terrain.getAttribute('position');
    for (let i = 0; i < tp.count; i++) ground.add(key(tp.getX(i), tp.getZ(i)));
    const wp = water.getAttribute('position');
    for (let i = 0; i < wp.count; i++) expect(ground.has(key(wp.getX(i), wp.getZ(i)))).toBe(true);
  });

  it('keeps the channel open through every diagonal step (no pinch)', () => {
    for (const tiles of [staircase, diagonal]) {
      const { water } = build(tiles);
      // Each step: the point where the two tiles of the step meet, and the centres of both tiles.
      for (let k = 0; k < 7; k++) {
        const [x, z] = tiles[tiles === staircase ? 2 * k + 1 : k];
        for (const [px, pz] of [[x + 0.5, z + 0.5], [x + 1, z + 1]]) {
          const c = columnAt(water, px, pz);
          expect(c, `water at (${px}, ${pz})`).not.toBeNull();
          expect(c!).toBeGreaterThan(WATER_LOOK.foamColumn);
        }
      }
    }
  });

  it('has foam only on the outline: the column is deep at every water tile centre', () => {
    const { water } = build(staircase);
    for (const [x, z] of staircase) expect(columnAt(water, x + 0.5, z + 0.5)!).toBeGreaterThan(WATER_LOOK.foamColumn);
  });

  it('cuts a lone land corner along the diagonal (no tooth)', () => {
    // Land tile (5, 6) with water on three sides: the cell around its SE corner (6, 7) has three water
    // tiles, so the land corner is cut along the chord x + z = 12.5 and a point just inside the
    // tile's corner is water.
    const { water } = build([[5, 5], [6, 5], [6, 6], [5, 7], [6, 7], [7, 5], [7, 6], [7, 7]]);
    expect(columnAt(water, 5.95, 6.95)).not.toBeNull();
  });
});

describe('ground under water (one border line on water)', () => {
  it('flags exactly the ground covered by the water surface (aWet), so the bed draws no border there', () => {
    const { terrain, water } = build(staircase);
    const p = terrain.getAttribute('position'), wetA = terrain.getAttribute('aWet');
    expect(wetA.count).toBe(p.count);
    let wet = 0, dry = 0;
    for (let t = 0; t < p.count; t += 3) {
      const cx = (p.getX(t) + p.getX(t + 1) + p.getX(t + 2)) / 3, cz = (p.getZ(t) + p.getZ(t + 1) + p.getZ(t + 2)) / 3;
      const covered = columnAt(water, cx, cz) !== null;
      expect(wetA.getX(t), `triangle at ${cx.toFixed(2)},${cz.toFixed(2)}`).toBe(covered ? 1 : 0);
      expect(wetA.getX(t + 1)).toBe(wetA.getX(t));
      if (covered) wet++;
      else dry++;
    }
    expect(wet).toBeGreaterThan(0);
    expect(dry).toBeGreaterThan(0);
  });
});
