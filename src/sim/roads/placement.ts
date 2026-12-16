// Road placement: turning a drag (from → via → to) into a plan of pieces with heights, costs
// and per-tile validity, committing it, and the road commands of the Sim.
//
// Rules (all-or-nothing: one invalid tile rejects the whole plan):
// - Path: an L from `from` to `to` (longer axis first), or through `via`. Tiles are handled in order.
// - Heights: ground roads sit at q = 2 × terrain level. A one-level step gets two gentle ramps on
//   the two low tiles before it (preferred), else one steep ramp on the last low tile (never on
//   highways). Ramps, bridges and tunnels are straight: no bend, junction or path end on them.
// - Water: a bridge at q = 2 × max(bank levels), banks at most one level apart, ≤ 40 tiles; dirt
//   roads cannot bridge. The first flat ground tile beyond each end of a bridge must not bend.
// - A wall of ≥ 2 levels becomes a tunnel at the entry q if the ground comes back to that q within
//   30 tiles. `elevated` mode: the run is one level above the first tile's ground, with two gentle
//   ramps up at the start and two down at the end.
// - Pieces at the same tile need ≥ 2 q of vertical clearance; flat pieces at the same q merge.
// - Unowned parcels, the map edge, buildings and reserved tiles (except above a tunnel) are invalid.
import type { DeltaRecorder } from '../delta';
import type { Command, CommandResult } from '../protocol';
import type { Sim } from '../sim';
import type { World } from '../world';
import * as T from '../types';
import {
  Ctrl, Dir, Feature, Water, Zone, opposite, roadKey, tileIdx, tileX, tileZ,
  type RoadPiece, type RoadTypeId, type TileIndex,
} from '../types';
import { ROADS, ROAD_COST_MULT, ROUNDABOUT_DEF } from '../../content/roads';
import { captureUndo, type UndoEntry } from '../progress/undo';
import { forEachRoadAt, roundaboutCentreOf } from './network';
import {
  MIN_CLEARANCE, collectBulldoze, commitRoundabout, isStraightMask, pieceKind, planRoundabout, removeRoads,
  ringOutward, ringQ, sideCount, spanGap, type PieceKind,
} from './pieces';

export { removeRoads } from './pieces';

const { DX, DZ, MAP_H, MAP_W, MAX_Q } = T;
const N_TILES = MAP_W * MAP_H;

export const MAX_BRIDGE_LEN = 40;
export const MAX_TUNNEL_LEN = 30;
/** Elevated runs: flat start, two ramps up, two ramps down, flat end. */
export const MIN_ELEVATED_LEN = 6;

/**
 * Every reason key the road commands can return (i18n keys; strings live with the UI).
 * - err.road.unowned / outOfMap / building (also a reserved tile) / water (dirt over water, or a
 *   path ending in water) / tooSteep (a step the rules cannot ramp) / rampJunction (a ramp, bridge or
 *   tunnel tile that would bend, branch or end, incl. a bend right after a bridge) / clearance /
 *   bridgeTooLong / tunnel (no way out within 30 tiles) / tooShort (elevated < 6 tiles, a lone tile
 *   that touches no road, a lone one-way tile) / overlap (the path crosses itself) / roundabout (a
 *   change to a ring other than an arm at an edge middle)
 * - err.road.notFound / notJunction: road.setControl
 * - err.bulldoze.empty: nothing removable in the rectangle
 * - err.undo.empty / err.redo.empty / err.undo.stale (the world changed underneath)
 * - err.noMoney, err.badCommand
 */
export const ROAD_ERROR_KEYS = [
  'err.road.unowned', 'err.road.outOfMap', 'err.road.building', 'err.road.water', 'err.road.tooSteep',
  'err.road.rampJunction', 'err.road.clearance', 'err.road.bridgeTooLong', 'err.road.tunnel', 'err.road.tooShort',
  'err.road.overlap', 'err.road.roundabout', 'err.road.notFound', 'err.road.notJunction', 'err.bulldoze.empty',
  'err.undo.empty', 'err.redo.empty', 'err.undo.stale', 'err.noMoney', 'err.badCommand',
] as const;

export interface PlannedTile {
  idx: TileIndex;
  /** Surface q (a ramp's low edge). */
  q: number;
  ramp: 0 | 1 | 2;
  /** Direction of ascent (ramps only; Dir.N otherwise). */
  rampDir: Dir;
  kind: PieceKind;
  valid: boolean;
  /** i18n key when not valid. */
  reason?: string;
  /** What this tile adds to the plan's cost (0 on an existing piece that only gains connections). */
  cost: number;
}

export interface RoadPlan {
  ok: boolean;
  /** Reason of the first invalid tile (or of the whole command). */
  reason?: string;
  cost: number;
  type: RoadTypeId;
  /** Every path tile in order, valid or not (the road tool paints invalid ones red). */
  tiles: PlannedTile[];
  /** Final state of every piece the plan creates or changes; empty when not ok. */
  pieces: RoadPiece[];
}

/** The fields of a `road.build` command. */
export interface RoadBuildSpec {
  t?: 'road.build';
  type: RoadTypeId;
  from: TileIndex;
  to: TileIndex;
  via?: TileIndex;
  mode: 'auto' | 'elevated';
}

export interface PlanOptions {
  /** Build on unowned parcels (the game's own entry highway). */
  ignoreOwnership?: boolean;
  /** Cost 0. */
  free?: boolean;
}

const bit = (d: Dir) => 1 << d;
const isTile = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < N_TILES;

function dirBetween(a: TileIndex, b: TileIndex): Dir {
  const dx = tileX(b) - tileX(a);
  if (dx > 0) return Dir.E;
  if (dx < 0) return Dir.W;
  return tileZ(b) > tileZ(a) ? Dir.S : Dir.N;
}

/** The tiles of the path, or null if it visits a tile twice. */
function pathTiles(from: TileIndex, to: TileIndex, via: TileIndex | undefined): TileIndex[] | null {
  const corners = via === undefined ? [from, to] : [from, via, to];
  const out = [from];
  for (let c = 0; c + 1 < corners.length; c++) {
    let x = tileX(corners[c]), z = tileZ(corners[c]);
    const tx = tileX(corners[c + 1]), tz = tileZ(corners[c + 1]);
    const xFirst = Math.abs(tx - x) >= Math.abs(tz - z);
    for (let leg = 0; leg < 2; leg++) {
      if ((leg === 0) === xFirst) {
        while (x !== tx) { x += Math.sign(tx - x); out.push(tileIdx(x, z)); }
      } else {
        while (z !== tz) { z += Math.sign(tz - z); out.push(tileIdx(x, z)); }
      }
    }
  }
  return new Set(out).size === out.length ? out : null;
}

const failedPlan = (type: RoadTypeId, reason: string): RoadPlan => ({ ok: false, reason, cost: 0, type, tiles: [], pieces: [] });

/** Planned height of each path tile, and the profile's own reasons. */
interface Profile { q: number[]; ramp: (0 | 1 | 2)[]; rampDir: Dir[]; reason: (string | undefined)[] }

/**
 * Heights in `auto` mode: bridges over water runs, tunnels through walls of ≥ 2 levels, ramps at
 * one-level steps. `free(i, lo, hi)` tells whether tile i could take a ramp sweeping [lo, hi].
 */
function autoProfile(
  w: World, type: RoadTypeId, tiles: TileIndex[], dir: Dir[], straight: (i: number) => boolean,
  free: (i: number, lo: number, hi: number) => boolean,
): Profile {
  const n = tiles.length;
  const g = tiles.map((i) => 2 * w.height[i]);
  const wet = tiles.map((i) => w.water[i] !== Water.None);
  const reason: (string | undefined)[] = new Array(n).fill(undefined);
  const fail = (i: number, r: string) => { reason[i] ??= r; };
  const target = g.slice();

  // Water runs become bridges at the higher bank's q.
  for (let a = 0; a < n;) {
    if (!wet[a]) { a++; continue; }
    let b = a;
    while (b + 1 < n && wet[b + 1]) b++;
    if (type === 'dirt' || a === 0 || b === n - 1) {
      for (let i = a; i <= b; i++) fail(i, 'err.road.water');
    } else {
      const deck = Math.max(g[a - 1], g[b + 1]);
      for (let i = a; i <= b; i++) {
        if (Math.abs(g[a - 1] - g[b + 1]) > 2 || g[i] > deck) fail(i, 'err.road.tooSteep');
        if (b - a + 1 > MAX_BRIDGE_LEN) fail(i, 'err.road.bridgeTooLong');
        target[i] = deck;
      }
    }
    a = b + 1;
  }

  // Walk the path: tunnels through walls, one-level steps for ramps.
  const used: boolean[] = new Array(n).fill(false);
  const steps: { k: number; up: boolean; low: number }[] = [];
  let cur = target[0];
  for (let i = 1; i < n; i++) {
    const diff = target[i] - cur;
    if (diff === 0) continue;
    if (diff >= 4 && !wet[i]) {
      let j = i + 1, out = false;
      for (; j < n && j - i <= MAX_TUNNEL_LEN; j++) {
        if (wet[j] || target[j] < cur) break;
        if (target[j] === cur) { out = true; break; }
      }
      for (let k = i; k < Math.min(j, n); k++) {
        target[k] = cur;
        used[k] = true;
        if (!out) fail(k, 'err.road.tunnel');
      }
      i = Math.min(j, n) - 1; // the loop continues with the tile after the tunnel
      continue;
    }
    if (Math.abs(diff) === 2) steps.push({ k: i - 1, up: diff > 0, low: Math.min(cur, target[i]) });
    else fail(i, 'err.road.tooSteep');
    cur = target[i];
  }

  const q = target.slice(), ramp: (0 | 1 | 2)[] = new Array(n).fill(0), rampDir: Dir[] = new Array(n).fill(Dir.N);
  // A gentle pair never takes the single tile another step needs for its own ramp.
  const mains = new Set(steps.map((s) => (s.up ? s.k : s.k + 1)));
  const gentleOk = (i: number, lo: number, isMain: boolean) =>
    i > 0 && i < n - 1 && straight(i) && !wet[i] && target[i] === lo && !used[i] && (isMain || !mains.has(i)) && free(i, lo, lo + 1);
  for (const s of steps) {
    // Up: ramps on the low tiles k-1, k climbing along the path. Down: on k+1, k+2 climbing back.
    const main = s.up ? s.k : s.k + 1;
    const extra = s.up ? s.k - 1 : s.k + 2;
    const climb = s.up ? dir[s.k] : opposite(dir[s.k]);
    if (gentleOk(main, s.low, true) && gentleOk(extra, s.low, false)) {
      // `extra` is the outer tile, at the low end; `main` touches the step.
      q[extra] = s.low; ramp[extra] = 1; rampDir[extra] = climb; used[extra] = true;
      q[main] = s.low + 1; ramp[main] = 1; rampDir[main] = climb; used[main] = true;
    } else if (type === 'highway' || used[main]) {
      fail(main, 'err.road.tooSteep');
    } else {
      q[main] = s.low; ramp[main] = 2; rampDir[main] = climb; used[main] = true;
    }
  }
  return { q, ramp, rampDir, reason };
}

/** Heights in `elevated` mode (n ≥ MIN_ELEVATED_LEN): see the file header. */
function elevatedProfile(w: World, type: RoadTypeId, tiles: TileIndex[], dir: Dir[]): Profile {
  const n = tiles.length;
  const g = tiles.map((i) => 2 * w.height[i]);
  const g0 = g[0], deck = g0 + 2;
  const q: number[] = new Array(n).fill(deck), ramp: (0 | 1 | 2)[] = new Array(n).fill(0);
  const rampDir: Dir[] = new Array(n).fill(Dir.N), reason: (string | undefined)[] = new Array(n).fill(undefined);
  const fail = (i: number, r: string) => { reason[i] ??= r; };
  const setRamp = (i: number, lo: number, d: Dir) => { q[i] = lo; ramp[i] = 1; rampDir[i] = d; };
  q[0] = g0; q[n - 1] = g[n - 1];
  setRamp(1, g0, dir[1]); setRamp(2, g0 + 1, dir[2]);
  setRamp(n - 3, deck - 1, opposite(dir[n - 3])); setRamp(n - 2, deck - 2, opposite(dir[n - 2]));
  for (let i = 0; i < n; i++) {
    const wet = w.water[tiles[i]] !== Water.None;
    const onGround = i <= 2 || i >= n - 3; // flat ends and ramps stand on the start level
    if (onGround && wet) fail(i, 'err.road.water');
    else if (wet && type === 'dirt') fail(i, 'err.road.water');
    if (onGround ? g[i] !== g0 : g[i] > deck) fail(i, 'err.road.tooSteep');
  }
  return { q, ramp, rampDir, reason };
}

/**
 * Plans a road build. Pure: never changes the world. The plan lists every path tile with its
 * height, kind, cost and validity; `ok` only if every tile is valid. Money is the caller's check.
 */
export function planRoad(w: World, cmd: RoadBuildSpec, opts: PlanOptions = {}): RoadPlan {
  const type = cmd.type;
  if (typeof type !== 'string' || !Object.hasOwn(ROADS, type)) return failedPlan('street', 'err.badCommand');
  if (cmd.mode !== 'auto' && cmd.mode !== 'elevated') return failedPlan(type, 'err.badCommand');
  if (!isTile(cmd.from) || !isTile(cmd.to) || (cmd.via !== undefined && !isTile(cmd.via))) return failedPlan(type, 'err.road.outOfMap');
  const tiles = pathTiles(cmd.from, cmd.to, cmd.via);
  if (!tiles) return failedPlan(type, 'err.road.overlap');
  const n = tiles.length;
  const def = ROADS[type];
  const dir: Dir[] = [];
  for (let i = 0; i + 1 < n; i++) dir.push(dirBetween(tiles[i], tiles[i + 1]));
  dir.push(dir[n - 2] ?? Dir.N); // the last tile continues the path's direction (for ramps)
  const straight = (i: number) => i > 0 && i < n - 1 && dir[i - 1] === dir[i];
  const blocked = (i: number) => w.buildingAt[tiles[i]] !== 0 || w.reserved[tiles[i]] !== 0;
  const free = (i: number, lo: number, hi: number) => {
    if (blocked(i)) return false;
    let ok = true;
    forEachRoadAt(w, tiles[i], (p) => { if (spanGap(p, { q: lo, ramp: hi - lo }) < MIN_CLEARANCE) ok = false; });
    return ok;
  };

  let prof: Profile;
  if (cmd.mode === 'elevated' && n < MIN_ELEVATED_LEN) {
    prof = { q: tiles.map((i) => 2 * w.height[i]), ramp: Array(n).fill(0), rampDir: Array(n).fill(Dir.N), reason: Array(n).fill('err.road.tooShort') };
  } else if (cmd.mode === 'elevated') {
    prof = elevatedProfile(w, type, tiles, dir);
  } else {
    prof = autoProfile(w, type, tiles, dir, straight, free);
  }

  const planned: PlannedTile[] = [];
  const pieces: RoadPiece[] = [];
  const reasons: (string | undefined)[] = [];
  for (let i = 0; i < n; i++) {
    const idx = tiles[i];
    const tile = { idx, q: prof.q[i], ramp: prof.ramp[i], rampDir: prof.rampDir[i] };
    const probe: RoadPiece = { ...tile, type, conn: 0, exits: 0, ctrl: Ctrl.None };
    const kind = pieceKind(w, probe);
    const r: (string | undefined)[] = [];
    if (!opts.ignoreOwnership && !w.isOwned(idx)) r.push('err.road.unowned');
    if (kind !== 'tunnel' && blocked(i)) r.push('err.road.building');
    r.push(prof.reason[i]);
    if (tile.q < 0 || tile.q + tile.ramp > MAX_Q) r.push('err.road.tooSteep');

    // Existing pieces at this tile: the one at the same position merges; others need clearance.
    let merge: RoadPiece | undefined;
    forEachRoadAt(w, idx, (e) => {
      if (e.q === tile.q) {
        if (e.ramp === tile.ramp && (e.ramp === 0 || e.rampDir === tile.rampDir)) merge = e;
        else r.push('err.road.rampJunction');
      } else if (spanGap(e, tile) < MIN_CLEARANCE) {
        r.push('err.road.clearance');
      }
    });

    // Connections along the path. One-way: exits only forward, never back into the previous tile.
    const sIn = i > 0 ? bit(opposite(dir[i - 1])) : 0, sOut = i < n - 1 ? bit(dir[i]) : 0;
    const sides = sIn | sOut;
    const p: RoadPiece = merge ? { ...merge } : { ...probe };
    let cost = 0;
    const unit = (t: RoadTypeId) => ROADS[t].cost * costMult(w, probe, kind);
    if (!merge) cost = unit(type);
    else if ((sides & ~merge.conn) === 0 && merge.type !== type) {
      // Running along an existing piece with another type replaces it.
      p.type = type;
      cost = Math.max(0, unit(type) - 0.5 * unit(merge.type));
    }
    p.conn |= sides;
    if (def.oneWay) p.exits = (p.exits & ~sIn) | sOut;
    else p.exits |= sides;

    const structure = tile.ramp !== 0 || kind !== 'ground';
    if (structure && (!straight(i) || !isStraightMask(p.conn))) r.push('err.road.rampJunction');
    const centre = roundaboutCentreOf(w, idx);
    if (merge && centre >= 0 && merge.q === ringQ(w, centre)) {
      // A ring piece only accepts an arm at an edge middle: nothing else about it may change.
      const out = ringOutward(w, idx);
      const allowed = out === -1 ? 0 : bit(out);
      if (p.type !== merge.type || (p.conn & ~merge.conn & ~allowed) !== 0 || ((p.exits ^ merge.exits) & ~allowed) !== 0) {
        r.push('err.road.roundabout');
      }
    }
    const reason = r.find((x) => x !== undefined);
    reasons.push(reason);
    planned.push({ ...tile, kind, valid: reason === undefined, ...(reason ? { reason } : {}), cost });
    if (!merge || !samePiece(p, merge)) pieces.push(p);
  }

  // The first flat ground tile beyond each end of a bridge (a run of flat pieces above ground or
  // water, e.g. over a river or an elevated deck) must not be a bend. Ramps in between are skipped.
  const flatBridge = (i: number) => planned[i].kind === 'bridge' && planned[i].ramp === 0;
  for (let a = 0; a < n;) {
    if (!flatBridge(a)) { a++; continue; }
    let b = a;
    while (b + 1 < n && flatBridge(b + 1)) b++;
    for (const [start, step] of [[b + 1, 1], [a - 1, -1]] as const) {
      let j = start;
      while (j >= 0 && j < n && planned[j].ramp !== 0) j += step;
      if (j > 0 && j < n - 1 && planned[j].kind === 'ground' && dir[j - 1] !== dir[j]) {
        reasons[j] ??= 'err.road.rampJunction';
      }
    }
    a = b + 1;
  }

  if (n === 1) singleTile(w, planned[0], pieces, reasons, def.oneWay, opts);

  for (let i = 0; i < n; i++) {
    const reason = reasons[i];
    planned[i].valid = reason === undefined;
    if (reason) planned[i].reason = reason;
  }
  const firstBad = planned.find((t) => !t.valid);
  const cost = opts.free ? 0 : planned.reduce((s, t) => s + t.cost, 0);
  if (opts.free) for (const t of planned) t.cost = 0;
  return firstBad
    ? { ok: false, reason: firstBad.reason, cost, type, tiles: planned, pieces: [] }
    : { ok: true, cost, type, tiles: planned, pieces };
}

/** Cost multiplier of a planned piece (ROAD_COST_MULT). */
function costMult(w: World, p: RoadPiece, kind: PieceKind): number {
  if (p.ramp === 1) return ROAD_COST_MULT.gentleRamp;
  if (p.ramp === 2) return ROAD_COST_MULT.steepRamp;
  if (kind === 'tunnel') return ROAD_COST_MULT.tunnel;
  if (kind === 'bridge') return w.water[p.idx] !== Water.None ? ROAD_COST_MULT.bridge : ROAD_COST_MULT.elevated;
  return 1;
}

function samePiece(a: RoadPiece, b: RoadPiece): boolean {
  return a.idx === b.idx && a.q === b.q && a.type === b.type && a.conn === b.conn && a.exits === b.exits
    && a.ramp === b.ramp && a.rampDir === b.rampDir && a.ctrl === b.ctrl;
}

/**
 * A one-tile build: on an existing piece it only changes the type; on a free tile it is a stub
 * that connects (two-way) to every flat ground road beside it, and needs at least one.
 */
function singleTile(w: World, t: PlannedTile, pieces: RoadPiece[], reasons: (string | undefined)[], oneWay: boolean, opts: PlanOptions): void {
  if (w.roads.has(roadKey(t.idx, t.q)) || reasons[0] !== undefined) return;
  if (oneWay) { reasons[0] = 'err.road.tooShort'; return; }
  const stub = pieces[0];
  const x = tileX(t.idx), z = tileZ(t.idx);
  for (let d = 0; d < 4; d++) {
    const nx = x + DX[d], nz = z + DZ[d];
    if (nx < 0 || nz < 0 || nx >= MAP_W || nz >= MAP_H) continue;
    const nIdx = tileIdx(nx, nz), back = opposite(d as Dir);
    const o = w.roads.get(roadKey(nIdx, t.q));
    if (!o || o.ramp !== 0 || pieceKind(w, o) !== 'ground' || (!opts.ignoreOwnership && !w.isOwned(nIdx))) continue;
    if (roundaboutCentreOf(w, nIdx) >= 0 && ringOutward(w, nIdx) !== back) continue;
    stub.conn |= bit(d as Dir);
    stub.exits |= bit(d as Dir);
    pieces.push({ ...o, conn: o.conn | bit(back), exits: o.exits | bit(back) });
  }
  if (stub.conn === 0) reasons[0] = 'err.road.tooShort';
}

/**
 * Applies a valid plan in one go: its pieces, and a cleared surface (features, zones) on tiles
 * whose piece is at ground level or a ramp (not under bridges and elevated decks, not above tunnels).
 */
export function commitRoad(_w: World, rec: DeltaRecorder, plan: RoadPlan): void {
  if (!plan.ok) throw new Error(`commitRoad: plan is not valid (${plan.reason})`);
  for (const p of plan.pieces) rec.setRoad(p);
  for (const t of plan.tiles) {
    if (t.kind !== 'ground' && t.ramp === 0) continue;
    rec.setLayer('feature', t.idx, Feature.None);
    rec.setLayer('zone', t.idx, Zone.None);
  }
}

/** The highway along the generator's entry corridor; called once for a new world (not on load). */
export function layEntryHighway(w: World, rec: DeltaRecorder): void {
  const { idx, dir, length } = w.entry;
  const end = tileIdx(tileX(idx) + DX[dir] * (length - 1), tileZ(idx) + DZ[dir] * (length - 1));
  const plan = planRoad(w, { type: 'highway', from: idx, to: end, mode: 'auto' }, { ignoreOwnership: true, free: true });
  if (!plan.ok) {
    const bad = plan.tiles.find((t) => !t.valid);
    const where = bad ? ` at ${tileX(bad.idx)},${tileZ(bad.idx)}` : '';
    throw new Error(`Entry highway cannot be laid on ${w.preset} seed ${w.seed}: ${plan.reason}${where} (map generator bug)`);
  }
  commitRoad(w, rec, plan);
}

/** roadKey of the entry highway's map-edge piece (origin/destination of outside trips), or -1. */
export function outsideConnection(w: World): number {
  const key = roadKey(w.entry.idx, 2 * w.height[w.entry.idx]);
  return w.roads.has(key) ? key : -1;
}

// ---- Sim commands -------------------------------------------------------------------------------

type Cmd<K extends string> = Extract<Command, { t: K }>;

/** Records an undoable change, charges `cost` and reports it. */
function commitCharged(sim: Sim, cost: number, at: TileIndex, change: () => void): UndoEntry {
  const entry = captureUndo(sim.rec, cost, at, change);
  sim.history.push(entry);
  sim.money -= cost;
  if (cost !== 0) sim.emit({ t: 'money', delta: -cost, x: entry.x, z: entry.z });
  const count = (entry.forward.roadsSet?.length ?? 0) + (entry.forward.roadsDel?.length ?? 0);
  if (count) sim.emit({ t: 'road.changed', count, x: entry.x, z: entry.z });
  return entry;
}

const cannotPay = (sim: Sim, cost: number) => !sim.sandbox && cost > sim.money;

export function roadBuildCommand(sim: Sim, cmd: Cmd<'road.build'>, commit: boolean): CommandResult {
  const plan = planRoad(sim.world, cmd);
  if (!plan.ok) return { ok: false, reason: plan.reason };
  if (cannotPay(sim, plan.cost)) return { ok: false, reason: 'err.noMoney', cost: plan.cost };
  if (commit && plan.pieces.length) {
    commitCharged(sim, plan.cost, plan.tiles[plan.tiles.length >> 1].idx, () => commitRoad(sim.world, sim.rec, plan));
  }
  return { ok: true, cost: plan.cost };
}

/** The `roadPlan` query: the plan, rejected with err.noMoney when it cannot be paid. */
export function roadPlanQuery(sim: Sim, spec: RoadBuildSpec): RoadPlan {
  const plan = planRoad(sim.world, spec);
  return plan.ok && cannotPay(sim, plan.cost) ? { ...plan, ok: false, reason: 'err.noMoney', pieces: [] } : plan;
}

export function bulldozeCommand(sim: Sim, cmd: Cmd<'bulldoze'>, commit: boolean): CommandResult {
  const { x0, z0, x1, z1 } = cmd;
  if (![x0, z0, x1, z1].every((v) => typeof v === 'number' && Number.isInteger(v))) return { ok: false, reason: 'err.badCommand' };
  const keys = collectBulldoze(sim.world, x0, z0, x1, z1);
  if (!keys.length) return { ok: false, reason: 'err.bulldoze.empty' };
  if (commit) commitCharged(sim, 0, sim.world.roads.get(keys[0])!.idx, () => removeRoads(sim.world, sim.rec, keys));
  return { ok: true, cost: 0 };
}

/** `place` for road prefabs (the roundabout); other defs belong to later tasks. */
export function placeRoadCommand(sim: Sim, cmd: Cmd<'place'>, commit: boolean): CommandResult {
  if (cmd.def !== ROUNDABOUT_DEF) return { ok: false, reason: 'err.notImplemented' };
  const { x, z } = cmd;
  if (!Number.isInteger(x) || !Number.isInteger(z) || x < 0 || z < 0 || x >= MAP_W || z >= MAP_H) return { ok: false, reason: 'err.road.outOfMap' };
  const plan = planRoundabout(sim.world, tileIdx(x, z));
  if (!plan.ok) return { ok: false, reason: plan.reason };
  if (cannotPay(sim, plan.cost)) return { ok: false, reason: 'err.noMoney', cost: plan.cost };
  if (commit) commitCharged(sim, plan.cost, plan.centre, () => commitRoundabout(sim.world, sim.rec, plan));
  return { ok: true, cost: plan.cost };
}

/** Junction control: only on flat, owned pieces with at least three connections. Not undoable. */
export function setControlCommand(sim: Sim, cmd: Cmd<'road.setControl'>, commit: boolean): CommandResult {
  const { key, ctrl } = cmd;
  if (ctrl !== Ctrl.None && ctrl !== Ctrl.Signal && ctrl !== Ctrl.StopNS && ctrl !== Ctrl.StopEW) return { ok: false, reason: 'err.badCommand' };
  const p = typeof key === 'number' ? sim.world.roads.get(key) : undefined;
  if (!p) return { ok: false, reason: 'err.road.notFound' };
  if (!sim.world.isOwned(p.idx)) return { ok: false, reason: 'err.road.unowned' };
  if (p.ramp !== 0 || sideCount(p.conn) < 3) return { ok: false, reason: 'err.road.notJunction' };
  if (commit && p.ctrl !== ctrl) {
    sim.rec.setRoad({ ...p, ctrl });
    sim.emit({ t: 'road.changed', count: 1, x: tileX(p.idx), z: tileZ(p.idx) });
  }
  return { ok: true, cost: 0 };
}
