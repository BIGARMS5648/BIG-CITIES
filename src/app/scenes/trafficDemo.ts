// `traffic-demo`: a connected road network with every piece the vehicles must handle (a 15 × 15 street grid
// with signals, stop signs and a one-way pair, an elevated crossing with ramps, a roundabout), kept full
// of ~800 vehicles on 1:1 trips by the real traffic simulation (Traffic + the test harness's trip queue)
// running on the main thread at 20 ticks a second, drawn by RoadLayer and VehicleLayer with the two
// newest ticks blended every frame, exactly as the game does with the worker's frames.
// Poses (`?pose=`, an unknown name is an error): default, close (a signalised junction), far, ramp, ring.
// Options: `?n=<vehicles>` (800), `?seed=`, `?warm=<ticks>` (300: ticks run before the first frame),
// `?speed=1|2|3` (simulation speed x1, x2, x4 as in the game), `?hold=1` (stop the simulation after the warm-up: a still picture),
// `?follow=1|ring|oneway` (the camera follows a vehicle on a long trip, or one on the ring / a two-lane one-way) with `?route=1` (and its route line),
// `?cam=x,z,distance,yaw,pitch`. Click a vehicle to follow it and see its route; any camera input ends
// that. `?late=1` proves that vehicles that appear after the first frame are drawn (window.__proof).
// window.__vehicles publishes { vehicles, tick, drawn, seen, following, route } every frame.
import { MathUtils, Vector3 } from 'three';
import { type VehicleKind, VEHICLE_KITS, pickModel } from '../../content/vehicles';
import { roadTileModels } from '../../content/roadTiles';
import { type CameraPose } from '../../render/camera';
import { RENDERER_KITS, Renderer } from '../../render/renderer';
import { RoadLayer } from '../../render/world/roads';
import { FOLLOW_DISTANCE, VehicleLayer } from '../../render/world/vehicles';
import { DeltaRecorder } from '../../sim/delta';
import { FRAME_STRIDE, F_ID, SPEED_MULS, TICK_HZ, type FrameSnapshot } from '../../sim/protocol';
import { RoadGraph } from '../../sim/roads/graph';
import { roundaboutCentreOf } from '../../sim/roads/network';
import { commitRoad, planRoad } from '../../sim/roads/placement';
import { commitRoundabout, planRoundabout } from '../../sim/roads/pieces';
import { layRoad } from '../../sim/roads/testNetwork';
import { Rng } from '../../sim/rng';
import { Ctrl, tileIdx, tileX, tileZ } from '../../sim/types';
import { emptyWorld, setCtrl } from '../../sim/traffic/testScenarios';
import { Harness } from '../../sim/traffic/testSupport';
import { SPAWN_BUSY } from '../../sim/traffic/vehicles';
import type { World } from '../../sim/world';
import { FixedStepper } from '../loop';
import { registerScene } from '../scenes';
import { applyPose } from './terrain';

/** `?speed=1|2|3` as the game's speed multiplier (x1, x2, x4: SPEED_MULS). */
export function demoSpeedMul(speed: number): number {
  if (speed !== 1 && speed !== 2 && speed !== 3) throw new Error(`traffic-demo: ?speed= must be 1, 2 or 3, got ${speed}`);
  return SPEED_MULS[speed];
}

/** Vehicles kept on the road. */
export const DEMO_VEHICLES = 800;

/** The 15 × 15 grid: lines every GRID_STEP tiles from (GRID_X, GRID_Z). */
const GRID_X = 144, GRID_Z = 78, GRID_N = 14, GRID_STEP = 6;
const RING = { x: 88, z: 120 };

export interface TrafficDemo {
  world: World;
  harness: Harness;
  /** One simulation tick, topping the trips up to the target first. */
  tick(): void;
  /** Runs `ticks` ticks. */
  warm(ticks: number): void;
  /** The vehicles now as a frame (the buffer is reused: copy it to keep it). */
  frame(): FrameSnapshot;
  /** Changes the number of vehicles kept on the road (it fills or drains over time). */
  setTarget(n: number): void;
}

/** Builds the demo world and its traffic; the same seed gives the same trips. */
export function buildTrafficDemo(seed = 1, target = DEMO_VEHICLES): TrafficDemo {
  const w = emptyWorld();
  const lay = (type: 'street' | 'oneway', x0: number, z0: number, x1: number, z1: number) => layRoad(w, type, x0, z0, x1, z1);

  // West: a ring road with an elevated street bridging the north–south street across it.
  lay('street', 102, 104, 138, 104);
  lay('street', 102, 136, 138, 136);
  lay('street', 102, 104, 102, 136);
  lay('street', 138, 104, 138, 136);
  lay('street', 120, 104, 120, 136);
  lay('street', 102, 120, 106, 120);
  lay('street', 134, 120, 138, 120);
  const bridge = planRoad(w, { type: 'street', from: tileIdx(106, 120), to: tileIdx(134, 120), mode: 'elevated' });
  if (!bridge.ok) throw new Error(`traffic-demo: elevated street: ${bridge.reason}`);
  commitRoad(w, new DeltaRecorder(w), bridge);

  // Middle: the street grid.
  const x1 = GRID_X + GRID_N * GRID_STEP, z1 = GRID_Z + GRID_N * GRID_STEP;
  for (let k = 0; k <= GRID_N; k++) {
    lay('street', GRID_X, GRID_Z + k * GRID_STEP, x1, GRID_Z + k * GRID_STEP);
    lay('street', GRID_X + k * GRID_STEP, GRID_Z, GRID_X + k * GRID_STEP, z1);
  }
  lay('street', 138, 120, GRID_X, 120); // joins the west district (z = 120 is a grid line: GRID_Z + 7 × GRID_STEP)
  // A one-way pair through the grid (southbound, northbound), re-typed over the streets.
  lay('oneway', GRID_X + 2 * GRID_STEP, GRID_Z, GRID_X + 2 * GRID_STEP, z1);
  lay('oneway', GRID_X + 3 * GRID_STEP, z1, GRID_X + 3 * GRID_STEP, GRID_Z);

  // Far west: a roundabout with four arms, joined to the west district's ring road at (102, 120).
  lay('street', RING.x + 2, RING.z, 102, RING.z);
  lay('street', RING.x, RING.z - 14, RING.x, RING.z - 2);
  lay('street', RING.x, RING.z + 2, RING.x, RING.z + 14);
  lay('street', RING.x - 8, RING.z, RING.x - 2, RING.z);
  const ring = planRoundabout(w, tileIdx(RING.x, RING.z));
  if (!ring.ok) throw new Error(`traffic-demo: roundabout: ${ring.reason}`);
  commitRoundabout(w, new DeltaRecorder(w), ring);

  // Junction control: signals in the middle of the grid, stop signs on a pattern further out.
  for (let i = 1; i < GRID_N; i++) {
    for (let j = 1; j < GRID_N; j++) {
      const x = GRID_X + i * GRID_STEP, z = GRID_Z + j * GRID_STEP;
      const p = w.roads.get(tileIdx(x, z));
      if (!p || p.type === 'oneway') continue;
      if (i >= 3 && i <= GRID_N - 3 && j >= 3 && j <= GRID_N - 3 && (i + j) % 2 === 0) setCtrl(w, x, z, Ctrl.Signal);
      else if ((i + 2 * j) % 5 === 0) setCtrl(w, x, z, i % 2 ? Ctrl.StopNS : Ctrl.StopEW);
    }
  }

  const harness = new Harness(w, new RoadGraph(w));
  const rng = new Rng(seed).fork('traffic-demo');
  const keys = tripKeys(w);
  let want = target;
  let origin = 1;
  const tick = () => {
    // New trips start straight on the traffic (not through the harness's per-origin queues, whose heads
    // can wait forever behind a jammed origin tile): a few random origins per tick; a busy one is skipped.
    const t = harness.traffic;
    for (let tries = 0, busy = 0; tries < 24 && t.count < want && busy < 4; tries++) {
      const a = keys[rng.int(keys.length)];
      let b = keys[rng.int(keys.length)];
      if (b === a) b = keys[(keys.indexOf(a) + 1) % keys.length];
      const roll = rng.next();
      const kind: VehicleKind = roll < 0.8 ? 'car' : roll < 0.95 ? 'truck' : 'service';
      const r = t.spawn({ from: a, to: b, kind, model: pickModel(kind, rng), purpose: 'debug', origin: origin++, dest: 0 });
      if (r === SPAWN_BUSY) busy++;
    }
    harness.tick();
  };
  let buf = new Float32Array(0);
  return {
    world: w,
    harness,
    tick,
    warm: (n) => {
      for (let k = 0; k < n; k++) tick();
    },
    frame: () => {
      const t = harness.traffic;
      if (buf.length < t.count * FRAME_STRIDE) buf = new Float32Array(Math.max(t.count * FRAME_STRIDE, buf.length * 2));
      return { tick: t.tick, count: t.write(buf), data: buf };
    },
    setTarget: (n) => {
      want = n;
    },
  };
}

/** Road keys of plain ground tiles (two sides, no ramp, not on a ring): good trip ends. */
function tripKeys(w: World): number[] {
  const out: number[] = [];
  for (const [k, p] of w.roads) {
    const sides = (p.conn & 1) + ((p.conn >> 1) & 1) + ((p.conn >> 2) & 1) + ((p.conn >> 3) & 1);
    const dx = Math.abs(tileX(p.idx) - RING.x), dz = Math.abs(tileZ(p.idx) - RING.z);
    if (sides === 2 && p.ramp === 0 && p.q === 0 && Math.max(dx, dz) > 1) out.push(k);
  }
  return out.sort((a, b) => a - b);
}

const pose = (x: number, z: number, distance: number, yawDeg: number, pitchDeg: number): CameraPose => ({
  target: new Vector3(x, 0, z), distance, yaw: MathUtils.degToRad(yawDeg), pitch: MathUtils.degToRad(pitchDeg),
});

export const TRAFFIC_DEMO_POSES: Record<string, CameraPose> = {
  default: pose(186, 120, 46, 15, 50),
  // A signalised junction in the middle of the grid, low.
  close: pose(186.5, 120.5, 5, -30, 28),
  far: pose(160, 120, 170, 20, 55),
  // The elevated crossing: a vehicle climbs the ramp, crosses over the street and comes down.
  ramp: pose(112, 120.5, 9, 40, 30),
  ring: pose(88.5, 120.5, 9, 20, 40),
};

/** The pose named by `?pose=` (default when absent); an unknown name is an error. */
export function trafficDemoPose(name: string | null): CameraPose {
  if (name === null) return TRAFFIC_DEMO_POSES.default;
  const p = TRAFFIC_DEMO_POSES[name];
  if (!p) throw new Error(`traffic-demo: unknown pose "${name}" (known: ${Object.keys(TRAFFIC_DEMO_POSES).join(', ')})`);
  return p;
}

interface VehicleReport {
  vehicles: number;
  tick: number;
  drawn: number;
  seen: number;
  following: number | null;
  route: number | null;
  distance: number;
}

declare global {
  interface Window {
    __vehicles?: VehicleReport;
    __proof?: unknown;
  }
}

registerScene('traffic-demo', async (ctx, assets) => {
  const kits = new Set<string>([...RENDERER_KITS, ...VEHICLE_KITS]);
  for (const id of roadTileModels()) kits.add(id.slice(0, id.indexOf('/')));
  await assets.load([...kits]);
  const p = ctx.params;
  const late = p.get('late') === '1';
  const num = (name: string, fallback: number) => {
    const v = p.get(name);
    if (v === null) return fallback;
    const n = Number(v);
    if (!Number.isFinite(n)) throw new Error(`traffic-demo: ?${name}= is not a number: "${v}"`);
    return n;
  };
  const speedMul = demoSpeedMul(num('speed', 1));
  const demo = buildTrafficDemo(num('seed', 1), late ? 0 : num('n', DEMO_VEHICLES));
  const hold = p.get('hold') === '1';
  if (!late) demo.warm(num('warm', 300));

  const renderer = new Renderer(ctx.canvas, assets, demo.world, { quality: ctx.quality });
  const roads = new RoadLayer(demo.world, renderer.assets, renderer.worldMaterial);
  renderer.addLayer(roads);
  const vehicles = new VehicleLayer(renderer.assets, renderer.worldMaterial, {
    view: renderer.view,
    inspect: async (id) => demo.harness.traffic.inspect(id),
  });
  renderer.addLayer(vehicles);
  demo.tick();
  vehicles.push(demo.frame());
  demo.tick();
  vehicles.push(demo.frame());

  const cam = p.get('cam')?.split(',').map(Number);
  const home = trafficDemoPose(p.get('pose'));
  applyPose(renderer, demo.world, cam?.length === 5 && cam.every(Number.isFinite) ? pose(cam[0], cam[1], cam[2], cam[3], cam[4]) : home);

  // Follow a vehicle on a long trip (`?follow=1`; `ring` or `oneway` pick a vehicle there), with its route line (`?route=1`).
  const followWhere = p.get('follow');
  if (followWhere === '1' || followWhere === 'ring' || followWhere === 'oneway') {
    const f = demo.frame();
    for (let i = 0; i < f.count; i++) {
      const id = f.data[i * FRAME_STRIDE + F_ID];
      const info = demo.harness.traffic.inspect(id);
      const here = info ? demo.world.roads.get(info.path[0]) : undefined;
      const fits = followWhere === 'ring' ? !!here && roundaboutCentreOf(demo.world, here.idx) >= 0 && info!.path.length >= 6
        : followWhere === 'oneway' ? here?.type === 'oneway' && info!.path.length >= 12
        : !!info && info.path.length >= 24;
      if (info && fits) {
        vehicles.follow(id);
        // A still picture of the follow view: start already at the follow distance, not easing toward it.
        renderer.camera.distance = Math.min(renderer.camera.distance, FOLLOW_DISTANCE);
        renderer.camera.snap();
        if (p.get('route') === '1') void vehicles.showRoute(id);
        break;
      }
    }
  }

  // Click: follow the vehicle under the cursor and show its route; click empty ground to let go.
  const onClick = (e: MouseEvent) => {
    if (e.button !== 0) return;
    const id = vehicles.pick(renderer.rayAt(e.clientX, e.clientY));
    vehicles.follow(id);
    void vehicles.showRoute(id);
  };
  ctx.canvas.addEventListener('click', onClick);
  vehicles.onFollowEnd = () => void vehicles.showRoute(null);

  const stepper = new FixedStepper(TICK_HZ, 8);
  const win = ctx.canvas.ownerDocument.defaultView ?? window;
  let lastNow = win.performance.now();
  let frames = 0;
  const report = () => {
    win.__vehicles = {
      vehicles: demo.harness.traffic.count, tick: demo.harness.traffic.tick, drawn: vehicles.drawn, seen: vehicles.seen,
      following: vehicles.following, route: vehicles.routeOf, distance: renderer.camera.view.distance,
    };
  };
  report();
  const proof = late ? lateProof(vehicles, demo, win) : null;

  return {
    renderer,
    home,
    onCameraInput: () => {
      vehicles.follow(null);
      void vehicles.showRoute(null);
    },
    frame() {
      let alpha = 1;
      if (!hold) {
        // The scene's own clock: `dt` is the render step, clamped for a stalled tab, and the simulation must not slow down with it.
        const now = win.performance.now();
        const s = stepper.advance(now - lastNow, speedMul);
        lastNow = now;
        for (let k = 0; k < s.steps; k++) {
          demo.tick();
          vehicles.push(demo.frame());
        }
        alpha = s.alpha;
      }
      frames++;
      proof?.(frames);
      report();
      return alpha;
    },
    dispose() {
      ctx.canvas.removeEventListener('click', onClick);
    },
  };
});

/**
 * `?late=1`: proof that vehicles which appear after frames were drawn are drawn too. Starts with an
 * empty road, lets three frames render, then fills it with vehicles, and counts the frames in which
 * three actually drew each vehicle mesh (onBeforeRender runs only for what is rendered). Publishes
 * `window.__proof = { ok, drawn }` and logs a console error when nothing was drawn.
 */
function lateProof(vehicles: VehicleLayer, demo: TrafficDemo, win: Window): (frame: number) => void {
  const drawn: Record<string, number> = {};
  for (const o of vehicles.object.children) {
    if (!(o as { isInstancedMesh?: boolean }).isInstancedMesh) continue;
    drawn[o.name] = 0;
    const own = o.onBeforeRender.bind(o);
    o.onBeforeRender = (...a) => {
      drawn[o.name]++;
      own(...a);
    };
  }
  return (frame) => {
    if (frame === 4) {
      for (const k of Object.keys(drawn)) drawn[k] = 0;
      demo.setTarget(DEMO_VEHICLES);
    }
    if (frame === 16) {
      const total = Object.values(drawn).reduce((a, b) => a + b, 0);
      const ok = total > 0 && vehicles.drawn > 0;
      win.__proof = { ok, drawn: { ...drawn }, vehicles: demo.harness.traffic.count };
      if (!ok) console.error(`traffic-demo late proof: nothing drawn after the first frame ${JSON.stringify(drawn)}`);
    }
  };
}
