import { describe, expect, it } from 'vitest';
import { RING_CARRIAGEWAY_R, RING_LANE_R, VEHICLES } from '../../content/vehicles';
import { ROADS } from '../../content/roads';
import { tileX, tileZ, type Dir } from '../types';
import { RC_RING } from './roadCache';
import { ringMoveLength, ringPointInto } from './ringLanes';
import { buildScenario } from './testScenarios';

/** Every legal move on the ring tiles of the test roundabout at (120, 120), with its lane offset. */
function ringMoves() {
  const t = buildScenario('roundabout', 1).h.traffic, rc = t.rc, g = t.graph;
  const moves: { idx: number; centre: number; hin: Dir; hout: Dir; off: number }[] = [];
  for (let s = 0; s < g.slotCount; s++) {
    if (g.keys[s] < 0 || !(rc.flags[s] & RC_RING)) continue;
    for (let hin = 0; hin < 4; hin++) for (let hout = 0; hout < 4; hout++) {
      // Reachable entries only: the neighbour behind may drive into this tile with heading hin.
      const behind = g.link[s * 4 + ((hin + 2) & 3)];
      if (behind < 0 || g.next[behind * 4 + hin] !== s || !g.canMove(s, hin as Dir, hout as Dir)) continue;
      const r = rc.laneRange(s, hin);
      for (let lane = r >> 1; lane <= (r & 1); lane++) {
        moves.push({ idx: g.keys[s] & 0xffff, centre: rc.centre[s], hin: hin as Dir, hout: hout as Dir, off: rc.offset(s, lane) });
      }
    }
  }
  return moves;
}

describe('roundabout ring lanes follow the painted lanes of the 3×3 model', () => {
  const moves = ringMoves();
  // The street arm's painted carriageway (task 12a: centre line to 0.30 either side).
  const ARM_HALF = 0.3;
  const [R0, R1] = RING_CARRIAGEWAY_R;
  const EPS = 1e-9;

  it('covers the ring: 8 tiles, round moves on every tile, entries and exits on the four arms', () => {
    expect(new Set(moves.map((m) => m.idx)).size).toBe(8);
    expect(moves.length).toBeGreaterThanOrEqual(8 * 2 + 4 * 2 * 2);
  });

  it('every lane point stays inside the carriageway, kerb to kerb (ring annulus, or the arm it joins), lane changes included', () => {
    const pt = [0, 0, 0, 0];
    let worstIn = Infinity, worstOut = 0, worstLat = 0;
    for (const m of moves) {
      const cx = tileX(m.centre) + 0.5, cz = tileZ(m.centre) + 0.5;
      const ux = tileX(m.idx) - tileX(m.centre), uz = tileZ(m.idx) - tileZ(m.centre);
      const arm = (ux === 0) !== (uz === 0) && (m.hin === ((m.hout + 2) & 3) ? false : true);
      for (const from of [Number.NaN, ...ROADS.oneway.laneOffsets]) for (let k = 0; k <= 64; k++) {
        ringPointInto(pt, 0, m.centre, m.idx, 0, m.hin, m.hout, m.off, k / 64, from);
        const dx = pt[0] - cx, dz = pt[2] - cz, r = Math.hypot(dx, dz);
        worstIn = Math.min(worstIn, r);
        if (r <= R1 + EPS) { worstOut = Math.max(worstOut, r); continue; }
        // Beyond the ring's outer kerb only where the arm opens, within the arm's carriageway.
        expect(arm).toBe(true);
        const lat = ux !== 0 ? Math.abs(dz) : Math.abs(dx);
        worstLat = Math.max(worstLat, lat);
        expect(lat).toBeLessThanOrEqual(ARM_HALF + EPS);
      }
    }
    expect(worstIn).toBeGreaterThanOrEqual(R0 - EPS);
    expect(worstOut).toBeLessThanOrEqual(R1 + EPS);
  });

  it('round moves run on the painted lane circles, the island side on the inner one', () => {
    const pt = [0, 0, 0, 0];
    for (const m of moves) {
      const ux = tileX(m.idx) - tileX(m.centre), uz = tileZ(m.idx) - tileZ(m.centre);
      const entry = m.hin === dirOf(-ux, -uz), exit = m.hout === dirOf(ux, uz);
      if (entry || exit) continue;
      const cx = tileX(m.centre) + 0.5, cz = tileZ(m.centre) + 0.5;
      for (let k = 0; k <= 8; k++) {
        ringPointInto(pt, 0, m.centre, m.idx, 0, m.hin, m.hout, m.off, k / 8);
        const r = Math.hypot(pt[0] - cx, pt[2] - cz);
        expect([RING_LANE_R[0], RING_LANE_R[1]].some((lr) => Math.abs(r - lr) < 1e-6)).toBe(true);
      }
    }
  });

  it('moves join: each move ends where the next one on the ring or arm starts, heading included', () => {
    const a = [0, 0, 0, 0], b = [0, 0, 0, 0];
    const off = ROADS.street.laneOffsets;
    for (const m of moves) {
      ringPointInto(a, 0, m.centre, m.idx, 0, m.hin, m.hout, m.off, 1);
      const nx = tileX(m.idx) + [0, 1, 0, -1][m.hout], nz = tileZ(m.idx) + [-1, 0, 1, 0][m.hout];
      const next = moves.filter((n) => tileX(n.idx) === nx && tileZ(n.idx) === nz && n.hin === m.hout && n.off === m.off);
      if (next.length === 0) {
        // Leaving onto the arm: the arm's right lane at the tile edge, heading straight out.
        expect(off.some((o) => Math.abs(Math.abs(o) - Math.abs(m.off)) < 1e-9)).toBe(true);
        continue;
      }
      for (const n of next) {
        ringPointInto(b, 0, n.centre, n.idx, 0, n.hin, n.hout, n.off, 0);
        expect(Math.hypot(a[0] - b[0], a[2] - b[2])).toBeLessThan(1e-6);
        expect(Math.abs(Math.sin((a[3] - b[3]) / 2))).toBeLessThan(1e-6);
      }
    }
  });

  it('a corner lane holds the longest vehicle clear of the junction tile behind it', () => {
    const longest = Math.max(...VEHICLES.map((v) => v.length));
    for (const m of moves) {
      const len = ringMoveLength(m.centre, m.idx, m.hin, m.hout, m.off);
      const corner = tileX(m.idx) !== tileX(m.centre) && tileZ(m.idx) !== tileZ(m.centre);
      if (corner) expect(len).toBeGreaterThan(longest + 0.05);
      expect(len).toBeGreaterThan(0.25);
      expect(len).toBeLessThan(1.6);
    }
  });

  it('an exit from either ring lane ends in the arm\'s outgoing lane', () => {
    const pt = [0, 0, 0, 0];
    for (const m of moves) {
      const ux = tileX(m.idx) - tileX(m.centre), uz = tileZ(m.idx) - tileZ(m.centre);
      if (m.hout !== dirOf(ux, uz)) continue;
      ringPointInto(pt, 0, m.centre, m.idx, 0, m.hin, m.hout, m.off, 1);
      // Right of the outward heading (ux, uz) is (−uz, ux).
      const ex = tileX(m.idx) + 0.5 + 0.5 * ux - ROADS.street.laneOffsets[0] * uz;
      const ez = tileZ(m.idx) + 0.5 + 0.5 * uz + ROADS.street.laneOffsets[0] * ux;
      expect(Math.hypot(pt[0] - ex, pt[2] - ez)).toBeLessThan(1e-6);
    }
  });
});

function dirOf(dx: number, dz: number): number {
  return dz < 0 ? 0 : dx > 0 ? 1 : dz > 0 ? 2 : 3;
}
