// Per graph slot facts the vehicle simulation reads every tick (so the hot loop never touches the
// world's Map), plus per-move tables (length, speed cap). Updated around the changed pieces after a
// road change (in full when the graph's capacity changed).
import type { World } from '../world';
import type { Dir } from '../types';
import { ROADS, TURN_SPEED } from '../../content/roads';
import { STEEP_RAMP_SPEED } from '../../content/vehicles';
import { GRAPH_TYPES, type RoadGraph } from '../roads/graph';
import { laneLength, shiftedLength } from './lanes';
import { conflictTable } from './conflicts';
import { ringMoveLength } from './ringLanes';
import { pieceKind, ringOutward, ringTiles } from '../roads/pieces';
import { MAP_H, MAP_W, MAX_Q, roadKey, tileIdx, tileX, tileZ } from '../types';
import { roundaboutCentreOf } from '../roads/network';

export const RC_JUNCTION = 1;
export const RC_RING = 2;
export const RC_TUNNEL = 4;

const NT = GRAPH_TYPES.length;
/** MOVE_LEN[((type × 4 + hin) × 4 + hout) × 2 + lane]. */
export const MOVE_LEN = new Float64Array(NT * 32);
/** Speed cap of a move by turn ((hout − hin) & 3): straight none, right, U-turn, left. */
export const TURN_CAP = [Infinity, TURN_SPEED.right, TURN_SPEED.uturn, TURN_SPEED.left];
/** Lane offsets by type: OFFSETS[type × 2 + lane] (single-lane types repeat lane 0). */
export const OFFSETS = new Float64Array(NT * 2);
export const LANES = new Uint8Array(NT);
GRAPH_TYPES.forEach((type, t) => {
  const offs = ROADS[type].laneOffsets;
  LANES[t] = offs.length;
  OFFSETS[t * 2] = offs[0];
  OFFSETS[t * 2 + 1] = offs[offs.length - 1];
  for (let h = 0; h < 4; h++) for (let d = 0; d < 4; d++) for (let l = 0; l < 2; l++) {
    MOVE_LEN[((t * 4 + h) * 4 + d) * 2 + l] = laneLength(type, h as Dir, d as Dir, l);
  }
});
export const SPEED = new Float64Array(GRAPH_TYPES.map((t) => ROADS[t].speed));
/** Every lane offset of the graph types (a move's exit offset is one of them). */
export const ALL_OFFSETS = [...new Set(Array.from(OFFSETS))].sort((a, b) => a - b);
const NO = ALL_OFFSETS.length;
/** Index in ALL_OFFSETS of OFFSETS[type × 2 + lane]. */
const OFF_IX = Uint8Array.from(OFFSETS, (o) => ALL_OFFSETS.indexOf(o));
/** SHIFT_LEN[((inIx × NO + outIx) × 4 + hin) × 4 + hout]: length of a move from one offset to another (lanes.ts). */
const SHIFT_LEN = new Float64Array(NO * NO * 16);
for (let a = 0; a < NO; a++) for (let b = 0; b < NO; b++) for (let h = 0; h < 4; h++) for (let d = 0; d < 4; d++) {
  SHIFT_LEN[((a * NO + b) * 4 + h) * 4 + d] = shiftedLength(h as Dir, d as Dir, ALL_OFFSETS[a], ALL_OFFSETS[b]);
}

/** Heading from tile key a to its neighbour b (adjacent tiles). */
export function stepDir(a: number, b: number): Dir {
  const d = (b & 0xffff) - (a & 0xffff);
  return (d === 1 ? 1 : d === -1 ? 3 : d > 0 ? 2 : 0) as Dir;
}

export class RoadCache {
  cap = 0;
  flags = new Uint8Array(0);
  type = new Uint8Array(0);
  ramp = new Uint8Array(0);
  rampDir = new Uint8Array(0);
  exits = new Uint8Array(0);
  conn = new Uint8Array(0);
  ctrl = new Uint8Array(0);
  /** Outward side of a roundabout edge-middle tile, else −1. */
  ringOut = new Int8Array(0);
  /**
   * exitIx[slot × 4 + heading]: index in ALL_OFFSETS of the one lane the next tile has for a vehicle
   * leaving a junction tile with that heading, where a move ends (a left turn from a one-way's left
   * lane into a two-way street ends in the street's lane); −1 where the next tile has two lanes for
   * it or none, and on other tiles.
   */
  exitIx = new Int8Array(0);
  /** Conflict table of each slot (conflicts.ts): its road type's, or one made for its exits or ring. */
  ctab = new Uint16Array(0);
  /** Signal phase offset in ticks. */
  sigOff = new Uint16Array(0);
  /** Speed cap of the piece itself (steep ramps), tiles/s. */
  cap0 = new Float32Array(0);
  /** Per ring slot: index of its roundabout's 8 ring slots in `ringSlots` (−1: not a ring tile). */
  ringBase = new Int32Array(0);
  /** Ring slots of each roundabout in driving order, 8 per roundabout (−1 where a tile is missing). */
  ringSlots = new Int32Array(0);
  /** Junction slots in ascending order. */
  junctions = new Int32Array(0);
  junctionCount = 0;

  /** roadKey each slot's facts were read for (−1: none), to find slots the graph re-assigned. */
  private keyAt = new Int32Array(0);
  /** Roundabout centre tile of a ring slot, else −1. */
  centre = new Int32Array(0);
  /** Move lengths of ring slots along the painted ring lanes (ringLanes.ts), indexed as MOVE_LEN within a type. */
  private ringLen = new Map<number, Float64Array>();
  private dirty = new Uint8Array(0);

  /** Reads every slot again. */
  rebuild(w: World, g: RoadGraph, sigCycle: number): void {
    const n = g.capacity;
    if (n !== this.cap) {
      this.cap = n;
      this.flags = new Uint8Array(n); this.type = new Uint8Array(n); this.ramp = new Uint8Array(n);
      this.rampDir = new Uint8Array(n); this.exits = new Uint8Array(n); this.conn = new Uint8Array(n);
      this.ctrl = new Uint8Array(n); this.ringOut = new Int8Array(n); this.sigOff = new Uint16Array(n);
      this.cap0 = new Float32Array(n); this.ringBase = new Int32Array(n);
      this.junctions = new Int32Array(n);
      this.keyAt = new Int32Array(n); this.centre = new Int32Array(n); this.dirty = new Uint8Array(n);
      this.exitIx = new Int8Array(n * 4);
      this.ctab = new Uint16Array(n);
    }
    this.keyAt.fill(-1);
    this.flags.fill(0);
    this.ringLen.clear();
    for (let s = 0; s < g.slotCount; s++) this.read(w, g, s, sigCycle);
    for (let s = 0; s < g.slotCount; s++) this.readExits(g, s);
    this.relist(g);
  }

  /**
   * After an incremental graph rebuild for `changedKeys`: reads again every slot the graph
   * re-assigned and every piece within two tiles of a changed key (its connections, and the
   * roundabout it may belong to: ring tiles lie within two tiles of each other).
   */
  update(w: World, g: RoadGraph, sigCycle: number, changedKeys: readonly number[]): void {
    if (g.capacity !== this.cap) { this.rebuild(w, g, sigCycle); return; }
    const dirty = this.dirty;
    for (let s = 0; s < g.slotCount; s++) if (this.keyAt[s] !== g.keys[s]) dirty[s] = 1;
    for (const k of changedKeys) {
      const idx = k & 0xffff, x = tileX(idx), z = tileZ(idx);
      for (let dz = -2; dz <= 2; dz++) {
        for (let dx = -2; dx <= 2; dx++) {
          const nx = x + dx, nz = z + dz;
          if (nx < 0 || nz < 0 || nx >= MAP_W || nz >= MAP_H) continue;
          for (let q = 0; q <= MAX_Q; q++) {
            const s = g.slot(roadKey(tileIdx(nx, nz), q));
            if (s >= 0) dirty[s] = 1;
          }
        }
      }
    }
    for (let s = 0; s < g.slotCount; s++) {
      if (!dirty[s]) continue;
      if (g.keys[s] < 0) { this.keyAt[s] = -1; this.flags[s] = 0; this.ringOut[s] = -1; this.centre[s] = -1; this.ringLen.delete(s); }
      else this.read(w, g, s, sigCycle);
    }
    // Exit offsets read the neighbours' facts (a piece's neighbours lie within the dirty area).
    for (let s = 0; s < g.slotCount; s++) {
      if (!dirty[s]) continue;
      dirty[s] = 0;
      this.readExits(g, s);
    }
    this.relist(g);
  }

  /**
   * exitIx of slot s, from its neighbours' lanes (after they are read). Junction tiles only: there
   * the moves that end in the same lane are reserved against each other (conflicts.ts). Elsewhere
   * two lanes running into one merge on the next tile, in its one queue.
   */
  private readExits(g: RoadGraph, s: number): void {
    for (let d = 0; d < 4; d++) {
      let ix = -1;
      const ns = g.keys[s] >= 0 && (this.flags[s] & (RC_RING | RC_JUNCTION)) === RC_JUNCTION ? g.next[s * 4 + d] : -1;
      if (ns >= 0) {
        const r = this.laneRange(ns, d);
        if ((r >> 1) === (r & 1)) ix = OFF_IX[this.type[ns] * 2 + (r & 1)];
      }
      this.exitIx[s * 4 + d] = ix;
    }
    const t = this.type[s];
    let c = t;
    if (g.keys[s] >= 0 && (this.flags[s] & RC_JUNCTION)) {
      const offs = [OFFSETS[t * 2], OFFSETS[t * 2 + 1]];
      if (this.flags[s] & RC_RING) c = conflictTable(t, [NaN, NaN, NaN, NaN], this.ringOut[s], offs);
      else {
        const ex = [NaN, NaN, NaN, NaN];
        let shifted = false;
        for (let d = 0; d < 4; d++) {
          const x = this.exitIx[s * 4 + d];
          if (x < 0) continue;
          ex[d] = ALL_OFFSETS[x];
          if (ex[d] !== offs[0] || ex[d] !== offs[1]) shifted = true;
        }
        if (shifted) c = conflictTable(t, ex, -1, offs);
      }
    }
    this.ctab[s] = c;
  }

  /** Reads slot s's piece. */
  private read(w: World, g: RoadGraph, s: number, sigCycle: number): void {
    const key = g.keys[s];
    this.keyAt[s] = key;
    if (key < 0) { this.flags[s] = 0; this.ringOut[s] = -1; this.centre[s] = -1; this.ringLen.delete(s); return; }
    const p = w.roads.get(key)!;
    this.type[s] = g.typeIx[s];
    this.ramp[s] = p.ramp;
    this.rampDir[s] = p.rampDir;
    this.exits[s] = p.exits;
    this.conn[s] = p.conn;
    this.ctrl[s] = p.ctrl;
    this.cap0[s] = p.ramp === 2 ? STEEP_RAMP_SPEED : Infinity;
    this.sigOff[s] = (p.idx * 37) % sigCycle;
    let f = 0;
    const sides = (p.conn & 1) + ((p.conn >> 1) & 1) + ((p.conn >> 2) & 1) + ((p.conn >> 3) & 1);
    if (p.ramp === 0 && sides >= 3) f |= RC_JUNCTION;
    let out = -1, centre = roundaboutCentreOf(w, p.idx);
    if (centre >= 0 && p.q === 2 * w.height[centre]) {
      f |= RC_RING;
      out = ringOutward(w, p.idx);
    } else centre = -1;
    this.ringOut[s] = out;
    this.centre[s] = centre;
    if (centre >= 0) {
      const lens = new Float64Array(32), t = this.type[s];
      for (let h = 0; h < 4; h++) for (let d = 0; d < 4; d++) for (let l = 0; l < 2; l++) {
        lens[(h * 4 + d) * 2 + l] = ringMoveLength(centre, p.idx, h as Dir, d as Dir, OFFSETS[t * 2 + l]);
      }
      this.ringLen.set(s, lens);
    } else this.ringLen.delete(s);
    if (pieceKind(w, p) === 'tunnel') f |= RC_TUNNEL;
    this.flags[s] = f;
  }

  /** The junction list (ascending slots) and the ring tables, from the per-slot facts. */
  private relist(g: RoadGraph): void {
    this.junctionCount = 0;
    this.ringBase.fill(-1);
    let rings = 0;
    for (let s = 0; s < g.slotCount; s++) {
      const f = this.flags[s];
      if (f & RC_JUNCTION) this.junctions[this.junctionCount++] = s;
      if (f & RC_RING && this.ringBase[s] < 0) rings = this.addRing(g, ringTiles(this.centre[s]), g.keys[s] >> 16, rings);
    }
  }

  /** Records the ring slots of one roundabout (first seen in relist); returns the ring count. */
  private addRing(g: RoadGraph, tiles: readonly number[], q: number, rings: number): number {
    if ((rings + 1) * 8 > this.ringSlots.length) {
      const a = new Int32Array(Math.max(64, this.ringSlots.length * 2));
      a.set(this.ringSlots);
      this.ringSlots = a;
    }
    const base = rings * 8;
    for (let k = 0; k < 8; k++) {
      const rs = g.slot(roadKey(tiles[k], q));
      this.ringSlots[base + k] = rs;
      if (rs >= 0) this.ringBase[rs] = base;
    }
    return rings + 1;
  }

  /** Lowest and highest lane a vehicle entering `slot` with heading `hin` may use, packed lo × 2 + hi. */
  laneRange(slot: number, hin: number): number {
    const t = this.type[slot];
    if (LANES[t] === 1) return 0;
    // Entering a roundabout ring from an arm: either lane of the ring.
    if (this.ringOut[slot] >= 0 && hin === ((this.ringOut[slot] + 2) & 3)) return 1;
    // Two lanes only when travelling with a one-way flow (the side we came in through is not an exit).
    return (this.exits[slot] >> ((hin + 2) & 3)) & 1 ? 3 : 1;
  }

  /** The allowed lane whose offset is closest to `off` (ties: the right lane). */
  inheritLane(slot: number, hin: number, off: number): number {
    const r = this.laneRange(slot, hin), lo = r >> 1, hi = r & 1;
    if (lo === hi) return lo;
    const t = this.type[slot];
    return Math.abs(OFFSETS[t * 2] - off) < Math.abs(OFFSETS[t * 2 + 1] - off) ? 0 : 1;
  }

  offset(slot: number, lane: number): number {
    return OFFSETS[this.type[slot] * 2 + lane];
  }

  /** Offset a move leaving `slot` with heading `hout` in `lane` ends at (the next tile's lane, a ring exit's arm lane). */
  endOffset(slot: number, hout: number, lane: number): number {
    if (this.flags[slot] & RC_RING) {
      const o = OFFSETS[this.type[slot] * 2 + lane];
      return hout === this.ringOut[slot] ? Math.abs(o) : o;
    }
    const x = this.exitIx[slot * 4 + hout];
    return x >= 0 ? ALL_OFFSETS[x] : OFFSETS[this.type[slot] * 2 + lane];
  }

  /** Exit offset for drawing a move (lanes.ts exitOff): NaN where the move keeps its lane. */
  exitOffset(slot: number, hout: number): number {
    const x = this.exitIx[slot * 4 + hout];
    return x >= 0 ? ALL_OFFSETS[x] : Number.NaN;
  }

  moveLen(slot: number, hin: number, hout: number, lane: number): number {
    if (this.flags[slot] & RC_RING) return this.ringLen.get(slot)![(hin * 4 + hout) * 2 + lane];
    const x = this.exitIx[slot * 4 + hout];
    if (x >= 0) return SHIFT_LEN[((OFF_IX[this.type[slot] * 2 + lane] * NO + x) * 4 + hin) * 4 + hout];
    return MOVE_LEN[((this.type[slot] * 4 + hin) * 4 + hout) * 2 + lane];
  }

  /** Free speed cap of a move through `slot` (road speed, turn cap, steep ramp). */
  moveCap(slot: number, hin: number, hout: number): number {
    const t = this.type[slot];
    const c = Math.min(SPEED[t], TURN_CAP[(hout - hin) & 3]);
    return c < this.cap0[slot] ? c : this.cap0[slot];
  }

  isJunction(slot: number): boolean {
    return (this.flags[slot] & RC_JUNCTION) !== 0;
  }
}
