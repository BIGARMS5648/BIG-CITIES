// Which movements through a junction tile may not share it. Built once at module load from the
// lane geometry: two movements conflict when their lane curves come closer than
// CONFLICT_DISTANCE anywhere (this includes ending at the same exit point). Movements that enter
// through the same side in the same lane never conflict: they are one queue, ordered by it.
import { Dir, type RoadPiece } from '../types';
import { CONFLICT_DISTANCE } from '../../content/vehicles';
import { GRAPH_TYPES } from '../roads/graph';
import { lanePoint } from './lanes';

/** Movement code inside one road type: (hin × 4 + hout) × 2 + lane. */
export const moveCode = (hin: number, hout: number, lane: number): number => ((hin * 4 + hout) << 1) | lane;
export const codeHin = (m: number): number => m >> 3;
export const codeHout = (m: number): number => (m >> 1) & 3;
export const codeLane = (m: number): number => m & 1;

const SAMPLES = 24;
/** CONFLICTS[type × 32 + m]: bit m2 set when movement m conflicts with m2 on that road type. */
export const CONFLICTS = new Uint32Array(GRAPH_TYPES.length * 32);

GRAPH_TYPES.forEach((type, t) => {
  const piece: RoadPiece = { idx: 0, q: 0, type, conn: 15, exits: 15, ramp: 0, rampDir: Dir.N, ctrl: 0 };
  const pts: Float64Array[] = [];
  for (let m = 0; m < 32; m++) {
    const a = new Float64Array(SAMPLES * 2 + 2);
    for (let k = 0; k <= SAMPLES; k++) {
      const p = lanePoint(piece, codeHin(m) as Dir, codeHout(m) as Dir, codeLane(m), k / SAMPLES);
      a[k * 2] = p[0]; a[k * 2 + 1] = p[2];
    }
    pts.push(a);
  }
  const lim = CONFLICT_DISTANCE * CONFLICT_DISTANCE;
  for (let a = 0; a < 32; a++) {
    for (let b = a + 1; b < 32; b++) {
      if (codeHin(a) === codeHin(b) && codeLane(a) === codeLane(b)) continue;
      // U-turns never happen in a junction (only on dead ends).
      if (((codeHout(a) - codeHin(a)) & 3) === 2 || ((codeHout(b) - codeHin(b)) & 3) === 2) continue;
      if (minDist2(pts[a], pts[b]) < lim) {
        CONFLICTS[t * 32 + a] |= 1 << b;
        CONFLICTS[t * 32 + b] |= 1 << a;
      }
    }
  }
});

/** Squared minimum distance between two sampled polylines (point to segment). */
function minDist2(p: Float64Array, q: Float64Array): number {
  let best = Infinity;
  const n = p.length / 2;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j + 1 < n; j++) {
      best = Math.min(best, segDist2(p[i * 2], p[i * 2 + 1], q[j * 2], q[j * 2 + 1], q[j * 2 + 2], q[j * 2 + 3]));
      best = Math.min(best, segDist2(q[i * 2], q[i * 2 + 1], p[j * 2], p[j * 2 + 1], p[j * 2 + 2], p[j * 2 + 3]));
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

/** Whether movements m1 and m2 (codes) conflict on road type index `t`. */
export function conflicts(t: number, m1: number, m2: number): boolean {
  return ((CONFLICTS[t * 32 + m1] >>> m2) & 1) === 1;
}
