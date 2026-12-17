// Mouse, keyboard and touchpad input for the CameraRig. The pure helpers are exported for tests.
//   WASD / arrows  pan (relative to the camera yaw, speed scales with distance)
//   Q / E          rotate        R / F   tilt          Home   back to the start parcel
//   wheel          zoom toward the ground under the cursor (touchpad pinch = ctrl+wheel)
//   middle drag    rotate + tilt right drag   pan by grabbing the ground
//   screen edge    pan (off by default)
import { Plane, type Ray, Vector3 } from 'three';
import type { CameraPose, CameraRig } from '../render/camera';

export interface PanKeys {
  forward: boolean;
  back: boolean;
  left: boolean;
  right: boolean;
}

/** Key panning speed in tiles per second per unit of camera distance. */
const PAN_SPEED = 0.9;
const ROTATE_SPEED = 1.8; // rad/s for Q/E
const TILT_SPEED = 1.1; // rad/s for R/F
const DRAG_ROTATE = 0.006; // rad per pixel
const DRAG_TILT = 0.004;
const EDGE_PX = 8;

/** World-space target shift for the held pan keys over dt seconds. */
export function keyPanVector(k: PanKeys, yaw: number, distance: number, dt: number): { dx: number; dz: number } {
  const f = (k.forward ? 1 : 0) - (k.back ? 1 : 0);
  const r = (k.right ? 1 : 0) - (k.left ? 1 : 0);
  if (f === 0 && r === 0) return { dx: 0, dz: 0 };
  const len = Math.hypot(f, r);
  const step = (PAN_SPEED * distance * dt) / len;
  // Forward is the horizontal look direction (-sin yaw, -cos yaw); right is (cos yaw, -sin yaw).
  const s = Math.sin(yaw), c = Math.cos(yaw);
  return { dx: (-s * f + c * r) * step, dz: (-c * f - s * r) * step };
}

/** Distance multiplier for one wheel event (deltaMode 0 = pixels, 1 = lines, 2 = pages). */
export function wheelZoomFactor(deltaY: number, deltaMode: number, pinch: boolean): number {
  const px = deltaMode === 1 ? deltaY * 33.33 : deltaMode === 2 ? deltaY * 400 : deltaY;
  return Math.exp(px * (pinch ? 0.01 : 0.0015));
}

const _plane = new Plane();
const _hit = new Vector3();

/**
 * Target shift that puts the grabbed ground point back under the cursor ray (the ray is cut with the
 * horizontal plane through the grabbed point). Null when the ray does not reach that plane.
 */
export function grabPanDelta(grabbed: Vector3, ray: Ray): { dx: number; dz: number } | null {
  _plane.set(_plane.normal.set(0, 1, 0), -grabbed.y);
  if (!ray.intersectPlane(_plane, _hit)) return null;
  return { dx: grabbed.x - _hit.x, dz: grabbed.z - _hit.z };
}

export interface CameraControlOptions {
  /** Pan when the mouse touches the screen edge (default off). */
  edgePan?: boolean;
  /** Ground point under a client position (zoom anchor, grab point). */
  pick?: (clientX: number, clientY: number) => Vector3 | null;
  /**
   * View ray through a client position, built from the rig's CURRENT view pose (not last frame's
   * camera): several pointermoves can arrive between two frames, and grab-panning moves the view.
   */
  ray?: (clientX: number, clientY: number) => Ray;
  /** Pose for the Home key (the start parcel). */
  home?: CameraPose;
  /**
   * The player did something to the camera (a pan, rotate or tilt key, Home, the wheel, a drag that
   * moves it). A follow camera ends on it. Not called for keys that are not camera keys.
   */
  onUserInput?: () => void;
}

const isTyping = (el: Element | null) =>
  !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || (el as HTMLElement).isContentEditable);

const KEYS: Record<string, keyof PanKeys | 'rotL' | 'rotR' | 'tiltUp' | 'tiltDown'> = {
  KeyW: 'forward', ArrowUp: 'forward', KeyS: 'back', ArrowDown: 'back',
  KeyA: 'left', ArrowLeft: 'left', KeyD: 'right', ArrowRight: 'right',
  KeyQ: 'rotL', KeyE: 'rotR', KeyR: 'tiltUp', KeyF: 'tiltDown',
};

/** Attaches the bindings; returns a function that removes them. */
export function attachCameraControls(canvas: HTMLCanvasElement, rig: CameraRig, opts: CameraControlOptions = {}): () => void {
  const win = canvas.ownerDocument.defaultView ?? window;
  const doc = canvas.ownerDocument;
  const held = new Set<string>();
  const home = opts.home ?? { target: rig.target.clone(), distance: rig.distance, yaw: rig.yaw, pitch: rig.pitch };
  const homePose = { target: home.target.clone(), distance: home.distance, yaw: home.yaw, pitch: home.pitch };
  let drag: { button: number; x: number; y: number; grab: Vector3 | null } | null = null;
  let mouse: { x: number; y: number } | null = null;
  let raf = 0;
  let last = 0;

  const tick = (now: number) => {
    const dt = Math.min(0.1, last ? (now - last) / 1000 : 0);
    last = now;
    const k = { forward: false, back: false, left: false, right: false };
    let rot = 0, tilt = 0;
    for (const code of held) {
      const a = KEYS[code];
      if (a === 'rotL') rot += 1;
      else if (a === 'rotR') rot -= 1;
      else if (a === 'tiltUp') tilt += 1;
      else if (a === 'tiltDown') tilt -= 1;
      else if (a) k[a] = true;
    }
    if (opts.edgePan && mouse && !drag) {
      const r = canvas.getBoundingClientRect();
      if (mouse.x - r.left < EDGE_PX) k.left = true;
      if (r.right - mouse.x < EDGE_PX) k.right = true;
      if (mouse.y - r.top < EDGE_PX) k.forward = true;
      if (r.bottom - mouse.y < EDGE_PX) k.back = true;
    }
    // Panning with the mouse at the screen edge is the player's input too (held keys tell on key down).
    if (!held.size && (k.forward || k.back || k.left || k.right)) opts.onUserInput?.();
    const v = keyPanVector(k, rig.yaw, rig.distance, dt);
    rig.pan(v.dx, v.dz);
    rig.rotate(rot * ROTATE_SPEED * dt, tilt * TILT_SPEED * dt);
    const active = held.size > 0 || (opts.edgePan && mouse !== null);
    raf = active ? win.requestAnimationFrame(tick) : 0;
    if (!active) last = 0;
  };
  const kick = () => {
    if (!raf) raf = win.requestAnimationFrame(tick);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (isTyping(doc.activeElement)) return;
    if (e.code === 'Home') {
      opts.onUserInput?.();
      rig.target.copy(homePose.target);
      rig.distance = homePose.distance;
      rig.yaw = homePose.yaw;
      rig.pitch = homePose.pitch;
      e.preventDefault();
      return;
    }
    if (!(e.code in KEYS) || e.ctrlKey || e.metaKey || e.altKey) return;
    opts.onUserInput?.();
    held.add(e.code);
    e.preventDefault();
    kick();
  };
  const onKeyUp = (e: KeyboardEvent) => held.delete(e.code);
  // Losing focus mid-drag means the pointerup may never arrive: drop held keys and any drag.
  const onBlur = () => {
    held.clear();
    drag = null;
  };
  const endDrag = () => {
    drag = null;
  };

  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    opts.onUserInput?.();
    const f = wheelZoomFactor(e.deltaY, e.deltaMode, e.ctrlKey);
    const anchor = opts.pick?.(e.clientX, e.clientY);
    if (anchor) rig.zoomAt(anchor, f);
    else rig.zoom(f);
  };

  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 1 && e.button !== 2) return;
    e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    drag = { button: e.button, x: e.clientX, y: e.clientY, grab: e.button === 2 ? (opts.pick?.(e.clientX, e.clientY) ?? null) : null };
  };
  const onPointerMove = (e: PointerEvent) => {
    mouse = { x: e.clientX, y: e.clientY };
    if (opts.edgePan) kick();
    if (!drag) return;
    // The drag button is no longer down (released outside the window, events lost): end the drag.
    if ((e.buttons & (drag.button === 1 ? 4 : 2)) === 0) {
      drag = null;
      return;
    }
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    drag.x = e.clientX;
    drag.y = e.clientY;
    opts.onUserInput?.();
    if (drag.button === 1) {
      rig.rotate(-dx * DRAG_ROTATE, dy * DRAG_TILT);
    } else if (drag.grab && opts.ray) {
      const d = grabPanDelta(drag.grab, opts.ray(e.clientX, e.clientY));
      if (d) rig.pan(d.dx, d.dz, true);
    }
  };
  const onPointerUp = (e: PointerEvent) => {
    if (drag && e.button === drag.button) drag = null;
  };
  const onPointerLeave = () => {
    mouse = null;
  };
  const onContextMenu = (e: Event) => e.preventDefault();

  win.addEventListener('keydown', onKeyDown);
  win.addEventListener('keyup', onKeyUp);
  win.addEventListener('blur', onBlur);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointerleave', onPointerLeave);
  canvas.addEventListener('pointercancel', endDrag);
  canvas.addEventListener('lostpointercapture', endDrag);
  canvas.addEventListener('contextmenu', onContextMenu);

  return () => {
    if (raf) win.cancelAnimationFrame(raf);
    win.removeEventListener('keydown', onKeyDown);
    win.removeEventListener('keyup', onKeyUp);
    win.removeEventListener('blur', onBlur);
    canvas.removeEventListener('wheel', onWheel);
    canvas.removeEventListener('pointerdown', onPointerDown);
    canvas.removeEventListener('pointermove', onPointerMove);
    canvas.removeEventListener('pointerup', onPointerUp);
    canvas.removeEventListener('pointerleave', onPointerLeave);
    canvas.removeEventListener('pointercancel', endDrag);
    canvas.removeEventListener('lostpointercapture', endDrag);
    canvas.removeEventListener('contextmenu', onContextMenu);
  };
}
