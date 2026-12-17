// Per-tile terrain field: the floor height (ground top, or the bed of water tiles) and the ground
// colour of every tile. Colours are the palette-graded kit ground colours (grass, beach sand, stone),
// tinted by data (GROUND_LOOK in src/content/palette.ts): low-frequency patches, darker forest floor,
// a little lift per terrain level, and a ±4 % per-tile tint. Vertices sit at tile centres, so the
// geometry interpolates these per-tile colours smoothly (soft ground-type borders, no checkerboard).
import { Color } from 'three';
import { GROUND_LOOK } from '../../content/palette';
import { Feature, Ground, LEVEL_H, MAP_H, MAP_W } from '../../sim/types';
import type { World } from '../../sim/world';

const W = MAP_W, H = MAP_H, LH = LEVEL_H, N = MAP_W * MAP_H;

/** Small integer hash → 0..1. */
export function hash01(n: number): number {
  let h = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** Smooth value noise in 0..1 with the given period (tiles); deterministic from the coordinates. */
export function valueNoise(x: number, z: number, period: number, salt: number): number {
  const fx = x / period, fz = z / period;
  const ix = Math.floor(fx), iz = Math.floor(fz);
  const tx = fx - ix, tz = fz - iz;
  const sx = tx * tx * (3 - 2 * tx), sz = tz * tz * (3 - 2 * tz);
  const v = (a: number, b: number) => hash01(((a * 73856093) ^ (b * 19349663) ^ salt) | 0);
  const a = v(ix, iz), b = v(ix + 1, iz), c = v(ix, iz + 1), d = v(ix + 1, iz + 1);
  return a + (b - a) * sx + (c - a) * sz + (a - b - c + d) * sx * sz;
}

/** Bed depth below the level top by Chebyshev distance to land (index 1..4 = 1, 2, 3, ≥4 tiles). */
export const BED_DEPTHS = [0, 0.26, 0.5, 0.78, 0.95];

export interface GroundPalette {
  grass: Color;
  sand: Color;
  stone: Color;
  water: { color: Color };
}

const isTree = (f: number) => f === Feature.Tree || f === Feature.Pine || f === Feature.Palm;

export class TerrainField {
  readonly floor = new Float32Array(N);
  readonly color = new Float32Array(N * 3);
  /** Water depth below the surface, 0 (at a bank) .. 1 (open water), per tile; 0 on land. */
  readonly depth = new Float32Array(N);
  private readonly grass: Color;
  private readonly sand: Color;
  private readonly rock: Color;
  private readonly deep: Color;

  constructor(private readonly world: World, kit: GroundPalette) {
    const t = GROUND_LOOK.tint, sat = GROUND_LOOK.saturation;
    const look = (c: Color, tint: readonly [number, number, number], s: number) => {
      c.multiply(new Color(...tint));
      const l = c.r * 0.2126 + c.g * 0.7152 + c.b * 0.0722;
      return c.set(l + (c.r - l) * s, l + (c.g - l) * s, l + (c.b - l) * s);
    };
    this.grass = look(kit.grass.clone(), t.grass, sat.grass);
    this.sand = look(kit.sand.clone(), t.sand, sat.sand);
    this.rock = look(kit.grass.clone().lerp(kit.stone, GROUND_LOOK.rockStone), t.rock, sat.rock);
    this.deep = kit.water.color.clone().multiply(new Color(0.08, 0.2, 0.32));
    this.update(0, 0, W, H);
  }

  /** Recomputes tiles in [x0, x1) × [z0, z1) (clamped to the map). */
  update(x0: number, z0: number, x1: number, z1: number): void {
    const { height, water, ground, feature } = this.world;
    const look = GROUND_LOOK, patch = look.patch, [p0, p1] = patch.periods;
    const c = new Color();
    for (let z = Math.max(0, z0); z < Math.min(H, z1); z++)
      for (let x = Math.max(0, x0); x < Math.min(W, x1); x++) {
        const i = z * W + x;
        const level = height[i];
        let f = level * LH;
        if (water[i]) {
          const depth = this.bedDepth(x, z, level);
          f -= depth;
          const t = Math.min(1, (depth - BED_DEPTHS[1]) / (BED_DEPTHS[4] - BED_DEPTHS[1]));
          this.depth[i] = depth <= BED_DEPTHS[1] ? 0 : t;
          // Bed: wet sand near the bank, darkening quickly toward the deep-water colour.
          c.copy(this.sand).multiplyScalar(0.55).lerp(this.deep, Math.min(1, 0.35 + t));
        } else {
          this.depth[i] = 0;
          const g = ground[i];
          c.copy(g === Ground.Sand ? this.sand : g === Ground.Rock ? this.rock : this.grass);
          // Low-frequency patches: brightness and dryness (toward yellow) from two noise octaves.
          const n = valueNoise(x, z, p0, 11) * 0.65 + valueNoise(x, z, p1, 29) * 0.35;
          const dry = Math.max(0, valueNoise(x, z, p1 * 0.8, 53) - 0.5) * 2 * patch.dryAmount;
          c.r *= 1 + (patch.dry[0] - 1) * dry;
          c.g *= 1 + (patch.dry[1] - 1) * dry;
          c.b *= 1 + (patch.dry[2] - 1) * dry;
          let v = 1 + (n * 2 - 1) * patch.value;
          // Forest floor: darker under trees, half as dark next to them.
          if (g !== Ground.Sand) {
            let trees = isTree(feature[i]) ? 1 : 0;
            if (!trees)
              for (let k = 0; k < 4 && !trees; k++) {
                const nx = x + (k === 0 ? 1 : k === 1 ? -1 : 0), nz = z + (k === 2 ? 1 : k === 3 ? -1 : 0);
                if (nx >= 0 && nz >= 0 && nx < W && nz < H && isTree(feature[nz * W + nx])) trees = 0.5;
              }
            v *= 1 + (look.forest - 1) * trees;
          }
          // Higher terraces a little lighter and warmer.
          v *= 1 + level * look.perLevel.value;
          c.r *= 1 + level * look.perLevel.warm;
          c.multiplyScalar(v);
        }
        const tint = 1 + (hash01(i) * 2 - 1) * 0.04;
        this.floor[i] = f;
        this.color[i * 3] = c.r * tint;
        this.color[i * 3 + 1] = c.g * tint;
        this.color[i * 3 + 2] = c.b * tint;
      }
  }

  /** Bed depth below the level top: deeper with the distance to land; shallow next to a drop. */
  private bedDepth(x: number, z: number, level: number): number {
    const { height, water } = this.world;
    for (let dz = -1; dz <= 1; dz++)
      for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, nz = z + dz;
        if (nx >= 0 && nz >= 0 && nx < W && nz < H && height[nz * W + nx] < level) return BED_DEPTHS[1];
      }
    for (let r = 1; r <= 3; r++)
      for (let dz = -r; dz <= r; dz++)
        for (let dx = -r; dx <= r; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
          const nx = x + dx, nz = z + dz;
          if (nx >= 0 && nz >= 0 && nx < W && nz < H && water[nz * W + nx] === 0) return BED_DEPTHS[r];
        }
    return BED_DEPTHS[4];
  }
}
