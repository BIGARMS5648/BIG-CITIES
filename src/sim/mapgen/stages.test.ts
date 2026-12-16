import { describe, expect, test } from 'vitest';
import { Dir, Feature, MAP_H, MAP_W, Water, tileIdx } from '../types';
import { corridorProfile, corridorTile, makeEntry } from './corridor';
import type { GeneratedMap } from './generate';
import { entryProblems, maxNeighborStep, riverProblems, sliverCount, sliverTiles } from './inspect';
import { Rng } from '../rng';
import { noiseField } from './noise';
import { layRivers } from './rivers';
import { enforceSteps, terraceField } from './terrain';
import { placeLake } from './water';

const N = MAP_W * MAP_H;
const flatMap = (): GeneratedMap => ({
  height: new Uint8Array(N).fill(1), water: new Uint8Array(N), flow: new Uint8Array(N),
  ground: new Uint8Array(N), resource: new Uint8Array(N), feature: new Uint8Array(N),
  entry: makeEntry(Dir.S, 120), seed: 0, attempt: 0,
});

describe('inspect helpers catch broken maps', () => {
  test('a flat map with a straight corridor is clean', () => {
    const m = flatMap();
    expect([maxNeighborStep(m), sliverCount(m)]).toEqual([0, 0]);
    expect(entryProblems(m)).toEqual([]);
    expect(riverProblems(m)).toEqual([]);
  });
  test('a 2-level jump and a single-tile spike are found', () => {
    const m = flatMap();
    m.height[tileIdx(50, 50)] = 3;
    expect(maxNeighborStep(m)).toBe(2);
    m.height[tileIdx(50, 50)] = 2;
    expect(sliverTiles(m.height)).toEqual([tileIdx(50, 50)]);
  });
  test('a 1-wide trench is a sliver, a 2-wide one is not', () => {
    const m = flatMap();
    for (let z = 0; z < MAP_H; z++) m.height[tileIdx(60, z)] = 0;
    expect(sliverCount(m)).toBe(MAP_H);
    for (let z = 0; z < MAP_H; z++) m.height[tileIdx(61, z)] = 0;
    expect(sliverCount(m)).toBe(0);
  });
  test('water, features and uneven steps on the corridor are reported', () => {
    const m = flatMap();
    m.water[corridorTile(m.entry, 30, 2)] = Water.Lake;
    m.feature[corridorTile(m.entry, 40, -1)] = Feature.Tree;
    for (let i = 3; i < m.entry.length; i++) for (let off = -2; off <= 2; off++) m.height[corridorTile(m.entry, i, off)] = 2;
    const p = entryProblems(m).join('\n');
    expect(p).toMatch(/water on the corridor/);
    expect(p).toMatch(/feature on the corridor/);
    expect(p).toMatch(/within 8 of an end/);
  });
  test('a corridor that stops short of the start parcel is reported', () => {
    const m = flatMap();
    m.entry = { ...m.entry, length: 90 };
    expect(entryProblems(m).join('\n')).toMatch(/not exactly 2 tiles inside/);
  });
  test('an uphill or dead-end river is reported', () => {
    const m = flatMap();
    const a = tileIdx(30, 30), b = tileIdx(31, 30);
    m.water[a] = m.water[b] = Water.River;
    m.flow[a] = Dir.E + 1; m.flow[b] = Dir.E + 1; // b flows onto land
    m.height[b] = 2;
    const p = riverProblems(m).join('\n');
    expect(p).toMatch(/uphill/);
    expect(p).toMatch(/flows onto land/);
  });
});

describe('corridorProfile', () => {
  test('follows the target with single steps at even positions, well apart, ending at the start level', () => {
    const target = new Float32Array(98).map((_, i) => (i < 30 ? 5 : i < 60 ? 1 : 3));
    const p = corridorProfile(target, 2);
    expect(p[97]).toBe(2);
    let last = -Infinity;
    for (let i = 1; i < p.length; i++) {
      if (p[i] === p[i - 1]) continue;
      expect(Math.abs(p[i] - p[i - 1])).toBe(1);
      expect(i % 2).toBe(0);
      expect(i).toBeGreaterThanOrEqual(10);
      expect(98 - i).toBeGreaterThanOrEqual(10);
      expect(i - last).toBeGreaterThanOrEqual(10);
      last = i;
    }
    expect(p[0]).toBeGreaterThan(2); // it climbs toward the high start of the target
  });
});

describe('terrain', () => {
  test('a noisy field becomes terraces with no steep steps and no slivers', () => {
    const noise = noiseField(99, 1 / 9, 3);
    const field = noise.map((v) => v * 7.5);
    const height = terraceField(field, new Int16Array(N).fill(-1));
    const m = { ...flatMap(), height };
    expect(maxNeighborStep(m)).toBeLessThanOrEqual(1);
    expect(sliverCount(m)).toBe(0);
    expect(new Set(height).size).toBeGreaterThanOrEqual(5);
  });
  test('locked tiles keep their level even against a steep field', () => {
    const field = new Float32Array(N).fill(6.5);
    const lock = new Int16Array(N).fill(-1);
    for (let z = 0; z < 60; z++) for (let x = 100; x < 106; x++) lock[tileIdx(x, z)] = 1;
    const height = terraceField(field, lock);
    for (let z = 0; z < 60; z++) for (let x = 100; x < 106; x++) expect(height[tileIdx(x, z)]).toBe(1);
    expect(maxNeighborStep({ ...flatMap(), height })).toBeLessThanOrEqual(1);
  });
  test('enforceSteps only lowers', () => {
    const lv = Int16Array.from({ length: 100 }, (_, i) => (i === 55 ? 6 : 1));
    enforceSteps(lv, new Int16Array(100).fill(-1), 10, 10);
    expect(lv[55]).toBe(2);
    expect(Math.min(...lv)).toBe(1);
  });
});

describe('water', () => {
  test('a lake only fills tiles whose neighbours are at least its level', () => {
    const height = new Uint8Array(N).fill(2);
    for (let z = 0; z < MAP_H; z++) for (let x = 130; x < MAP_W; x++) height[tileIdx(x, z)] = 1;
    const water = new Uint8Array(N);
    const n = placeLake(height, water, new Uint8Array(N), { x: 120, z: 120, r: 14 }, 5);
    expect(n).toBeGreaterThan(100);
    for (let i = 0; i < N; i++) {
      if (water[i] !== Water.Lake) continue;
      expect(height[i]).toBe(2);
      expect(i % MAP_W).toBeLessThan(129);
    }
  });
  test('rivers run downhill into the sea and avoid forbidden tiles', () => {
    const height = new Uint8Array(N), water = new Uint8Array(N), flow = new Uint8Array(N);
    for (let z = 0; z < MAP_H; z++) {
      for (let x = 0; x < MAP_W; x++) {
        height[tileIdx(x, z)] = z < 20 ? 0 : Math.min(4, 1 + ((z - 20) / 50) | 0);
        if (z < 20) water[tileIdx(x, z)] = Water.Sea;
      }
    }
    const forbidden = new Uint8Array(N);
    for (let z = 0; z < MAP_H; z++) for (let x = 110; x < 130; x++) forbidden[tileIdx(x, z)] = 1;
    const m = { ...flatMap(), height, water, flow, entry: makeEntry(Dir.S, 120) };
    // The corridor here crosses the sea strip, so only the river rules are of interest.
    const check = () => riverProblems(m).filter((p) => !p.includes('corridor'));
    const { laid } = layRivers({ height, water, flow, lock: new Int16Array(N).fill(-1), forbidden, check }, [
      { minLength: 60, maxLength: 220, minSourceLevel: 3, wide3: 0.4, wide2: 0.3, flare: true },
      { minLength: 40, maxLength: 220, minSourceLevel: 3, wide3: 0, wide2: 0.3, flare: false },
    ], new Rng(3));
    expect(laid).toBeGreaterThanOrEqual(1);
    expect(check()).toEqual([]);
    expect(maxNeighborStep(m)).toBeLessThanOrEqual(1);
    expect(sliverCount(m)).toBe(0);
    for (let i = 0; i < N; i++) if (forbidden[i]) expect(water[i]).not.toBe(Water.River);
  });
});
