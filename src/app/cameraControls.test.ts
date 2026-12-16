import { describe, expect, it } from 'vitest';
import { PerspectiveCamera, Ray, Vector3 } from 'three';
import { CameraRig } from '../render/camera';
import { grabPanDelta, keyPanVector, wheelZoomFactor, type PanKeys } from './cameraControls';

const keys = (k: Partial<PanKeys>): PanKeys => ({ forward: false, back: false, left: false, right: false, ...k });

describe('keyPanVector', () => {
  it('moves forward = away from the camera, i.e. north at yaw 0', () => {
    const v = keyPanVector(keys({ forward: true }), 0, 50, 0.1);
    expect(v.dx).toBeCloseTo(0);
    expect(v.dz).toBeLessThan(0);
  });

  it('turns with the camera yaw: right at yaw π/2 is world north', () => {
    // At yaw π/2 the camera sits east of the target and looks west; its right hand points north.
    const v = keyPanVector(keys({ right: true }), Math.PI / 2, 50, 0.1);
    expect(v.dx).toBeCloseTo(0);
    expect(v.dz).toBeLessThan(0);
  });

  it('scales with distance and dt, and keeps diagonal speed equal to straight speed', () => {
    const a = keyPanVector(keys({ forward: true }), 0, 50, 0.1);
    const b = keyPanVector(keys({ forward: true }), 0, 100, 0.05);
    expect(Math.hypot(a.dx, a.dz)).toBeCloseTo(Math.hypot(b.dx, b.dz));
    const d = keyPanVector(keys({ forward: true, right: true }), 0.3, 50, 0.1);
    expect(Math.hypot(d.dx, d.dz)).toBeCloseTo(Math.hypot(a.dx, a.dz));
  });

  it('is zero when opposite keys cancel or nothing is held', () => {
    expect(keyPanVector(keys({ left: true, right: true }), 1, 50, 0.1)).toEqual({ dx: 0, dz: 0 });
    expect(keyPanVector(keys({}), 1, 50, 0.1)).toEqual({ dx: 0, dz: 0 });
  });
});

describe('wheelZoomFactor', () => {
  it('zooms in for negative delta and out for positive, symmetric in log space', () => {
    const fin = wheelZoomFactor(-100, 0, false);
    const fout = wheelZoomFactor(100, 0, false);
    expect(fin).toBeLessThan(1);
    expect(fout).toBeGreaterThan(1);
    expect(fin * fout).toBeCloseTo(1);
  });

  it('treats line-mode deltas like ~33 px and pinch (ctrl) as stronger', () => {
    expect(wheelZoomFactor(3, 1, false)).toBeCloseTo(wheelZoomFactor(100, 0, false), 2);
    expect(wheelZoomFactor(10, 0, true)).toBeGreaterThan(wheelZoomFactor(10, 0, false));
  });
});

describe('zoom toward the cursor', () => {
  it('keeps the ground point under the cursor on the same view ray', () => {
    const rig = new CameraRig();
    rig.target.set(120, 0.5, 120);
    rig.distance = 80;
    rig.yaw = -0.4;
    rig.snap();
    const anchor = new Vector3(131, 0.5, 112);
    const cam = new PerspectiveCamera(35, 16 / 9, 0.1, 1000);
    const before = anchor.clone().project(rig.apply(cam, 'goal'));
    rig.zoomAt(anchor, wheelZoomFactor(-240, 0, false));
    const after = anchor.clone().project(rig.apply(cam, 'goal'));
    expect(after.x).toBeCloseTo(before.x, 9);
    expect(after.y).toBeCloseTo(before.y, 9);
    expect(rig.distance).toBeLessThan(80);
  });
});

describe('grabPanDelta', () => {
  it('returns the target shift that brings the grabbed point back under the cursor ray', () => {
    const grabbed = new Vector3(10, 1, 20);
    // The cursor now points at (13, 1, 18) on the plane y = 1.
    const origin = new Vector3(0, 41, 0);
    const ray = new Ray(origin, new Vector3(13, 1, 18).sub(origin).normalize());
    const d = grabPanDelta(grabbed, ray);
    expect(d).not.toBeNull();
    expect(d!.dx).toBeCloseTo(-3);
    expect(d!.dz).toBeCloseTo(2);
  });

  it('returns null when the ray does not reach the grab plane', () => {
    const ray = new Ray(new Vector3(0, 5, 0), new Vector3(0, 1, 0));
    expect(grabPanDelta(new Vector3(0, 0, 0), ray)).toBeNull();
  });
});
