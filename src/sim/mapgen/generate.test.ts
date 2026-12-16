import { describe, expect, test } from 'vitest';
import { Resource, START_PARCEL, Water } from '../types';
import { generate } from './generate';
import {
  entryReachesStartParcel, flatShareOfStartParcel, hardRuleViolations, hashGenerated, landmassSizes,
  levelHistogram, longestStraightEdge, maxNeighborStep, outerIslands, parcelWaterShares, resourceCounts,
  riverProblems, riverShapeStats, riverStats, sliverCount, startWaterAccess, waterShare,
} from './inspect';
import { PRESETS, PRESET_IDS, type MapPresetId } from './presets';

const cache = new Map<string, ReturnType<typeof generate>>();
const gen = (p: MapPresetId, seed = PRESETS[p].seed) => {
  const k = `${p}:${seed}`;
  if (!cache.has(k)) cache.set(k, generate(seed, p));
  return cache.get(k)!;
};

test.each(PRESET_IDS)('%s: deterministic and playable', (p) => {
  const a = gen(p), b = generate(PRESETS[p].seed, p);
  expect(hashGenerated(a)).toBe(hashGenerated(b));
  expect(maxNeighborStep(a)).toBeLessThanOrEqual(1);
  expect(sliverCount(a)).toBe(0);
  expect(flatShareOfStartParcel(a)).toBeGreaterThanOrEqual(0.6);
  expect(entryReachesStartParcel(a)).toBe(true);
  expect(hardRuleViolations(a, p)).toEqual([]);
});

test('different seeds give different maps', () => {
  expect(hashGenerated(gen('plains', 1))).not.toBe(hashGenerated(gen('plains', 2)));
});

const EXTRA_SEEDS = [1, 77, 4242, 90001, 123456789];
describe.each(PRESET_IDS)('%s with other seeds', (p) => {
  test.each(EXTRA_SEEDS)('seed %i keeps every hard rule', (seed) => {
    expect(hardRuleViolations(gen(p, seed), p)).toEqual([]);
  });
});

const RIVER_PRESETS = PRESET_IDS.filter((p) => p !== 'islands');
describe.each(RIVER_PRESETS)('%s rivers', (p) => {
  test.each([PRESETS[p].seed, ...EXTRA_SEEDS])('seed %i: rivers wander and widen downstream', (seed) => {
    const s = riverShapeStats(gen(p, seed));
    expect(s.courses.length).toBeGreaterThanOrEqual(1);
    expect(s.longestStraightRun).toBeLessThanOrEqual(10);
    expect(s.turnShare).toBeGreaterThanOrEqual(0.3);
    const main = s.courses[0];
    if (p === 'plains' || p === 'valley') expect(main.widths.filter((w) => w >= 3).length).toBeGreaterThanOrEqual(70);
    else expect(main.widths.filter((w) => w >= 2).length).toBeGreaterThanOrEqual(50);
    // Narrow at the source.
    expect(Math.min(...main.widths.slice(0, 5))).toBeLessThanOrEqual(2);
  });
});

test.each(PRESET_IDS)('%s: water within reach of the start, without stranding it', (p) => {
  const a = startWaterAccess(gen(p));
  expect(a.shoreTiles).toBeGreaterThanOrEqual(16);
  expect(a.waterShare).toBeLessThanOrEqual(0.12);
  expect(a.connectedLandShare).toBeGreaterThanOrEqual(0.55);
});

test.each(PRESET_IDS)('%s: terrace edges are not long straight lines', (p) => {
  for (const seed of [PRESETS[p].seed, ...EXTRA_SEEDS.slice(0, 2)]) expect(longestStraightEdge(gen(p, seed)), `seed ${seed}`).toBeLessThanOrEqual(14);
});

test('valley: the main river runs down the valley into the sea', () => {
  const m = gen('valley');
  const main = riverShapeStats(m).courses[0];
  const last = main.tiles[main.tiles.length - 1];
  const dir = m.flow[last] - 1;
  const mouth = last + [-240, 1, 240, -1][dir];
  expect(m.water[mouth]).toBe(Water.Sea);
});

test.each([PRESETS.islands.seed, ...EXTRA_SEEDS])('islands seed %i: an archipelago of medium islands and small islets', (seed) => {
  const outer = outerIslands(gen('islands', seed));
  const medium = outer.filter((o) => o.size >= 400 && o.size <= 1500);
  const small = outer.filter((o) => o.size < 400);
  expect(medium.length).toBeGreaterThanOrEqual(2);
  expect(medium.length).toBeLessThanOrEqual(3);
  expect(medium.some((o) => o.gap <= 14)).toBe(true);
  expect(medium.some((o) => o.maxLevel >= 3)).toBe(true);
  expect(small.length).toBeGreaterThanOrEqual(2);
  expect(outer.filter((o) => o.size > 1500).length).toBe(0);
});

test('highlands has at least 4 distinct levels and a river that only flows downhill', () => {
  const m = gen('highlands');
  expect(levelHistogram(m).filter((n) => n > 0).length).toBeGreaterThanOrEqual(4);
  const rs = riverStats(m);
  expect(rs.rivers).toBeGreaterThanOrEqual(1);
  expect(rs.drops).toBeGreaterThanOrEqual(1);
  expect(riverProblems(m)).toEqual([]);
});

test('valley has a river, a level-1 floor and ridges of level 3 to 5', () => {
  const m = gen('valley');
  expect(riverStats(m).rivers).toBeGreaterThanOrEqual(1);
  const hist = levelHistogram(m);
  expect(hist[1]).toBeGreaterThan(hist[2]);
  expect(hist[3] + hist[4] + hist[5]).toBeGreaterThan(0.2 * 240 * 240);
});

test('plains is mostly levels 1 and 2 with a river', () => {
  const m = gen('plains');
  const hist = levelHistogram(m);
  expect((hist[1] + hist[2]) / (240 * 240)).toBeGreaterThan(0.7);
  expect(riverStats(m).rivers).toBeGreaterThanOrEqual(1);
});

test('bay has roughly a third of the map as sea', () => {
  const sea = waterShare(gen('bay'), Water.Sea);
  expect(sea).toBeGreaterThan(0.25);
  expect(sea).toBeLessThan(0.45);
});

test('islands: sea-dominated, one main island with the start parcel and 4 to 8 smaller ones', () => {
  const m = gen('islands');
  expect(waterShare(m, Water.Sea)).toBeGreaterThanOrEqual(0.45);
  const islands = landmassSizes(m).filter((s) => s >= 60);
  expect(islands.length).toBeGreaterThanOrEqual(5);
  expect(islands.length).toBeLessThanOrEqual(9);
});

test.each(PRESET_IDS)('%s: no more than the allowed number of drowned parcels', (p) => {
  const shares = parcelWaterShares(gen(p));
  const drowned = shares.filter((s, i) => i !== START_PARCEL && s > 0.85).length;
  expect(drowned).toBeLessThanOrEqual(p === 'bay' || p === 'islands' ? 6 : 0);
});

// Resources a preset cannot have: none so far (see the task report).
test.each(PRESET_IDS)('%s: at least 150 tiles of every resource', (p) => {
  const c = resourceCounts(gen(p));
  for (const r of [Resource.Fertile, Resource.Forest, Resource.Ore, Resource.Fish]) {
    expect(c[r], `resource ${r}`).toBeGreaterThanOrEqual(150);
  }
});

/** River tiles in a 2x2 block of river (width two or more), or lake tiles. */
function wideFreshWater(m: ReturnType<typeof generate>): Uint8Array {
  const out = new Uint8Array(m.water.length);
  const W = 240, R = Water.River;
  for (let i = 0; i < m.water.length; i++) {
    if (m.water[i] === Water.Lake) out[i] = 1;
    const x = i % W;
    if (x < W - 1 && i + W < m.water.length && m.water[i] === R && m.water[i + 1] === R && m.water[i + W] === R && m.water[i + W + 1] === R) {
      out[i] = out[i + 1] = out[i + W] = out[i + W + 1] = 1;
    }
  }
  return out;
}

test.each(RIVER_PRESETS)('%s: fertile land lies within 6 tiles of a wide river or a lake', (p) => {
  const m = gen(p), fresh = wideFreshWater(m);
  let nearRiver = 0;
  for (let i = 0; i < m.resource.length; i++) {
    if (m.resource[i] !== Resource.Fertile) continue;
    const x = i % 240, z = (i / 240) | 0;
    let near = false, river = false;
    for (let dz = -6; dz <= 6; dz++) for (let dx = -6; dx <= 6; dx++) {
      const nx = x + dx, nz = z + dz;
      if (nx < 0 || nz < 0 || nx >= 240 || nz >= 240) continue;
      const j = nz * 240 + nx;
      if (fresh[j]) { near = true; if (m.water[j] === Water.River) river = true; }
    }
    expect(near, `fertile tile at ${x},${z}`).toBe(true);
    if (river) nearRiver++;
  }
  expect(nearRiver).toBeGreaterThanOrEqual(150);
});

test.each(PRESET_IDS)('%s: resources sit on matching tiles', (p) => {
  const m = gen(p);
  for (let i = 0; i < m.resource.length; i++) {
    const water = m.water[i] === Water.Sea || m.water[i] === Water.Lake;
    if (m.resource[i] === Resource.Fish) expect(water).toBe(true);
    else if (m.resource[i] !== Resource.None) expect(m.water[i]).toBe(Water.None);
  }
});

test('presets carry i18n keys and a difficulty', () => {
  for (const p of PRESET_IDS) {
    expect(PRESETS[p].nameKey).toBe(`map.${p}.name`);
    expect(PRESETS[p].descKey).toBe(`map.${p}.desc`);
    expect([1, 2, 3]).toContain(PRESETS[p].difficulty);
  }
});

test('generating one map stays fast', () => {
  generate(99, 'highlands'); // warm-up (JIT)
  let worst = 0;
  for (const p of PRESET_IDS) {
    const t0 = process.hrtime.bigint();
    generate(31337, p);
    worst = Math.max(worst, Number(process.hrtime.bigint() - t0) / 1e6);
  }
  expect(worst).toBeLessThan(1500);
});
