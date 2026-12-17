// The traffic-demo world: a connected network with every kind of piece the vehicles must handle, kept
// full of ~800 vehicles on 1:1 trips by the real traffic simulation.
import { describe, expect, it } from 'vitest';
import { VEHICLES } from '../../content/vehicles';
import { FRAME_STRIDE, F_ID, F_MODEL } from '../../sim/protocol';
import { roundaboutCentreOf } from '../../sim/roads/network';
import { Ctrl } from '../../sim/types';
import { assertNoOverlap, assertSane } from '../../sim/traffic/testSupport';
import { TRAFFIC_DEMO_POSES, buildTrafficDemo, demoSpeedMul, trafficDemoPose } from './trafficDemo';

describe('buildTrafficDemo', { timeout: 60_000 }, () => {
  it('has signals, stop signs, a roundabout, an elevated crossing with ramps and one-way streets', () => {
    const { world } = buildTrafficDemo(1);
    const pieces = [...world.roads.values()];
    expect(pieces.some((p) => p.ctrl === Ctrl.Signal)).toBe(true);
    expect(pieces.some((p) => p.ctrl === Ctrl.StopNS || p.ctrl === Ctrl.StopEW)).toBe(true);
    expect(pieces.some((p) => p.ramp !== 0)).toBe(true);
    expect(pieces.some((p) => p.q > 0)).toBe(true);
    expect(pieces.some((p) => p.type === 'oneway')).toBe(true);
    expect(pieces.some((p) => roundaboutCentreOf(world, p.idx) >= 0)).toBe(true);
  });

  it('keeps about 800 vehicles driving: mixed models, no overlaps, nothing insane', () => {
    const demo = buildTrafficDemo(1);
    demo.warm(300);
    const t = demo.harness.traffic;
    expect(t.count).toBeGreaterThanOrEqual(700);
    expect(t.count).toBeLessThanOrEqual(900);
    const buf = new Float32Array(t.count * FRAME_STRIDE);
    t.write(buf);
    const models = new Set<number>();
    for (let i = 0; i < t.count; i++) models.add(buf[i * FRAME_STRIDE + F_MODEL]);
    expect(models.size).toBeGreaterThanOrEqual(8);
    expect([...models].every((m) => m >= 0 && m < VEHICLES.length)).toBe(true);
    const ids = new Set<number>();
    for (let i = 0; i < t.count; i++) ids.add(buf[i * FRAME_STRIDE + F_ID]);
    expect(ids.size).toBe(t.count);
    for (let k = 0; k < 60; k++) {
      demo.tick();
      if (k % 5 === 0) {
        assertNoOverlap(t);
        assertSane(t);
      }
    }
  });

  it('is deterministic for a seed', () => {
    const a = buildTrafficDemo(7), b = buildTrafficDemo(7);
    a.warm(200);
    b.warm(200);
    expect(a.harness.traffic.hash()).toBe(b.harness.traffic.hash());
  });
});

describe('trafficDemoPose', () => {
  it('names default, close, far, ramp and ring; an unknown name is an error, not a silent default', () => {
    for (const n of ['default', 'close', 'far', 'ramp', 'ring']) expect(TRAFFIC_DEMO_POSES[n]).toBeDefined();
    expect(trafficDemoPose(null)).toBe(TRAFFIC_DEMO_POSES.default);
    expect(() => trafficDemoPose('moon')).toThrow(/unknown pose "moon"/);
  });
});

describe('traffic-demo speed', () => {
  it('?speed=1|2|3 is the game’s x1, x2 and x4, and anything else is refused', () => {
    expect([1, 2, 3].map(demoSpeedMul)).toEqual([1, 2, 4]);
    for (const bad of [0, 4, 1.5, Number.NaN]) expect(() => demoSpeedMul(bad)).toThrow(/speed/);
  });
});
