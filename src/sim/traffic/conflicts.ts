// Which movements through a junction tile may not share it, from the lane geometry: two movements
// conflict when their lane curves come closer than CONFLICT_DISTANCE anywhere (this includes ending
// at the same exit point). Movements that enter through the same side in the same lane never
// conflict: they are one queue, ordered by it. One table per road type, built at module load, plus
// one per kind of junction tile whose curves differ (conflictTable).
import { DX, DZ, Dir, tileIdx, type RoadPiece } from '../types';
import { CONFLICT_DISTANCE, VEHICLES } from '../../content/vehicles';
import { GRAPH_TYPES } from '../roads/graph';
import { lanePoint, shifts } from './lanes';
import { ringPointInto } from './ringLanes';

/** Movement code inside one road type: (hin × 4 + hout) × 2 + lane. */
export const moveCode = (hin: number, hout: number, lane: number): number => ((hin * 4 + hout) << 1) | lane;
export const codeHin = (m: number): number => m >> 3;
export const codeHout = (m: number): number => (m >> 1) & 3;
export const codeLane = (m: number): number => m & 1;

const SAMPLES = 24;
const NT = GRAPH_TYPES.length;
/**
 * On a ring tile two moves conflict when vehicle bodies on them can touch: the widest vehicle's
 * width apart, bodies half the longest vehicle's length either side of the curve. The ring's
 * entries, exits and lanes run close and at angles, unlike a plain junction's lanes, whose spacing
 * CONFLICT_DISTANCE fits.
 */
export const RING_WIDTH = Math.max(...VEHICLES.map((v) => v.width));
export const RING_BODY = Math.max(...VEHICLES.map((v) => v.length)) / 2;

/**
 * Conflict tables, 32 words each: CT[c × 32 + m] has bit m2 set when movement m conflicts with m2
 * under table c. Tables 0..NT−1 are the plain road types (every move keeps its lane); further tables
 * are made on demand for junction tiles whose moves differ from the plain ones (conflictTable): moves
 * that end in the next tile's one lane (lanes.ts exitOff) and the ring tiles of a roundabout
 * (ringLanes.ts). Tables only grow; a table's index stays valid.
 */
let CT = new Uint32Array(NT * 32 * 4);
/** Road type index of each table. */
const TABLE_TYPE: number[] = [];
const byKey = new Map<string, number>();

/**
 * Fills table c from the 32 movements' sampled curves (sample(m, k / SAMPLES, p) writes x, z and
 * heading into p[0], p[2], p[3]). Two movements conflict when their curves come closer than `dist`;
 * with `body` > 0, when vehicle bodies (segments `body` long either side of the curve point, along
 * the heading) on them do. With a `base` table, a pair of moves neither of which is `own` gets the
 * base table's answer (so moves that did not change keep their conflicts with each other).
 */
function fill(
  c: number, sample: (m: number, t01: number, p: number[]) => void, dist = CONFLICT_DISTANCE, body = 0,
  base = -1, own: readonly boolean[] | null = null,
): void {
  const pts: Float64Array[] = [];
  const p = [0, 0, 0, 0];
  for (let m = 0; m < 32; m++) {
    const a = new Float64Array(SAMPLES * 4 + 4);
    for (let k = 0; k <= SAMPLES; k++) {
      sample(m, k / SAMPLES, p);
      a[k * 4] = p[0]; a[k * 4 + 1] = p[2];
      // Body axis half-vector along the heading (heading = atan2(dx, −dz)).
      a[k * 4 + 2] = body * Math.sin(p[3]); a[k * 4 + 3] = -body * Math.cos(p[3]);
    }
    pts.push(a);
  }
  const lim = dist * dist;
  for (let a = 0; a < 32; a++) {
    for (let b = a + 1; b < 32; b++) {
      if (codeHin(a) === codeHin(b) && codeLane(a) === codeLane(b)) continue;
      // U-turns never happen in a junction (only on dead ends).
      if (((codeHout(a) - codeHin(a)) & 3) === 2 || ((codeHout(b) - codeHin(b)) & 3) === 2) continue;
      // Neither move its own here: the pair as in the base table.
      if (base >= 0 && own && !own[a] && !own[b]) {
        if ((CT[base * 32 + a] >>> b) & 1) { CT[c * 32 + a] |= 1 << b; CT[c * 32 + b] |= 1 << a; }
        continue;
      }
      if ((body > 0 ? bodyDist2(pts[a], pts[b]) : minDist2(pts[a], pts[b])) < lim) {
        CT[c * 32 + a] |= 1 << b;
        CT[c * 32 + b] |= 1 << a;
      }
    }
  }
}

/** Squared minimum distance between the body segments at any sample of p and any sample of q. */
function bodyDist2(p: Float64Array, q: Float64Array): number {
  let best = Infinity;
  const n = p.length / 4;
  for (let i = 0; i < n; i++) {
    const ax = p[i * 4] - p[i * 4 + 2], az = p[i * 4 + 1] - p[i * 4 + 3], bx = p[i * 4] + p[i * 4 + 2], bz = p[i * 4 + 1] + p[i * 4 + 3];
    for (let j = 0; j < n; j++) {
      const cx = q[j * 4] - q[j * 4 + 2], cz = q[j * 4 + 1] - q[j * 4 + 3], dx = q[j * 4] + q[j * 4 + 2], dz = q[j * 4 + 1] + q[j * 4 + 3];
      best = Math.min(best, segSegDist2(ax, az, bx, bz, cx, cz, dx, dz));
    }
  }
  return best;
}

/** Squared distance between segments AB and CD (0 when they cross). */
export function segSegDist2(ax: number, az: number, bx: number, bz: number, cx: number, cz: number, dx: number, dz: number): number {
  const o = (px: number, pz: number, qx: number, qz: number, rx: number, rz: number) => (qx - px) * (rz - pz) - (qz - pz) * (rx - px);
  const o1 = o(ax, az, bx, bz, cx, cz), o2 = o(ax, az, bx, bz, dx, dz), o3 = o(cx, cz, dx, dz, ax, az), o4 = o(cx, cz, dx, dz, bx, bz);
  if (((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) && ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0))) return 0;
  return Math.min(segDist2(ax, az, cx, cz, dx, dz), segDist2(bx, bz, cx, cz, dx, dz), segDist2(cx, cz, ax, az, bx, bz), segDist2(dx, dz, ax, az, bx, bz));
}

function newTable(t: number): number {
  const c = TABLE_TYPE.length;
  if ((c + 1) * 32 > CT.length) { const b = new Uint32Array(CT.length * 2); b.set(CT); CT = b; }
  TABLE_TYPE.push(t);
  return c;
}

GRAPH_TYPES.forEach((type, t) => {
  const piece: RoadPiece = { idx: 0, q: 0, type, conn: 15, exits: 15, ramp: 0, rampDir: Dir.N, ctrl: 0 };
  fill(newTable(t), (m, u, p) => {
    const q = lanePoint(piece, codeHin(m) as Dir, codeHout(m) as Dir, codeLane(m), u);
    p[0] = q[0]; p[2] = q[2]; p[3] = q[3];
  });
});

/**
 * Index of the conflict table of a junction tile of road type t whose moves leaving with heading d
 * end at offset exitOffs[d] (NaN: they keep their lane), or, with ringOut ≥ 0, of an edge-middle
 * tile of a roundabout ring with its arm on side ringOut (lane offsets `offs`). Made once per
 * distinct case (a few dozen in any city).
 */
export function conflictTable(t: number, exitOffs: readonly number[], ringOut: number, offs: readonly number[]): number {
  const key = `${t}|${ringOut}|${exitOffs.join(',')}|${offs.join(',')}`;
  const known = byKey.get(key);
  if (known !== undefined) return known;
  const c = newTable(t);
  if (ringOut >= 0) {
    // Ring tile east of a centre at tile (8, 8), turned so that its arm is on side ringOut.
    const centre = tileIdx(8, 8), idx = tileIdx(8 + DX[ringOut], 8 + DZ[ringOut]);
    fill(c, (m, u, p) => {
      const hin = codeHin(m) as Dir, off = offs[codeLane(m)];
      // An entry from the arm starts in the arm's lane (right of the heading), whichever ring lane it takes.
      const from = hin === ((ringOut + 2) & 3) ? Math.abs(off) : Number.NaN;
      ringPointInto(p, 0, centre, idx, 0, hin, codeHout(m) as Dir, off, u, from);
    }, RING_WIDTH, RING_BODY);
  } else {
    // Moves that end in another lane than their own are checked by vehicle bodies (their ends come
    // closer to the other lanes than the plain spacing the centre-line distance relies on); pairs of
    // unchanged moves keep the plain table's answer.
    const piece: RoadPiece = { idx: 0, q: 0, type: GRAPH_TYPES[t], conn: 15, exits: 15, ramp: 0, rampDir: Dir.N, ctrl: 0 };
    const own = Array.from({ length: 32 }, (_, m) =>
      shifts(codeHin(m) as Dir, codeHout(m) as Dir, offs[codeLane(m)], exitOffs[codeHout(m)]));
    fill(c, (m, u, p) => {
      const q = lanePoint(piece, codeHin(m) as Dir, codeHout(m) as Dir, codeLane(m), u, exitOffs[codeHout(m)]);
      p[0] = q[0]; p[2] = q[2]; p[3] = q[3];
    }, RING_WIDTH, RING_BODY, t, own);
  }
  byKey.set(key, c);
  return c;
}

/** Road type index of conflict table c. */
export const tableType = (c: number): number => TABLE_TYPE[c];

/** Squared minimum distance between two sampled polylines (point to segment). */
function minDist2(p: Float64Array, q: Float64Array): number {
  let best = Infinity;
  const n = p.length / 4;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j + 1 < n; j++) {
      best = Math.min(best, segDist2(p[i * 4], p[i * 4 + 1], q[j * 4], q[j * 4 + 1], q[j * 4 + 4], q[j * 4 + 5]));
      best = Math.min(best, segDist2(q[i * 4], q[i * 4 + 1], p[j * 4], p[j * 4 + 1], p[j * 4 + 4], p[j * 4 + 5]));
    }
  }
  return best;
}

function segDist2(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax, dz = bz - az;
  const l2 = dx * dx + dz * dz;
  let t = l2 > 0 ? ((px - ax) * dx + (pz - az) * dz) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const ex = ax + t * dx - px, ez = az + t * dz - pz;
  return ex * ex + ez * ez;
}

/** Whether movements m1 and m2 (codes) conflict under table c (a road type index for the plain tables). */
export function conflicts(c: number, m1: number, m2: number): boolean {
  return ((CT[c * 32 + m1] >>> m2) & 1) === 1;
}
