// Lane geometry inside one road tile: where a vehicle is after travelling a fraction of its move
// through the tile, for every move (straight, right turn, left turn, dead-end U-turn) and lane.
//
// Conventions (the vehicle simulation and renderer rely on them):
// - A move is (inDir, outDir): the headings when entering and when leaving the tile. Straight:
//   outDir === inDir; right turn: rightOf(inDir); left turn: leftOf(inDir); U-turn: opposite(inDir).
// - A lane's centre line is `ROADS[type].laneOffsets[lane]` tiles to the RIGHT of the heading
//   (right-hand traffic: heading north, a two-way road's lane lies east of the road's centre line).
//   A lane index out of range clamps to the nearest lane (the last lane for large indices).
// - `t01` is arc length travelled / laneLength(...): equal steps are equal distances. Every move
//   starts on the entry edge and ends on the exit edge at the lane offset, so consecutive tiles
//   join without a gap or a kink.
// - A move may end at another offset than it starts (`exitOff`): where the next tile has one lane
//   for the vehicle's heading at another offset, e.g. a left turn from the left lane of a one-way
//   into a two-way street, the move ends in that lane (shiftedPointInto, shiftedLength). The offset
//   changes along the move by a smoothstep, so both ends keep their heading.
// - Heading is the tangent angle in radians: 0 = north (−Z), increasing clockwise seen from above
//   (east = +π/2, south = ±π, west = −π/2), i.e. atan2(dx, −dz). A Y rotation for a model facing
//   −Z is −heading.
// - y is the structural road height (q × Q_H, linear along a ramp); the renderer adds the visual
//   surface offset. lanePitch gives a ramp's pitch (positive = nose up).
import type { World } from '../world';
import * as T from '../types';
import { opposite, tileX, tileZ, type Dir, type RoadPiece, type RoadTypeId } from '../types';
import { ROADS } from '../../content/roads';

const { DX, DZ, Q_H } = T;
const HALF_PI = Math.PI / 2;
/** Smallest U-turn radius (a lane hugging the centre line still turns this wide). */
const U_TURN_MIN_R = 0.08;

/** Number of lanes of a road type (each direction of a two-way road has this many). */
export function laneCount(type: RoadTypeId): number {
  return ROADS[type].laneOffsets.length;
}

/** Offset of `lane` (clamped to the type's lanes) to the right of the heading. */
function laneOffset(type: RoadTypeId, lane: number): number {
  const offs = ROADS[type].laneOffsets;
  const i = lane >= offs.length ? offs.length - 1 : lane < 0 ? 0 : lane | 0;
  return offs[i];
}

/** 0 = straight, 1 = right, 2 = U-turn, 3 = left. */
const turnOf = (inDir: Dir, outDir: Dir): number => (outDir - inDir) & 3;

function moveLength(o: number, turn: number): number {
  if (turn === 0) return 1;
  if (turn === 1) return HALF_PI * (0.5 - o);
  if (turn === 3) return HALF_PI * (0.5 + o);
  const a = Math.abs(o);
  return 2 * (0.5 - a) + Math.PI * Math.max(a, U_TURN_MIN_R);
}

/** Length in tiles of the move (inDir → outDir) along `lane` of a `type` tile. */
export function laneLength(type: RoadTypeId, inDir: Dir, outDir: Dir, lane: number): number {
  return moveLength(laneOffset(type, lane), turnOf(inDir, outDir));
}

/**
 * Writes x, y, z, heading of the point at `t01` of the move into out[o..o+3]. Allocation-free.
 * The right of heading (fx, fz) is (−fz, fx).
 */
function writePoint(out: Float32Array | number[], k: number, p: RoadPiece, inDir: Dir, outDir: Dir, lane: number, t01: number): void {
  const o = laneOffset(p.type, lane);
  const turn = turnOf(inDir, outDir);
  const t = t01 < 0 ? 0 : t01 > 1 ? 1 : t01;
  const fx = DX[inDir], fz = DZ[inDir];
  const rx = -fz, rz = fx;
  const cx = tileX(p.idx) + 0.5, cz = tileZ(p.idx) + 0.5;
  let px: number, pz: number, tx: number, tz: number;
  if (turn === 0) {
    px = cx - 0.5 * fx + o * rx + t * fx;
    pz = cz - 0.5 * fz + o * rz + t * fz;
    tx = fx; tz = fz;
  } else if (turn === 1) {
    // Quarter circle around the entry edge's right corner, radius 0.5 − o.
    const r = 0.5 - o, th = t * HALF_PI, c = Math.cos(th), s = Math.sin(th);
    const ox = cx - 0.5 * fx + 0.5 * rx, oz = cz - 0.5 * fz + 0.5 * rz;
    px = ox + r * (-c * rx + s * fx); pz = oz + r * (-c * rz + s * fz);
    tx = s * rx + c * fx; tz = s * rz + c * fz;
  } else if (turn === 3) {
    // Quarter circle around the entry edge's left corner, radius 0.5 + o.
    const r = 0.5 + o, th = t * HALF_PI, c = Math.cos(th), s = Math.sin(th);
    const ox = cx - 0.5 * fx - 0.5 * rx, oz = cz - 0.5 * fz - 0.5 * rz;
    px = ox + r * (c * rx + s * fx); pz = oz + r * (c * rz + s * fz);
    tx = -s * rx + c * fx; tz = -s * rz + c * fz;
  } else {
    // Dead-end U-turn: straight in, a half circle around the centre line, straight back out.
    // A lane right of the centre line turns left; a lane left of it (one-way lane 0) turns right,
    // so the exit point mirrors the entry point either way.
    const a = Math.abs(o), rad = Math.max(a, U_TURN_MIN_R), straight = 0.5 - a;
    const side = o >= 0 ? -1 : 1; // −1: towards the left of the heading
    const sArc = Math.PI * rad;
    const d = t * (2 * straight + sArc);
    const ex = cx - 0.5 * fx + o * rx, ez = cz - 0.5 * fz + o * rz;
    if (d <= straight) {
      px = ex + d * fx; pz = ez + d * fz;
      tx = fx; tz = fz;
    } else if (d <= straight + sArc) {
      const ph = (d - straight) / rad, c = Math.cos(ph), s = Math.sin(ph);
      // Circle centre: rad to the `side` of the point where the straight part ends.
      const ox = ex + straight * fx + side * rad * rx, oz = ez + straight * fz + side * rad * rz;
      px = ox + rad * (-side * c * rx + s * fx); pz = oz + rad * (-side * c * rz + s * fz);
      tx = side * s * rx + c * fx; tz = side * s * rz + c * fz;
    } else {
      const back = d - straight - sArc;
      px = ex + straight * fx + 2 * side * rad * rx - back * fx;
      pz = ez + straight * fz + 2 * side * rad * rz - back * fz;
      tx = -fx; tz = -fz;
    }
  }
  out[k] = px;
  out[k + 1] = pieceHeight(p, px, pz);
  out[k + 2] = pz;
  out[k + 3] = Math.atan2(tx, -tz);
}

/** Samples of a shifted move for its arc length. */
const SN = 24;
const sCum = new Float64Array(SN + 1);
// Scratch of the shifted move being evaluated: turn, offsets, entry edge origin, forward and right.
let sTurn = 0, sIn = 0, sOut = 0, sOx = 0, sOz = 0, sFx = 0, sFz = 0, sRx = 0, sRz = 0;
const sP = new Float64Array(4);

/** Point and tangent of the current shifted move at parameter u (not arc length) into sP. */
function shiftedAt(u: number): void {
  const sm = u * u * (3 - 2 * u), dsm = 6 * u * (1 - u);
  const o = sIn + (sOut - sIn) * sm, od = (sOut - sIn) * dsm;
  if (sTurn === 0) {
    sP[0] = sOx + o * sRx + u * sFx; sP[1] = sOz + o * sRz + u * sFz;
    sP[2] = sFx + od * sRx; sP[3] = sFz + od * sRz;
    return;
  }
  const th = u * HALF_PI, c = Math.cos(th), sn = Math.sin(th);
  if (sTurn === 1) {
    // Around the entry edge's right corner, radius 0.5 − o.
    const ox = sOx + 0.5 * sRx, oz = sOz + 0.5 * sRz, r = 0.5 - o, rd = -od;
    const ux = -c * sRx + sn * sFx, uz = -c * sRz + sn * sFz;
    sP[0] = ox + r * ux; sP[1] = oz + r * uz;
    sP[2] = rd * ux + r * HALF_PI * (sn * sRx + c * sFx); sP[3] = rd * uz + r * HALF_PI * (sn * sRz + c * sFz);
  } else {
    // Around the entry edge's left corner, radius 0.5 + o.
    const ox = sOx - 0.5 * sRx, oz = sOz - 0.5 * sRz, r = 0.5 + o, rd = od;
    const ux = c * sRx + sn * sFx, uz = c * sRz + sn * sFz;
    sP[0] = ox + r * ux; sP[1] = oz + r * uz;
    sP[2] = rd * ux + r * HALF_PI * (-sn * sRx + c * sFx); sP[3] = rd * uz + r * HALF_PI * (-sn * sRz + c * sFz);
  }
}

/** Sets up a shifted move from tile-local origin (entry edge centre at 0, 0) and fills sCum. */
function shiftedSetup(inDir: Dir, outDir: Dir, oIn: number, oOut: number, ox: number, oz: number): void {
  sTurn = turnOf(inDir, outDir);
  sIn = oIn; sOut = oOut;
  sFx = DX[inDir]; sFz = DZ[inDir]; sRx = -sFz; sRz = sFx;
  sOx = ox; sOz = oz;
  sCum[0] = 0;
  shiftedAt(0);
  let px = sP[0], pz = sP[1];
  for (let k = 1; k <= SN; k++) {
    shiftedAt(k / SN);
    sCum[k] = sCum[k - 1] + Math.hypot(sP[0] - px, sP[1] - pz);
    px = sP[0]; pz = sP[1];
  }
}

/** Whether a move (straight, right or left; not a U-turn) is drawn shifted from offset oIn to exitOff. */
export const shifts = (inDir: Dir, outDir: Dir, oIn: number, exitOff: number): boolean =>
  exitOff === exitOff && Math.abs(exitOff - oIn) > 1e-6 && turnOf(inDir, outDir) !== 2;

/** Length in tiles of the move (inDir → outDir) starting at offset oIn and ending at oOut. */
export function shiftedLength(inDir: Dir, outDir: Dir, oIn: number, oOut: number): number {
  if (!shifts(inDir, outDir, oIn, oOut)) return moveLength(oIn, turnOf(inDir, outDir));
  shiftedSetup(inDir, outDir, oIn, oOut, 0, 0);
  return sCum[SN];
}

/** Writes the point at t01 of a shifted move of piece p (lane offset oIn at entry, oOut at exit). */
function writeShifted(out: Float32Array | number[], k: number, p: RoadPiece, inDir: Dir, outDir: Dir, oIn: number, oOut: number, t01: number): void {
  const cx = tileX(p.idx) + 0.5, cz = tileZ(p.idx) + 0.5;
  shiftedSetup(inDir, outDir, oIn, oOut, cx - 0.5 * DX[inDir], cz - 0.5 * DZ[inDir]);
  const t = t01 < 0 ? 0 : t01 > 1 ? 1 : t01, d = t * sCum[SN];
  let j = 1;
  while (j < SN && sCum[j] < d) j++;
  const seg = sCum[j] - sCum[j - 1];
  shiftedAt((j - 1 + (seg > 0 ? (d - sCum[j - 1]) / seg : 0)) / SN);
  out[k] = sP[0];
  out[k + 1] = pieceHeight(p, sP[0], sP[1]);
  out[k + 2] = sP[1];
  out[k + 3] = Math.atan2(sP[2], -sP[3]);
}

/** Structural height at (px, pz) on the piece: flat at q, linear along a ramp's climb. */
function pieceHeight(p: RoadPiece, px: number, pz: number): number {
  if (p.ramp === 0) return p.q * Q_H;
  const x0 = tileX(p.idx), z0 = tileZ(p.idx);
  const d = p.rampDir;
  let along = d === 1 ? px - x0 : d === 3 ? x0 + 1 - px : d === 2 ? pz - z0 : z0 + 1 - pz;
  along = along < 0 ? 0 : along > 1 ? 1 : along;
  return (p.q + p.ramp * along) * Q_H;
}

/**
 * Writes x, y, z, heading of the point at `t01` of the move (inDir → outDir) along `lane` of the
 * piece `key` into out[o..o+3]. Allocation-free (the vehicle simulation calls it every tick for
 * every vehicle). Throws if there is no such piece.
 */
export function lanePointInto(out: Float32Array, o: number, w: World, key: number, inDir: Dir, outDir: Dir, lane: number, t01: number, exitOff = Number.NaN): void {
  const p = w.roads.get(key);
  if (!p) throw new Error(`lanePointInto: no road piece ${key}`);
  const oIn = laneOffset(p.type, lane);
  if (shifts(inDir, outDir, oIn, exitOff)) writeShifted(out, o, p, inDir, outDir, oIn, exitOff, t01);
  else writePoint(out, o, p, inDir, outDir, lane, t01);
}

/**
 * [x, y, z, heading] at `t01` of the move (inDir → outDir) along `lane` of `piece`; with `exitOff`
 * the move ends at that offset (see the conventions above).
 */
export function lanePoint(piece: RoadPiece, inDir: Dir, outDir: Dir, lane: number, t01: number, exitOff = Number.NaN): [number, number, number, number] {
  const r: [number, number, number, number] = [0, 0, 0, 0];
  const oIn = laneOffset(piece.type, lane);
  if (shifts(inDir, outDir, oIn, exitOff)) writeShifted(r, 0, piece, inDir, outDir, oIn, exitOff, t01);
  else writePoint(r, 0, piece, inDir, outDir, lane, t01);
  return r;
}

/** Pitch in radians of a vehicle on `piece` with heading `inDir`: positive climbing a ramp, 0 on flat pieces. */
export function lanePitch(piece: RoadPiece, inDir: Dir): number {
  return rampPitch(piece.ramp, piece.rampDir, inDir);
}

/** lanePitch from a piece's ramp height steps and climbing direction (for callers holding those, not the piece). */
export function rampPitch(ramp: number, rampDir: number, inDir: number): number {
  if (ramp === 0) return 0;
  const a = Math.atan(ramp * Q_H);
  if (inDir === rampDir) return a;
  return inDir === opposite(rampDir as Dir) ? -a : 0;
}
