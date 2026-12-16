import { describe, expect, it } from 'vitest';
import { Ray, Vector3 } from 'three';
import { LEVEL_H, MAP_H, MAP_W } from '../sim/types';
import { pickHeightfield } from './picking';

const map = (level: number, set: [number, number, number][] = []) => {
  const h = new Uint8Array(MAP_W * MAP_H).fill(level);
  for (const [x, z, v] of set) h[z * MAP_W + x] = v;
  return h;
};
const rayTo = (from: Vector3, to: Vector3) => new Ray(from, to.clone().sub(from).normalize());

describe('pickHeightfield', () => {
  it('hits the tile under a straight-down ray at its top', () => {
    const hit = pickHeightfield(map(2), new Ray(new Vector3(10.5, 50, 20.25), new Vector3(0, -1, 0)));
    expect(hit).toMatchObject({ x: 10, z: 20, q: 4 });
    expect(hit!.point.y).toBeCloseTo(2 * LEVEL_H);
  });

  it('stops at a cliff face in front of the lower ground behind it', () => {
    // A level-4 wall at x = 50 hides x > 50 from a camera in the west looking east and down.
    const h = map(0, Array.from({ length: MAP_H }, (_, z) => [50, z, 4] as [number, number, number]));
    const hit = pickHeightfield(h, rayTo(new Vector3(40, 3, 100.5), new Vector3(60, 0, 100.5)));
    expect(hit).toMatchObject({ x: 50, z: 100, q: 8 });
  });

  it('returns null when the ray misses the map', () => {
    expect(pickHeightfield(map(0), new Ray(new Vector3(-10, 10, -10), new Vector3(-1, -0.1, 0).normalize()))).toBeNull();
    expect(pickHeightfield(map(0), new Ray(new Vector3(10, 10, 10), new Vector3(0, 1, 0)))).toBeNull();
  });

  it('finds the tile from a camera outside the map', () => {
    const hit = pickHeightfield(map(1), rayTo(new Vector3(-20, 30, 120.5), new Vector3(30.5, LEVEL_H, 120.5)));
    expect(hit).toMatchObject({ x: 30, z: 120 });
  });
});
