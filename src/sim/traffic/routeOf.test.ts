// VehicleInfo.route: the line a vehicle will drive, on the lane curves it is drawn on. The line worked out at
// one tick must pass through where the vehicle is drawn at the next ticks (one-way streets with two lanes,
// the roundabout ring, plain streets).
import { describe, expect, test } from 'vitest';
import { FRAME_STRIDE, F_ID, F_X } from '../protocol';
import { roundaboutCentreOf } from '../roads/network';
import { buildScenario } from './testScenarios';
import { frame } from './testSupport';
import type { Traffic } from './vehicles';

/** Distance from (x, z) to the polyline `route` (x, y, z triples). */
function distTo(route: number[], x: number, z: number): number {
  let best = Infinity;
  for (let i = 0; i + 5 < route.length; i += 3) {
    const ax = route[i], az = route[i + 2], ex = route[i + 3] - ax, ez = route[i + 5] - az;
    const l2 = ex * ex + ez * ez;
    const u = l2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * ex + (z - az) * ez) / l2)) : 0;
    best = Math.min(best, Math.hypot(x - ax - ex * u, z - az - ez * u));
  }
  return best;
}

type Kind = 'oneway' | 'ring' | 'plain';

/** Runs the scenario; every tick the line of each vehicle is taken, and next tick the vehicle's drawn place is measured against it. */
function fit(name: 'oneway-pair' | 'roundabout', ticks: number): Record<Kind, number[]> {
  const sc = buildScenario(name, 1);
  const t: Traffic = sc.h.traffic;
  const out: Record<Kind, number[]> = { oneway: [], ring: [], plain: [] };
  const lines = new Map<number, number[]>();
  const byTile = new Map([...t.world.roads.values()].map((p) => [p.idx, p]));
  for (let k = 0; k < ticks; k++) {
    sc.h.tick();
    const f = frame(t);
    for (let i = 0; i < f.length / FRAME_STRIDE; i++) {
      const id = f[i * FRAME_STRIDE + F_ID];
      const line = lines.get(id);
      if (line && line.length >= 6) {
        const x = f[i * FRAME_STRIDE + F_X], z = f[i * FRAME_STRIDE + F_X + 2];
        const piece = byTile.get(Math.floor(z) * 240 + Math.floor(x));
        const kind: Kind = !piece ? 'plain' : roundaboutCentreOf(t.world, piece.idx) >= 0 ? 'ring' : piece.type === 'oneway' ? 'oneway' : 'plain';
        out[kind].push(distTo(line, x, z));
      }
    }
    lines.clear();
    for (let i = 0; i < f.length / FRAME_STRIDE; i++) {
      const id = f[i * FRAME_STRIDE + F_ID];
      const info = t.inspect(id);
      if (info) lines.set(id, info.route);
    }
  }
  return out;
}

const q = (v: number[], p: number) => [...v].sort((a, b) => a - b)[Math.min(v.length - 1, Math.floor(p * v.length))] ?? 0;

describe('VehicleInfo.route', { timeout: 60_000 }, () => {
  test('two-lane one-way streets: every drawn position is within 0.05 tiles of the line of the tick before', () => {
    const d = fit('oneway-pair', 1500);
    expect(d.oneway.length).toBeGreaterThan(500);
    if (process.env.ROUTE_FIT) console.log('oneway', d.oneway.length, q(d.oneway, 0.5), q(d.oneway, 0.9), q(d.oneway, 0.99), q(d.oneway, 1));
    expect(q(d.oneway, 1)).toBeLessThan(0.05);
  });

  test('the roundabout: drawn positions on the ring are within 0.05 tiles of the line (ring curves, not tile arcs)', () => {
    const d = fit('roundabout', 1500);
    expect(d.ring.length).toBeGreaterThan(300);
    if (process.env.ROUTE_FIT) console.log('ring', d.ring.length, q(d.ring, 0.5), q(d.ring, 0.9), q(d.ring, 0.99), q(d.ring, 1));
    expect(q(d.ring, 1)).toBeLessThan(0.05);
  });

  test('keeps the vehicle’s lane on the tiles ahead (a vehicle in the right lane of a one-way has its line there, not in lane 0)', () => {
    const sc = buildScenario('oneway-pair', 1);
    const t = sc.h.traffic, st = t.st;
    let checked = 0;
    for (let k = 0; k < 1500 && checked < 15; k++) {
      sc.h.tick();
      for (let i = 0; i < st.hwm && checked < 15; i++) {
        if (!st.alive[i] || st.hin[i] !== 0 || st.hout[i] !== 0) continue; // heading north on a straight tile
        const info = t.inspect(st.id(i));
        if (!info || Math.abs(info.x - 115.5) > 0.4) continue; // on the northbound one-way (x = 115)
        if (info.path.length < 7 || info.path.slice(0, 7).some((key) => (key & 0xffff) % 240 !== 115)) continue; // straight on for a while
        // The route points 2.5 to 3.5 tiles ahead on the same straight road: same lateral offset as the vehicle.
        const ahead = [];
        for (let j = 0; j + 2 < info.route.length; j += 3) {
          const dz = info.z - info.route[j + 2];
          if (dz > 2.5 && dz < 3.5 && Math.abs(info.route[j] - info.x) < 0.6) ahead.push(info.route[j]);
        }
        if (!ahead.length) continue;
        checked++;
        for (const x of ahead) expect(Math.abs(x - info.x), `lane ${st.lane[i]}`).toBeLessThan(0.03);
      }
    }
    expect(checked).toBeGreaterThan(5);
  });

  test('starts at the vehicle and ends in the middle of the last tile', () => {
    const sc = buildScenario('straight', 1);
    for (let k = 0; k < 60; k++) sc.h.tick();
    const t = sc.h.traffic;
    const f = frame(t);
    const info = t.inspect(f[F_ID])!;
    expect(info.route.length).toBeGreaterThanOrEqual(6);
    expect(info.route[0]).toBeCloseTo(info.x, 4);
    expect(info.route[2]).toBeCloseTo(info.z, 4);
    expect(info.route[info.route.length - 3]).toBeCloseTo(123.5, 1);
  });

  test('a vehicle past the middle of its last tile has no line left (no short piece pointing backward)', () => {
    const sc = buildScenario('straight', 1);
    const t = sc.h.traffic, st = t.st;
    for (let k = 0; k < 600 && !(st.alive[0] && st.pos[0] === st.pathLen[0] - 1); k++) sc.h.tick();
    expect(st.pos[0]).toBe(st.pathLen[0] - 1);
    st.s[0] = 0.8 * st.len[0]; // overshoot, as the tick before arriving can
    const info = t.inspect(st.id(0))!;
    expect(info.route.length).toBe(3);
    expect(info.route[0]).toBeCloseTo(info.x, 4);
  });
});
