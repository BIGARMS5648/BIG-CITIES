// The look-round town of Task 17A (a deterministic reproduction of the junction jam under trip
// traffic, Task 14 follow-up). Not a test and not used by the game: tools/jamtown.ts runs it and
// prints what the roads look like; a test only checks that it still builds.
//
// A plains map (seed 1 by default) with the real demand: a main street on from the end of the
// entry highway, cross streets every 6 tiles, two back streets, a coal plant and 5 water towers at
// the highway end, residential, commercial and industrial zones. Nothing else is set: the town
// grows by itself. The jam shows from about day 4 at 13:00 on the main street (x = 120) between
// z = 118 and 136: vehicles standing still for more than 240 ticks with junction requests pending.
import { Sim } from '../sim';
import type { Command } from '../protocol';
import { DX, DZ, Zone, tileIdx, tileX, tileZ, type TileIndex } from '../types';
import { HOLDS } from '../traffic/state';
import { TICKS_PER_DAY } from '../clock';

export interface JamTown {
  sim: Sim;
  /** Each build command and its result (`ok` or the refusal); two streets end in water on seed 1. */
  results: string[];
}

/** Tick of `day` (1-based) at `minute` after midnight (tick 0 is day 1, 08:00). */
export function tickAt(day: number, minute: number): number {
  return (day - 1) * TICKS_PER_DAY + (minute - 8 * 60) * 4;
}

/** Builds the look-round town on a new plains sandbox of `seed` at tick 0. */
export function jamTown(seed = 1): JamTown {
  const sim = new Sim({ seed, preset: 'plains', sandbox: true });
  const e = sim.world.entry;
  const ex = tileX(e.idx) + DX[e.dir] * (e.length - 1), ez = tileZ(e.idx) + DZ[e.dir] * (e.length - 1);
  const dx = DX[e.dir], dz = DZ[e.dir], px = -dz, pz = dx; // along the highway and across it
  const at = (a: number, b: number): TileIndex => tileIdx(ex + dx * a + px * b, ez + dz * a + pz * b);
  const results: string[] = [];
  const run = (c: Command): void => {
    const r = sim.apply(c);
    results.push(`${c.t} ${r.ok ? 'ok' : r.reason}`);
  };
  const rect = (a0: number, b0: number, a1: number, b1: number) => {
    const xs = [ex + dx * a0 + px * b0, ex + dx * a1 + px * b1], zs = [ez + dz * a0 + pz * b0, ez + dz * a1 + pz * b1];
    return { x0: Math.min(...xs), z0: Math.min(...zs), x1: Math.max(...xs), z1: Math.max(...zs) };
  };
  // The main street on from the highway's end tile, cross streets every 6 tiles, two back streets.
  run({ t: 'road.build', type: 'street', from: at(0, 0), to: at(36, 0), mode: 'auto' });
  for (let a = 6; a <= 36; a += 6) run({ t: 'road.build', type: 'street', from: at(a, -18), to: at(a, 18), mode: 'auto' });
  for (const b of [-18, 18]) run({ t: 'road.build', type: 'street', from: at(6, b), to: at(36, b), mode: 'auto' });
  // Utilities beside the main street at the highway end (placed before the zones).
  const face = [0, 1, 2, 3].find((d) => DX[d] === -px && DZ[d] === -pz)!, faceNeg = (face + 2) % 4;
  const lot = (a: number, b: number, w: number) => { const r = rect(a, b, a + w - 1, b + w - 1); return { x: r.x0, z: r.z0 }; };
  run({ t: 'place', def: 'power.coal', ...lot(1, 1, 3), rot: face });
  for (let k = 0; k < 5; k++) run({ t: 'place', def: 'water.tower', ...lot(1 + k, -1, 1), rot: faceNeg });
  run({ t: 'zone.paint', zone: Zone.ResLow, ...rect(1, -17, 24, 17) });
  run({ t: 'zone.paint', zone: Zone.ComLow, ...rect(25, -17, 30, 17) });
  run({ t: 'zone.paint', zone: Zone.Industry, ...rect(31, -17, 36, 17) });
  return { sim, results };
}

export interface JamCensus {
  vehicles: number;
  /** Standing (speed < 0.05 tiles/s) now, and without progress for more than 240 ticks. */
  still: number;
  stuck: number;
  /** Ticks since spawning: median, 90th percentile, most. */
  ageP50: number;
  ageP90: number;
  ageMax: number;
  /** The tiles with the most vehicles, `x,z:count`. */
  worst: string[];
}

const tileName = (key: number): string => { const t = key & 0xffff; return `${tileX(t)},${tileZ(t)}`; };

/** Counts the vehicles on the roads now. */
export function jamCensus(sim: Sim): JamCensus {
  const st = sim.traffic.st, byTile = new Map<number, number>(), ages: number[] = [];
  let vehicles = 0, still = 0, stuck = 0;
  for (let i = 0; i < st.hwm; i++) {
    if (!st.alive[i]) continue;
    vehicles++;
    const t = st.key[i] & 0xffff;
    byTile.set(t, (byTile.get(t) ?? 0) + 1);
    if (st.stuck[i] > 240) stuck++;
    if (st.v[i] < 0.05) still++;
    ages.push(sim.clock.tick - st.spawnTick[i]);
  }
  ages.sort((a, b) => a - b);
  const worst = [...byTile].sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, 6).map(([t, n]) => `${tileName(t)}:${n}`);
  return { vehicles, still, stuck, ageP50: ages[ages.length >> 1] ?? 0, ageP90: ages[Math.floor(ages.length * 0.9)] ?? 0, ageMax: ages.at(-1) ?? 0, worst };
}

/** One line per vehicle without progress for more than `minTicks`: where it stands, what it waits for, where it goes. */
export function stuckVehicles(sim: Sim, minTicks = 240): string[] {
  const st = sim.traffic.st, lines: string[] = [];
  for (let i = 0; i < st.hwm; i++) {
    if (!st.alive[i] || st.stuck[i] <= minTicks) continue;
    const n = st.pathLen[i], pos = st.pos[i], path = st.paths[i];
    const holds = Array.from(st.holdPos.subarray(i * HOLDS, i * HOLDS + HOLDS)).filter((h) => h >= 0).map((h) => tileName(path[h]));
    lines.push(`vehicle ${i} at ${tileName(st.key[i])} in ${st.hin[i]} out ${st.hout[i]} lane ${st.lane[i]} s ${st.s[i].toFixed(2)}/${st.end[i].toFixed(2)}`
      + ` v ${st.v[i].toFixed(2)} stuck ${st.stuck[i]} asking since ${st.arrive[i]} next ${pos + 1 < n ? tileName(path[pos + 1]) : '-'}`
      + ` to ${tileName(path[n - 1])} (${st.trips[i]?.purpose ?? '-'}) holds [${holds.join(' ')}]`);
  }
  return lines;
}
