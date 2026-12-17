import { describe, expect, it } from 'vitest';
import { PerspectiveCamera, Ray, Vector3 } from 'three';
import { CameraRig, viewRay } from '../render/camera';
import { attachCameraControls, grabPanDelta, keyPanVector, wheelZoomFactor, type PanKeys } from './cameraControls';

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

// A fake canvas + window: enough DOM for attachCameraControls, with events dispatched by hand.
type Handler = (e: Record<string, unknown>) => void;
function fakeDom() {
  const mk = () => {
    const h = new Map<string, Handler[]>();
    return {
      h,
      addEventListener: (t: string, f: Handler) => h.set(t, [...(h.get(t) ?? []), f]),
      removeEventListener: (t: string, f: Handler) => h.set(t, (h.get(t) ?? []).filter((g) => g !== f)),
      fire: (t: string, e: Record<string, unknown> = {}) => {
        for (const f of h.get(t) ?? []) f({ preventDefault: () => {}, ...e });
      },
    };
  };
  const win = { ...mk(), requestAnimationFrame: () => 1, cancelAnimationFrame: () => {} };
  const doc = { defaultView: win, activeElement: null };
  const canvas = {
    ...mk(), ownerDocument: doc, setPointerCapture: () => {},
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 }),
  };
  return { win, canvas };
}

describe('attachCameraControls drag lifecycle', () => {
  const setup = () => {
    const dom = fakeDom();
    const rig = new CameraRig();
    rig.target.set(100, 0, 100);
    rig.snap();
    const detach = attachCameraControls(dom.canvas as unknown as HTMLCanvasElement, rig);
    // Middle-drag rotates.
    dom.canvas.fire('pointerdown', { button: 1, buttons: 4, clientX: 400, clientY: 300, pointerId: 1 });
    return { ...dom, rig, detach };
  };
  const move = (c: ReturnType<typeof fakeDom>['canvas'], x: number, buttons: number) =>
    c.fire('pointermove', { clientX: x, clientY: 300, buttons });

  it('rotates while the middle button is held', () => {
    const { canvas, rig } = setup();
    const yaw = rig.yaw;
    move(canvas, 450, 4);
    expect(rig.yaw).not.toBeCloseTo(yaw);
  });

  it('drops the drag on window blur (button released outside the window)', () => {
    const { win, canvas, rig } = setup();
    win.fire('blur');
    const yaw = rig.yaw;
    // The browser may still report the button as held (no buttons-0 move): only blur ends the drag.
    move(canvas, 500, 4);
    expect(rig.yaw).toBe(yaw);
  });

  it('drops the drag on pointercancel and lostpointercapture', () => {
    for (const ev of ['pointercancel', 'lostpointercapture']) {
      const { canvas, rig } = setup();
      canvas.fire(ev, { pointerId: 1 });
      const yaw = rig.yaw;
      move(canvas, 450, 4);
      expect(rig.yaw).toBe(yaw);
    }
  });

  it('drops the drag when a move arrives without the drag button pressed', () => {
    const { canvas, rig } = setup();
    const yaw = rig.yaw;
    move(canvas, 450, 0);
    move(canvas, 500, 4);
    expect(rig.yaw).toBe(yaw);
  });
});

describe('grab-panning with several moves before a frame', () => {
  it('keeps the grabbed ground point under the cursor (no overshoot)', () => {
    const dom = fakeDom();
    const rig = new CameraRig();
    rig.target.set(100, 0, 100);
    rig.distance = 40;
    rig.snap();
    const cam = new PerspectiveCamera(35, 800 / 600, 0.1, 1000);
    const ndc = (x: number, y: number) => [(x / 800) * 2 - 1, -(y / 600) * 2 + 1] as const;
    const ray = (x: number, y: number) => viewRay(rig, cam, ...ndc(x, y));
    const ground = (r: Ray) => {
      const t = -r.origin.y / r.direction.y;
      return r.origin.clone().addScaledVector(r.direction, t);
    };
    const pick = (x: number, y: number) => ground(ray(x, y));
    attachCameraControls(dom.canvas as unknown as HTMLCanvasElement, rig, { pick, ray });
    dom.canvas.fire('pointerdown', { button: 2, buttons: 2, clientX: 400, clientY: 300, pointerId: 1 });
    const grabbed = pick(400, 300);
    // Two moves in the same frame (no rig.update in between).
    dom.canvas.fire('pointermove', { clientX: 460, clientY: 330, buttons: 2 });
    dom.canvas.fire('pointermove', { clientX: 520, clientY: 360, buttons: 2 });
    const under = pick(520, 360);
    expect(under.x).toBeCloseTo(grabbed.x, 3);
    expect(under.z).toBeCloseTo(grabbed.z, 3);
  });
});

describe('attachCameraControls onUserInput (anything the player does to the camera)', () => {
  const setup = () => {
    const dom = fakeDom();
    const rig = new CameraRig();
    rig.target.set(100, 0, 100);
    rig.snap();
    let calls = 0;
    attachCameraControls(dom.canvas as unknown as HTMLCanvasElement, rig, { onUserInput: () => calls++, pick: () => new Vector3(100, 0, 100) });
    return { ...dom, rig, calls: () => calls };
  };

  it('is told about every camera key (pan, rotate, tilt) and Home', () => {
    for (const code of ['KeyW', 'ArrowLeft', 'KeyQ', 'KeyE', 'KeyR', 'KeyF', 'Home']) {
      const { win, calls } = setup();
      win.fire('keydown', { code });
      expect(calls(), code).toBe(1);
    }
  });

  it('is not told about keys that are not camera keys, or about the mouse merely moving', () => {
    const { win, canvas, calls } = setup();
    win.fire('keydown', { code: 'KeyZ' });
    win.fire('keydown', { code: 'KeyW', ctrlKey: true }); // ctrl+W is not a pan
    canvas.fire('pointermove', { clientX: 10, clientY: 10, buttons: 0 });
    expect(calls()).toBe(0);
  });

  it('is told about the wheel and about a drag that moves the camera (not about the button press alone)', () => {
    const { canvas, calls } = setup();
    canvas.fire('wheel', { deltaY: 100, deltaMode: 0, clientX: 5, clientY: 5 });
    expect(calls()).toBe(1);
    canvas.fire('pointerdown', { button: 2, buttons: 2, clientX: 400, clientY: 300, pointerId: 1 });
    expect(calls()).toBe(1);
    canvas.fire('pointermove', { clientX: 410, clientY: 300, buttons: 2 });
    expect(calls()).toBe(2);
    canvas.fire('pointerdown', { button: 1, buttons: 4, clientX: 400, clientY: 300, pointerId: 2 });
    canvas.fire('pointermove', { clientX: 410, clientY: 300, buttons: 4 });
    expect(calls()).toBe(3);
  });

  it('is told when the mouse at the screen edge pans the camera, and not when it is inside', () => {
    const dom = fakeDom();
    const frames: ((t: number) => void)[] = [];
    (dom.win as { requestAnimationFrame: unknown }).requestAnimationFrame = (cb: (t: number) => void) => { frames.push(cb); return frames.length; };
    const rig = new CameraRig();
    rig.target.set(100, 0, 100);
    rig.snap();
    let calls = 0;
    attachCameraControls(dom.canvas as unknown as HTMLCanvasElement, rig, { onUserInput: () => calls++, edgePan: true, pick: () => new Vector3(100, 0, 100) });
    dom.canvas.fire('pointermove', { clientX: 400, clientY: 300, buttons: 0 });
    frames.splice(0).forEach((f) => f(16));
    expect(calls).toBe(0);
    dom.canvas.fire('pointermove', { clientX: 2, clientY: 300, buttons: 0 });
    frames.splice(0).forEach((f) => f(32));
    expect(calls).toBeGreaterThan(0);
  });
});
