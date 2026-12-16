// Per-preset height fields in level units (field < 0 is below sea level) plus the choices that
// shape the rest of the map: entry corridor, start plateau level, lakes, rivers and vegetation.
import { Dir } from '../types';
import * as T from '../types';
import type { Rng } from '../rng';
import { START_HI, START_LO, makeEntry, type MapEntry } from './corridor';
import * as G from './grid';
import { clamp, fbm, lerp, noiseField, smoothstep, valueNoise } from './noise';
import type { MapPresetId } from './presets';
import type { RiverOptions } from './rivers';
import type { SurfaceStyle } from './surface';
import type { LakeSite } from './water';

// Module-local copies of hot constants: some loaders turn imported bindings into getter
// calls, which is far too slow inside per-tile loops.
const { MAP_H, MAP_W, PARCEL } = T;
const { N_TILES } = G;

export interface Plan {
  field: Float32Array;
  entry: MapEntry;
  /** Allowed start plateau levels; the natural level of the start parcel is clamped into it. */
  startLevels: [number, number];
  lakes: LakeSite[];
  rivers: Pick<RiverOptions, 'count' | 'minLength' | 'minSourceLevel' | 'hints'>;
  style: SurfaceStyle;
}

const seedOf = (rng: Rng) => rng.int(2 ** 31);
/** Even corridor line within the start parcel's middle (tiles 14..34 of its side). */
const corridorLine = (rng: Rng) => START_LO + 14 + 2 * rng.int(11);
/** The edge in direction `d` from the centre; an entry there points the opposite way. */
const entryFromEdge = (edge: Dir, c: number) => makeEntry(((edge + 2) & 3) as Dir, c);

/** Distance of (x, z) from the edge in direction `edge`, and the coordinate along that edge. */
function edgeFrame(edge: Dir, x: number, z: number): [number, number] {
  switch (edge) {
    case Dir.N: return [z, x];
    case Dir.S: return [MAP_H - 1 - z, x];
    case Dir.W: return [x, z];
    default: return [MAP_W - 1 - x, z];
  }
}

/** Pulls the field toward `level + 0.5` over a disc (lake basins). */
function basin(field: Float32Array, site: LakeSite, level: number): void {
  const R = site.r + 10;
  for (let z = Math.max(0, site.z - R); z <= Math.min(MAP_H - 1, site.z + R); z++) {
    for (let x = Math.max(0, site.x - R); x <= Math.min(MAP_W - 1, site.x + R); x++) {
      const w = 1 - smoothstep(site.r, R, Math.hypot(x - site.x, z - site.z));
      const i = z * MAP_W + x;
      field[i] = lerp(field[i], level + 0.5, w);
    }
  }
}

/** Raises a rounded hill of `rise` levels over radius `r` (rocky knolls, island peaks). */
function knoll(field: Float32Array, cx: number, cz: number, r: number, rise: number): void {
  for (let z = Math.max(0, cz - r); z <= Math.min(MAP_H - 1, cz + r); z++) {
    for (let x = Math.max(0, cx - r); x <= Math.min(MAP_W - 1, cx + r); x++) {
      field[z * MAP_W + x] += rise * (1 - smoothstep(0, r, Math.hypot(x - cx, z - cz)));
    }
  }
}

/** The start parcel's natural level (mean field), clamped into `range`. */
export function startLevelOf(field: Float32Array, range: [number, number]): number {
  let sum = 0;
  for (let z = START_LO; z < START_HI; z++) for (let x = START_LO; x < START_HI; x++) sum += field[z * MAP_W + x];
  return clamp(Math.floor(sum / (PARCEL * PARCEL)), range[0], range[1]);
}

/**
 * Pulls the field toward the start plateau level over a wobbly round footprint that covers
 * the start parcel, so the plateau has a natural outline rather than the parcel's square.
 */
export function blendStart(field: Float32Array, level: number, seed: number): void {
  const c = (START_LO + START_HI - 1) / 2;
  for (let z = 0; z < MAP_H; z++) {
    for (let x = 0; x < MAP_W; x++) {
      const a = Math.atan2(z - c, x - c);
      const radius = 34 + 12 * valueNoise(Math.cos(a) * 2.5 + 5, Math.sin(a) * 2.5 + 5, seed);
      const out = Math.hypot(x - c, z - c) - radius;
      const inside = Math.min(x - START_LO, START_HI - 1 - x, z - START_LO, START_HI - 1 - z);
      const w = out > 0 ? 0.8 * (1 - smoothstep(0, 12, out)) : 0.8 + 0.2 * smoothstep(0, 10, inside);
      const i = z * MAP_W + x;
      field[i] = lerp(field[i], level + 0.5, w);
    }
  }
}

/** A site at least `margin` from the edges, outside the start parcel ± `startGap`, far from `avoid`. */
function pickSite(rng: Rng, margin: number, startGap: number, avoid: { x: number; z: number; d: number }[]): { x: number; z: number } {
  for (let t = 0; t < 200; t++) {
    const x = margin + rng.int(MAP_W - 2 * margin), z = margin + rng.int(MAP_H - 2 * margin);
    const nearStart = x > START_LO - startGap && x < START_HI + startGap && z > START_LO - startGap && z < START_HI + startGap;
    if (nearStart || avoid.some((a) => Math.hypot(a.x - x, a.z - z) < a.d)) continue;
    return { x, z };
  }
  return { x: margin, z: margin };
}

/** Points along the corridor centre line, sampled every 8 tiles (for keep-away checks). */
function corridorPoints(e: MapEntry, d: number): { x: number; z: number; d: number }[] {
  const pts: { x: number; z: number; d: number }[] = [];
  const x0 = e.idx % MAP_W, z0 = (e.idx / MAP_W) | 0;
  const dx = [0, 1, 0, -1][e.dir], dz = [-1, 0, 1, 0][e.dir];
  for (let i = 0; i < e.length; i += 8) pts.push({ x: x0 + dx * i, z: z0 + dz * i, d });
  return pts;
}

function plains(rng: Rng): Plan {
  const entryEdge = rng.int(4) as Dir;
  const entry = entryFromEdge(entryEdge, corridorLine(rng));
  const base = noiseField(seedOf(rng), 1 / 85, 4);
  const warp = seedOf(rng);
  const field = new Float32Array(N_TILES);
  for (let i = 0; i < N_TILES; i++) field[i] = 0.9 + 2.5 * base[i];
  // A sea inlet reaching in from another edge.
  const inletEdge = ((entryEdge + 1 + rng.int(3)) & 3) as Dir;
  const along = 50 + rng.int(140), depth = 40 + rng.int(16);
  for (let z = 0; z < MAP_H; z++) {
    for (let x = 0; x < MAP_W; x++) {
      const [d, t] = edgeFrame(inletEdge, x, z);
      const bend = 10 * (fbm(d, 0, warp, 1 / 30, 2) - 0.5) * 2;
      const dd = Math.hypot(Math.max(0, d - depth), t - along - bend) + 6 * (fbm(x, z, warp + 1, 1 / 12, 2) - 0.5);
      const i = z * MAP_W + x;
      field[i] -= (field[i] + 1.6) * (1 - smoothstep(9, 24, dd));
    }
  }
  // One or two rocky knolls rising above the plain.
  const knolls = 1 + rng.int(2);
  for (let k = 0; k < knolls; k++) {
    const site = pickSite(rng, 30, 24, corridorPoints(entry, 30));
    knoll(field, site.x, site.z, 16 + rng.int(7), 1.6);
  }
  const lakes: LakeSite[] = [];
  if (rng.next() < 0.5) {
    const s = pickSite(rng, 30, 20, corridorPoints(entry, 26));
    lakes.push({ ...s, r: 9 + rng.int(4) });
  }
  for (const l of lakes) basin(field, l, Math.max(1, Math.floor(field[l.z * MAP_W + l.x])));
  return {
    field, entry, startLevels: [1, 2], lakes,
    rivers: { count: 2, minLength: 45, minSourceLevel: 2 },
    style: { forest: -0.05, forestHigh: 0, pine: 0.15, palm: 0.05, hillRock: 0.45 },
  };
}

function valley(rng: Rng): Plan {
  const alongX = rng.next() < 0.5;
  const mouthLow = rng.next() < 0.5; // sea at u = 0 (else at u = max)
  // The highway comes down the valley from its head (the end away from the sea).
  const headEdge = alongX ? (mouthLow ? Dir.E : Dir.W) : (mouthLow ? Dir.S : Dir.N);
  const entry = entryFromEdge(headEdge, corridorLine(rng));
  const sCentre = seedOf(rng), sWidth = seedOf(rng);
  const ridgeN = noiseField(seedOf(rng), 1 / 50, 4);
  const detail = noiseField(seedOf(rng), 1 / 20, 2);
  const centre = (u: number) => 120 + 52 * (fbm(u, 0, sCentre, 1 / 90, 2) - fbm(120, 0, sCentre, 1 / 90, 2));
  const field = new Float32Array(N_TILES);
  for (let z = 0; z < MAP_H; z++) {
    for (let x = 0; x < MAP_W; x++) {
      const u = alongX ? x : z, v = alongX ? z : x;
      const hw = 20 + 12 * fbm(u, 0, sWidth, 1 / 60, 2) + 14 * (1 - smoothstep(0, 70, Math.abs(u - 120)));
      const dv = Math.abs(v - centre(u));
      const i = z * MAP_W + x;
      const ridge = smoothstep(hw, hw + 24, dv) * (1.8 + 2.8 * ridgeN[i]);
      const outer = 1.6 * smoothstep(hw + 55, hw + 110, dv);
      let f = 1.5 + ridge - outer + 0.6 * (detail[i] - 0.5);
      // Distance from the sea end, with a ragged shoreline.
      const md = (mouthLow ? u : MAP_W - 1 - u) + 24 * (detail[i] - 0.5) + 14 * (ridgeN[i] - 0.5);
      f -= 2.6 * (1 - smoothstep(8, 42, md)) * (1 - smoothstep(hw - 4, hw + 18, dv));
      field[i] = Math.min(f, 5.6);
    }
  }
  // The main river rises at the head of the valley floor, on the side away from the highway.
  const headU = mouthLow ? MAP_W - 24 : 24;
  const across = entry.dir === Dir.N || entry.dir === Dir.S ? entry.idx % MAP_W : (entry.idx / MAP_W) | 0;
  const headV = Math.round(centre(headU) + (across > centre(headU) ? -16 : 16));
  const hint = alongX ? { x: headU, z: headV } : { x: headV, z: headU };
  return {
    field, entry, startLevels: [1, 1], lakes: [],
    rivers: { count: 2, minLength: 60, minSourceLevel: 1, hints: [hint] },
    style: { forest: -0.02, forestHigh: 0.06, pine: 0.3, palm: 0.03, hillRock: 0.62 },
  };
}

function bay(rng: Rng): Plan {
  const side = rng.int(4) as Dir;
  const entryEdge = ((side + 1 + rng.int(3)) & 3) as Dir;
  const entry = entryFromEdge(entryEdge, corridorLine(rng));
  const sCoast = seedOf(rng), sWarp = seedOf(rng);
  const hills = noiseField(seedOf(rng), 1 / 70, 4);
  const field = new Float32Array(N_TILES);
  for (let z = 0; z < MAP_H; z++) {
    for (let x = 0; x < MAP_W; x++) {
      const [d, t] = edgeFrame(side, x, z);
      const coast = 56 + 34 * Math.sin((Math.PI * t) / (MAP_W - 1)) + 16 * (fbm(t, 0, sCoast, 1 / 50, 2) - 0.5);
      const g = d + 20 * (fbm(x, z, sWarp, 1 / 40, 3) - 0.5) - coast;
      const i = z * MAP_W + x;
      field[i] = g < 0 ? g / 5 : g < 7 ? g / 7 : 1 + smoothstep(7, 60, g) * (0.3 + 2.4 * hills[i]);
    }
  }
  // One or two islets out in the bay.
  const islets = 1 + rng.int(2);
  for (let k = 0; k < islets; k++) {
    const t = 40 + rng.int(160), d = 20 + rng.int(14), r = 8 + rng.int(5);
    for (let z = 0; z < MAP_H; z++) {
      for (let x = 0; x < MAP_W; x++) {
        const [dd, tt] = edgeFrame(side, x, z);
        const q = Math.hypot(dd - d, tt - t) / r + 0.5 * (fbm(x, z, sWarp + k, 1 / 8, 2) - 0.5);
        const i = z * MAP_W + x;
        if (q < 2) field[i] = Math.max(field[i], (1 - q) * 3.2 - 0.4);
      }
    }
  }
  return {
    field, entry, startLevels: [1, 2], lakes: [],
    rivers: { count: 2, minLength: 40, minSourceLevel: 2 },
    style: { forest: -0.02, forestHigh: 0.04, pine: 0.1, palm: 0.12, hillRock: 0.55 },
  };
}

function highlands(rng: Rng): Plan {
  const entry = entryFromEdge(rng.int(4) as Dir, corridorLine(rng));
  const sBase = seedOf(rng), sWx = seedOf(rng), sWz = seedOf(rng);
  const field = new Float32Array(N_TILES);
  let lo = Infinity, hi = -Infinity;
  for (let z = 0; z < MAP_H; z++) {
    for (let x = 0; x < MAP_W; x++) {
      const wx = x + 40 * (fbm(x, z, sWx, 1 / 90, 2) - 0.5), wz = z + 40 * (fbm(x, z, sWz, 1 / 90, 2) - 0.5);
      const v = fbm(wx, wz, sBase, 1 / 100, 4);
      field[z * MAP_W + x] = v;
      lo = Math.min(lo, v); hi = Math.max(hi, v);
    }
  }
  for (let i = 0; i < N_TILES; i++) field[i] = 1.2 + 5.6 * (field[i] - lo) / (hi - lo);
  // Lakes in the lowest of several candidate spots.
  const lakes: LakeSite[] = [];
  const avoid = corridorPoints(entry, 30);
  for (let k = 0; k < 2; k++) {
    let best: { x: number; z: number } | null = null;
    for (let t = 0; t < 12; t++) {
      const s = pickSite(rng, 28, 22, avoid);
      if (!best || field[s.z * MAP_W + s.x] < field[best.z * MAP_W + best.x]) best = s;
    }
    const site = { ...best!, r: 10 + rng.int(4) };
    lakes.push(site);
    avoid.push({ x: site.x, z: site.z, d: 80 });
  }
  for (const l of lakes) basin(field, l, clamp(Math.floor(field[l.z * MAP_W + l.x]), 1, 3));
  return {
    field, entry, startLevels: [3, 4], lakes,
    rivers: { count: 2, minLength: 50, minSourceLevel: 4 },
    style: { forest: 0.02, forestHigh: 0.03, pine: 0.55, palm: 0, hillRock: 0.7 },
  };
}

function islands(rng: Rng): Plan {
  const entry = entryFromEdge(rng.int(4) as Dir, corridorLine(rng));
  const sWx = seedOf(rng), sWz = seedOf(rng), sPen = seedOf(rng);
  const hills = noiseField(seedOf(rng), 1 / 45, 3);
  const field = new Float32Array(N_TILES).fill(-2.5);
  const cx = 120 + rng.int(13) - 6, cz = 120 + rng.int(13) - 6;
  const angle = rng.next() * Math.PI, rx = 88 + rng.int(12), rz = 70 + rng.int(12);
  const ca = Math.cos(angle), sa = Math.sin(angle);
  const across = entry.dir === Dir.N || entry.dir === Dir.S ? entry.idx % MAP_W : (entry.idx / MAP_W) | 0;
  const cap = (i: number, top: number) => 1.2 + top * hills[i];
  for (let z = 0; z < MAP_H; z++) {
    for (let x = 0; x < MAP_W; x++) {
      const i = z * MAP_W + x;
      const wx = x + 44 * (fbm(x, z, sWx, 1 / 55, 3) - 0.5) - cx, wz = z + 44 * (fbm(x, z, sWz, 1 / 55, 3) - 0.5) - cz;
      const d = Math.hypot((wx * ca + wz * sa) / rx, (-wx * sa + wz * ca) / rz);
      let f = Math.min((1 - d) * 9 - 1, cap(i, 2.6));
      // Peninsula along the entry corridor out to the edge: a wobbling neck that always
      // contains the corridor strip (the axis never strays more than hw - 5 from it).
      const u = entry.dir === Dir.N || entry.dir === Dir.S ? z : x, v = entry.dir === Dir.N || entry.dir === Dir.S ? x : z;
      const hw = 8 + 14 * valueNoise(u / 26, 7.5, sPen);
      const wob = clamp(40 * (valueNoise(u / 34, 0.5, sPen) - 0.5), 5 - hw, hw - 5);
      const dp = Math.abs(v - across - wob);
      const towardCentre = (entry.dir === Dir.S && z < cz) || (entry.dir === Dir.N && z > cz)
        || (entry.dir === Dir.E && x < cx) || (entry.dir === Dir.W && x > cx);
      if (towardCentre) f = Math.max(f, Math.min((hw - dp) / 3 - 0.2, cap(i, 1.6)));
      field[i] = Math.max(field[i], f);
    }
  }
  // Smaller islands, each in the outer parcel that currently has the least land.
  const count = 4 + rng.int(4);
  const placed: { x: number; z: number; r: number }[] = [];
  for (let k = 0; k < count; k++) {
    let bestP = -1, bestLand = Infinity;
    for (let p = 0; p < 25; p++) {
      const px = p % 5, pz = (p / 5) | 0;
      if (px > 0 && px < 4 && pz > 0 && pz < 4) continue;
      if (placed.some((s) => ((s.x / PARCEL) | 0) === px && ((s.z / PARCEL) | 0) === pz)) continue;
      let land = 0;
      for (let z = pz * PARCEL; z < (pz + 1) * PARCEL; z += 2) for (let x = px * PARCEL; x < (px + 1) * PARCEL; x += 2) if (field[z * MAP_W + x] > -1.5) land++;
      const score = land + rng.next() * 40;
      if (score < bestLand) { bestLand = score; bestP = p; }
    }
    if (bestP < 0) break;
    const r = 14 + rng.int(7);
    const sx = (bestP % 5) * PARCEL + 24 + rng.int(13) - 6, sz = ((bestP / 5) | 0) * PARCEL + 24 + rng.int(13) - 6;
    placed.push({ x: sx, z: sz, r });
    for (let z = Math.max(0, sz - 2 * r); z < Math.min(MAP_H, sz + 2 * r); z++) {
      for (let x = Math.max(0, sx - 2 * r); x < Math.min(MAP_W, sx + 2 * r); x++) {
        const i = z * MAP_W + x;
        const q = Math.hypot(x - sx, z - sz) / r + 0.5 * (fbm(x, z, sWx + k, 1 / 10, 2) - 0.5);
        field[i] = Math.max(field[i], Math.min((1 - q) * 3.4 - 0.6, 1.9));
      }
    }
  }
  // A peak on the main island, away from the start parcel and the corridor.
  for (let t = 0; t < 30; t++) {
    const a = rng.next() * 2 * Math.PI, px = Math.round(cx + 64 * Math.cos(a)), pz = Math.round(cz + 64 * Math.sin(a));
    if (field[pz * MAP_W + px] < 1.5 || corridorPoints(entry, 28).some((q) => Math.hypot(q.x - px, q.z - pz) < q.d)) continue;
    knoll(field, px, pz, 24, 3.4);
    break;
  }
  // A lake in the main island's interior (the island's fresh water; no room for long rivers).
  const lakes: LakeSite[] = [];
  for (let t = 0; t < 30 && lakes.length === 0; t++) {
    const s = pickSite(rng, 50, 12, corridorPoints(entry, 24));
    if (field[s.z * MAP_W + s.x] > 1.3) lakes.push({ ...s, r: 10 + rng.int(3) });
  }
  for (const l of lakes) basin(field, l, Math.floor(field[l.z * MAP_W + l.x]));
  return {
    field, entry, startLevels: [1, 2], lakes,
    rivers: { count: 0, minLength: 30, minSourceLevel: 2 },
    style: { forest: -0.04, forestHigh: 0.04, pine: 0.05, palm: 0.2, hillRock: 0.35 },
  };
}

export const PLANNERS: Record<MapPresetId, (rng: Rng) => Plan> = { plains, valley, bay, highlands, islands };
