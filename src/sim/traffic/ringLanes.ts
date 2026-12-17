// Lane geometry on the eight ring tiles of a 3×3 roundabout. The ring is painted as two circular
// lanes round the middle tile (RING_LANE_R), not along the tile grid, so ring tiles do not use the
// per-tile curves of lanes.ts. Each ring tile owns a sector of the circle, centred on the tile's
// direction from the middle (corners RING_CORNER_SWEEP, edge middles the rest of the quarter): a
// move round the ring is that sector's arc, so moves on consecutive ring tiles join without a gap
// or a kink. On an arm tile (an edge middle) the entry
// from the arm is a smooth curve (cubic Hermite) from the arm lane at the tile's outer edge to the
// lane circle at the sector's far end, the exit its mirror, ending in the arm's outgoing lane. Lane index keeps its meaning (offset
// sign: lane 0 left of the heading); the lane on the island side is the inner circle.
// A vehicle that changed lane at the tile edge (`from`, its old lane offset) is drawn from where it
// was: an entry starts at its arm lane, a round move or an exit blends from the old lane circle.
// t01 is arc length / move length, as in lanes.ts; allocation-free.
import { RING_CORNER_SWEEP, RING_LANE_R } from '../../content/vehicles';
import * as T from '../types';
import { tileX, tileZ, type Dir } from '../types';

const { DX, DZ } = T;
const R_IN = RING_LANE_R[0], R_OUT = RING_LANE_R[1];
/** Angle of the ring each corner tile and each edge-middle tile covers. */
const SWEEP_CORNER = RING_CORNER_SWEEP, SWEEP_EDGE = Math.PI / 2 - RING_CORNER_SWEEP;
/** Samples of an entry/exit curve for its arc length. */
const N = 32;
const cum = new Float64Array(N + 1);
// Scratch of the move being evaluated.
let kind = 0, sweep = 0, sigma = 1, r = 0, r0 = 0, cx = 0, cz = 0, phi0 = 0;
let p0x = 0, p0z = 0, m0x = 0, m0z = 0, p1x = 0, p1z = 0, m1x = 0, m1z = 0;
const KIND_ARC = 0, KIND_ENTRY = 1, KIND_EXIT = 2;

/** Lane circle radius of lane offset `off` when travelling round with sense `sg`. */
const radius = (off: number, sg: number) => ((off > 0) === (sg < 0) ? R_OUT : R_IN);

/**
 * Sets up the move (inDir → outDir) in the lane with offset `off` of ring tile `idx` round
 * `centre`, starting from lane offset `from` (the same as `off` without a lane change).
 */
function setup(centre: number, idx: number, inDir: Dir, outDir: Dir, off: number, from: number): void {
  cx = tileX(centre) + 0.5; cz = tileZ(centre) + 0.5;
  const ux = tileX(idx) + 0.5 - cx, uz = tileZ(idx) + 0.5 - cz;
  const theta = Math.atan2(uz, ux);
  sweep = ux !== 0 && uz !== 0 ? SWEEP_CORNER : SWEEP_EDGE;
  const ix = DX[inDir], iz = DZ[inDir], ox = DX[outDir], oz = DZ[outDir];
  kind = ix === -ux && iz === -uz ? KIND_ENTRY : ox === ux && oz === uz ? KIND_EXIT : KIND_ARC;
  // Direction of travel round the centre: the sign of u × heading along the ring.
  const c = kind === KIND_ENTRY ? ux * oz - uz * ox : ux * iz - uz * ix;
  sigma = c > 0 ? 1 : -1;
  // The right of the ring heading points outward when sigma < 0.
  r = radius(off, sigma);
  r0 = radius(from, sigma);
  if (kind === KIND_ARC) { phi0 = theta - sigma * sweep / 2; return; }
  const ul = Math.hypot(ux, uz), nx = ux / ul, nz = uz / ul;
  if (kind === KIND_ENTRY) {
    // From the arm lane at the outer edge, heading inward (−n); right of −n is (nz, −nx).
    p0x = cx + 1.5 * nx + from * nz; p0z = cz + 1.5 * nz - from * nx;
    const f = theta + sigma * sweep / 2;
    p1x = cx + r * Math.cos(f); p1z = cz + r * Math.sin(f);
    const len = Math.hypot(p1x - p0x, p1z - p0z);
    m0x = -nx * len; m0z = -nz * len;
    m1x = -sigma * Math.sin(f) * len; m1z = sigma * Math.cos(f) * len;
  } else {
    const f = theta - sigma * sweep / 2;
    p0x = cx + r0 * Math.cos(f); p0z = cz + r0 * Math.sin(f);
    // To the arm lane at the outer edge, heading outward (n); right of n is (−nz, nx).
    // Either ring lane leaves into the arm's one outgoing lane, right of the heading.
    const a = Math.abs(off);
    p1x = cx + 1.5 * nx - a * nz; p1z = cz + 1.5 * nz + a * nx;
    const len = Math.hypot(p1x - p0x, p1z - p0z);
    m0x = -sigma * Math.sin(f) * len; m0z = sigma * Math.cos(f) * len;
    m1x = nx * len; m1z = nz * len;
  }
  // Arc-length table of the curve.
  cum[0] = 0;
  let px = p0x, pz = p0z;
  for (let k = 1; k <= N; k++) {
    const u = k / N;
    const x = hx(u), z = hz(u);
    cum[k] = cum[k - 1] + Math.hypot(x - px, z - pz);
    px = x; pz = z;
  }
}

const h00 = (u: number) => 2 * u * u * u - 3 * u * u + 1, h10 = (u: number) => u * u * u - 2 * u * u + u;
const h01 = (u: number) => -2 * u * u * u + 3 * u * u, h11 = (u: number) => u * u * u - u * u;
const hx = (u: number) => h00(u) * p0x + h10(u) * m0x + h01(u) * p1x + h11(u) * m1x;
const hz = (u: number) => h00(u) * p0z + h10(u) * m0z + h01(u) * p1z + h11(u) * m1z;
const d00 = (u: number) => 6 * u * u - 6 * u, d10 = (u: number) => 3 * u * u - 4 * u + 1;
const d01 = (u: number) => -6 * u * u + 6 * u, d11 = (u: number) => 3 * u * u - 2 * u;

/** Length in tiles of the move (inDir → outDir) along the lane with offset `off` of ring tile `idx`. */
export function ringMoveLength(centre: number, idx: number, inDir: Dir, outDir: Dir, off: number): number {
  setup(centre, idx, inDir, outDir, off, off);
  return kind === KIND_ARC ? r * sweep : cum[N];
}

/**
 * Writes x, y, z, heading at `t01` of the move (inDir → outDir) along the lane with offset `off` of
 * ring tile `idx` (roundabout centre tile `centre`, road height y) into out[o..o+3]; `from` is the
 * lane offset the vehicle came from (NaN: no lane change).
 */
export function ringPointInto(out: Float32Array | number[], o: number, centre: number, idx: number, y: number, inDir: Dir, outDir: Dir, off: number, t01: number, from = Number.NaN): void {
  setup(centre, idx, inDir, outDir, off, Number.isNaN(from) ? off : from);
  const t = t01 < 0 ? 0 : t01 > 1 ? 1 : t01;
  let px: number, pz: number, tx: number, tz: number;
  if (kind === KIND_ARC) {
    // Radius blends from the old lane circle (smoothstep), as lanes change on straight pieces.
    const f = phi0 + sigma * sweep * t, c = Math.cos(f), sn = Math.sin(f);
    const rr = r0 + (r - r0) * t * t * (3 - 2 * t), dr = (r - r0) * 6 * t * (1 - t);
    px = cx + rr * c; pz = cz + rr * sn;
    tx = dr * c - sigma * sweep * rr * sn; tz = dr * sn + sigma * sweep * rr * c;
  } else {
    const d = t * cum[N];
    let k = 1;
    while (k < N && cum[k] < d) k++;
    const seg = cum[k] - cum[k - 1];
    const u = (k - 1 + (seg > 0 ? (d - cum[k - 1]) / seg : 0)) / N;
    px = hx(u); pz = hz(u);
    tx = d00(u) * p0x + d10(u) * m0x + d01(u) * p1x + d11(u) * m1x;
    tz = d00(u) * p0z + d10(u) * m0z + d01(u) * p1z + d11(u) * m1z;
  }
  out[o] = px;
  out[o + 1] = y;
  out[o + 2] = pz;
  out[o + 3] = Math.atan2(tx, -tz);
}
