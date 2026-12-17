// VehicleLayer: where vehicles are drawn, which model, how far, picking, following the camera.
// Node only: a stand-in asset store and a camera the test positions by hand.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { type InstancedMesh, type Mesh, Matrix4, MeshStandardMaterial, PerspectiveCamera, Ray, Vector3 } from 'three';
import { Frustum } from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import type { Document } from '@gltf-transform/core';
import { createIO } from '../../../tools/assets/lib/glbio.mjs';
import { VEHICLE_DRAW, VEHICLE_FRONT_Z, VEHICLES } from '../../content/vehicles';
import { CameraRig } from '../camera';
import { FLAG_TUNNEL, FRAME_STRIDE as S, F_FLAGS, F_HEADING, F_ID, F_MODEL, F_PITCH, F_X } from '../../sim/protocol';
import type { FrameSnapshot } from '../../sim/protocol';
import type { VehicleInfo } from '../../sim/traffic/types';
import { fakeAssets } from './testAssets';
import { roadSurfaceY } from './roadPlacements';
import { VehicleLayer, interpolate, vehicleMatrix } from './vehicles';

interface V { id: number; x?: number; y?: number; z?: number; h?: number; pitch?: number; model?: number; flags?: number }
const SEDAN = 0, TRUCK = 7;
const CAR = (id: number, x: number, z: number, more: Partial<V> = {}): V => ({ id, x, z, ...more });

function frameOf(tick: number, vs: V[]): FrameSnapshot {
  const data = new Float32Array(vs.length * S);
  vs.forEach((v, i) => {
    const o = i * S;
    data[o + F_ID] = v.id;
    data[o + F_X] = v.x ?? 0;
    data[o + F_X + 1] = v.y ?? 0;
    data[o + F_X + 2] = v.z ?? 0;
    data[o + F_HEADING] = v.h ?? 0;
    data[o + F_PITCH] = v.pitch ?? 0;
    data[o + F_MODEL] = v.model ?? SEDAN;
    data[o + F_FLAGS] = v.flags ?? 0;
  });
  return { tick, count: vs.length, data };
}

/** A camera `dist` tiles from (x, z) looking at it from the south, 40° down. */
function cameraAt(x: number, z: number, dist: number): PerspectiveCamera {
  const cam = new PerspectiveCamera(35, 16 / 9, 0.1, 2000);
  const pitch = (40 * Math.PI) / 180;
  cam.position.set(x, Math.sin(pitch) * dist, z + Math.cos(pitch) * dist);
  cam.lookAt(x, 0, z);
  cam.updateMatrixWorld();
  return cam;
}

function setup(cam = cameraAt(100, 100, 30), _opts: { rig?: CameraRig; inspect?: (id: number) => Promise<VehicleInfo | null> } = {}) {
  const assets = fakeAssets();
  const layer = new VehicleLayer(assets, new MeshStandardMaterial(), { view: cam, inspect: _opts.inspect });
  const proxy = layer.object.getObjectByName('vehicle-shadow') as InstancedMesh;
  const meshes = layer.object.children.filter((c) => (c as InstancedMesh).isInstancedMesh && c !== proxy) as InstancedMesh[];
  const byName = (n: string) => meshes.find((m) => m.name === n)!;
  const counts = () => Object.fromEntries(meshes.filter((m) => m.count > 0).map((m) => [m.name, m.count]));
  const mats = (name: string) => {
    const m = byName(name), out: Matrix4[] = [];
    for (let i = 0; i < m.count; i++) out.push(m.getMatrixAt(i, new Matrix4()));
    return out;
  };
  return { layer, assets, meshes, proxy, byName, counts, mats };
}
const posOf = (m: Matrix4) => new Vector3().setFromMatrixPosition(m);
const forward = (m: Matrix4) => new Vector3(0, 0, 1).transformDirection(m);
const SURF = roadSurfaceY(0);

describe('vehicleMatrix', () => {
  const m = new Matrix4();
  const make = (h: number, pitch = 0, scale = 1) => {
    const a = new Float32Array(16);
    vehicleMatrix(a, 0, 3, 1, 4, h, pitch, scale);
    return m.fromArray(a);
  };
  it('puts the vehicle at its position', () => {
    expect(posOf(make(0)).toArray()).toEqual([3, 1, 4]);
  });
  it('turns the nose to the heading: 0 = north (−Z), 90° = east (+X), 180° = south, −90° = west', () => {
    // The model's front is +Z (VEHICLE_FRONT_Z); the world's heading is atan2(dx, −dz).
    const want = (h: number) => new Vector3(Math.sin(h), 0, -Math.cos(h));
    for (const deg of [0, 30, 90, 135, 180, -90, -45]) {
      const h = (deg * Math.PI) / 180;
      const f = forward(make(h)).multiplyScalar(VEHICLE_FRONT_Z);
      expect(f.distanceTo(want(h)), `${deg}°`).toBeLessThan(1e-6);
    }
  });
  it('positive pitch lifts the nose; the roof stays on the vehicle’s up side', () => {
    const f = forward(make(0.4, 0.3)).multiplyScalar(VEHICLE_FRONT_Z);
    expect(f.y).toBeCloseTo(Math.sin(0.3), 6);
    expect(Math.hypot(f.x, f.z)).toBeCloseTo(Math.cos(0.3), 6);
    expect(new Vector3(0, 1, 0).transformDirection(make(0.4, 0.3)).y).toBeCloseTo(Math.cos(0.3), 6);
  });
  it('is a rotation (orthonormal) times the scale', () => {
    const e = make(1.1, 0.2, 0.5).elements;
    expect(Math.hypot(e[0], e[1], e[2])).toBeCloseTo(0.5, 6);
    expect(Math.hypot(e[8], e[9], e[10])).toBeCloseTo(0.5, 6);
    expect(e[0] * e[4] + e[1] * e[5] + e[2] * e[6]).toBeCloseTo(0, 6);
  });
});

describe('the baked car models', () => {
  const ROOT = resolve(__dirname, '../../..');
  const manifest = JSON.parse(readFileSync(resolve(ROOT, 'public/assets/manifest.json'), 'utf8')) as {
    kits: Record<string, { file: string; models: { id: string; min: number[]; size: number[] }[] }>;
  };
  let doc: Document;
  beforeAll(async () => {
    doc = await (await createIO()).read(resolve(ROOT, 'public/assets', manifest.kits['car-kit'].file));
  });

  it('face +Z: the tail lights (red) are at −Z in most models (VEHICLE_FRONT_Z is derived, not guessed)', () => {
    let behind = 0, ahead = 0;
    for (const v of VEHICLES) {
      const prim = doc.getRoot().listMeshes().find((m) => m.getName() === v.id)!.listPrimitives()[0];
      const P = prim.getAttribute('POSITION')!, C = prim.getAttribute('COLOR_0')!;
      let top = 0;
      for (let i = 0; i < P.getCount(); i++) top = Math.max(top, (P.getElement(i, []) as number[])[1]);
      let z = 0, n = 0;
      for (let i = 0; i < P.getCount(); i++) {
        const p = P.getElement(i, []) as number[], c = C.getElement(i, []) as number[];
        if (c[0] > 0.3 && c[0] > c[1] * 3 && c[0] > c[2] * 3 && p[1] < top * 0.8) { z += p[2]; n++; }
      }
      // A model whose body is red has hundreds of red vertices: only the ones with a few (lamps) say anything.
      if (n === 0 || n > 20) continue;
      if (z / n < 0) behind++;
      else ahead++;
    }
    expect(behind).toBeGreaterThanOrEqual(8);
    expect(ahead).toBe(0);
    expect(VEHICLE_FRONT_Z).toBe(1);
  });

  it('stand on y = 0 (the wheels touch the road) and sit centred on the origin', () => {
    for (const v of VEHICLES) {
      const m = manifest.kits['car-kit'].models.find((x) => x.id === v.model)!;
      expect(Math.abs(m.min[1]), `${v.id} bottom`).toBeLessThan(1e-3);
      expect(Math.abs(m.min[2] + m.size[2] / 2), `${v.id} z centre`).toBeLessThan(0.01);
      expect(Math.abs(m.min[0] + m.size[0] / 2), `${v.id} x centre`).toBeLessThan(0.01);
    }
  });
});

describe('VehicleLayer drawing', () => {
  it('draws each vehicle at its position on the carriageway, facing its heading', () => {
    const { layer, mats, counts } = setup();
    layer.push(frameOf(1, [CAR(1, 100, 100, { h: Math.PI / 2, y: 0.5 })]));
    layer.update(0.016, 1);
    expect(counts()).toEqual({ 'vehicle:sedan': 1 });
    const [m] = mats('vehicle:sedan');
    expect(posOf(m).distanceTo(new Vector3(100, 0.5 + SURF, 100))).toBeLessThan(1e-5);
    expect(forward(m).distanceTo(new Vector3(1, 0, 0))).toBeLessThan(1e-6);
  });

  it('sorts vehicles into one mesh per model', () => {
    const { layer, counts } = setup();
    layer.push(frameOf(1, [CAR(1, 100, 100), CAR(2, 101, 100, { model: TRUCK }), CAR(3, 102, 100), CAR(4, 100, 101, { model: TRUCK })]));
    layer.update(0.016, 1);
    expect(counts()).toEqual({ 'vehicle:sedan': 2, 'vehicle:truck': 2 });
  });

  it('blends the two newest frames by alpha, with heading by the shortest arc', () => {
    const { layer, mats } = setup();
    layer.push(frameOf(1, [CAR(1, 100, 100, { h: (350 * Math.PI) / 180 })]));
    layer.push(frameOf(2, [CAR(1, 100.2, 100, { h: (10 * Math.PI) / 180 })]));
    layer.update(0.016, 0.5);
    const [m] = mats('vehicle:sedan');
    expect(posOf(m).x).toBeCloseTo(100.1, 5);
    expect(forward(m).distanceTo(new Vector3(0, 0, -1))).toBeLessThan(1e-5); // heading 0, not 180
  });

  it('shows a vehicle that left with the previous frame until alpha reaches 1, and a new one from the start', () => {
    const { layer, counts } = setup();
    layer.push(frameOf(1, [CAR(1, 100, 100), CAR(2, 101, 100)]));
    layer.push(frameOf(2, [CAR(1, 100.1, 100), CAR(3, 99, 100)]));
    layer.update(0.016, 0.5);
    expect(counts()['vehicle:sedan']).toBe(3);
    layer.update(0.016, 1);
    expect(counts()['vehicle:sedan']).toBe(2);
  });

  it('draws nothing before the first frame, and a vehicle in a tunnel is hidden', () => {
    const { layer, counts } = setup();
    layer.update(0.016, 1);
    expect(counts()).toEqual({});
    layer.push(frameOf(1, [CAR(1, 100, 100, { flags: FLAG_TUNNEL }), CAR(2, 101, 100)]));
    layer.update(0.016, 1);
    expect(counts()).toEqual({ 'vehicle:sedan': 1 });
  });

  it('does not draw vehicles outside the view or behind the camera', () => {
    const { layer, counts } = setup(cameraAt(100, 100, 30));
    layer.push(frameOf(1, [CAR(1, 100, 100), CAR(2, 100, 160), CAR(3, 100, 40), CAR(4, 100, 150)]));
    layer.update(0.016, 1);
    expect(counts()).toEqual({ 'vehicle:sedan': 1 });
  });

  it('records a frame’s data, not the caller’s buffer (a recycled buffer must not move vehicles)', () => {
    const { layer, mats } = setup();
    const f = frameOf(1, [CAR(1, 100, 100)]);
    layer.push(f);
    f.data.fill(0);
    layer.update(0.016, 1);
    expect(posOf(mats('vehicle:sedan')[0]).x).toBe(100);
  });

  it('survives frames that grow far beyond the first one (instance buffers grow)', () => {
    const { layer, counts } = setup();
    layer.push(frameOf(1, [CAR(1, 100, 100)]));
    layer.update(0.016, 1);
    const many = Array.from({ length: 700 }, (_, i) => CAR(i + 1, 98 + (i % 28) * 0.15, 98 + Math.floor(i / 28) * 0.15));
    layer.push(frameOf(2, many));
    layer.update(0.016, 1);
    expect(counts()['vehicle:sedan']).toBe(700);
  });
});

describe('level of detail', () => {
  /** A camera `d` tiles from a vehicle straight ahead of it. */
  const at = (d: number) => {
    const cam = new PerspectiveCamera(35, 16 / 9, 0.1, 2000);
    cam.position.set(100, 30, 100 + d); // the vehicle is on the ground at (100, 100): eye distance √(d² + 900)
    cam.lookAt(100, 0, 100);
    cam.updateMatrixWorld();
    return { cam, dist: Math.hypot(d, 30) };
  };
  const dEye = (want: number) => Math.sqrt(want * want - 900);

  it('uses the full model close up and the @1 model beyond lod1', () => {
    const near = setup(at(dEye(40)).cam);
    near.layer.push(frameOf(1, [CAR(1, 100, 100)]));
    near.layer.update(0.016, 1);
    expect(near.counts()).toEqual({ 'vehicle:sedan': 1 });
    const far = setup(at(dEye(VEHICLE_DRAW.lod1 + 5)).cam);
    far.layer.push(frameOf(1, [CAR(1, 100, 100)]));
    far.layer.update(0.016, 1);
    expect(far.counts()).toEqual({ 'vehicle:sedan@1': 1 });
  });

  it('keeps the @1 model until the vehicle is lodHysteresis closer than lod1 (no flicker at the boundary)', () => {
    const cam = new PerspectiveCamera(35, 16 / 9, 0.1, 2000);
    const s = setup(cam);
    const place = (d: number) => {
      cam.position.set(100, 30, 100 + dEye(d));
      cam.lookAt(100, 0, 100);
      cam.updateMatrixWorld();
    };
    const lodAt = (d: number) => {
      place(d);
      s.layer.update(0.016, 1);
      return Object.keys(s.counts())[0];
    };
    s.layer.push(frameOf(1, [CAR(1, 100, 100)]));
    expect(lodAt(VEHICLE_DRAW.lod1 - 10)).toBe('vehicle:sedan');
    expect(lodAt(VEHICLE_DRAW.lod1 - 2)).toBe('vehicle:sedan'); // not yet
    expect(lodAt(VEHICLE_DRAW.lod1 + 2)).toBe('vehicle:sedan@1');
    expect(lodAt(VEHICLE_DRAW.lod1 - 2)).toBe('vehicle:sedan@1'); // inside the band: stays
    expect(lodAt(VEHICLE_DRAW.lod1 - VEHICLE_DRAW.lodHysteresis - 2)).toBe('vehicle:sedan');
  });

  it('shrinks vehicles away between fadeStart and fadeEnd and draws none beyond', () => {
    const scaleAt = (d: number) => {
      const { cam } = at(dEye(d));
      const s = setup(cam);
      s.layer.push(frameOf(1, [CAR(1, 100, 100)]));
      s.layer.update(0.016, 1);
      const name = Object.keys(s.counts())[0];
      return name ? Math.hypot(...[0, 1, 2].map((i) => s.mats(name)[0].elements[i])) : 0;
    };
    expect(scaleAt(VEHICLE_DRAW.fadeStart - 2)).toBeCloseTo(1, 5);
    const mid = scaleAt((VEHICLE_DRAW.fadeStart + VEHICLE_DRAW.fadeEnd) / 2);
    expect(mid).toBeGreaterThan(0.2);
    expect(mid).toBeLessThan(0.8);
    expect(scaleAt(VEHICLE_DRAW.fadeEnd + 1)).toBe(0);
  });

  it('carries the LOD choice of a vehicle across frames (its record moves in the frame)', () => {
    const cam = new PerspectiveCamera(35, 16 / 9, 0.1, 2000);
    const s = setup(cam);
    const place = (d: number) => {
      cam.position.set(100, 30, 100 + dEye(d));
      cam.lookAt(100, 0, 100);
      cam.updateMatrixWorld();
    };
    place(VEHICLE_DRAW.lod1 + 3);
    s.layer.push(frameOf(1, [CAR(1, 100, 100)]));
    s.layer.update(0.016, 1);
    place(VEHICLE_DRAW.lod1 - 2);
    s.layer.push(frameOf(2, [CAR(9, 100, 99.9), CAR(1, 100, 100)])); // id 1 is now the second record
    s.layer.update(0.016, 1);
    expect(s.byName('vehicle:sedan@1').count).toBe(1);
  });
});

describe('after the first frame', () => {
  const frustumOf = (cam: PerspectiveCamera) =>
    new Frustum().setFromProjectionMatrix(new Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
  /** What the renderer does per object per pass. */
  const rendered = (o: InstancedMesh, f: Frustum) => o.visible && o.count > 0 && (!o.frustumCulled || f.intersectsObject(o));

  it('vehicles that appear after frames were drawn are drawn (bounds are not frozen at the first test)', () => {
    const cam = cameraAt(100, 100, 30);
    const { layer, meshes } = setup(cam);
    const f = frustumOf(cam);
    layer.update(0.016, 1); // an empty first frame
    meshes.forEach((m) => { m.updateMatrixWorld(); rendered(m, f); });
    layer.push(frameOf(1, [CAR(1, 100, 100)]));
    layer.update(0.016, 1);
    expect(meshes.filter((m) => rendered(m, f)).length).toBe(1);
    layer.push(frameOf(2, [CAR(1, 100.1, 100), CAR(2, 103, 99, { model: TRUCK })]));
    layer.update(0.016, 1);
    expect(meshes.filter((m) => rendered(m, f)).map((m) => m.name).sort()).toEqual(['vehicle:sedan', 'vehicle:truck']);
  });
});

describe('after the camera moved', () => {
  const frustumOf = (cam: PerspectiveCamera) =>
    new Frustum().setFromProjectionMatrix(new Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));

  it('a mesh whose bounds were tested once is still drawn where the vehicles are now (bounds are not frozen)', () => {
    const cam = cameraAt(100, 100, 30);
    const { layer, meshes } = setup(cam);
    layer.push(frameOf(1, [CAR(1, 100, 100)]));
    layer.update(0.016, 1);
    const sedan = meshes.find((m) => m.name === 'vehicle:sedan')!;
    sedan.updateMatrixWorld();
    expect(frustumOf(cam).intersectsObject(sedan) || !sedan.frustumCulled).toBe(true); // the renderer's first test of it
    // The camera goes 40 tiles east; the car there is in view, the first one is not.
    cam.position.x += 40;
    cam.lookAt(140, 0, 100);
    cam.updateMatrixWorld();
    layer.push(frameOf(2, [CAR(2, 140, 100)]));
    layer.update(0.016, 1);
    expect(sedan.count).toBe(1);
    expect(!sedan.frustumCulled || frustumOf(cam).intersectsObject(sedan)).toBe(true);
  });
});

describe('vehicles just outside the screen', () => {
  it('are still drawn within the shadow reach (a long shadow must not pop in at the screen edge), and not far outside', () => {
    const cam = cameraAt(100, 100, 30);
    const dir = new Vector3(-1, 0, 0.5).unproject(cam).sub(cam.position).normalize(); // the ray along the left screen edge
    const edge = cam.position.clone().addScaledVector(dir, -cam.position.y / dir.y); // where it meets the ground
    for (const [out, drawn] of [[0.55, 1], [3, 0]] as const) {
      const { layer } = setup(cam);
      layer.push(frameOf(1, [CAR(1, edge.x - out, edge.z)]));
      layer.update(0.016, 1);
      expect(layer.drawn, `${out} tiles outside`).toBe(drawn);
    }
  });
});

describe('a second frame of the same tick (the host sends one after a command)', () => {
  const x = (s: ReturnType<typeof setup>) => posOf(s.mats('vehicle:sedan')[0]).x;

  it('does not move the picture: prev stays, the glide goes on', () => {
    const s = setup();
    s.layer.push(frameOf(1, [CAR(1, 100, 100, { h: Math.PI / 2 })]));
    s.layer.push(frameOf(2, [CAR(1, 101, 100, { h: Math.PI / 2 })]));
    s.layer.update(0.016, 0.5);
    expect(x(s)).toBeCloseTo(100.5, 3);
    s.layer.push(frameOf(2, [CAR(1, 101, 100, { h: Math.PI / 2 })])); // the command's frame
    s.layer.update(0.016, 0.5);
    expect(x(s)).toBeCloseTo(100.5, 3);
    s.layer.update(0.016, 1);
    expect(x(s)).toBeCloseTo(101, 3);
  });

  it('a vehicle that is gone from it vanishes when the glide ends (at once when paused: alpha 1)', () => {
    const s = setup();
    s.layer.push(frameOf(1, [CAR(1, 100, 100), CAR(2, 103, 100)]));
    s.layer.push(frameOf(2, [CAR(1, 101, 100), CAR(2, 104, 100)]));
    s.layer.push(frameOf(2, [CAR(1, 101, 100)])); // car 2 was removed by a road edit
    s.layer.update(0.016, 0.5);
    expect(s.layer.drawn).toBe(2); // still gliding: it goes on to where it was
    s.layer.update(0.016, 1);
    expect(s.layer.drawn).toBe(1);
    expect(s.layer.pick(new Ray(new Vector3(104, 5, 100), new Vector3(0, -1, 0)))).toBeNull();
  });

  it('keeps the LOD choice of the vehicles that stay (records move up when one is removed)', () => {
    const cam = cameraAt(100, 100, 66);
    const s = setup(cam);
    // Ground points 66 and 57 tiles from the eye (the eye is 42.4 up and 50.6 south of (100, 100)); 57 is in the hysteresis band 54..60.
    const onGround = (d: number) => ({ x: 100, z: cam.position.z - Math.sqrt(d * d - cam.position.y ** 2) });
    const far = onGround(66), nearer = onGround(57);
    // Car 9 is near (full model), car 1 far (@1): if the choice were carried by record index, car 1 would inherit car 9's.
    s.layer.push(frameOf(1, [CAR(9, onGround(56).x, onGround(56).z), CAR(1, far.x + 1, far.z)]));
    s.layer.update(0.016, 1);
    expect(s.counts()).toEqual({ 'vehicle:sedan': 1, 'vehicle:sedan@1': 1 });
    // Same tick again: car 9 is gone, car 1 is now the first record and a little closer: it keeps @1.
    s.layer.push(frameOf(1, [CAR(1, nearer.x, nearer.z)]));
    s.layer.update(0.016, 1);
    expect(s.counts()).toEqual({ 'vehicle:sedan@1': 1 });
  });
});

describe('dispose', () => {
  it('frees the shadow box’s own geometry and material (the models’ geometry is the asset store’s)', () => {
    const { layer, proxy, meshes } = setup();
    let freed = 0;
    proxy.geometry.addEventListener('dispose', () => freed++);
    (proxy.material as { addEventListener: (t: string, f: () => void) => void }).addEventListener('dispose', () => freed++);
    const modelGeometry = meshes[0].geometry;
    modelGeometry.addEventListener('dispose', () => { freed += 100; });
    layer.dispose();
    expect(freed).toBe(2);
  });
});

describe('shadows', () => {
  it('the near level casts them; the far level (@1) does not, a depth-only box does for it', () => {
    const { meshes, proxy } = setup();
    for (const m of meshes) expect(m.castShadow, m.name).toBe(!m.name.endsWith('@1'));
    expect(proxy.castShadow).toBe(true);
    expect(proxy.receiveShadow).toBe(false);
    const mat = proxy.material as { colorWrite: boolean; depthWrite: boolean };
    expect([mat.colorWrite, mat.depthWrite]).toEqual([false, false]); // nothing in the main pass
  });

  /** A camera 60 up and 200 south of (100, 80), looking at it; ground points at distance d from the eye lie at z = 200 - sqrt(d^2 - 60^2). */
  const lowCam = () => {
    const cam = new PerspectiveCamera(35, 16 / 9, 0.1, 2000);
    cam.position.set(100, 60, 200);
    cam.lookAt(100, 0, 80);
    cam.updateMatrixWorld();
    return cam;
  };
  const zAt = (d: number) => 200 - Math.sqrt(d * d - 60 * 60);

  it('every drawn far vehicle casts through a box of its size, pitch and height; the box shrinks with the car in the fade; none beyond', () => {
    const { layer, proxy, counts, assets } = setup(lowCam());
    const dEdge = (VEHICLE_DRAW.fadeStart + VEHICLE_DRAW.fadeEnd) / 2; // inside the fade: the car and its box are smaller
    layer.push(frameOf(1, [
      CAR(1, 100, zAt(100), { pitch: 0.3 }), CAR(2, 102, zAt(dEdge)), CAR(3, 98, zAt(VEHICLE_DRAW.fadeEnd + 4)),
    ]));
    layer.update(0.016, 1);
    expect(counts()).toEqual({ 'vehicle:sedan@1': 2 }); // car 3 is beyond fadeEnd: not drawn, no box
    expect(proxy.count).toBe(2);
    const def = VEHICLES[SEDAN], height = assets.info(def.model).size[1];
    const m = proxy.getMatrixAt(0, new Matrix4());
    const origin = posOf(m);
    expect(origin.x).toBeCloseTo(100, 3);
    expect(origin.z).toBeCloseTo(zAt(100), 2);
    const col = (x: number, y: number, z: number) => new Vector3(x, y, z).applyMatrix4(m).sub(origin);
    expect(col(0, 0, 1).length()).toBeCloseTo(def.length, 4); // length along the heading
    expect(col(1, 0, 0).length()).toBeCloseTo(def.width, 4);
    expect(col(0, 1, 0).length()).toBeCloseTo(height, 4); // height
    expect(col(0, 0, 1).z).toBeCloseTo(-def.length * Math.cos(0.3), 4); // heading north, nose up by the pitch:
    expect(col(0, 0, 1).y).toBeCloseTo(def.length * Math.sin(0.3), 4);
    expect(col(0, 1, 0).y).toBeCloseTo(height * Math.cos(0.3), 4); // and the box's up tilts with it
    // In the fade the box is as small as the car.
    const f = proxy.getMatrixAt(1, new Matrix4());
    const shrink = (VEHICLE_DRAW.fadeEnd - dEdge) / (VEHICLE_DRAW.fadeEnd - VEHICLE_DRAW.fadeStart);
    expect(new Vector3(0, 0, 1).applyMatrix4(f).distanceTo(posOf(f))).toBeCloseTo(def.length * shrink, 3); // (the eye distance includes the road lift)
  });

  it('a near vehicle has no proxy (its own full model casts)', () => {
    const cam = cameraAt(100, 100, 30);
    const { layer, proxy, counts } = setup(cam);
    layer.push(frameOf(1, [CAR(1, 100, 100)]));
    layer.update(0.016, 1);
    expect(counts()).toEqual({ 'vehicle:sedan': 1 });
    expect(proxy.count).toBe(0);
  });
});

describe('route line (showRoute with a host that answers late, never, or not at all)', () => {
  /** A vehicle on a straight route east along z = 100 from x = 100 to 110. */
  const infoOf = (id: number, x0 = 100): VehicleInfo => {
    const route: number[] = [];
    for (let x = x0; x <= 110; x++) route.push(x, 0, 100);
    return { id, kind: 'car', model: 0, purpose: 'debug', origin: 0, dest: 0, x: x0, y: 0, z: 100, heading: Math.PI / 2, speed: 1, waiting: false, path: [], route };
  };
  const lineOf = (layer: VehicleLayer) => layer.object.getObjectByName('route-line') as Mesh;
  const deferred = <T,>() => {
    let resolve!: (v: T) => void, reject!: (e: unknown) => void;
    const promise = new Promise<T>((a, b) => { resolve = a; reject = b; });
    return { promise, resolve, reject };
  };
  const flush = () => new Promise<void>((r) => setTimeout(r, 0));

  it('draws the route the host answers with, and hides it again for showRoute(null)', async () => {
    const { layer } = setup(cameraAt(100, 100, 30), { inspect: async (id) => infoOf(id) });
    await layer.showRoute(1);
    expect(layer.routeOf).toBe(1);
    expect(lineOf(layer).visible).toBe(true);
    await layer.showRoute(null);
    expect(lineOf(layer).visible).toBe(false);
    expect(layer.routeOf).toBeNull();
  });

  it('ignores a reply that comes after another vehicle was chosen (the older question is stale)', async () => {
    const first = deferred<VehicleInfo | null>(), second = deferred<VehicleInfo | null>();
    const answers = [first, second];
    const { layer } = setup(cameraAt(100, 100, 30), { inspect: () => answers.shift()!.promise });
    const a = layer.showRoute(1), b = layer.showRoute(2);
    second.resolve(infoOf(2, 104));
    await b;
    const geometry = lineOf(layer).geometry;
    first.resolve(infoOf(1, 100)); // late: must not replace the route of vehicle 2
    await a;
    expect(lineOf(layer).geometry).toBe(geometry);
    expect(layer.routeOf).toBe(2);
    expect(lineOf(layer).geometry.getAttribute('position').getX(0)).toBeCloseTo(104, 1);
  });

  it('a null reply (the vehicle is gone) clears the route and the selection', async () => {
    let answer: VehicleInfo | null = infoOf(1);
    const { layer } = setup(cameraAt(100, 100, 30), { inspect: async () => answer });
    await layer.showRoute(1);
    expect(lineOf(layer).visible).toBe(true);
    answer = null;
    layer.update(1.6, 1); // the refresh is due
    await flush();
    expect(lineOf(layer).visible).toBe(false);
    expect(layer.routeOf).toBeNull();
  });

  it('a rejected question (the host was disposed meanwhile) ends quietly: no throw, no unhandled rejection, the line stays', async () => {
    let fail = false;
    const { layer } = setup(cameraAt(100, 100, 30), { inspect: async (id) => { if (fail) throw new Error('Simulation stopped'); return infoOf(id); } });
    await layer.showRoute(1);
    fail = true;
    await expect(layer.showRoute(1)).resolves.toBeUndefined();
    layer.update(1.6, 1); // the timed refresh rejects too
    await flush();
    expect(lineOf(layer).visible).toBe(true);
  });

  it('asks again after 1.5 s of update time, not before', async () => {
    let calls = 0;
    const { layer } = setup(cameraAt(100, 100, 30), { inspect: async (id) => { calls++; return infoOf(id); } });
    await layer.showRoute(1);
    expect(calls).toBe(1);
    layer.update(1.0, 1);
    layer.update(0.4, 1);
    expect(calls).toBe(1);
    layer.update(0.2, 1);
    expect(calls).toBe(2);
    await flush();
    layer.update(1.4, 1);
    expect(calls).toBe(2);
    layer.update(0.2, 1);
    expect(calls).toBe(3);
  });

  it('the cut follows the vehicle: the part of the line behind it is dropped as it drives', async () => {
    const { layer } = setup(cameraAt(105, 100, 30), { inspect: async (id) => infoOf(id) });
    layer.push(frameOf(1, [CAR(1, 100, 100, { h: Math.PI / 2 })]));
    layer.update(0.016, 1);
    await layer.showRoute(1);
    layer.update(0.016, 1);
    const progress = () => (layer as unknown as { route: { progress: number } }).route.progress;
    expect(progress()).toBeCloseTo(0, 2);
    layer.push(frameOf(2, [CAR(1, 103, 100, { h: Math.PI / 2 })]));
    layer.update(0.016, 1);
    expect(progress()).toBeCloseTo(3, 1);
    layer.push(frameOf(3, [CAR(1, 105.5, 100, { h: Math.PI / 2 })]));
    layer.update(0.016, 1);
    expect(progress()).toBeCloseTo(5.5, 1);
  });
});

describe('pick', () => {
  const rayDown = (x: number, z: number) => new Ray(new Vector3(x, 5, z), new Vector3(0, -1, 0));
  it('returns the id of the vehicle the ray goes through, and null for open road', () => {
    const { layer } = setup();
    layer.push(frameOf(1, [CAR(11, 100, 100), CAR(12, 104, 100)]));
    layer.update(0.016, 1);
    expect(layer.pick(rayDown(100, 100))).toBe(11);
    expect(layer.pick(rayDown(104, 100.05))).toBe(12);
    expect(layer.pick(rayDown(102, 100))).toBeNull();
  });

  it('is the vehicle’s drawn box: long along the heading, narrow across it', () => {
    const { layer } = setup(cameraAt(100, 100, 10));
    layer.push(frameOf(1, [CAR(5, 100, 100, { h: 0 })])); // heading north: long along Z
    layer.update(0.016, 1);
    expect(layer.pick(rayDown(100, 100 + VEHICLES[SEDAN].length * 0.4))).toBe(5);
    expect(layer.pick(rayDown(100 + VEHICLES[SEDAN].length * 0.4, 100))).toBeNull();
    layer.push(frameOf(2, [CAR(5, 100, 100, { h: Math.PI / 2 })]));
    layer.update(0.016, 1);
    expect(layer.pick(rayDown(100 + VEHICLES[SEDAN].length * 0.4, 100))).toBe(5);
  });

  it('picks the nearer of two vehicles on the ray (a bridge over a street)', () => {
    const { layer } = setup();
    layer.push(frameOf(1, [CAR(1, 100, 100, { y: 0 }), CAR(2, 100, 100, { y: 1 })]));
    layer.update(0.016, 1);
    expect(layer.pick(rayDown(100, 100))).toBe(2);
  });

  it('does not pick a hidden (tunnel) or undrawn vehicle, and follows the drawn (blended) position', () => {
    const { layer } = setup();
    layer.push(frameOf(1, [CAR(1, 100, 100, { flags: FLAG_TUNNEL }), CAR(2, 110, 100)]));
    layer.push(frameOf(2, [CAR(1, 100, 100, { flags: FLAG_TUNNEL }), CAR(2, 110.2, 100)]));
    layer.update(0.016, 0.5);
    expect(layer.pick(rayDown(100, 100))).toBeNull();
    expect(layer.pick(rayDown(110.1, 100))).toBe(2);
  });

  it('forgives a few pixels: a vehicle far away is still hit a little beside its box', () => {
    const cam = cameraAt(100, 100, 100);
    const { layer } = setup(cam);
    layer.push(frameOf(1, [CAR(3, 100, 100)]));
    layer.update(0.016, 1);
    const ray = new Ray(cam.position.clone(), new Vector3(100.2, 0, 100).sub(cam.position).normalize());
    expect(layer.pick(ray)).toBe(3);
  });
});

describe('follow', () => {
  const rigAt = () => {
    const rig = new CameraRig();
    rig.target.set(10, 0, 10);
    rig.snap();
    return rig;
  };

  it('moves the camera rig onto the vehicle (goal and view) every frame, easing in from where the camera was', () => {
    const rig = rigAt();
    const { layer } = setup(cameraAt(100, 100, 30), { rig });
    layer.push(frameOf(1, [CAR(1, 100, 100)]));
    layer.push(frameOf(2, [CAR(1, 100.2, 100)]));
    layer.follow(1);
    expect(layer.following).toBe(1);
    layer.updateCamera(rig, 0.016, 0.5);
    expect(rig.target.x).toBeCloseTo(100.1, 5);
    expect(rig.target.z).toBeCloseTo(100, 5);
    expect(rig.view.target.x).toBeLessThan(100.1); // still on its way from (10, 10)
    expect(rig.view.target.x).toBeGreaterThan(10);
    for (let k = 0; k < 400; k++) layer.updateCamera(rig, 0.016, 0.5);
    expect(rig.view.target.x).toBeCloseTo(100.1, 3); // locked on, no steady lag
    expect(rig.view.target.z).toBeCloseTo(100, 3);
    expect(rig.view.target.y).toBeCloseTo(SURF, 3);
  });

  it('brings a far camera down to a following distance, and leaves a close one alone', () => {
    const far = rigAt(), close = rigAt();
    far.distance = 80;
    close.distance = 9;
    for (const rig of [far, close]) {
      const { layer } = setup(cameraAt(100, 100, 30), { rig });
      layer.push(frameOf(1, [CAR(1, 100, 100)]));
      layer.follow(1);
      layer.updateCamera(rig, 0.016, 1);
    }
    expect(far.distance).toBeLessThan(30);
    expect(close.distance).toBe(9);
  });

  it('ends when the vehicle is gone (arrived or removed) and tells its listener', () => {
    const rig = rigAt();
    const { layer } = setup(cameraAt(100, 100, 30), { rig });
    let ended = 0;
    layer.onFollowEnd = () => ended++;
    layer.push(frameOf(1, [CAR(1, 100, 100), CAR(2, 101, 100)]));
    layer.follow(1);
    layer.push(frameOf(2, [CAR(2, 101, 100)]));
    layer.push(frameOf(3, [CAR(2, 101.1, 100)])); // gone from both frames
    layer.updateCamera(rig, 0.016, 1);
    expect(layer.following).toBeNull();
    expect(ended).toBe(1);
  });

  it('follow(null) and follow of an id the frames do not have both end following', () => {
    const rig = rigAt();
    const { layer } = setup(cameraAt(100, 100, 30), { rig });
    layer.push(frameOf(1, [CAR(1, 100, 100)]));
    layer.follow(1);
    layer.follow(null);
    expect(layer.following).toBeNull();
    layer.follow(99);
    layer.updateCamera(rig, 0.016, 1);
    expect(layer.following).toBeNull();
  });

  it('follows through the shortest arc of position only: does not change the camera yaw and pitch', () => {
    const rig = rigAt();
    rig.yaw = 1.1;
    rig.pitch = 0.7;
    const { layer } = setup(cameraAt(100, 100, 30), { rig });
    layer.push(frameOf(1, [CAR(1, 100, 100)]));
    layer.follow(1);
    layer.updateCamera(rig, 0.016, 1);
    expect(rig.yaw).toBe(1.1);
    expect(rig.pitch).toBe(0.7);
  });
});

describe('interpolate is exported from the layer module', () => {
  it('is the same function the plan names', () => {
    expect(typeof interpolate).toBe('function');
  });
});
