// The built roads: every piece of world.roads drawn through roadPlacements (roadPlacements.ts) into
// two BatchedMeshes — flat road surfaces (receive shadows only) and props that stand up (ramps,
// decks, barriers, piers, furniture: also cast shadows). One draw call each per pass.
//
// Deltas redraw only what changed: the pieces of the delta and the pieces on the tiles around them
// (a neighbour's shape, a pier or an arrow may depend on them), plus pieces on tiles whose height,
// water or reservation changed. New pieces drop in, removed ones sink (buildAnim.ts); with nothing
// animating, update() returns at once. After a WebGL context restore three re-uploads the batches'
// geometry and textures lazily, so there is no restore hook (like NatureLayer).
import { BatchedMesh, Group, type Material, Matrix4, Quaternion, Vector3 } from 'three';
import type { AssetStore } from '../../assets/store';
import { ROAD_FURNITURE, ROAD_TILES, ROUNDABOUT_TILE, roadTileModels } from '../../content/roadTiles';
import type { WorldDelta } from '../../sim/delta';
import { forEachRoadAt } from '../../sim/roads/network';
import * as T from '../../sim/types';
import type { World } from '../../sim/world';
import type { RenderLayer } from '../renderer';
import { dropOffset, sinkOffset, staggerDelays } from './buildAnim';
import { roadPlacements, type RoadPlacement } from './roadPlacements';

const { MAP_W, MAP_H } = T;

/** Models drawn in the flat batch (no shadow casting): ground tiles of every type, the roundabout, arrows. */
export const FLAT_ROAD_MODELS: ReadonlySet<string> = new Set([
  ...Object.values(ROAD_TILES).flatMap((row) => [row.end, row.straight, row.bend, row.tee, row.cross].map((t) => t.model!)),
  ROUNDABOUT_TILE.model,
  ROAD_FURNITURE.arrow.model,
]);

interface Instance {
  mesh: BatchedMesh;
  id: number;
}
interface Drawn {
  inst: Instance[];
  pl: RoadPlacement[];
}

/** BatchedMesh pair with one geometry slot per model; placements in, instance handles out. */
export class RoadBatches {
  readonly group = new Group();
  readonly flat: BatchedMesh;
  readonly props: BatchedMesh;
  private readonly slots = new Map<string, { mesh: BatchedMesh; gid: number }>();
  private readonly m = new Matrix4();
  private readonly q = new Quaternion();
  private readonly p = new Vector3();
  private readonly s = new Vector3();
  private readonly up = new Vector3(0, 1, 0);

  constructor(assets: AssetStore, material: Material, models: readonly string[], capacity: number, flatModels: ReadonlySet<string>) {
    const make = (ids: string[], cap: number) => {
      let verts = 0, idx = 0;
      for (const id of ids) {
        const g = assets.geometry(id);
        verts += g.getAttribute('position').count;
        idx += g.getIndex()?.count ?? g.getAttribute('position').count;
      }
      const mesh = new BatchedMesh(Math.max(16, cap), Math.max(1, verts), Math.max(1, idx), material);
      for (const id of ids) this.slots.set(id, { mesh, gid: mesh.addGeometry(assets.geometry(id)) });
      return mesh;
    };
    this.flat = make(models.filter((id) => flatModels.has(id)), capacity);
    this.props = make(models.filter((id) => !flatModels.has(id)), Math.ceil(capacity / 2));
    this.flat.receiveShadow = true;
    this.props.castShadow = true;
    this.props.receiveShadow = true;
    this.flat.name = 'roads';
    this.props.name = 'road-props';
    this.group.add(this.flat, this.props);
  }

  add(pl: RoadPlacement, dy = 0): Instance {
    const slot = this.slots.get(pl.id);
    if (!slot) throw new Error(`RoadBatches: model "${pl.id}" was not declared`);
    const mesh = slot.mesh;
    if (mesh.instanceCount >= mesh.maxInstanceCount) mesh.setInstanceCount(Math.ceil(mesh.maxInstanceCount * 1.5));
    const inst = { mesh, id: mesh.addInstance(slot.gid) };
    this.place(inst, pl, dy);
    return inst;
  }

  place(inst: Instance, pl: RoadPlacement, dy: number): void {
    this.q.setFromAxisAngle(this.up, pl.rotY);
    this.p.set(pl.x, pl.y + dy, pl.z);
    this.s.set(pl.scale, pl.scale * (pl.sy ?? 1), pl.scale);
    inst.mesh.setMatrixAt(inst.id, this.m.compose(this.p, this.q, this.s));
  }

  remove(inst: Instance): void {
    inst.mesh.deleteInstance(inst.id);
  }

  dispose(): void {
    this.flat.dispose();
    this.props.dispose();
  }
}

export class RoadLayer implements RenderLayer {
  private readonly batches: RoadBatches;
  private readonly drawn = new Map<number, Drawn>();
  /** Dropping pieces: key → start time on the animation clock. */
  private readonly drops = new Map<number, number>();
  private sinks: (Drawn & { start: number })[] = [];
  /** Animation clock (ms) and the clock time of the last delta. */
  private clock = 0;
  private lastDelta = 0;
  private frozen = false;
  /** Test hook: called once per redrawn key. */
  onRedraw: ((key: number) => void) | null = null;

  get object(): Group {
    return this.batches.group;
  }

  constructor(private readonly world: World, assets: AssetStore, material: Material) {
    this.batches = new RoadBatches(assets, material, roadTileModels(), Math.ceil(world.roads.size * 1.4) + 256, FLAT_ROAD_MODELS);
    for (const key of world.roads.keys()) this.redraw(key);
  }

  /** Whether anything is moving (update() does work only then). */
  get animating(): boolean {
    return this.drops.size > 0 || this.sinks.length > 0;
  }

  applyDelta(d: WorldDelta): void {
    const tiles = new Set<number>();
    const added: number[] = [];
    if (d.roadsDel)
      for (const k of d.roadsDel) {
        tiles.add(k % 65536);
        const e = this.drawn.get(k);
        if (!e) continue;
        this.drawn.delete(k);
        this.drops.delete(k);
        this.sinks.push({ ...e, start: this.clock });
      }
    if (d.roadsSet)
      for (const p of d.roadsSet) {
        const k = T.roadKey(p.idx, p.q);
        tiles.add(p.idx);
        if (!this.drawn.has(k)) added.push(k);
      }
    if (d.layers)
      for (const l of d.layers)
        if (l.name === 'height' || l.name === 'water' || l.name === 'reserved') for (const i of l.idx) tiles.add(i);
    if (!tiles.size) return;

    this.lastDelta = this.clock;
    if (added.length) {
      const delays = staggerDelays(added.map((k) => [T.tileX(k % 65536), T.tileZ(k % 65536)] as [number, number]));
      added.forEach((k, i) => this.drops.set(k, this.clock + delays[i]));
    }
    const keys = new Set<number>();
    for (const i of tiles) {
      const x = T.tileX(i), z = T.tileZ(i);
      for (let dz = -1; dz <= 1; dz++)
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx, nz = z + dz;
          if (nx < 0 || nz < 0 || nx >= MAP_W || nz >= MAP_H) continue;
          forEachRoadAt(this.world, T.tileIdx(nx, nz), (_p, key) => keys.add(key));
        }
    }
    for (const k of keys) this.redraw(k);
  }

  /** Re-places the instances of `key` from the world (removes them if the piece is gone). */
  private redraw(key: number): void {
    this.onRedraw?.(key);
    const old = this.drawn.get(key);
    if (old) for (const inst of old.inst) this.batches.remove(inst);
    this.drawn.delete(key);
    if (!this.world.roads.has(key)) return;
    const pl: RoadPlacement[] = [];
    roadPlacements(this.world, key, pl);
    const start = this.drops.get(key);
    const dy = start === undefined ? 0 : dropOffset(this.clock - start);
    this.drawn.set(key, { pl, inst: pl.map((p) => this.batches.add(p, dy)) });
  }

  update(dt: number): void {
    if (!this.animating) return;
    if (!this.frozen) this.clock += dt * 1000;
    this.step();
  }

  /** Freezes the build animation `ms` after the last delta (for screenshots). */
  pauseAt(ms: number): void {
    this.frozen = true;
    this.clock = this.lastDelta + ms;
    this.step();
  }

  private step(): void {
    for (const [key, start] of this.drops) {
      const e = this.drawn.get(key);
      const dy = dropOffset(this.clock - start);
      if (e) e.pl.forEach((p, i) => this.batches.place(e.inst[i], p, dy));
      if (dy === 0 && this.clock - start >= 0) this.drops.delete(key);
    }
    if (!this.sinks.length) return;
    const keep: typeof this.sinks = [];
    for (const s of this.sinks) {
      const dy = sinkOffset(this.clock - s.start);
      if (dy === null) for (const inst of s.inst) this.batches.remove(inst);
      else {
        s.pl.forEach((p, i) => this.batches.place(s.inst[i], p, dy));
        keep.push(s);
      }
    }
    this.sinks = keep;
  }

  dispose(): void {
    this.batches.dispose();
  }
}
