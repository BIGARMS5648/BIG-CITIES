// Orbit camera rig: a goal pose (target, distance, yaw, pitch) that input changes, and a smoothed
// view pose that eases toward it every frame. yaw = 0 puts the camera south of the target looking
// north (-Z); positive yaw orbits counter-clockwise seen from above (toward +X first).
import { MathUtils, type PerspectiveCamera, Ray, Raycaster, Vector2, Vector3 } from 'three';
import { LEVEL_H, MAP_H, MAP_W } from '../sim/types';

export const CAMERA_FOV = 35;
export const MIN_DISTANCE = 4;
export const MAX_DISTANCE = 180;
export const MIN_PITCH = MathUtils.degToRad(25);
export const MAX_PITCH = MathUtils.degToRad(80);
/** Exponential easing rate (1/s): about 95 % of a change is reached after 0.25 s. */
const EASE_RATE = 12;

export interface CameraPose {
  target: Vector3;
  distance: number;
  yaw: number;
  pitch: number;
}

const clampDistance = (d: number) => MathUtils.clamp(d, MIN_DISTANCE, MAX_DISTANCE);
const clampPitch = (p: number) => MathUtils.clamp(p, MIN_PITCH, MAX_PITCH);

/** Camera position of a pose. */
export function poseEye(p: CameraPose, out = new Vector3()): Vector3 {
  const horiz = Math.cos(p.pitch) * p.distance;
  return out.set(
    p.target.x + Math.sin(p.yaw) * horiz,
    p.target.y + Math.sin(p.pitch) * p.distance,
    p.target.z + Math.cos(p.yaw) * horiz,
  );
}

export class CameraRig implements CameraPose {
  /** Goal pose: what input changes. */
  target = new Vector3(MAP_W / 2, 0, MAP_H / 2);
  distance = 60;
  yaw = 0;
  pitch = MathUtils.degToRad(50);
  /** Smoothed pose that is drawn; eases toward the goal in update(). */
  readonly view: CameraPose = { target: this.target.clone(), distance: this.distance, yaw: this.yaw, pitch: this.pitch };

  /** Moves the goal target by world units; `immediate` also moves the view (no easing, for drag-panning). */
  pan(dx: number, dz: number, immediate = false): void {
    this.target.x += dx;
    this.target.z += dz;
    if (immediate) {
      this.view.target.x += dx;
      this.view.target.z += dz;
    }
  }

  /** Multiplies the goal distance by f (f < 1 zooms in), clamped to 4..180. */
  zoom(f: number): void {
    this.distance = clampDistance(this.distance * f);
  }

  /**
   * Zooms by f toward a world point: the whole goal camera is scaled about `anchor`, so the anchor
   * stays on the same view ray (it stays under the cursor). Only the part of f the distance clamp
   * allows is applied.
   */
  zoomAt(anchor: Vector3, f: number): void {
    const d = clampDistance(this.distance * f);
    const k = d / this.distance;
    this.target.sub(anchor).multiplyScalar(k).add(anchor);
    this.distance = d;
  }

  /** Adds to the goal yaw and pitch (radians); pitch is clamped to 25°..80°. */
  rotate(dyaw: number, dpitch: number): void {
    this.yaw += dyaw;
    this.pitch = clampPitch(this.pitch + dpitch);
  }

  /** Eases the view toward the goal; frame-rate independent. */
  update(dt: number): void {
    const a = 1 - Math.exp(-EASE_RATE * Math.max(0, dt));
    const v = this.view;
    v.target.lerp(this.target, a);
    // Zoom eases in log space so it feels the same at every distance.
    v.distance = Math.exp(MathUtils.lerp(Math.log(v.distance), Math.log(this.distance), a));
    v.yaw = MathUtils.lerp(v.yaw, this.yaw, a);
    v.pitch = MathUtils.lerp(v.pitch, this.pitch, a);
  }

  /** Jumps the view to the goal. */
  snap(): void {
    this.view.target.copy(this.target);
    this.view.distance = this.distance;
    this.view.yaw = this.yaw;
    this.view.pitch = this.pitch;
  }

  /** Keeps the goal target inside the map and puts it on the ground under it. */
  clampTo(world: { height: Uint8Array }): void {
    const t = this.target;
    t.x = MathUtils.clamp(t.x, 0, MAP_W);
    t.z = MathUtils.clamp(t.z, 0, MAP_H);
    const tx = Math.min(MAP_W - 1, Math.floor(t.x));
    const tz = Math.min(MAP_H - 1, Math.floor(t.z));
    t.y = world.height[tz * MAP_W + tx] * LEVEL_H;
  }

  /** Writes the view (or goal) pose into a camera and returns it. */
  apply<C extends PerspectiveCamera>(camera: C, which: 'view' | 'goal' = 'view'): C {
    const p = which === 'view' ? this.view : this;
    poseEye(p, camera.position);
    camera.up.set(0, 1, 0);
    camera.lookAt(p.target);
    camera.updateMatrixWorld();
    return camera;
  }
}

const _ndc = new Vector2();
const _rc = new Raycaster();

/**
 * The view ray through normalised device coordinates (-1..1), built from the rig's current view
 * pose (written into `camera` first). Use this rather than last frame's camera matrices: input can
 * move the view several times between two frames (grab-panning).
 */
export function viewRay(rig: CameraRig, camera: PerspectiveCamera, ndcX: number, ndcY: number, out = new Ray()): Ray {
  rig.apply(camera, 'view');
  _rc.setFromCamera(_ndc.set(ndcX, ndcY), camera);
  return out.copy(_rc.ray);
}
