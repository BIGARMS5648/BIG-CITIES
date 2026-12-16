import { describe, expect, it } from 'vitest';
import { PerspectiveCamera, Vector3 } from 'three';
import { LEVEL_H, MAP_H, MAP_W } from '../sim/types';
import { CameraRig, MAX_DISTANCE, MAX_PITCH, MIN_DISTANCE, MIN_PITCH } from './camera';

const flat = (level: number) => ({ height: new Uint8Array(MAP_W * MAP_H).fill(level) });

describe('CameraRig', () => {
  it('limits zoom to the 4..180 distance range', () => {
    const rig = new CameraRig();
    rig.distance = 50;
    rig.zoom(0.001);
    expect(rig.distance).toBe(MIN_DISTANCE);
    expect(MIN_DISTANCE).toBe(4);
    rig.zoom(1e6);
    expect(rig.distance).toBe(MAX_DISTANCE);
    expect(MAX_DISTANCE).toBe(180);
  });

  it('limits pitch to 25°..80°', () => {
    const rig = new CameraRig();
    rig.rotate(0, -10);
    expect(rig.pitch).toBeCloseTo(MIN_PITCH);
    expect(MIN_PITCH).toBeCloseTo((25 * Math.PI) / 180);
    rig.rotate(0, 10);
    expect(rig.pitch).toBeCloseTo(MAX_PITCH);
    expect(MAX_PITCH).toBeCloseTo((80 * Math.PI) / 180);
  });

  it('clampTo keeps the target inside the map and on the ground', () => {
    const rig = new CameraRig();
    rig.target.set(-30, 0, MAP_H + 99);
    rig.clampTo(flat(3));
    expect(rig.target.x).toBe(0);
    expect(rig.target.z).toBe(MAP_H);
    expect(rig.target.y).toBe(3 * LEVEL_H);
    rig.target.set(120.5, 7, 60.25);
    rig.clampTo(flat(1));
    expect(rig.target.toArray()).toEqual([120.5, LEVEL_H, 60.25]);
  });

  it('eases the view toward the goal, independent of the frame rate', () => {
    const a = new CameraRig();
    const b = new CameraRig();
    for (const r of [a, b]) {
      r.snap();
      r.pan(10, -4);
      r.zoom(0.5);
    }
    a.update(0.1);
    b.update(0.05);
    b.update(0.05);
    expect(a.view.target.x).toBeCloseTo(b.view.target.x, 6);
    expect(a.view.distance).toBeCloseTo(b.view.distance, 6);
    expect(a.view.target.x).toBeGreaterThan(a.target.x - 10);
    expect(a.view.target.x).toBeLessThan(a.target.x);
    for (let i = 0; i < 200; i++) a.update(1 / 60);
    expect(a.view.target.x).toBeCloseTo(a.target.x, 4);
    expect(a.view.distance).toBeCloseTo(a.distance, 4);
  });

  it('zoomAt keeps the anchor point on the same view ray', () => {
    const rig = new CameraRig();
    rig.target.set(100, 0, 100);
    rig.distance = 60;
    rig.yaw = 0.7;
    rig.snap();
    const anchor = new Vector3(110, 0, 95);
    const cam = new PerspectiveCamera();
    const dirBefore = rig.apply(cam, 'goal').position.clone().sub(anchor).normalize();
    rig.zoomAt(anchor, 0.5);
    expect(rig.distance).toBeCloseTo(30);
    const dirAfter = rig.apply(cam, 'goal').position.clone().sub(anchor).normalize();
    expect(dirAfter.distanceTo(dirBefore)).toBeLessThan(1e-9);
  });

  it('zoomAt does not move the target when the distance is already clamped', () => {
    const rig = new CameraRig();
    rig.target.set(100, 0, 100);
    rig.distance = MIN_DISTANCE;
    rig.zoomAt(new Vector3(110, 0, 95), 0.5);
    expect(rig.target.toArray()).toEqual([100, 0, 100]);
  });

  it('places the camera south of the target at yaw 0 and looks at the target', () => {
    const rig = new CameraRig();
    rig.target.set(50, 1, 50);
    rig.distance = 10;
    rig.yaw = 0;
    rig.pitch = Math.PI / 4;
    rig.snap();
    const cam = rig.apply(new PerspectiveCamera());
    expect(cam.position.x).toBeCloseTo(50);
    expect(cam.position.z).toBeCloseTo(50 + 10 * Math.SQRT1_2);
    expect(cam.position.y).toBeCloseTo(1 + 10 * Math.SQRT1_2);
    const fwd = cam.getWorldDirection(new Vector3());
    expect(fwd.z).toBeLessThan(0);
  });
});
