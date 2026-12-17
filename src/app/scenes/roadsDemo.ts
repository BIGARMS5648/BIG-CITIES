// `roads-demo`: a hand-made world with every kind of road, built with the real road rules (planRoad +
// commitRoad, planRoundabout + commitRoundabout, the way the sim's commands do) and drawn by RoadLayer.
// Poses (`?pose=`, an unknown name is an error): default, close (a signalised junction), ramp, bridge, tunnel,
// roundabout, elevated, oneway, far, horizon. `?late=1` proves that roads and previews made after the
// first frame are drawn (publishes window.__proof).
// Options: `?ghost=1` previews a valid and an invalid planned road and a bulldoze selection;
// `?lanes=1` draws the simulation's lane centre lines (lanePoint) as thin lines; `?build=<ms>` builds
// one street and the tunnel street as a delta after start-up (the tunnel's portals open the cliff on
// that delta) and freezes their build animation at that time; `?cam=x,z,d,yaw,pitch`
// frames any spot. Measurement: `?network=<spacing>` draws the test grid network of that spacing over the
// whole map instead (with `?roads=0` leaving the road layer out, to count its draw calls; `?bench=<n>` times
// the CPU side of n frames into window.__bench; `?sort=1` turns three's depth sort of the road batches back on).
import { type BatchedMesh, BufferGeometry, Float32BufferAttribute, LineBasicMaterial, LineSegments, MathUtils, Vector3 } from 'three';
import { LANE_DEBUG_COLOR } from '../../content/palette';
import { GHOST_TILE_MODEL, ROAD_BUILD_ANIM, roadTileModels } from '../../content/roadTiles';
import type { CameraPose } from '../../render/camera';
import { RENDERER_KITS, Renderer } from '../../render/renderer';
import { GhostLayer, ghostBulldoze, ghostRoadPlan } from '../../render/world/ghosts';
import { roadSurfaceY } from '../../render/world/roadPlacements';
import { RoadLayer } from '../../render/world/roads';
import { DeltaRecorder } from '../../sim/delta';
import { commitRoundabout, planBulldoze, planRoundabout } from '../../sim/roads/pieces';
import { commitRoad, planRoad } from '../../sim/roads/placement';
import { gridNetwork } from '../../sim/roads/testNetwork';
import { laneCount, lanePoint } from '../../sim/traffic/lanes';
import { Ctrl, Dir, MAP_H, Water, opposite, roadKey, tileIdx, type RoadTypeId } from '../../sim/types';
import { World } from '../../sim/world';
import { registerScene } from '../scenes';
import { applyPose } from './terrain';

type XZ = [number, number];

/** Lays a road with the game's rules; throws (naming the road) when they reject it. */
function lay(w: World, rec: DeltaRecorder, type: RoadTypeId, from: XZ, to: XZ, mode: 'auto' | 'elevated' = 'auto', via?: XZ): void {
  const plan = planRoad(w, { type, from: tileIdx(...from), to: tileIdx(...to), mode, ...(via ? { via: tileIdx(...via) } : {}) });
  if (!plan.ok) throw new Error(`roads-demo: ${type} ${from} → ${to}: ${plan.reason}`);
  commitRoad(w, rec, plan);
}

function control(w: World, rec: DeltaRecorder, [x, z]: XZ, ctrl: Ctrl): void {
  const k = roadKey(tileIdx(x, z), 2 * w.height[tileIdx(x, z)]);
  const p = w.roads.get(k);
  if (!p) throw new Error(`roads-demo: no junction at ${x},${z}`);
  rec.setRoad({ ...p, ctrl });
}

/** The streets built as a delta by `?build=`: one on the grid, and the one through the hill (a tunnel). */
const BUILD_STREET: [XZ, XZ] = [[100, 116], [112, 116]];
const TUNNEL_STREET: [XZ, XZ] = [[128, 135], [146, 135]];

/**
 * The demo world. `withBuildStreet` = false leaves out BUILD_STREET and TUNNEL_STREET (they are built later as a delta);
 * `withRoads` = false gives the terrain only (an empty network).
 */
export function buildRoadsDemoWorld(withBuildStreet = true, withRoads = true): World {
  const w = World.empty();
  w.owned.fill(1);
  const rect = (x0: number, z0: number, x1: number, z1: number, f: (i: number) => void) => {
    for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) f(tileIdx(x, z));
  };
  w.height.fill(1);
  // A terrace east of the grid (level 2) and a higher one beyond it (level 3): one-level steps.
  rect(130, 96, 160, 112, (i) => (w.height[i] = 2));
  rect(138, 96, 160, 106, (i) => (w.height[i] = 3));
  // A river (level 0) running north–south west of the centre.
  rect(104, 122, 106, MAP_H - 60, (i) => {
    w.height[i] = 0;
    w.water[i] = Water.River;
    w.flow[i] = Dir.S + 1;
  });
  // A two-level hill (level 3 on level-1 ground) for the tunnel.
  rect(134, 130, 140, 140, (i) => (w.height[i] = 3));
  if (!withRoads) return w;

  const rec = new DeltaRecorder(w);
  // Street grid: crossings, tees, bends and dead ends.
  lay(w, rec, 'street', [100, 100], [124, 100]);
  lay(w, rec, 'street', [100, 110], [124, 110]);
  lay(w, rec, 'street', [100, 120], [118, 120]);
  lay(w, rec, 'street', [100, 100], [100, 120]);
  lay(w, rec, 'street', [112, 100], [112, 120]);
  lay(w, rec, 'street', [124, 100], [124, 110]);
  lay(w, rec, 'street', [106, 110], [106, 114]); // a dead end
  if (withBuildStreet) lay(w, rec, 'street', ...BUILD_STREET);
  control(w, rec, [112, 110], Ctrl.Signal);
  control(w, rec, [112, 100], Ctrl.StopNS);
  control(w, rec, [100, 110], Ctrl.StopEW);
  // A one-way pair.
  lay(w, rec, 'oneway', [116, 100], [116, 110]); // southbound
  lay(w, rec, 'oneway', [120, 110], [120, 100]); // northbound
  // Up the terraces: two gentle ramps per step (level 1 → 2 → 3, a two-level climb).
  lay(w, rec, 'street', [124, 104], [148, 104]);
  // A cross street right before the step leaves room for one steep ramp only.
  lay(w, rec, 'street', [128, 106], [128, 110]);
  lay(w, rec, 'street', [124, 108], [136, 108]);
  // A highway stretch, bridging the river.
  lay(w, rec, 'highway', [94, 126], [150, 126]);
  // A street over the river on a bridge.
  lay(w, rec, 'street', [96, 134], [114, 134]);
  // An elevated run over a north–south street.
  lay(w, rec, 'street', [122, 130], [122, 146]);
  lay(w, rec, 'street', [114, 138], [130, 138], 'elevated');
  // A tunnel through the hill.
  if (withBuildStreet) lay(w, rec, 'street', ...TUNNEL_STREET);
  // A roundabout with four arms.
  lay(w, rec, 'street', [138, 146], [144, 146]);
  lay(w, rec, 'street', [148, 146], [154, 146]);
  lay(w, rec, 'street', [146, 140], [146, 144]);
  lay(w, rec, 'street', [146, 148], [146, 152]);
  const ra = planRoundabout(w, tileIdx(146, 146));
  if (!ra.ok) throw new Error(`roads-demo: roundabout: ${ra.reason}`);
  commitRoundabout(w, rec, ra);
  // A dirt road west of the river.
  lay(w, rec, 'dirt', [94, 140], [101, 150], 'auto', [101, 140]);
  return w;
}

const pose = (x: number, z: number, distance: number, yawDeg: number, pitchDeg: number): CameraPose => ({
  target: new Vector3(x, 0.5, z), distance, yaw: MathUtils.degToRad(yawDeg), pitch: MathUtils.degToRad(pitchDeg),
});

export const ROADS_DEMO_POSES: Record<string, CameraPose> = {
  default: pose(127, 129, 92, 15, 55),
  close: pose(112.5, 110.5, 6, -30, 30),
  ramp: pose(131, 106, 16, -40, 32),
  bridge: pose(105.5, 131, 16, 25, 30),
  tunnel: pose(133, 135.5, 6, -60, 24),
  roundabout: pose(146.5, 146.5, 13, 20, 42),
  elevated: pose(122.5, 138.5, 9, 35, 26),
  oneway: pose(118.5, 106, 7, 160, 38),
  far: pose(123, 124, 170, 20, 55),
  // Low across the network toward the map edge: grazing-angle markings, sky and fog.
  horizon: pose(122, 112, 45, 20, 14),
};

/** The simulation's lane centre lines of every move of every piece, as line segments. */
function laneLines(w: World): LineSegments {
  const pos: number[] = [];
  const STEPS = 10, lift = roadSurfaceY(0) + 0.006;
  for (const p of w.roads.values()) {
    for (let e = 0; e < 4; e++) {
      if (!((p.conn >> e) & 1)) continue;
      const inDir = opposite(e as Dir);
      for (let x = 0; x < 4; x++) {
        if (!((p.exits >> x) & 1) || (x === e && p.conn !== 1 << e)) continue;
        for (let lane = 0; lane < laneCount(p.type); lane++) {
          let prev = lanePoint(p, inDir, x as Dir, lane, 0);
          for (let s = 1; s <= STEPS; s++) {
            const cur = lanePoint(p, inDir, x as Dir, lane, s / STEPS);
            pos.push(prev[0], prev[1] + lift, prev[2], cur[0], cur[1] + lift, cur[2]);
            prev = cur;
          }
        }
      }
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  const lines = new LineSegments(g, new LineBasicMaterial({ color: LANE_DEBUG_COLOR, depthTest: true }));
  lines.name = 'lanes';
  return lines;
}

registerScene('roads-demo', async (ctx, assets) => {
  const kits = new Set<string>(RENDERER_KITS);
  for (const id of [...roadTileModels(), GHOST_TILE_MODEL]) kits.add(id.slice(0, id.indexOf('/')));
  await assets.load([...kits]);
  const buildAt = ctx.params.get('build');
  const spacing = Number(ctx.params.get('network'));
  const network = spacing > 0;
  const late = ctx.params.get('late') === '1';
  const world = network ? gridNetwork(spacing).w : buildRoadsDemoWorld(buildAt === null, !late);
  const renderer = new Renderer(ctx.canvas, assets, world, { quality: ctx.quality });
  if (network) {
    if (ctx.params.get('roads') !== '0') {
      const layer = new RoadLayer(world, renderer.assets, renderer.worldMaterial);
      // Measurement knob: `?sort=1` puts back three's per-frame depth sort of the opaque batches.
      if (ctx.params.get('sort') === '1') for (const o of layer.object.children as BatchedMesh[]) o.sortObjects = true;
      renderer.addLayer(layer);
    }
    applyPose(renderer, world, ROADS_DEMO_POSES.far);
    const bench = Number(ctx.params.get('bench'));
    if (bench > 0) benchFrames(renderer, bench);
    return { renderer, home: ROADS_DEMO_POSES.far };
  }
  if (ctx.params.get('late') === '1') return lateProof(renderer, world);
  const roads = new RoadLayer(world, renderer.assets, renderer.worldMaterial);
  renderer.addLayer(roads);

  if (buildAt !== null) {
    const rec = new DeltaRecorder(world);
    lay(world, rec, 'street', ...BUILD_STREET);
    lay(world, rec, 'street', ...TUNNEL_STREET);
    renderer.applyDelta(rec.take()!);
    roads.pauseAt(Number(buildAt) || 0);
  }
  if (ctx.params.get('ghost') === '1') {
    const ghosts = new GhostLayer(renderer.assets);
    // A street that can be built, a dirt road across the river that cannot, a bulldoze selection.
    ghostRoadPlan(ghosts, world, planRoad(world, { type: 'street', from: tileIdx(102, 104), to: tileIdx(110, 104), mode: 'auto' }));
    ghostRoadPlan(ghosts, world, planRoad(world, { type: 'dirt', from: tileIdx(98, 130), to: tileIdx(110, 130), mode: 'auto' }));
    ghostBulldoze(ghosts, world, planBulldoze(world, 113, 117, 118, 121));
    ghosts.commit();
    renderer.addLayer(ghosts);
  }
  if (ctx.params.get('lanes') === '1') {
    const lines = laneLines(world);
    renderer.addLayer({ object: lines, dispose: () => { lines.geometry.dispose(); (lines.material as LineBasicMaterial).dispose(); } });
  }

  const home = ROADS_DEMO_POSES.default;
  // `?cam=x,z,distance,yaw,pitch` (degrees) frames any spot for inspection.
  const cam = ctx.params.get('cam')?.split(',').map(Number);
  const free = cam?.length === 5 && cam.every(Number.isFinite) ? pose(cam[0], cam[1], cam[2], cam[3], cam[4]) : undefined;
  applyPose(renderer, world, free ?? demoPose(ctx.params.get('pose')));
  return { renderer, home };
});

/**
 * `?bench=<n>` (network mode): times the CPU side of the next n rendered frames (renderer.render as the
 * scene loop calls it: culling, sorting, command submission; the GPU runs asynchronously) after a
 * warm-up, and publishes `window.__bench = { median, p90 }` in ms.
 */
function benchFrames(renderer: Renderer, n: number): void {
  const win = window as unknown as { __bench?: unknown };
  const render = renderer.render.bind(renderer);
  const t: number[] = [];
  let warm = 5;
  renderer.render = () => {
    const s = performance.now();
    render();
    if (warm > 0) warm--;
    else if (t.length < n) {
      t.push(performance.now() - s);
      if (t.length === n) {
        const sorted = [...t].sort((a, b) => a - b);
        win.__bench = { median: +sorted[n >> 1].toFixed(2), p90: +sorted[Math.floor(n * 0.9)].toFixed(2) };
      }
    }
  };
}

/** The pose named by `?pose=` (default when absent); an unknown name is an error, not a silent default. */
function demoPose(name: string | null): CameraPose {
  if (name === null) return ROADS_DEMO_POSES.default;
  const p = ROADS_DEMO_POSES[name];
  if (!p) throw new Error(`roads-demo: unknown pose "${name}" (known: ${Object.keys(ROADS_DEMO_POSES).join(', ')})`);
  return p;
}

/**
 * `?late=1`: proof that roads and previews made after the first frame are drawn. Starts with an empty
 * network and an empty preview, lets two frames render (three fixes each batch's bounds at its first
 * frustum test), then builds a street as a delta and previews another one, and counts the frames in
 * which three actually drew each batch (onBeforeRender runs only for objects that pass culling).
 * Publishes `window.__proof = { ok, drawn }` and logs a console error when a batch was culled.
 */
function lateProof(renderer: Renderer, world: World): { renderer: Renderer; home: CameraPose } {
  const roads = new RoadLayer(world, renderer.assets, renderer.worldMaterial);
  const ghosts = new GhostLayer(renderer.assets);
  renderer.addLayer(roads);
  renderer.addLayer(ghosts);
  const drawn: Record<string, number> = {};
  for (const o of [...roads.object.children, ...ghosts.object.children]) {
    drawn[o.name] = 0;
    const own = o.onBeforeRender.bind(o);
    o.onBeforeRender = (...a) => {
      drawn[o.name]++;
      own(...a);
    };
  }
  const win = window as unknown as { __proof?: unknown; requestAnimationFrame: typeof requestAnimationFrame };
  const afterFrames = (n: number, f: () => void) => win.requestAnimationFrame(() => (n <= 1 ? f() : afterFrames(n - 1, f)));
  afterFrames(3, () => {
    const rec = new DeltaRecorder(world);
    lay(world, rec, 'street', [100, 112], [112, 112]);
    renderer.applyDelta(rec.take()!);
    roads.pauseAt(ROAD_BUILD_ANIM.maxStaggerMs + ROAD_BUILD_ANIM.dropMs);
    ghostRoadPlan(ghosts, world, planRoad(world, { type: 'street', from: tileIdx(100, 108), to: tileIdx(112, 108), mode: 'auto' }));
    ghosts.commit();
    for (const k of Object.keys(drawn)) drawn[k] = 0;
    afterFrames(3, () => {
      const ok = drawn['roads'] > 0 && drawn['road-props'] > 0 && drawn['road-ghost-ok'] > 0;
      win.__proof = { ok, drawn: { ...drawn } };
      if (!ok) console.error(`roads-demo late proof: culled after the first frame ${JSON.stringify(drawn)}`);
    });
  });
  const home = pose(106, 110, 18, 15, 45);
  applyPose(renderer, world, home);
  return { renderer, home };
}
