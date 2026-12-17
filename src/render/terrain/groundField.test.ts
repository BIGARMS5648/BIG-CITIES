import { Color } from 'three';
import { describe, expect, it } from 'vitest';
import { GROUND_LOOK } from '../../content/palette';
import { Feature, MAP_W, Water } from '../../sim/types';
import { World } from '../../sim/world';
import { TerrainField } from './groundField';

const palette = { grass: new Color(0.1, 0.4, 0.05), sand: new Color(0.6, 0.5, 0.3), stone: new Color(0.4, 0.4, 0.4), water: { color: new Color(0.2, 0.4, 0.6) } };
const lum = (f: TerrainField, x: number, z: number) => {
  const i = (z * MAP_W + x) * 3;
  return f.color[i] * 0.2126 + f.color[i + 1] * 0.7152 + f.color[i + 2] * 0.0722;
};

describe('TerrainField ground look', () => {
  it('darkens the forest floor, with a soft edge of about two tiles', () => {
    const w = World.empty();
    // A solid forest west of x = 100 (rows 90..110).
    for (let z = 80; z < 120; z++) for (let x = 60; x < 100; x++) w.feature[z * MAP_W + x] = Feature.Tree;
    const f = new TerrainField(w, palette);
    const plain = new TerrainField(World.empty(), palette);
    const ratio = (x: number) => lum(f, x, 100) / lum(plain, x, 100);
    // Inside: the full forest value (display-referred, raised to the gain).
    expect(ratio(80)).toBeCloseTo(GROUND_LOOK.forest.value ** GROUND_LOOK.gain, 2);
    // The edge fades over the halo: darker at 1 tile out than at 2, untouched from 3 on.
    expect(ratio(100)).toBeLessThan(ratio(101));
    expect(ratio(101)).toBeLessThan(1);
    expect(ratio(103)).toBeCloseTo(1, 5);
  });

  it('lays a narrow wet band beside rivers and lakes, not beside the sea', () => {
    const w = World.empty();
    for (let z = 0; z < 256; z++) w.water[z * MAP_W + 50] = Water.River;
    for (let z = 0; z < 256; z++) w.water[z * MAP_W + 150] = Water.Sea;
    const f = new TerrainField(w, palette);
    const plain = new TerrainField(World.empty(), palette);
    expect(lum(f, 51, 30) / lum(plain, 51, 30)).toBeCloseTo(GROUND_LOOK.shore.value ** GROUND_LOOK.gain, 4);
    expect(lum(f, 52, 30) / lum(plain, 52, 30)).toBeCloseTo(1, 5);
    expect(lum(f, 151, 30) / lum(plain, 151, 30)).toBeCloseTo(1, 5);
  });

  it('varies open grass by broad patches (at least ±10 % brightness across a parcel)', () => {
    const f = new TerrainField(World.empty(), palette);
    let lo = Infinity, hi = 0;
    for (let z = 96; z < 144; z++)
      for (let x = 96; x < 144; x++) {
        lo = Math.min(lo, lum(f, x, z));
        hi = Math.max(hi, lum(f, x, z));
      }
    expect(hi / lo).toBeGreaterThan(1.2);
  });
});
