import { BufferGeometry, Float32BufferAttribute, type Mesh, MeshStandardMaterial } from 'three';
import { describe, expect, it } from 'vitest';
import { TUNNEL_LOOK } from '../../content/palette';
import { ROAD_TILES } from '../../content/roadTiles';
import { DeltaRecorder, type WorldDelta } from '../../sim/delta';
import { commitRoad, planRoad } from '../../sim/roads/placement';
import { Dir, LEVEL_H, roadKey, tileIdx } from '../../sim/types';
import { World } from '../../sim/world';
import { roadSurfaceY } from '../world/roadPlacements';
import { buildChunkGeometry, CHUNK, TerrainLayer } from './chunks';
import { TerrainField } from './groundField';
import { createSharedUniforms } from './ownership';
import { portalCuts, portalLook, portalModels, portalWalls, tunnelTiles, type PortalCut } from './portals';
import { cliffTestKit } from './testKit';
import { faceInset } from './water';

const PORTAL = ROAD_TILES.street['tunnel-portal'];
const HEIGHT = 0.55;
const heights = new Map([[PORTAL.model!, HEIGHT]]);
const kit = cliffTestKit(heights);
const LOW = 1, HIGH = 3; // a two-level hill on level-1 ground

/** Level-1 ground with a level-3 hill over x x0..x0 + 6, z 30..40, every parcel owned. */
function hillWorld(x0 = 34): World {
  const w = World.empty();
  w.owned.fill(1);
  w.height.fill(LOW);
  for (let z = 30; z <= 40; z++) for (let x = x0; x <= x0 + 6; x++) w.height[tileIdx(x, z)] = HIGH;
  return w;
}

/** Builds a street from (28, 35) to (46, 35) through the hill (a tunnel under x 34..40), or one from (37, 24) to (37, 46); returns its delta. */
function tunnel(w: World, northSouth = false): WorldDelta {
  const rec = new DeltaRecorder(w);
  const [from, to] = northSouth ? [tileIdx(37, 24), tileIdx(37, 46)] : [tileIdx(28, 35), tileIdx(46, 35)];
  const plan = planRoad(w, { type: 'street', from, to, mode: 'auto' });
  expect(plan.ok).toBe(true);
  commitRoad(w, rec, plan);
  return rec.take()!;
}

/** The portal model's top: its origin (the carriageway less the model's floor) plus its height. */
const TOP = roadSurfaceY(2 * LOW) - PORTAL.surface! + HEIGHT;

/** Triangles of g (centroids) inside the x/z box, with centroid y in (y0, y1). */
function trisIn(g: BufferGeometry, box: { x0: number; z0: number; x1: number; z1: number }, y0: number, y1: number): number {
  const p = g.getAttribute('position');
  let n = 0;
  for (let t = 0; t < p.count; t += 3) {
    const x = (p.getX(t) + p.getX(t + 1) + p.getX(t + 2)) / 3;
    const y = (p.getY(t) + p.getY(t + 1) + p.getY(t + 2)) / 3;
    const z = (p.getZ(t) + p.getZ(t + 1) + p.getZ(t + 2)) / 3;
    if (x > box.x0 && x < box.x1 && z > box.z0 && z < box.z1 && y > y0 && y < y1) n++;
  }
  return n;
}

const chunkOf = (x: number, z: number) => [Math.floor(x / CHUNK), Math.floor(z / CHUNK)] as const;

/**
 * Whether a cliff triangle lying within x0..x1 covers the point (z, y) seen along x (a west- or
 * east-facing cliff): exact coverage, whatever the triangulation.
 */
function covered(g: BufferGeometry, x0: number, x1: number, z: number, y: number): boolean {
  const p = g.getAttribute('position');
  for (let t = 0; t < p.count; t += 3) {
    let inX = true;
    for (let k = 0; k < 3; k++) if (p.getX(t + k) < x0 - 1e-6 || p.getX(t + k) > x1 + 1e-6) inX = false;
    if (!inX) continue;
    const [az, ay, bz, by, cz, cy] = [p.getZ(t), p.getY(t), p.getZ(t + 1), p.getY(t + 1), p.getZ(t + 2), p.getY(t + 2)];
    const d = (by - cy) * (az - cz) + (cz - bz) * (ay - cy);
    if (Math.abs(d) < 1e-9) continue;
    const l0 = ((by - cy) * (z - cz) + (cz - bz) * (y - cy)) / d, l1 = ((cy - ay) * (z - cz) + (az - cz) * (y - cy)) / d;
    if (l0 >= -1e-6 && l1 >= -1e-6 && 1 - l0 - l1 >= -1e-6) return true;
  }
  return false;
}

describe('portalCuts', () => {
  it('a tunnel through a hill gives one cut per portal: the front half of the first hill tile, up to the model top', () => {
    const w = hillWorld();
    tunnel(w);
    const cuts = portalCuts(w, heights).sort((a, b) => a.x0 - b.x0);
    expect(cuts).toHaveLength(2);
    const [west, east] = cuts;
    expect(west).toMatchObject({ idx: tileIdx(34, 35), mouth: Dir.W, x0: 34, x1: 34.5, z0: 35, z1: 36 });
    expect(east).toMatchObject({ idx: tileIdx(40, 35), mouth: Dir.E, x0: 40.5, x1: 41, z0: 35, z1: 36 });
    for (const c of cuts) expect(c.top).toBeCloseTo(TOP, 6);
    // The opening is below the first step's top: the cliff above it stays.
    expect(TOP).toBeGreaterThan(LOW * LEVEL_H);
    expect(TOP).toBeLessThan((LOW + 1) * LEVEL_H);
  });

  it('a north-south tunnel: the boxes face north and south, the linings with them', () => {
    const w = hillWorld();
    tunnel(w, true);
    const [north, south] = portalCuts(w, heights).sort((a, b) => a.z0 - b.z0);
    expect(north).toMatchObject({ idx: tileIdx(37, 30), mouth: Dir.N, x0: 37, x1: 38, z0: 30, z1: 30.5 });
    expect(south).toMatchObject({ idx: tileIdx(37, 40), mouth: Dir.S, x0: 37, x1: 38, z0: 40.5, z1: 41 });
    const r = (v: number) => +v.toFixed(4);
    const facing = (c: PortalCut) => portalWalls(w, c, kit.face).map(({ part, pts, nx, nz }) => [part, r(pts[0][0]), r(pts[0][2]), nx, nz].join(' ')).sort();
    // Sides just outside x 37..38 facing in; the back just behind the tile, facing out of the hill.
    const n0 = r(30 + faceInset(kit.face, LOW * LEVEL_H - 0.03, LOW * LEVEL_H, (LOW + 1) * LEVEL_H));
    expect(facing(north)).toEqual([`back 36.99 31.01 0 -1`, `side 36.99 ${n0} 1 0`, `side 38.01 ${n0} -1 0`]);
    const s0 = r(41 - (n0 - 30));
    expect(facing(south)).toEqual([`back 36.99 39.99 0 1`, `side 36.99 ${s0} 1 0`, `side 38.01 ${s0} -1 0`]);
  });

  it('is empty without tunnels, and for portal models of unknown height', () => {
    const w = hillWorld();
    expect(portalCuts(w, heights)).toEqual([]);
    tunnel(w);
    expect(portalCuts(w, new Map())).toEqual([]);
  });
});

describe('the cliff at a portal', () => {
  const build = (w: World, cuts: readonly PortalCut[]) => {
    const [cx, cz] = chunkOf(34, 35);
    return buildChunkGeometry(w, new TerrainField(w, kit), kit, cx, cz, cuts).terrain as BufferGeometry;
  };

  it('leaves out the cliff in front of the portal below its top and keeps the cliff above it', () => {
    const w = hillWorld();
    tunnel(w);
    const cut = portalCuts(w, heights).find((c) => c.mouth === Dir.W)!;
    const stepTop = (LOW + 1) * LEVEL_H;
    const without = build(w, []), withCut = build(w, [cut]);
    // Seen from the west, across the portal tile (z 35..36) and beside it.
    const below = [LOW * LEVEL_H + 0.02, 0.7, TOP - 0.02], above = [TOP + 0.02, stepTop - 0.03];
    const across = [35.05, 35.5, 35.95], beside = [34.6, 34.95, 36.05, 36.4];
    const look = (g: BufferGeometry, zs: number[], ys: number[]) => zs.flatMap((z) => ys.map((y) => covered(g, 34, 34.5, z, y)));
    expect(look(without, across, below).every(Boolean)).toBe(true);
    expect(look(withCut, across, below).some(Boolean)).toBe(false);
    // The lintel: the same step's cliff face above the opening; and the cliff beside it, whole.
    expect(look(withCut, across, above).every(Boolean)).toBe(true);
    expect(look(withCut, beside, [...below, ...above]).every(Boolean)).toBe(true);
    // The next step up is untouched.
    expect(trisIn(withCut, cut, stepTop + 0.01, HIGH * LEVEL_H)).toBe(trisIn(without, cut, stepTop + 0.01, HIGH * LEVEL_H));
  });

  it('a portal at a chunk edge is lined once, by the chunk of its tile', () => {
    const w = hillWorld(CHUNK * 2); // the hill's west edge is the first tile column of chunk 2
    const rec = new DeltaRecorder(w);
    const plan = planRoad(w, { type: 'street', from: tileIdx(CHUNK * 2 - 6, 35), to: tileIdx(CHUNK * 2 + 12, 35), mode: 'auto' });
    expect(plan.ok).toBe(true);
    commitRoad(w, rec, plan);
    const cuts = portalCuts(w, heights);
    const lining = (cx: number) => {
      const g = buildChunkGeometry(w, new TerrainField(w, kit), kit, cx, 2, cuts).terrain as BufferGeometry;
      const p = g.getAttribute('position');
      let n = 0;
      const onBack = (i: number) => Math.abs(p.getX(i) - (CHUNK * 2 + 1.01)) < 1e-4; // the back wall's plane
      for (let t = 0; t < p.count; t += 3) if (onBack(t) && onBack(t + 1) && onBack(t + 2)) n++;
      return n;
    };
    expect(lining(2)).toBe(2);
    expect(lining(1)).toBe(0);
  });

  it('lines the opening: rock walls at both sides from the cliff face back, a dark wall at the back of the tile', () => {
    const w = hillWorld();
    tunnel(w);
    const cut = portalCuts(w, heights).find((c) => c.mouth === Dir.W)!;
    const walls = portalWalls(w, cut, kit.face);
    expect(walls.map((x) => x.part).sort()).toEqual(['back', 'side', 'side']);
    const y0 = LOW * LEVEL_H - 0.03;
    const front = (y: number) => 34 + faceInset(kit.face, y, LOW * LEVEL_H, (LOW + 1) * LEVEL_H);
    const BACK = 35.01; // just behind the portal tile, so the model's own back wall draws in front
    for (const { part, pts, nx, nz } of walls) {
      const ys = pts.map((p) => p[1]), xs = pts.map((p) => p[0]), zs = pts.map((p) => p[2]);
      expect(Math.min(...ys)).toBeCloseTo(y0, 6);
      expect(Math.max(...ys)).toBeCloseTo(TOP, 6);
      if (part === 'back') {
        // Across the opening, facing out of the hill: the tunnel goes on into the dark.
        expect(xs.every((x) => x === BACK)).toBe(true);
        expect([Math.min(...zs), Math.max(...zs), nx, nz]).toEqual([34.99, 36.01, -1, 0]);
        continue;
      }
      // Just outside the portal tile's sides, facing into the opening.
      const z = zs[0];
      expect(zs.every((v) => v === z)).toBe(true);
      if (z < 35.5) expect([z, nx, nz]).toEqual([34.99, 0, 1]);
      else expect([z, nx, nz]).toEqual([36.01, 0, -1]);
      expect(Math.max(...xs)).toBe(BACK);
      // The front edge follows the cliff face (it leans back with it).
      const at = (y: number) => pts.filter((p) => Math.abs(p[1] - y) < 1e-6).map((p) => p[0]);
      expect(Math.min(...at(y0))).toBeCloseTo(front(y0), 6);
      expect(Math.min(...at(TOP))).toBeCloseTo(front(TOP), 6);
    }
    // The chunk draws them: the sides in the cliff's rock colour, the back in the tunnel's dark.
    const g = build(w, [cut]);
    const p = g.getAttribute('position'), n = g.getAttribute('normal'), c = g.getAttribute('color');
    let side = 0, back = 0;
    for (let i = 0; i < p.count; i++) {
      if (Math.abs(p.getZ(i) - 34.99) < 1e-4 && n.getZ(i) > 0.99) {
        side++;
        expect([c.getX(i), c.getY(i), c.getZ(i)]).toEqual([kit.cliff.r, kit.cliff.g, kit.cliff.b].map(Math.fround));
      }
      if (Math.abs(p.getX(i) - BACK) < 1e-4 && n.getX(i) < -0.99) {
        back++;
        expect([c.getX(i), c.getY(i), c.getZ(i)]).toEqual([kit.tunnel!.r, kit.tunnel!.g, kit.tunnel!.b].map(Math.fround));
      }
    }
    expect(side).toBe(6);
    expect(back).toBe(6);
  });
});

describe('tunnelTiles', () => {
  it('lists the tiles of tunnel pieces a delta sets or removes, and nothing for roads on the ground', () => {
    const w = hillWorld();
    const d = tunnel(w);
    const tiles = tunnelTiles(w, d).sort((a, b) => a - b);
    expect(tiles).toEqual([34, 35, 36, 37, 38, 39, 40].map((x) => tileIdx(x, 35)));
    expect(tunnelTiles(w, { roadsSet: d.roadsSet!.filter((p) => p.q === 2 * w.height[p.idx]) })).toEqual([]);
    expect(tunnelTiles(w, { roadsDel: [roadKey(tileIdx(37, 35), 2 * LOW), roadKey(tileIdx(30, 35), 2 * LOW)] })).toEqual([tileIdx(37, 35)]);
    expect(tunnelTiles(w, {})).toEqual([]);
  });
});

describe('TerrainLayer.markRoads', () => {
  it('rebuilds the chunks at a new tunnel, and the portal opening appears', () => {
    const w = hillWorld();
    const layer = new TerrainLayer(w, kit, new MeshStandardMaterial(), createSharedUniforms());
    const region = () => layer.object.children.find((m) => m.name === 'terrain-0-0') as Mesh;
    const box = { x0: 34, x1: 34.5, z0: 35, z1: 36 };
    const floor = LOW * LEVEL_H + 0.01;
    expect(trisIn(region().geometry, box, floor, TOP - 0.01)).toBeGreaterThan(0);
    const d = tunnel(w);
    layer.markRoads(d);
    expect(layer.rebuildDirty()).toBeGreaterThan(0);
    expect(trisIn(region().geometry, box, floor, TOP - 0.01)).toBe(0);
    // Ground-level roads leave the terrain alone.
    layer.markRoads({ roadsSet: d.roadsSet!.filter((p) => p.q === 2 * w.height[p.idx]) });
    expect(layer.rebuildDirty()).toBe(0);
    layer.dispose();
  });
});

describe('portalLook', () => {
  it('reads each loaded portal model\'s height; the inside of a tunnel is TUNNEL_LOOK.back once a portal model is loaded', () => {
    const geo = new BufferGeometry();
    geo.setAttribute('position', new Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3));
    geo.setAttribute('color', new Float32BufferAttribute([0.66, 0.55, 0.45, 0.04, 0.05, 0.15, 0.3, 0.3, 0.3], 3));
    const [first, ...rest] = portalModels();
    const assets = {
      has: (id: string) => id === first,
      info: (id: string) => ({ id, size: [1, 0.55, 1] }),
      geometry: () => geo,
    } as unknown as Parameters<typeof portalLook>[0];
    const look = portalLook(assets);
    expect([...look.portals]).toEqual([[first, 0.55]]);
    for (const id of rest) expect(look.portals.has(id)).toBe(false);
    expect(look.tunnel!.toArray()).toEqual([...TUNNEL_LOOK.back]);
    expect(portalLook({ ...assets, has: () => false }).tunnel).toBeUndefined();
  });
});
