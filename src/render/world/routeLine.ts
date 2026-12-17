// The route line of the selected vehicle: its remaining path drawn as a ribbon on the carriageway, along
// the lane it drives (the simulation's own lane curves, lanes.ts), with the part behind the vehicle
// cut away as it drives. Data visualisation, so generated geometry is allowed (spec §6).
//
// routePoints() turns a VehicleInfo into a polyline; RouteLine owns the mesh. The polyline is fixed by
// set() (the layer refreshes it every second or so); update() moves the cut with the vehicle: the
// ribbon's `aS` attribute is the distance along the line and the shader discards what is below
// `uS`, fading in over ROUTE_LINE.fadeIn after it.
import {
  BufferGeometry, Float32BufferAttribute, Mesh, MeshBasicMaterial, type Vector3, type WebGLProgramParametersWithUniforms,
} from 'three';
import { ROUTE_LINE } from '../../content/palette';
import type { VehicleInfo } from '../../sim/traffic/types';
import { roadSurfaceY } from './roadPlacements';

const SURFACE = roadSurfaceY(0) + ROUTE_LINE.lift;
/** Segments looked at ahead of the last one when the vehicle's progress is searched. */
const WINDOW = 8;
/** A vehicle further than this from the line (tiles) does not move the cut. */
const NEAR = 0.9;

type Info = Pick<VehicleInfo, 'route'>;

/**
 * The polyline (x, y, z triples) of the vehicle's remaining route. The simulation works the line out on the
 * very lane curves it draws the vehicle on (VehicleInfo.route); this lifts it onto the carriageway.
 */
export function routePoints(info: Info): Float32Array {
  const r = info.route, n = r.length - (r.length % 3);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i += 3) {
    out[i] = r[i];
    out[i + 1] = r[i + 1] + SURFACE;
    out[i + 2] = r[i + 2];
  }
  return out;
}

export class RouteLine {
  readonly object: Mesh;
  /** Length of the line from its start to the vehicle's position (tiles); the part before it is cut away. */
  progress = 0;
  private readonly material: MeshBasicMaterial;
  private readonly uniform = { value: 0 };
  private pts: Float32Array = new Float32Array(0);
  private cum: Float32Array = new Float32Array(0);
  private seg = 0;

  constructor() {
    this.material = new MeshBasicMaterial({
      color: ROUTE_LINE.color, transparent: true, opacity: ROUTE_LINE.opacity, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4,
    });
    const uS = this.uniform;
    this.material.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms) => {
      shader.uniforms.uS = uS;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nattribute float aS;\nvarying float vS;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvS = aS;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>\nuniform float uS;\nvarying float vS;`)
        .replace('#include <color_fragment>', `#include <color_fragment>\nif (vS < uS) discard;\ndiffuseColor.a *= smoothstep(uS, uS + ${ROUTE_LINE.fadeIn.toFixed(3)}, vS);`);
    };
    this.material.customProgramCacheKey = () => 'route-line-v1';
    this.object = new Mesh(new BufferGeometry(), this.material);
    this.object.name = 'route-line';
    this.object.frustumCulled = false;
    this.object.renderOrder = 4;
    this.object.visible = false;
  }

  /** Draws the remaining route of `info` and restarts the cut at its beginning. */
  set(info: Info | null): void {
    if (!info) {
      this.clear();
      return;
    }
    const pts = routePoints(info);
    const n = pts.length / 3;
    if (n < 2) {
      this.clear();
      return;
    }
    this.pts = pts;
    this.cum = new Float32Array(n);
    for (let i = 1; i < n; i++) this.cum[i] = this.cum[i - 1] + Math.hypot(pts[3 * i] - pts[3 * i - 3], pts[3 * i + 2] - pts[3 * i - 1]);
    const half = ROUTE_LINE.width / 2;
    const pos = new Float32Array(n * 6), aS = new Float32Array(n * 2), index: number[] = [];
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1);
      let tx = pts[3 * b] - pts[3 * a], tz = pts[3 * b + 2] - pts[3 * a + 2];
      const len = Math.hypot(tx, tz) || 1;
      tx /= len;
      tz /= len;
      const nx = -tz * half, nz = tx * half;
      pos.set([pts[3 * i] + nx, pts[3 * i + 1], pts[3 * i + 2] + nz, pts[3 * i] - nx, pts[3 * i + 1], pts[3 * i + 2] - nz], i * 6);
      aS[2 * i] = aS[2 * i + 1] = this.cum[i];
      if (i + 1 < n) index.push(2 * i, 2 * i + 2, 2 * i + 1, 2 * i + 1, 2 * i + 2, 2 * i + 3); // counter-clockwise seen from above
    }
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(pos, 3));
    g.setAttribute('aS', new Float32BufferAttribute(aS, 1));
    g.setIndex(index);
    this.object.geometry.dispose();
    this.object.geometry = g;
    this.object.visible = true;
    this.seg = 0;
    this.progress = 0;
    this.uniform.value = 0;
  }

  clear(): void {
    this.object.visible = false;
    this.pts = new Float32Array(0);
    this.cum = new Float32Array(0);
    this.progress = 0;
    this.uniform.value = 0;
    this.seg = 0;
  }

  /** Moves the cut to the vehicle (null: it is not on screen; the cut stays). Never moves backwards. */
  update(_dt: number, vehicle: Vector3 | null): void {
    const n = this.cum.length;
    if (!this.object.visible || !vehicle || n < 2) return;
    const vx = vehicle.x, vz = vehicle.z;
    let found = this.search(this.seg, Math.min(n - 1, this.seg + WINDOW), vx, vz);
    if (!found || this.bestD2 > NEAR * NEAR) found = this.search(this.seg, n - 1, vx, vz); // caught up after a stall
    if (!found || this.bestD2 > NEAR * NEAR) return;
    this.seg = this.bestAt;
    if (this.bestS > this.progress) this.progress = this.bestS;
    this.uniform.value = this.progress;
  }

  private bestD2 = 0;
  private bestS = 0;
  private bestAt = 0;

  /** Nearest point of segments [from, to) of the line to (vx, vz) into bestD2 / bestS / bestAt. False if there is no segment. */
  private search(from: number, to: number, vx: number, vz: number): boolean {
    const pts = this.pts, cum = this.cum;
    this.bestD2 = Infinity;
    for (let i = from; i < to; i++) {
      const ax = pts[3 * i], az = pts[3 * i + 2];
      const ex = pts[3 * i + 3] - ax, ez = pts[3 * i + 5] - az;
      const l2 = ex * ex + ez * ez;
      let t = l2 > 0 ? ((vx - ax) * ex + (vz - az) * ez) / l2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const dx = vx - (ax + ex * t), dz = vz - (az + ez * t);
      const d2 = dx * dx + dz * dz;
      if (d2 < this.bestD2) {
        this.bestD2 = d2;
        this.bestS = cum[i] + t * Math.sqrt(l2);
        this.bestAt = i;
      }
    }
    return this.bestD2 < Infinity;
  }

  dispose(): void {
    this.object.geometry.dispose();
    this.material.dispose();
  }
}
