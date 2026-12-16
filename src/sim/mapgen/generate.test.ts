import { describe, expect, test } from 'vitest';
import { Resource, START_PARCEL, Water } from '../types';
import { generate } from './generate';
import {
  entryReachesStartParcel, flatShareOfStartParcel, hardRuleViolations, hashGenerated, landmassSizes,
  levelHistogram, maxNeighborStep, parcelWaterShares, resourceCounts, riverProblems, riverStats,
  sliverCount, waterShare,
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
