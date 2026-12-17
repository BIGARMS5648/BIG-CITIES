// The road tile table is derived from the baked models, not eyeballed: these tests read each model's
// geometry from public/assets/models/<kit>.glb, measure which tile sides its carriageway reaches
// (or which edge of a ramp is high, where a tunnel mouth opens, which way a sign faces) and check
// that the table's turn brings the model onto the canonical layout of src/sim/roads/shape.ts.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import type { Document } from '@gltf-transform/core';
import { createIO } from '../../tools/assets/lib/glbio.mjs';
import type { RoadShapeName } from '../sim/roads/shape';
import type { RoadTypeId } from '../sim/types';
import { ROADS } from './roads';
import { GHOST_TILE_MODEL, ROAD_FURNITURE, ROAD_MODEL_CROPS, ROAD_SHAPES, ROAD_TILES, ROUNDABOUT_TILE, roadTileModels } from './roadTiles';

const ROOT = resolve(__dirname, '../..');
const manifest = JSON.parse(readFileSync(resolve(ROOT, 'public/assets/manifest.json'), 'utf8')) as {
  kits: Record<string, { file: string; models: { id: string }[] }>;
};
const MODEL_IDS = new Set(Object.values(manifest.kits).flatMap((k) => k.models.map((m) => m.id)));

// --- Baked geometry -------------------------------------------------------------------------------

interface Geo {
  /** x, y, z per vertex. */
  pos: number[][];
  /** Linear RGB per vertex. */
  col: number[][];
  nor: number[][];
  idx: number[];
}

const docs = new Map<string, Document>();
const geos = new Map<string, Geo>();

async function loadKits(kits: string[]): Promise<void> {
  const io = await createIO();
  for (const kit of kits) docs.set(kit, await io.read(resolve(ROOT, 'public/assets', manifest.kits[kit].file)));
}

function geo(id: string): Geo {
  let g = geos.get(id);
  if (g) return g;
  const [kit, name] = id.split('/');
  const mesh = docs.get(kit)!.getRoot().listMeshes().find((m) => m.getName() === name);
  if (!mesh) throw new Error(`no mesh ${id}`);
  const prim = mesh.listPrimitives()[0];
  const read = (sem: string) => {
    const a = prim.getAttribute(sem)!;
    const out: number[][] = [];
    for (let i = 0; i < a.getCount(); i++) out.push(a.getElement(i, []) as number[]);
    return out;
  };
  g = { pos: read('POSITION'), col: read('COLOR_0'), nor: read('NORMAL'), idx: Array.from(prim.getIndices()!.getArray()!) };
  geos.set(id, g);
  return g;
}

/** Turns a point `k` quarter turns clockwise seen from above (north = −Z up): N → E → S → W. */
function turn([x, y, z]: number[], k: number): number[] {
  let p = [x, y, z];
  for (let i = 0; i < (k & 3); i++) p = [-p[2], p[1], p[0]];
  return p;
}

/** Highest surface of the (turned) model straight above (x, z); −Infinity where there is none. */
const top = (g: Geo, x: number, z: number, k = 0) => surface(g, x, z, k, Math.max, -Infinity);
/** Lowest surface of the (turned) model at (x, z); +Infinity where there is none. */
const bottom = (g: Geo, x: number, z: number, k = 0) => surface(g, x, z, k, Math.min, Infinity);

function surface(g: Geo, x: number, z: number, k: number, pick: (a: number, b: number) => number, none: number): number {
  let best = none;
  // Query the model as authored at the point turned back by k.
  [x, , z] = turn([x, 0, z], 4 - (k & 3));
  const P = g.pos;
  for (let t = 0; t < g.idx.length; t += 3) {
    const a = P[g.idx[t]], b = P[g.idx[t + 1]], c = P[g.idx[t + 2]];
    const d = (b[2] - c[2]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[2] - c[2]);
    if (Math.abs(d) < 1e-9) continue;
    const l1 = ((b[2] - c[2]) * (x - c[0]) + (c[0] - b[0]) * (z - c[2])) / d;
    const l2 = ((c[2] - a[2]) * (x - c[0]) + (a[0] - c[0]) * (z - c[2])) / d;
    const l3 = 1 - l1 - l2;
    if (l1 < -1e-6 || l2 < -1e-6 || l3 < -1e-6) continue;
    best = pick(best, l1 * a[1] + l2 * b[1] + l3 * c[1]);
  }
  return best;
}

const SDX = [0, 1, 0, -1], SDZ = [-1, 0, 1, 0];
/** Surface height just inside the middle of each side (N, E, S, W) of a tile of half-size `half`. */
const sideMids = (g: Geo, half = 0.5, k = 0) => [0, 1, 2, 3].map((s) => top(g, SDX[s] * (half - 0.02), SDZ[s] * (half - 0.02), k));

function maxTop(g: Geo): number {
  return Math.max(...g.pos.map((p) => p[1]));
}

/** Sides whose middle is carriageway: below the kerb (the model's top) and not empty. */
function openMask(g: Geo, half = 0.5, k = 0): number {
  const hi = maxTop(g);
  return sideMids(g, half, k).reduce((m, h, s) => (Number.isFinite(h) && h < hi - 0.005 ? m | (1 << s) : m), 0);
}

const argMax = (a: number[]) => a.indexOf(Math.max(...a));
const argMin = (a: number[]) => a.indexOf(Math.min(...a.map((v) => (Number.isFinite(v) ? v : Infinity))));

/** The canonical layout of each shape (src/sim/roads/shape.ts): connected sides, or the side that is special. */
const CANONICAL: Record<RoadShapeName, { mask?: number; high?: number; mouth?: number }> = {
  end: { mask: 0b0001 }, straight: { mask: 0b0101 }, bend: { mask: 0b0011 }, tee: { mask: 0b1110 }, cross: { mask: 0b1111 },
  bridge: { mask: 0b0101 }, ramp1: { high: 0 }, ramp2: { high: 0 }, 'tunnel-portal': { mouth: 0 }, tunnel: {},
};

/** Every turn 0..3 under which the model matches the canonical layout of `shape`. */
function derivedTurns(model: string, shape: RoadShapeName): number[] {
  const g = geo(model);
  const c = CANONICAL[shape];
  const ok: number[] = [];
  for (let k = 0; k < 4; k++) {
    if (c.mask !== undefined && openMask(g, 0.5, k) === c.mask) ok.push(k);
    if (c.high !== undefined) {
      const mids = sideMids(g, 0.5, k);
      if (argMax(mids) === c.high && argMin(mids) === (c.high + 2) % 4) ok.push(k);
    }
    if (c.mouth !== undefined && argMin(sideMids(g, 0.5, k)) === c.mouth) ok.push(k);
  }
  return ok;
}

/**
 * Whether an overlay (barrier) turned by `k` stands on the kerb of the base model turned by `baseK`:
 * on a 0.02 grid inside the tile, no overlay stands above carriageway, and the overlay's underside
 * is never buried deep below the base's surface (a barrier turned against the slope of a ramp is;
 * standing in the kerb's 0.02 is how the kit authored it).
 * Carriageway lies one kerb step (0.01) below the kerb: the highest point of the tile, or on a ramp
 * the highest point of its cross-section (after its turn a ramp runs N–S). The ground plate outside
 * a curved kerb (y = 0) is fine to stand on.
 */
function overlayClear(overlay: string, k: number, base: string, baseK: number, ramp: boolean): boolean {
  const o = geo(overlay), b = geo(base);
  const STEP = 0.02, LO = -0.49, HI = 0.49;
  let tileKerb = -Infinity;
  if (!ramp) for (let z = LO; z < HI; z += STEP) for (let x = LO; x < HI; x += STEP) tileKerb = Math.max(tileKerb, top(b, x, z, baseK));
  for (let z = LO; z < HI; z += STEP) {
    let kerb = tileKerb;
    if (ramp) for (let x = LO; x < HI; x += STEP) kerb = Math.max(kerb, top(b, x, z, baseK));
    for (let x = LO; x < HI; x += STEP) {
      if (!Number.isFinite(top(o, x, z, k))) continue;
      const h = top(b, x, z, baseK);
      if (h < kerb - 0.005 && h > kerb - 0.015) return false;
      if (bottom(o, x, z, k) < h - 0.05) return false;
    }
  }
  return true;
}

// --- Tests ----------------------------------------------------------------------------------------

const TYPES = Object.keys(ROADS) as RoadTypeId[];

describe('ROAD_TILES table', () => {
  it('has an entry for every road type and every shape roadShape can return', () => {
    expect(Object.keys(ROAD_TILES).sort()).toEqual([...TYPES].sort());
    for (const type of TYPES) expect(Object.keys(ROAD_TILES[type]).sort()).toEqual([...ROAD_SHAPES].sort());
  });

  it('draws nothing only inside a tunnel', () => {
    for (const type of TYPES)
      for (const shape of ROAD_SHAPES) expect(ROAD_TILES[type][shape].model === null, `${type}.${shape}`).toBe(shape === 'tunnel');
  });

  it('names only models that exist in the manifest (tiles, extras, roundabout, furniture)', () => {
    const ids = roadTileModels();
    expect(ids.length).toBeGreaterThan(20);
    for (const id of ids) expect(MODEL_IDS.has(id), id).toBe(true);
    for (const f of Object.values(ROAD_FURNITURE)) expect(ids).toContain(f.model);
    expect(ids).toContain(ROUNDABOUT_TILE.model);
    // The preview slab exists but is not a built-road model (the road batches would carry it unused).
    expect(MODEL_IDS.has(GHOST_TILE_MODEL)).toBe(true);
    expect(ids).not.toContain(GHOST_TILE_MODEL);
  });
});

describe('ROAD_TILES turns (derived from the baked models)', () => {
  beforeAll(async () => {
    await loadKits([...new Set(roadTileModels().map((id) => id.slice(0, id.indexOf('/'))))]);
  }, 60_000);

  it('turns every tile model onto its canonical shape (carriageway sides, high ramp edge, tunnel mouth)', () => {
    const table: string[] = [];
    for (const type of TYPES)
      for (const shape of ROAD_SHAPES) {
        const t = ROAD_TILES[type][shape];
        if (!t.model) continue;
        const ok = derivedTurns(t.model, shape);
        table.push(`${type}.${shape} ${t.model} → ${ok.join('|')}`);
        expect(ok, `${type}.${shape} (${t.model}) fits turns ${ok.join(',')}`).toContain(t.rot);
      }
    expect(table.length).toBe(TYPES.length * (ROAD_SHAPES.length - 1));
  });

  it('turns every extra (highway barrier) so that it stands on the kerb, never on the carriageway', () => {
    let checked = 0;
    for (const type of TYPES)
      for (const shape of ROAD_SHAPES) {
        const t = ROAD_TILES[type][shape];
        for (const e of t.extras ?? []) {
          const passing = [0, 1, 2, 3].filter((k) => overlayClear(e.model, k, t.model!, t.rot, shape === 'ramp1' || shape === 'ramp2'));
          expect(passing, `${type}.${shape} ${e.model}: turns that stand on the kerb`).toContain(e.rot);
          checked++;
        }
      }
    expect(checked).toBeGreaterThan(0);
  });

  it('turns the 3×3 roundabout so that an arm meets the middle of each outer side', () => {
    const g = geo(ROUNDABOUT_TILE.model);
    expect(openMask(g, 1.5, ROUNDABOUT_TILE.rot)).toBe(0b1111);
  });

  it('knows which way each piece of furniture faces as authored', () => {
    // Faces: the normal of the most saturated (signal lamps, stop sign) vertices; the light's arm.
    const facing = (id: string): number => {
      const g = geo(id);
      const sat = (c: number[]) => Math.max(...c) - Math.min(...c);
      const best = Math.max(...g.col.map(sat));
      let nx = 0, nz = 0;
      g.col.forEach((c, i) => {
        if (sat(c) > best * 0.7) {
          nx += g.nor[i][0];
          nz += g.nor[i][2];
        }
      });
      return Math.abs(nx) > Math.abs(nz) ? (nx > 0 ? 1 : 3) : nz > 0 ? 2 : 0;
    };
    expect(facing(ROAD_FURNITURE.signal.model)).toBe(ROAD_FURNITURE.signal.faces);
    expect(facing(ROAD_FURNITURE.stop.model)).toBe(ROAD_FURNITURE.stop.faces);
    // The street light's arm: where its highest vertices lean from the pole.
    const light = geo(ROAD_FURNITURE.light.model);
    const hi = maxTop(light);
    const arm = light.pos.filter((p) => p[1] > hi - 0.03);
    const ax = arm.reduce((s, p) => s + p[0], 0) / arm.length, az = arm.reduce((s, p) => s + p[2], 0) / arm.length;
    const armSide = Math.abs(ax) > Math.abs(az) ? (ax > 0 ? 1 : 3) : az > 0 ? 2 : 0;
    expect(armSide).toBe(ROAD_FURNITURE.light.faces);
    // The one-way arrow: its tip is the on-axis vertex farthest from the origin.
    const onAxis = geo(ROAD_FURNITURE.arrow.model).pos.filter((p) => Math.min(Math.abs(p[0]), Math.abs(p[2])) < 1e-4);
    const reach = (p: number[]) => Math.max(Math.abs(p[0]), Math.abs(p[2]));
    const tip = onAxis.reduce((a, b) => (reach(b) > reach(a) ? b : a));
    expect(reach(tip)).toBeGreaterThan(0.1);
    const tipSide = Math.abs(tip[0]) > Math.abs(tip[2]) ? (tip[0] > 0 ? 1 : 3) : tip[2] > 0 ? 2 : 0;
    expect(tipSide).toBe(ROAD_FURNITURE.arrow.faces);
  });
});

describe('ROAD_MODEL_CROPS (derived from the baked models)', () => {
  beforeAll(async () => {
    await loadKits([...new Set(Object.keys(ROAD_MODEL_CROPS).map((id) => id.slice(0, id.indexOf('/'))))]);
  }, 60_000);

  const tris = (g: Geo) => {
    const out: number[][][] = [];
    for (let t = 0; t < g.idx.length; t += 3) out.push([0, 1, 2].map((k) => g.pos[g.idx[t + k]]));
    return out;
  };
  const yMax = (t: number[][]) => Math.max(...t.map((p) => p[1]));

  it('road-bridge: the crop is exactly its ground-level road (an underpass across the tile), and nothing of the frame or deck', () => {
    const id = ROAD_TILES.street.bridge.model!;
    const below = ROAD_MODEL_CROPS[id]?.below;
    expect(below).toBeDefined();
    const all = tris(geo(id));
    const dropped = all.filter((t) => yMax(t) < below!);
    const kept = all.filter((t) => yMax(t) >= below!);
    // What goes is a full road surface lying on the model's origin: it spans the tile from side to side.
    expect(dropped.length).toBeGreaterThan(10);
    const xs = dropped.flat().map((p) => p[0]), zs = dropped.flat().map((p) => p[2]);
    expect(Math.min(...xs)).toBeCloseTo(-0.5, 2);
    expect(Math.max(...xs)).toBeCloseTo(0.5, 2);
    expect(Math.max(...zs) - Math.min(...zs)).toBeGreaterThan(0.75);
    // What stays starts at the pillar feet just above that floor and reaches the deck (carriageway BRIDGE_SURFACE).
    const keptMinY = Math.min(...kept.flat().map((p) => p[1]));
    expect(keptMinY).toBeGreaterThan(below! - 0.005);
    expect(keptMinY).toBeLessThan(0.15);
    expect(Math.max(...kept.map(yMax))).toBeGreaterThan(ROAD_TILES.street.bridge.surface!);
  });
});
