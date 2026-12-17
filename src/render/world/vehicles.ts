// Vehicles on the road: every vehicle of the simulation's frames, drawn as an instance of its car-kit
// model. One InstancedMesh per model and level of detail (the full model, and the `@1` model beyond
// VEHICLE_DRAW.lod1); the layer culls on the CPU, so a frame writes matrices for the vehicles that can
// be seen only, and every mesh draws exactly those (frustumCulled is off: three would freeze a mesh's
// bounds at its first test, and vehicles that appear later would be culled).
//
// Frames arrive about 20 times a second (push); update(alpha) blends the two newest by vehicle id
// (vehicleFrames.ts) every animation frame, so the vehicles glide instead of stepping. The frame's y is
// the structural road height: the layer adds the carriageway offset of the road look (roadSurfaceY).
// Models face +Z as authored (VEHICLE_FRONT_Z) and stand on y = 0, centred on their origin, at the scale
// the asset pipeline baked in (0.14).
//
// Also here: picking (pick), following one vehicle with the camera (follow), and the selected
// vehicle's route line (showRoute, routeLine.ts). Nothing here allocates per frame.
import {
  BoxGeometry, type BufferGeometry, DynamicDrawUsage, Frustum, Group, InstancedBufferAttribute, InstancedMesh, Matrix4, MeshBasicMaterial,
  type Material, type PerspectiveCamera, type Ray, Vector3,
} from 'three';
import type { AssetStore } from '../../assets/store';
import { VEHICLE_DRAW, VEHICLE_FRONT_Z, VEHICLES } from '../../content/vehicles';
import * as proto from '../../sim/protocol';
import type { FrameSnapshot } from '../../sim/protocol';
import type { VehicleInfo } from '../../sim/traffic/types';
import type { CameraRig } from '../camera';
import type { RenderLayer } from '../renderer';
import { roadSurfaceY } from './roadPlacements';
import { RouteLine } from './routeLine';
import { FramePairs, blendRecord } from './vehicleFrames';

export { interpolate } from './vehicleFrames';

// Layout constants as module-local consts (see vehicleFrames.ts): the per-vehicle loops read them directly.
const S = proto.FRAME_STRIDE, FLAG_TUNNEL = proto.FLAG_TUNNEL;
const F_ID = proto.F_ID, F_X = proto.F_X, F_HEADING = proto.F_HEADING, F_PITCH = proto.F_PITCH, F_MODEL = proto.F_MODEL, F_FLAGS = proto.F_FLAGS;
const FRONT_Z = VEHICLE_FRONT_Z;
const SURFACE = roadSurfaceY(0);
const MODELS = VEHICLES.length;
const LOD1_2 = VEHICLE_DRAW.lod1 * VEHICLE_DRAW.lod1;
const LOD0_BACK_2 = (VEHICLE_DRAW.lod1 - VEHICLE_DRAW.lodHysteresis) ** 2;
const FADE_START = VEHICLE_DRAW.fadeStart, FADE_END = VEHICLE_DRAW.fadeEnd;
const FADE_START_2 = FADE_START * FADE_START, FADE_END_2 = FADE_END * FADE_END;
/**
 * A vehicle is drawn when a sphere of this radius around it touches the view: the longest model is 0.48 tiles and
 * its shadow (the fixed sun, 0.83 tiles along the ground per tile of height, 0.5 tiles high at most) reaches 0.42 more,
 * so a car just outside the screen still throws its shadow in.
 */
const CULL_RADIUS = 0.8;
/** Pick tolerance: the box is grown by this much per tile of distance from the eye (about 3 px at 1080p). */
const PICK_PAD_PER_DIST = 0.003;
/** A camera that follows a vehicle comes down to at most this distance (tiles). */
export const FOLLOW_DISTANCE = 16;
/** Rate (1/s) at which the camera's offset from the followed vehicle dies away when following starts. */
const FOLLOW_EASE = 8;
/** Seconds between refreshes of the shown route (the remaining path shrinks as the vehicle drives). */
const ROUTE_REFRESH_S = 1.5;
const NO_LOD = 255;

/**
 * Writes the 4×4 column-major matrix of a vehicle at (x, y, z) with `heading` (radians, 0 = north (−Z),
 * clockwise from above), `pitch` (positive = nose up) and uniform `scale` into out[o..o+16).
 * R = Ry(θ) · Rx(−pitch) with θ turning the model's front to the heading. Allocation-free.
 */
export function vehicleMatrix(out: Float32Array | number[], o: number, x: number, y: number, z: number, heading: number, pitch: number, scale: number): void {
  const sh = Math.sin(heading), ch = Math.cos(heading);
  const sinT = FRONT_Z * sh, cosT = -FRONT_Z * ch; // θ = (front > 0 ? π : 0) − heading
  const level = pitch === 0; // most vehicles: skip two trig calls
  const cp = level ? 1 : Math.cos(pitch), sp = level ? 0 : Math.sin(pitch);
  // Columns: image of the model's right (+X), up (+Y) and front (+Z).
  out[o] = cosT * scale; out[o + 1] = 0; out[o + 2] = -sinT * scale; out[o + 3] = 0;
  out[o + 4] = -sp * sinT * scale; out[o + 5] = cp * scale; out[o + 6] = -sp * cosT * scale; out[o + 7] = 0;
  out[o + 8] = cp * sinT * scale; out[o + 9] = sp * scale; out[o + 10] = cp * cosT * scale; out[o + 11] = 0;
  out[o + 12] = x; out[o + 13] = y; out[o + 14] = z; out[o + 15] = 1;
}

/** The instances of one model and level of detail: an InstancedMesh whose matrix buffer grows on demand. */
class Pool {
  readonly mesh: InstancedMesh;
  arr: Float32Array;
  n = 0;
  private cap = 0;

  constructor(name: string, geometry: BufferGeometry, material: Material, castShadow: boolean) {
    this.mesh = new InstancedMesh(geometry, material, 0);
    this.mesh.name = name;
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = castShadow; // the far level (@1) casts none: 6,000 of them would be drawn twice
    this.mesh.receiveShadow = true;
    this.mesh.visible = false;
    this.arr = this.mesh.instanceMatrix.array as Float32Array;
  }

  /** Room for one more instance. */
  grow(): void {
    this.mesh.dispose(); // frees the GPU copy of the old, smaller buffer
    this.cap = Math.max(64, this.cap * 2);
    const next = new Float32Array(this.cap * 16);
    next.set(this.arr.subarray(0, this.n * 16));
    const attr = new InstancedBufferAttribute(next, 16);
    attr.setUsage(DynamicDrawUsage);
    this.mesh.instanceMatrix = attr;
    this.arr = next;
  }

  /** Publishes the instances written this frame. */
  finish(): void {
    const m = this.mesh, a = m.instanceMatrix;
    m.count = this.n;
    m.visible = this.n > 0;
    if (this.n > 0) {
      a.clearUpdateRanges();
      a.addUpdateRange(0, this.n * 16);
      a.needsUpdate = true;
    }
  }
}

export interface VehicleLayerOptions {
  /** The camera vehicles are culled and levelled against; its matrices must be current when update() runs. */
  view: PerspectiveCamera;
  /** Asks the simulation about one vehicle (showRoute needs its remaining path). */
  inspect?: (id: number) => Promise<VehicleInfo | null>;
}

export class VehicleLayer implements RenderLayer {
  readonly object = new Group();
  /** Called when following ends because the vehicle is gone (not by follow(null) or the caller). */
  onFollowEnd: (() => void) | null = null;
  /** Vehicles drawn / vehicles blended in the last update (a measurement hook). */
  drawn = 0;
  seen = 0;

  private readonly pools: Pool[] = [];
  private readonly proxy: Pool;
  private readonly frustum = new Frustum();
  private readonly pv = new Matrix4();
  private readonly eye = new Vector3();
  private readonly pairs = new FramePairs();
  private readonly again = new FramePairs();
  private spare = new Float32Array(0);
  private hasFrame = false;
  private curTick = 0;
  private prev = new Float32Array(0);
  private cur = new Float32Array(0);
  private prevCount = 0;
  private curCount = 0;
  private lod = new Uint8Array(0);
  private lodNext = new Uint8Array(0);
  /** The blended records of the last update (curCount + the vanished ones), and which of them were drawn. */
  private bl = new Float32Array(0);
  private blCount = 0;
  private drawnFlag = new Uint8Array(0);
  private readonly one = new Float32Array(S);
  private readonly heights = new Float32Array(MODELS);
  private readonly rot = new Float32Array(16);
  /** The view frustum's six planes as (nx, ny, nz, constant) quadruples, for the per-vehicle test. */
  private readonly planes = new Float64Array(24);
  private readonly routePos = new Vector3();

  private followId: number | null = null;
  private followAt = -1;
  private locked = false;
  private readonly offset = new Vector3();

  private readonly route: RouteLine;
  private routeId: number | null = null;
  private routeAt = -1;
  private routeSeq = 0;
  private routeTimer = 0;

  constructor(assets: AssetStore, material: Material, private readonly opts: VehicleLayerOptions) {
    this.object.name = 'vehicles';
    for (let v = 0; v < MODELS; v++) {
      const def = VEHICLES[v];
      this.heights[v] = assets.info(def.model).size[1];
      for (const lod of [0, 1]) {
        const pool = new Pool(lod === 0 ? `vehicle:${def.id}` : `vehicle:${def.id}@1`, assets.geometry(def.model, lod), material, lod === 0);
        this.pools.push(pool);
        this.object.add(pool.mesh);
      }
    }
    // The shadow of the far level: one instanced unit box per vehicle, drawn into the shadow map only
    // (it writes neither colour nor depth in the main pass).
    const box = new BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
    const proxyMat = new MeshBasicMaterial({ colorWrite: false, depthWrite: false });
    this.proxy = new Pool('vehicle-shadow', box, proxyMat, true);
    this.proxy.mesh.receiveShadow = false;
    this.pools.push(this.proxy);
    this.object.add(this.proxy.mesh);
    this.route = new RouteLine();
    this.object.add(this.route.object);
  }

  /** The id being followed, or null. */
  get following(): number | null {
    return this.followId;
  }

  /** The id whose route is shown, or null. */
  get routeOf(): number | null {
    return this.routeId;
  }

  /** Takes a frame from the simulation (its data is copied: the host recycles the buffer). Call once per frame, in order. */
  push(f: FrameSnapshot): void {
    if (this.hasFrame && f.tick === this.curTick) {
      this.replaceCur(f);
      return;
    }
    this.hasFrame = true;
    this.curTick = f.tick;
    const n = f.count, len = n * S;
    const t = this.prev;
    this.prev = this.cur;
    this.cur = t.length >= len ? t : new Float32Array(Math.max(len, t.length * 2, 64 * S));
    this.prevCount = this.curCount;
    this.cur.set(len === f.data.length ? f.data : f.data.subarray(0, len));
    this.curCount = n;
    this.pairs.build(this.prev, this.prevCount, this.cur, n);
    // LOD choices follow their vehicles to the new record positions.
    if (this.lodNext.length < n) this.lodNext = new Uint8Array(Math.max(n, this.lodNext.length * 2, 64));
    const prevOf = this.pairs.prevOf, lod = this.lod, next = this.lodNext;
    for (let j = 0; j < n; j++) next[j] = prevOf[j] >= 0 ? lod[prevOf[j]] : NO_LOD;
    this.lodNext = lod;
    this.lod = next;
    this.followAt = -1;
    this.routeAt = -1;
  }

  /**
   * The same tick again (the host sends one after a command): its vehicles replace the newest frame's, `prev`
   * stays, so the glide goes on instead of jumping to the newest tick. LOD choices follow by id.
   */
  private replaceCur(f: FrameSnapshot): void {
    const n = f.count, len = n * S;
    const old = this.cur, oldCount = this.curCount;
    this.cur = this.spare.length >= len ? this.spare : new Float32Array(Math.max(len, this.spare.length * 2, 64 * S));
    this.spare = old;
    this.cur.set(len === f.data.length ? f.data : f.data.subarray(0, len));
    this.curCount = n;
    // Which record of the old newest frame each new one continues: its LOD choice moves with it.
    this.again.build(old, oldCount, this.cur, n);
    if (this.lodNext.length < n) this.lodNext = new Uint8Array(Math.max(n, this.lodNext.length * 2, 64));
    const from = this.again.prevOf, lod = this.lod, next = this.lodNext;
    for (let j = 0; j < n; j++) next[j] = from[j] >= 0 ? lod[from[j]] : NO_LOD;
    this.lodNext = lod;
    this.lod = next;
    this.pairs.build(this.prev, this.prevCount, this.cur, n);
    this.followAt = -1;
    this.routeAt = -1;
  }

  /** Blends the newest two frames at `alpha` and writes the instance matrices of what can be seen. */
  update(dt: number, alpha: number): void {
    const total = this.curCount + (alpha < 1 ? this.pairs.prevOnlyCount : 0);
    if (this.bl.length < total * S) {
      this.bl = new Float32Array(Math.max(total * S, this.bl.length * 2, 64 * S));
      this.drawnFlag = new Uint8Array(this.bl.length / S);
    }
    const cam = this.opts.view;
    this.pv.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.pv);
    const planes = this.frustum.planes, pl = this.planes;
    for (let p = 0; p < 6; p++) {
      pl[p * 4] = planes[p].normal.x;
      pl[p * 4 + 1] = planes[p].normal.y;
      pl[p * 4 + 2] = planes[p].normal.z;
      pl[p * 4 + 3] = planes[p].constant;
    }
    this.eye.setFromMatrixPosition(cam.matrixWorld);
    for (const p of this.pools) p.n = 0;

    const { prev, cur, bl, pairs } = this;
    const prevOf = pairs.prevOf;
    let drawn = 0;
    for (let j = 0; j < this.curCount; j++) {
      blendRecord(prev, prevOf[j], cur, j, alpha, bl, j * S);
      drawn += this.emit(j, j);
    }
    let k = this.curCount;
    if (alpha < 1) {
      for (let q = 0; q < pairs.prevOnlyCount; q++, k++) {
        const p = pairs.prevOnly[q] * S, o = k * S;
        for (let f = 0; f < S; f++) bl[o + f] = prev[p + f];
        drawn += this.emit(k, -1);
      }
    }
    this.blCount = k;
    this.drawn = drawn;
    this.seen = k;
    for (const p of this.pools) p.finish();
    this.route.update(dt, this.routeVehicle());
    this.tickRoute(dt);
  }

  /** Culls, levels and writes record `i` of the blended buffer (state slot `j` of the LOD memory; −1: none). Returns 1 if drawn. */
  private emit(i: number, j: number): 0 | 1 {
    const bl = this.bl, o = i * S;
    this.drawnFlag[i] = 0;
    if ((bl[o + F_FLAGS] | 0) & FLAG_TUNNEL) return 0;
    const model = bl[o + F_MODEL] | 0;
    if (model < 0 || model >= MODELS) return 0;
    const x = bl[o + F_X], y = bl[o + F_X + 1] + SURFACE, z = bl[o + F_X + 2];
    const eye = this.eye;
    const dx = x - eye.x, dy = y - eye.y, dz = z - eye.z;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 > FADE_END_2) return 0;
    const pl = this.planes, ym = y + 0.1;
    for (let p = 0; p < 24; p += 4) {
      if (pl[p] * x + pl[p + 1] * ym + pl[p + 2] * z + pl[p + 3] < -CULL_RADIUS) return 0;
    }
    let lod = j >= 0 ? this.lod[j] : NO_LOD;
    if (d2 > LOD1_2) lod = 1;
    else if (d2 < LOD0_BACK_2 || lod === NO_LOD) lod = 0;
    if (j >= 0) this.lod[j] = lod;
    let scale = 1;
    if (d2 > FADE_START_2) scale = (FADE_END - Math.sqrt(d2)) / (FADE_END - FADE_START);
    const pool = this.pools[model * 2 + lod];
    if ((pool.n + 1) * 16 > pool.arr.length) pool.grow();
    vehicleMatrix(pool.arr, pool.n * 16, x, y, z, bl[o + F_HEADING], bl[o + F_PITCH], scale);
    pool.n++;
    if (lod === 1) { // the far level's shadow, as long as the vehicle is drawn
      const px = this.proxy;
      if ((px.n + 1) * 16 > px.arr.length) px.grow();
      const def = VEHICLES[model], a = px.arr, q = px.n * 16;
      vehicleMatrix(a, q, x, y, z, bl[o + F_HEADING], bl[o + F_PITCH], scale);
      for (let c = 0; c < 3; c++) {
        const k = c === 0 ? def.width : c === 1 ? this.heights[model] : def.length;
        a[q + 4 * c] *= k; a[q + 4 * c + 1] *= k; a[q + 4 * c + 2] *= k;
      }
      px.n++;
    }
    this.drawnFlag[i] = 1;
    return 1;
  }

  // --- Picking ------------------------------------------------------------------------------------------

  /**
   * The id of the nearest vehicle the ray goes through (its box as drawn in the last update, grown a
   * little with distance so far vehicles stay clickable), or null.
   */
  pick(ray: Ray): number | null {
    const bl = this.bl, o = ray.origin, d = ray.direction;
    const m = this.rot;
    let best = Infinity, bestId = -1;
    for (let i = 0; i < this.blCount; i++) {
      if (this.drawnFlag[i] === 0) continue;
      const r = i * S;
      const model = bl[r + F_MODEL] | 0;
      const def = VEHICLES[model];
      const cx = bl[r + F_X], cy = bl[r + F_X + 1] + SURFACE, cz = bl[r + F_X + 2];
      // Cheap reject: the ray's distance to the vehicle's middle against its bounding radius.
      const ox = cx - o.x, oy = cy - o.y, oz = cz - o.z;
      const mx = ox, my = oy + 0.1, mz = oz;
      const along = mx * d.x + my * d.y + mz * d.z;
      if (along < 0) continue;
      const pad = along * PICK_PAD_PER_DIST;
      const reach = 0.3 + pad;
      const px = mx - along * d.x, py = my - along * d.y, pz = mz - along * d.z;
      if (px * px + py * py + pz * pz > reach * reach) continue;
      vehicleMatrix(m, 0, 0, 0, 0, bl[r + F_HEADING], bl[r + F_PITCH], 1);
      // Ray in the vehicle's frame (the matrix is a rotation: its transpose is its inverse).
      const lox = -(ox * m[0] + oy * m[1] + oz * m[2]), loy = -(ox * m[4] + oy * m[5] + oz * m[6]), loz = -(ox * m[8] + oy * m[9] + oz * m[10]);
      const ldx = d.x * m[0] + d.y * m[1] + d.z * m[2], ldy = d.x * m[4] + d.y * m[5] + d.z * m[6], ldz = d.x * m[8] + d.y * m[9] + d.z * m[10];
      const hx = def.width / 2 + pad, hz = def.length / 2 + pad, h = this.heights[model] + pad;
      let t0 = 0, t1 = Infinity;
      // Slabs: x in [−hx, hx], y in [−pad, h], z in [−hz, hz].
      for (let a = 0; a < 3; a++) {
        const p = a === 0 ? lox : a === 1 ? loy : loz;
        const v = a === 0 ? ldx : a === 1 ? ldy : ldz;
        const lo = a === 0 ? -hx : a === 1 ? -pad : -hz, hi = a === 0 ? hx : a === 1 ? h : hz;
        if (Math.abs(v) < 1e-12) {
          if (p < lo || p > hi) { t1 = -1; break; }
        } else {
          let ta = (lo - p) / v, tb = (hi - p) / v;
          if (ta > tb) { const s = ta; ta = tb; tb = s; }
          if (ta > t0) t0 = ta;
          if (tb < t1) t1 = tb;
          if (t0 > t1) break;
        }
      }
      if (t0 <= t1 && t0 < best) {
        best = t0;
        bestId = bl[r + F_ID];
      }
    }
    return bestId < 0 ? null : bestId;
  }

  /** Where vehicle `id` was drawn in the last update (y includes the carriageway offset). False if it was not seen. */
  positionOf(id: number, out: Vector3): boolean {
    const bl = this.bl;
    for (let i = 0; i < this.blCount; i++) {
      if (bl[i * S + F_ID] !== id) continue;
      out.set(bl[i * S + F_X], bl[i * S + F_X + 1] + SURFACE, bl[i * S + F_X + 2]);
      return true;
    }
    return false;
  }

  // --- Following ----------------------------------------------------------------------------------------

  /** Follows vehicle `id` with the camera (null stops). Any camera input of the player should call follow(null). */
  follow(id: number | null): void {
    this.followId = id;
    this.followAt = -1;
    this.locked = false;
  }

  /** RenderLayer hook: runs after the camera rig eased and before the camera is applied. */
  updateCamera(rig: CameraRig, dt: number, alpha: number): void {
    const id = this.followId;
    if (id === null) return;
    const j = this.indexOf(id, 'follow');
    if (j < 0) {
      this.followId = null;
      this.locked = false;
      this.onFollowEnd?.();
      return;
    }
    const one = this.one;
    blendRecord(this.prev, this.pairs.prevOf[j], this.cur, j, alpha, one, 0);
    const x = one[F_X], y = one[F_X + 1] + SURFACE, z = one[F_X + 2];
    if (!this.locked) {
      this.locked = true;
      this.offset.set(rig.view.target.x - x, rig.view.target.y - y, rig.view.target.z - z);
      if (rig.distance > FOLLOW_DISTANCE) rig.distance = FOLLOW_DISTANCE;
    }
    this.offset.multiplyScalar(Math.exp(-FOLLOW_EASE * Math.max(0, dt)));
    rig.target.set(x, y, z);
    rig.view.target.set(x + this.offset.x, y + this.offset.y, z + this.offset.z);
  }

  /** Record of `id` in the newest frame (cached until the next push), or −1. */
  private indexOf(id: number, who: 'follow' | 'route'): number {
    const cached = who === 'follow' ? this.followAt : this.routeAt;
    if (cached >= 0 && this.cur[cached * S + F_ID] === id) return cached;
    let at = -1;
    for (let j = 0; j < this.curCount; j++) if (this.cur[j * S + F_ID] === id) { at = j; break; }
    if (who === 'follow') this.followAt = at;
    else this.routeAt = at;
    return at;
  }

  // --- Route line ---------------------------------------------------------------------------------------

  /** Shows the remaining route of vehicle `id` (null hides it). Resolves once the route is drawn. */
  async showRoute(id: number | null): Promise<void> {
    const seq = ++this.routeSeq;
    this.routeId = id;
    this.routeAt = -1;
    if (id === null) {
      this.route.clear();
      return;
    }
    await this.refreshRoute(id, seq);
  }

  private async refreshRoute(id: number, seq: number): Promise<void> {
    const inspect = this.opts.inspect;
    if (!inspect) return;
    this.routeTimer = ROUTE_REFRESH_S;
    let info: VehicleInfo | null;
    try {
      info = await inspect(id);
    } catch {
      // The host went away (disposed, stopped) while the question was out: the line just stays as it is.
      return;
    }
    if (seq !== this.routeSeq) return; // another vehicle (or none) was selected meanwhile
    if (!info) {
      this.routeId = null;
      this.route.clear();
      return;
    }
    this.route.set(info);
  }

  private tickRoute(dt: number): void {
    const id = this.routeId;
    if (id === null || !this.opts.inspect) return;
    this.routeTimer -= dt;
    if (this.routeTimer <= 0) void this.refreshRoute(id, this.routeSeq);
  }

  /** Where the route's vehicle is now (drawn position), or null. */
  private routeVehicle(): Vector3 | null {
    const id = this.routeId;
    if (id === null) return null;
    return this.positionOf(id, this.routePos) ? this.routePos : null;
  }

  dispose(): void {
    for (const p of this.pools) p.mesh.dispose();
    this.proxy.mesh.geometry.dispose(); // the box is the layer's own (the models' geometry belongs to the asset store)
    (this.proxy.mesh.material as Material).dispose();
    this.route.dispose();
    this.followId = null;
    this.routeSeq++;
  }
}
