// Per-preset height fields in level units (field < 0 is below sea level) plus the choices that
// shape the rest of the map: entry corridor, start plateau level, lakes, rivers and vegetation.
import { Dir } from '../types';
import * as T from '../types';
import type { Rng } from '../rng';
import { START_HI, START_LO, makeEntry, type MapEntry } from './corridor';
import * as G from './grid';
import { clamp, fbm, lerp, noiseField, smoothstep, valueNoise } from './noise';
import type { MapPresetId } from './presets';
import type { RiverSpec } from './rivers';
import type { SurfaceStyle } from './surface';
import type { LakeSite } from './water';

// Module-local copies of hot constants: some loaders turn imported bindings into getter
// calls, which is far too slow inside per-tile loops.
const { MAP_H, MAP_W, PARCEL, START_PARCEL } = T;
/** Tile at the start parcel's centre. */
const START_C_TILE = ((START_LO + START_HI) >> 1) * T.MAP_W + ((START_LO + START_HI) >> 1);
const { N_TILES } = G;

/** A river as planned; `throughStart` rivers pass through a side band of the start parcel. */
export type RiverPlan = Omit<RiverSpec, 'via' | 'required'> & { throughStart?: boolean };

export interface Plan {
  field: Float32Array;
  entry: MapEntry;
  /** Allowed start plateau levels; the natural level of the start parcel is clamped into it. */
  startLevels: [number, number];
  /** Weight (0..1) of the start plateau blend per tile; default everywhere 1 (e.g. 0 on a seaward band). */
  startKeep?: (x: number, z: number) => number;
  /** A lake at the start level touching this side of the start parcel (the start's fresh water). */
  startLake?: { side: Dir; r: number; along: number };
  /** Strength of the terrace-edge warp (default 1); small, steep islands want less. */
  wobble?: number;
  /** Start parcel sides a `throughStart` river may use; default every side but the corridor's. */
  startSides?: Dir[];
  lakes: LakeSite[];
  rivers: RiverPlan[];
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
export function basin(field: Float32Array, site: LakeSite, level: number): void {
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
/** Share of each parcel whose field is land (>= 0), sampled every other tile. */
function landShares(field: Float32Array): number[] {
  const out: number[] = [];
  for (let p = 0; p < 25; p++) {
    const px = p % 5, pz = (p / 5) | 0;
    let n = 0, t = 0;
    for (let z = pz * PARCEL; z < (pz + 1) * PARCEL; z += 2) {
      for (let x = px * PARCEL; x < (px + 1) * PARCEL; x += 2) { t++; if (field[z * MAP_W + x] >= 0) n++; }
    }
    out.push(n / t);
  }
  return out;
}

/** Parcels the drowned-parcel rule cannot spare: below this land share in the field they end up drowned. */
const AFLOAT_SHARE = 0.15;
/** A headland stops growing a parcel once it reaches this land share (margin over AFLOAT_SHARE). */
const AFLOAT_TARGET = 0.27;

/**
 * Keeps all but `maxDrowned` outer parcels afloat by construction: while too many parcels hold
 * less than AFLOAT_SHARE land, the main landmass (the one under the start parcel) grows a lobed
 * headland toward the cheapest such parcel. The start parcel and its four neighbours are never
 * targets and start-parcel tiles never change (bay coves and start lakes stay). Uses `rng` only
 * when a headland is needed, so maps that already comply are unchanged.
 */
function keepParcelsAfloat(field: Float32Array, maxDrowned: number, rng: Rng): void {
  const near = new Set([START_PARCEL, START_PARCEL - 1, START_PARCEL + 1, START_PARCEL - 5, START_PARCEL + 5]);
  const tried = new Set<number>();
  let sub: Rng | null = null;
  for (let round = 0; round < 8; round++) {
    const shares = landShares(field);
    const risky = shares.map((s, p) => ({ s, p })).filter(({ s, p }) => p !== START_PARCEL && s < AFLOAT_SHARE);
    if (risky.length <= maxDrowned) return;
    const cands = risky.filter(({ p }) => !near.has(p) && !tried.has(p)).sort((a, b) => b.s - a.s || a.p - b.p);
    if (cands.length === 0) return;
    const target = cands[0].p;
    tried.add(target);
    sub ??= rng.fork('afloat');
    // The main landmass: land 4-connected to the start parcel's centre.
    const main = new Uint8Array(N_TILES), stack: number[] = [START_C_TILE];
    main[START_C_TILE] = 1;
    while (stack.length) {
      const i = stack.pop()!, x = i % MAP_W, z = (i / MAP_W) | 0;
      for (const j of [x > 0 ? i - 1 : -1, x < MAP_W - 1 ? i + 1 : -1, z > 0 ? i - MAP_W : -1, z < MAP_H - 1 ? i + MAP_W : -1]) {
        if (j >= 0 && !main[j] && field[j] >= 0.3) { main[j] = 1; stack.push(j); }
      }
    }
    const cx = (target % 5) * PARCEL + 24, cz = ((target / 5) | 0) * PARCEL + 24;
    let ax = -1, az = -1, best = Infinity;
    for (let i = 0; i < N_TILES; i++) {
      if (!main[i]) continue;
      const d = Math.hypot((i % MAP_W) - cx, ((i / MAP_W) | 0) - cz);
      if (d < best) { best = d; ax = i % MAP_W; az = (i / MAP_W) | 0; }
    }
    if (ax < 0) continue;
    // Grow the headland step by step along the line from the shore to the parcel centre.
    const sNoise = sub.int(2 ** 31), r = 9 + sub.int(4);
    for (let reach = 0.35; reach <= 1.001; reach += 0.13) {
      const tx = ax + (cx - ax) * reach, tz = az + (cz - az) * reach;
      const lx = tx - ax, lz = tz - az, len2 = Math.max(1, lx * lx + lz * lz);
      const x0 = Math.max(0, Math.floor(Math.min(ax, tx) - 2 * r)), x1 = Math.min(MAP_W - 1, Math.ceil(Math.max(ax, tx) + 2 * r));
      const z0 = Math.max(0, Math.floor(Math.min(az, tz) - 2 * r)), z1 = Math.min(MAP_H - 1, Math.ceil(Math.max(az, tz) + 2 * r));
      for (let z = z0; z <= z1; z++) {
        for (let x = x0; x <= x1; x++) {
          if (x >= START_LO && x < START_HI && z >= START_LO && z < START_HI) continue;
          const t = clamp(((x - ax) * lx + (z - az) * lz) / len2, 0, 1);
          const d = Math.hypot(x - ax - t * lx, z - az - t * lz);
          // Lobed outline, a bulb at the tip.
          const rr = r * (0.75 + 0.5 * fbm(x, z, sNoise, 1 / 14, 2)) * (0.8 + 0.35 * t);
          const f = Math.min(1.4, (1 - d / rr) * 3 - 0.4);
          const i = z * MAP_W + x;
          if (f > field[i]) field[i] = f;
        }
      }
      if (landShares(field)[target] >= AFLOAT_TARGET) break;
    }
  }
}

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
export function blendStart(field: Float32Array, level: number, seed: number, keep?: (x: number, z: number) => number): void {
  const c = (START_LO + START_HI - 1) / 2;
  for (let z = 0; z < MAP_H; z++) {
    for (let x = 0; x < MAP_W; x++) {
      const a = Math.atan2(z - c, x - c);
      const radius = 34 + 12 * valueNoise(Math.cos(a) * 2.5 + 5, Math.sin(a) * 2.5 + 5, seed);
      const out = Math.hypot(x - c, z - c) - radius;
      const inside = Math.min(x - START_LO, START_HI - 1 - x, z - START_LO, START_HI - 1 - z);
      const w = out > 0 ? 0.8 * (1 - smoothstep(0, 12, out)) : 0.8 + 0.2 * smoothstep(0, 10, inside);
      const i = z * MAP_W + x;
      field[i] = lerp(field[i], level + 0.5, keep ? w * keep(x, z) : w);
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

/** The side of the start parcel the corridor arrives through. */
export const entrySide = (e: MapEntry): Dir => ((e.dir + 2) & 3) as Dir;
/** A random start parcel side other than the corridor's. */
const otherSide = (rng: Rng, e: MapEntry): Dir => ((entrySide(e) + 1 + rng.int(3)) & 3) as Dir;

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
    rivers: [
      { throughStart: true, minLength: 150, maxLength: 340, minSourceLevel: 2, wide3: 0.5, wide2: 0.2, flare: true },
      { minLength: 50, maxLength: 170, minSourceLevel: 2, wide3: 0, wide2: 0.35, flare: false },
    ],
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
  // The main river reaches the sea at the valley's mouth; it passes the start parcel along one of
  // the sides that run down the valley.
  const mouth = (x: number, z: number) => (mouthLow ? (alongX ? x : z) : MAP_W - 1 - (alongX ? x : z)) < 80;
  return {
    field, entry, startLevels: [1, 1], lakes: [],
    startSides: alongX ? [Dir.N, Dir.S] : [Dir.W, Dir.E],
    rivers: [
      { throughStart: true, hint, mouth, minLength: 150, maxLength: 340, minSourceLevel: 1, wide3: 0.5, wide2: 0.2, flare: true },
      { minLength: 50, maxLength: 170, minSourceLevel: 2, wide3: 0, wide2: 0.3, flare: false },
    ],
    style: { forest: -0.02, forestHigh: 0.06, pine: 0.3, palm: 0.03, hillRock: 0.62 },
  };
}

function bay(rng: Rng): Plan {
  const side = rng.int(4) as Dir;
  const entryEdge = ((side + 1 + rng.int(3)) & 3) as Dir;
  const entry = entryFromEdge(entryEdge, corridorLine(rng));
  const sCoast = seedOf(rng), sWarp = seedOf(rng);
  const hills = noiseField(seedOf(rng), 1 / 70, 4);
  const coveAt = 112 + rng.int(17);
  const field = new Float32Array(N_TILES);
  for (let z = 0; z < MAP_H; z++) {
    for (let x = 0; x < MAP_W; x++) {
      const [d, t] = edgeFrame(side, x, z);
      // Near the start parcel the shore is pinned just inside its seaward edge (a small cove).
      const near = 1 - smoothstep(24, 44, Math.abs(t - 120));
      const natural = 56 + 34 * Math.sin((Math.PI * t) / (MAP_W - 1)) + 16 * (fbm(t, 0, sCoast, 1 / 50, 2) - 0.5);
      const cove = START_LO + 5 * (1 - smoothstep(0, 22, Math.abs(t - coveAt)));
      const coast = lerp(natural, cove, near);
      const g = d + 20 * (1 - 0.8 * near) * (fbm(x, z, sWarp, 1 / 40, 3) - 0.5) - coast;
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
        // Lobed outline: the radius varies with the angle, plus a little fine noise.
        const th = Math.atan2(dd - d, tt - t);
        const lobe = 1 + 0.7 * (valueNoise(Math.cos(th) * 1.4 + 11 * k, Math.sin(th) * 1.4 + 5, sCoast) - 0.5);
        const q = Math.hypot(dd - d, tt - t) / (r * lobe) + 0.5 * (fbm(x, z, sWarp + k, 1 / 8, 2) - 0.5);
        const i = z * MAP_W + x;
        if (q < 2) field[i] = Math.max(field[i], (1 - q) * 3.2 - 0.4);
      }
    }
  }
  // One parcel of margin under the drowned-parcel limit (6), for rivers and shore smoothing.
  keepParcelsAfloat(field, 5, rng);
  return {
    field, entry, startLevels: [1, 2], lakes: [],
    // The start plateau leaves the seaward band of the parcel to the shore.
    startKeep: (x, z) => smoothstep(10, 22, edgeFrame(side, x, z)[0] - START_LO),
    rivers: [
      { minLength: 100, maxLength: 280, minSourceLevel: 2, wide3: 0.25, wide2: 0.35, flare: true },
      { minLength: 45, maxLength: 160, minSourceLevel: 2, wide3: 0, wide2: 0.3, flare: false },
    ],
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
    startLake: { side: otherSide(rng, entry), r: 11 + rng.int(3), along: rng.int(13) - 6 },
    rivers: [
      { minLength: 100, maxLength: 300, minSourceLevel: 4, wide3: 0.25, wide2: 0.35, flare: true },
      { minLength: 50, maxLength: 170, minSourceLevel: 3, wide3: 0, wide2: 0.3, flare: false },
    ],
    style: { forest: 0.02, forestHigh: 0.03, pine: 0.55, palm: 0, hillRock: 0.7 },
  };
}

function islands(rng: Rng): Plan {
  const entry = entryFromEdge(rng.int(4) as Dir, corridorLine(rng));
  const sWx = seedOf(rng), sWz = seedOf(rng), sPen = seedOf(rng);
  const hills = noiseField(seedOf(rng), 1 / 45, 3);
  const field = new Float32Array(N_TILES).fill(-2.5);
  const cx = 120 + rng.int(13) - 6, cz = 120 + rng.int(13) - 6;
  const angle = rng.next() * Math.PI, rx = 98 + rng.int(8), rz = 92 + rng.int(8);
  const ca = Math.cos(angle), sa = Math.sin(angle);
  const across = entry.dir === Dir.N || entry.dir === Dir.S ? entry.idx % MAP_W : (entry.idx / MAP_W) | 0;
  const cap = (i: number, top: number) => 1.2 + top * hills[i];
  for (let z = 0; z < MAP_H; z++) {
    for (let x = 0; x < MAP_W; x++) {
      const i = z * MAP_W + x;
      const wx = x + 44 * (fbm(x, z, sWx, 1 / 55, 3) - 0.5) - cx, wz = z + 44 * (fbm(x, z, sWz, 1 / 55, 3) - 0.5) - cz;
      // A rounded square (superellipse) so the island reaches into most outer parcels.
      const d = (Math.abs((wx * ca + wz * sa) / rx) ** 2.6 + Math.abs((-wx * sa + wz * ca) / rz) ** 2.6) ** (1 / 2.6);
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
  // The archipelago: two or three medium islands (one a short bridge away from the main island,
  // one with a hill), then a few small islets of varied shape, partly in clusters.
  const corridorAvoid = corridorPoints(entry, 0);
  const isFree = (x: number, z: number, r: number) => {
    // The outline may come close to the map edge (corner parcels are the emptiest), not past it.
    const e = 0.6 * r;
    if (x - e < 3 || z - e < 3 || x + e > MAP_W - 4 || z + e > MAP_H - 4) return false;
    if (corridorAvoid.some((q) => Math.hypot(q.x - x, q.z - z) < r + 14)) return false;
    for (let a = 0; a < 24; a++) {
      for (const f of [0, 0.5, 1]) {
        const px = Math.round(x + f * r * Math.cos((a * Math.PI) / 12)), pz = Math.round(z + f * r * Math.sin((a * Math.PI) / 12));
        if (px < 0 || pz < 0 || px >= MAP_W || pz >= MAP_H) continue;
        if (field[pz * MAP_W + px] > -1.6) return false;
      }
    }
    return true;
  };
  const sIsle = seedOf(rng);
  let isle = 0;
  interface Isle { x: number; z: number; r: number; stretch: number; angle: number; hill: boolean; k: number; small: boolean }
  /** The island's own field at (xx, zz): irregular lobed outline, optional hill. */
  const isleField = (o: Isle, xx: number, zz: number): number => {
    const ca2 = Math.cos(o.angle), sa2 = Math.sin(o.angle);
    const u = (xx - o.x) * ca2 + (zz - o.z) * sa2, v = -(xx - o.x) * sa2 + (zz - o.z) * ca2;
    const th = Math.atan2(v, u);
    const lobe = 1 + (o.small ? 0.85 : 0.55) * (valueNoise(Math.cos(th) * 1.6 + 7 * o.k, Math.sin(th) * 1.6 + 3, sIsle) - 0.5);
    const q = Math.hypot(u / (1 + o.stretch), v / (1 - 0.5 * o.stretch)) / (o.r * lobe) + 0.4 * (fbm(xx, zz, sIsle + 1 + o.k, 1 / 9, 2) - 0.5);
    let f = Math.min((1 - q) * 3.4 - 0.6, 1.9);
    if (o.hill) f += 2.6 * (1 - smoothstep(0.1, 1.3, Math.hypot(u / o.r - 0.1, v / o.r)));
    return f;
  };
  const isleBox = (o: Isle, visit: (i: number, f: number) => void) => {
    const R = 2 * o.r * (1 + o.stretch);
    for (let zz = Math.max(0, Math.floor(o.z - R)); zz < Math.min(MAP_H, o.z + R); zz++) {
      for (let xx = Math.max(0, Math.floor(o.x - R)); xx < Math.min(MAP_W, o.x + R); xx++) visit(zz * MAP_W + xx, isleField(o, xx, zz));
    }
  };
  /** Sizes an island at (x, z) to about `area` land tiles and stamps it if its spot is free. */
  const place = (x: number, z: number, area: number, stretch: number, hill: boolean, room: number): Isle | null => {
    const o: Isle = { x, z, r: Math.sqrt(area / Math.PI) / 0.8, stretch, angle: rng.next() * Math.PI, hill, k: isle, small: area < 400 };
    if (!isFree(x, z, o.r * (1 + stretch) + room)) return null;
    for (let fit = 0; fit < 3; fit++) {
      let land = 0;
      isleBox(o, (_i, f) => { if (f >= 0) land++; });
      if (Math.abs(land - area) < 0.1 * area) break;
      o.r *= Math.sqrt(area / Math.max(1, land));
    }
    isleBox(o, (i, f) => { field[i] = Math.max(field[i], f); });
    isle++;
    return o;
  };
  const ray = (a: number, t: number) => ({ x: Math.round(cx + t * Math.cos(a)), z: Math.round(cz + t * Math.sin(a)) });
  /** The main island's shore distance from its centre along angle `a`. */
  const shoreAt = (a: number) => {
    for (let t = 10; t < 200; t++) {
      const p = ray(a, t);
      if (p.x < 0 || p.z < 0 || p.x >= MAP_W || p.z >= MAP_H) return Infinity;
      if (field[p.z * MAP_W + p.x] < 0) return t;
    }
    return Infinity;
  };
  /** The outer parcel with the least land, skipping the `skip % 4` driest ones before it. */
  const driest = (skip: number): number => {
    const land: { p: number; n: number }[] = [];
    for (let p = 0; p < 25; p++) {
      const px = p % 5, pz = (p / 5) | 0;
      if (px > 0 && px < 4 && pz > 0 && pz < 4) continue;
      let n = 0;
      for (let z = pz * PARCEL; z < (pz + 1) * PARCEL; z += 2) for (let x = px * PARCEL; x < (px + 1) * PARCEL; x += 2) if (field[z * MAP_W + x] > -0.2) n++;
      land.push({ p, n });
    }
    land.sort((a, b) => a.n - b.n || a.p - b.p);
    return land[skip % 4].p;
  };
  const mediums = 2 + rng.int(2), hillAt = rng.int(mediums);
  for (let k = 0, tries = 0; k < mediums && tries < 400; tries++) {
    // The hill island is one of the larger ones, so its top survives terracing as a plateau.
    const area = k === hillAt ? 880 + rng.int(320) : 640 + rng.int(560), reff = Math.sqrt(area / Math.PI);
    if (k === 0) {
      // Toward one of the outer parcels with the least land.
      const p = driest(tries);
      const a = Math.atan2(((p / 5) | 0) * PARCEL + 24 - cz, (p % 5) * PARCEL + 24 - cx) + (rng.next() - 0.5) * 0.8;
      const shore = shoreAt(a);
      if (!Number.isFinite(shore)) continue;
      // A short bridge away: round-ish, its near shore 5..11 tiles off the main shore along the ray.
      const gap = 5 + rng.int(7);
      const c = ray(a, shore + gap + reff * 1.05);
      const o: Isle = { x: c.x, z: c.z, r: reff / 0.8, stretch: 0, angle: 0, hill: k === hillAt, k: isle, small: false };
      let near = Infinity;
      for (let t = shore; t < shore + gap + 2 * reff; t++) {
        const p = ray(a, t);
        if (isleField(o, p.x, p.z) >= 0) { near = t - shore; break; }
      }
      if (near < 4 || near > 12) continue;
      if (place(c.x, c.z, area, 0, k === hillAt, -gap)) k++;
    } else {
      // Farther out, in an outer parcel that has little land so far (few parcels end up all water).
      const p = driest(tries);
      const x = (p % 5) * PARCEL + 24 + rng.int(25) - 12, z = ((p / 5) | 0) * PARCEL + 24 + rng.int(25) - 12;
      if (place(x, z, area, rng.next() * 0.4, k === hillAt, 4)) k++;
    }
  }
  // Small islets around one or two cluster centres, plus a loner; away from parcel centres.
  const smalls = 3 + rng.int(3);
  const clusters: { x: number; z: number }[] = [];
  for (let t = 0; t < 60 && clusters.length < 2; t++) {
    const p = driest(t);
    const x = (p % 5) * PARCEL + 24 + rng.int(33) - 16, z = ((p / 5) | 0) * PARCEL + 24 + rng.int(33) - 16;
    if (isFree(x, z, 16)) clusters.push({ x, z });
  }
  const offCentre = (x: number, z: number) => Math.abs((x % PARCEL) - 24) > 8 || Math.abs((z % PARCEL) - 24) > 8;
  for (let k = 0, tries = 0; k < smalls && tries < 600; tries++) {
    const area = 110 + rng.int(240);
    const home = k < smalls - 1 && clusters.length > 0 && tries % 3 !== 2 ? clusters[k % clusters.length] : null;
    const loner = driest(tries + 1);
    const x = home ? home.x + rng.int(33) - 16 : (loner % 5) * PARCEL + 4 + rng.int(40);
    const z = home ? home.z + rng.int(33) - 16 : ((loner / 5) | 0) * PARCEL + 4 + rng.int(40);
    if (offCentre(x, z) && place(x, z, area, rng.next() * 0.7, false, 2)) k++;
  }
  // A peak on the main island, away from the start parcel and the corridor.
  for (let t = 0; t < 30; t++) {
    const a = rng.next() * 2 * Math.PI, px = Math.round(cx + 64 * Math.cos(a)), pz = Math.round(cz + 64 * Math.sin(a));
    if (field[pz * MAP_W + px] < 1.5 || corridorPoints(entry, 28).some((q) => Math.hypot(q.x - px, q.z - pz) < q.d)) continue;
    knoll(field, px, pz, 24, 3.4);
    break;
  }
  keepParcelsAfloat(field, 5, rng);
  // The main island's fresh water is a lake at the start level, touching the start parcel.
  const lakes: LakeSite[] = [];
  return {
    field, entry, startLevels: [1, 2], lakes,
    startLake: { side: otherSide(rng, entry), r: 10 + rng.int(3), along: rng.int(13) - 6 },
    wobble: 0.5,
    rivers: [],
    style: { forest: -0.04, forestHigh: 0.04, pine: 0.05, palm: 0.2, hillRock: 0.35 },
  };
}

export const PLANNERS: Record<MapPresetId, (rng: Rng) => Plan> = { plains, valley, bay, highlands, islands };
