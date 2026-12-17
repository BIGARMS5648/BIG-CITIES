// 6,000 vehicles in view: push + update (interpolation, culling, LOD, matrix write) within 2 ms, scaled by the
// machine's load factor (src/testing/perfGuard.ts). Draw calls are checked in the same scene: one per
// (model, LOD) with something to draw, so at most 2 × the models.
// Numbers: VEHICLE_PERF=1 npx vitest run src/render/world/vehicles.perf.test.ts
import { type InstancedMesh, MeshStandardMaterial, PerspectiveCamera } from 'three';
import { describe, expect, it } from 'vitest';
import { VEHICLES } from '../../content/vehicles';
import { FRAME_STRIDE as S, F_FLAGS, F_HEADING, F_ID, F_MODEL, F_PITCH, F_X } from '../../sim/protocol';
import type { FrameSnapshot } from '../../sim/protocol';
import { LoadMeter, withinLimit } from '../../testing/perfGuard';
import { fakeAssets } from './testAssets';
import { VehicleLayer } from './vehicles';

const N = 6000;

/** N vehicles in a 120 x 50 tile patch, `tick` moves them 0.25 tile east. */
function frame(tick: number): FrameSnapshot {
  const data = new Float32Array(N * S);
  for (let i = 0; i < N; i++) {
    const o = i * S;
    data[o + F_ID] = i + 1;
    data[o + F_X] = 40 + (i % 120) + tick * 0.25;
    data[o + F_X + 1] = 0;
    data[o + F_X + 2] = 75 + Math.floor(i / 120);
    data[o + F_HEADING] = Math.PI / 2;
    data[o + F_PITCH] = 0;
    data[o + F_MODEL] = i % VEHICLES.length;
    data[o + F_FLAGS] = 0;
  }
  return { tick, count: N, data };
}

describe('VehicleLayer performance', () => {
  it('6,000 vehicles in view: push + update < 2 ms x load factor, draw calls <= 2 x models', () => {
    const cam = new PerspectiveCamera(35, 16 / 9, 0.1, 2000);
    cam.position.set(100, 70, 130);
    cam.lookAt(100, 0, 100);
    cam.updateMatrixWorld();
    const layer = new VehicleLayer(fakeAssets(), new MeshStandardMaterial(), { view: cam });
    const frames = [frame(0), frame(1)];
    layer.push(frames[0]);
    layer.push(frames[1]);
    for (let k = 0; k < 20; k++) { layer.push(frames[k & 1]); layer.update(0.016, 0.5); }
    expect(layer.seen).toBe(N);
    expect(layer.drawn).toBeGreaterThan(3000);

    const meshes = layer.object.children.filter((c) => (c as InstancedMesh).isInstancedMesh) as InstancedMesh[];
    const calls = meshes.filter((m) => m.count > 0).length;
    expect(calls).toBeLessThanOrEqual(2 * VEHICLES.length);

    const runs: number[] = [];
    const load = new LoadMeter();
    load.sample();
    for (let r = 0; r < 5; r++) {
      // A frame at 60 Hz against a 20 Hz simulation: every third frame brings a push.
      const t0 = performance.now();
      for (let k = 0; k < 42; k++) {
        if (k % 3 === 0) layer.push(frames[(k / 3) & 1]);
        layer.update(0.016, (k % 3) / 3);
      }
      runs.push((performance.now() - t0) / 42);
      load.sample();
    }
    runs.sort((a, b) => a - b);
    const median = runs[2], factor = load.factor();
    if (process.env.VEHICLE_PERF) console.log(`vehicles: ${median.toFixed(3)} ms per frame, factor ${factor.toFixed(2)}, drawn ${layer.drawn}, calls ${calls}`);
    expect(withinLimit(median, 2, factor), `${median.toFixed(3)} ms, factor ${factor.toFixed(2)}`).toBe(true);
  });
});
