// Growth: the city part of Sim.stepCity, and the bookkeeping that keeps it cheap.
//
// - CityRecorder: the Sim's DeltaRecorder, which also notes what each write touched (tiles,
//   road tiles, building ids, parcels) and keeps a road-piece count per tile.
// - Frontier: the set of open frontage tiles (tiles where some lot can start, see hasLot), kept
//   incrementally: changed tiles and their neighbours within MAX_LOT_SPAN are re-evaluated.
//   rescan() rebuilds it from scratch (on load) and gives the identical set.
// - City: runs a growth step every CITY_INTERVAL ticks (construction, the daily checks spread over
//   the day, new buildings per zone kind) and `flush()`es edits: frontier update, timer sync and
//   the building hook (CityHost.onBuildingsChanged: the population follows capacities) after any
//   building change, and the road-access hook (CityHost.onRoadsChanged) after any road change.
import { DeltaRecorder, type FittedStep, type WorldDelta } from '../delta';
import type { SimEvent } from '../protocol';
import type { Clock } from '../clock';
import type { World } from '../world';
import { Rng } from '../rng';
import * as T from '../types';
import { PARCEL, PARCELS_PER_SIDE, Zone, roadKey, tileIdx, tileX, tileZ, type Building, type LayerName, type RoadPiece, type TileIndex } from '../types';
import { MAX_LOT_SPAN } from '../../content/buildings';
import { GROWTH, KIND_OF_ZONE, LEVEL_UP, LOCKED_ZONES, ZONE_KINDS, type ZoneKind } from '../../content/zones';
import type { CityEnv } from './env';
import {
  BuildingSchedule, CITY_INTERVAL, CityState, STEPS_PER_DAY, advanceConstruction, checkAccess, dailyCheck, defOf, startBuilding,
  type CityCtx, type CitySave,
} from './buildings';
import { hasLot, lotCandidates } from './lots';

const { DX, DZ, MAP_H, MAP_W } = T;
const N = MAP_W * MAP_H;
const ZONE_COUNT = Zone.Office + 1;

export { CITY_INTERVAL, STEPS_PER_DAY };

/** Layers whose change can open or close a lot. */
const LOT_LAYERS: ReadonlySet<LayerName> = new Set(['height', 'water', 'zone', 'reserved', 'buildingAt']);
/** Layers a lot rule reads on every lot tile (an undo may not change them under a building). */
const LOT_RULE_LAYERS: ReadonlySet<LayerName> = new Set(['height', 'water', 'zone', 'reserved']);

/** Whether `d` writes zones and nothing else (a zone paint or its inverse). */
function zoneOnly(d: WorldDelta): boolean {
  if (d.roadsSet?.length || d.roadsDel?.length || d.buildingsSet?.length || d.buildingsDel?.length || d.owned) return false;
  return !!d.layers?.length && d.layers.every((l) => l.name === 'zone');
}

/** What a batch of writes touched. Tile lists are unique; road tiles are also in `tiles`. */
export interface CityChanges { tiles: TileIndex[]; roadTiles: TileIndex[]; buildings: number[]; parcels: number[] }

/** The Sim's recorder: a DeltaRecorder that also notes what changed, for the city. */
export class CityRecorder extends DeltaRecorder {
  /** Road pieces per tile (any q). */
  readonly roadCount = new Uint8Array(N);
  private tiles: TileIndex[] = [];
  private roadTiles: TileIndex[] = [];
  private tileMark = new Uint8Array(N);
  private buildingIds = new Set<number>();
  private parcels = new Set<number>();

  constructor(private readonly world: World) {
    super(world);
    this.recount();
  }

  override setLayer(name: LayerName, idx: number, val: number): void {
    if (LOT_LAYERS.has(name) && this.world.layer(name)[idx] !== val) this.markTile(idx, false);
    super.setLayer(name, idx, val);
  }

  override setRoad(p: RoadPiece): void {
    if (!this.world.roads.has(roadKey(p.idx, p.q))) this.roadCount[p.idx]++;
    this.markTile(p.idx, true);
    super.setRoad(p);
  }

  override delRoad(key: number): void {
    const p = this.world.roads.get(key);
    if (p) { this.roadCount[p.idx]--; this.markTile(p.idx, true); }
    super.delRoad(key);
  }

  override setBuilding(b: Building): void {
    this.buildingIds.add(b.id);
    super.setBuilding(b);
  }

  override delBuilding(id: number): void {
    this.buildingIds.add(id);
    super.delBuilding(id);
  }

  override setOwned(parcel: number, owned: boolean): void {
    if (this.world.owned[parcel] !== (owned ? 1 : 0)) this.parcels.add(parcel);
    super.setOwned(parcel, owned);
  }

  /**
   * Buildings grow outside the undo history, so an undo/redo step may meet a building on a tile
   * it writes. A zone paint (an entry that writes nothing but zones) leaves those tiles as they
   * are and changes the rest; it does not fit only when no tile is left. Any other entry fits
   * whole or not at all (see `fits`).
   */
  override fit(write: WorldDelta, check: WorldDelta): FittedStep | null {
    if (!zoneOnly(write) || !zoneOnly(check)) return this.fits(write) ? { write, check, skipped: 0 } : null;
    const w = this.world;
    let skipped = 0, left = 0;
    const trim = (d: WorldDelta, count: boolean): WorldDelta => ({
      layers: d.layers!.map((l) => {
        const keep: number[] = [];
        for (let k = 0; k < l.idx.length; k++) {
          const i = l.idx[k];
          if (w.buildingAt[i] === 0) keep.push(k);
          else if (count && w.zone[i] !== l.val[k]) skipped++;
        }
        if (count) left += keep.length;
        return { name: l.name, idx: Uint32Array.from(keep, (k) => l.idx[k]), val: Int32Array.from(keep, (k) => l.val[k]) };
      }),
    });
    const fittedWrite = trim(write, true), fittedCheck = trim(check, false);
    return left ? { write: fittedWrite, check: fittedCheck, skipped } : null;
  }

  /**
   * Whether an entry may write `d` whole: not when it would put a road piece, another height,
   * water, reservation or zone onto a tile holding a building whose `buildingAt` it does not
   * write itself, or take that tile's parcel out of ownership (anything the lot rules forbid).
   */
  fits(d: WorldDelta): boolean {
    const w = this.world;
    const own = new Set<number>(); // tiles whose buildingAt the entry writes itself
    for (const l of d.layers ?? []) if (l.name === 'buildingAt') for (const i of l.idx) own.add(i);
    const foreign = (i: number) => w.buildingAt[i] !== 0 && !own.has(i);
    if (d.roadsSet?.some((p) => foreign(p.idx))) return false;
    for (const l of d.layers ?? []) {
      if (!LOT_RULE_LAYERS.has(l.name)) continue;
      const arr = w.layer(l.name);
      for (let k = 0; k < l.idx.length; k++) if (arr[l.idx[k]] !== l.val[k] && foreign(l.idx[k])) return false;
    }
    if (d.owned) {
      for (let p = 0; p < d.owned.length; p++) {
        if (d.owned[p] || !w.owned[p]) continue;
        const px = (p % PARCELS_PER_SIDE) * PARCEL, pz = Math.floor(p / PARCELS_PER_SIDE) * PARCEL;
        for (let z = pz; z < pz + PARCEL; z++) for (let x = px; x < px + PARCEL; x++) if (foreign(tileIdx(x, z))) return false;
      }
    }
    return true;
  }

  /** Rebuilds roadCount from the world and forgets pending changes (after a load or a new world). */
  recount(): void {
    this.roadCount.fill(0);
    for (const p of this.world.roads.values()) this.roadCount[p.idx]++;
    this.takeChanges();
  }

  /** What changed since the last call (or null), then forgets it. */
  takeChanges(): CityChanges | null {
    if (!this.tiles.length && !this.buildingIds.size && !this.parcels.size) return null;
    const c: CityChanges = { tiles: this.tiles, roadTiles: this.roadTiles, buildings: [...this.buildingIds], parcels: [...this.parcels] };
    for (const i of c.tiles) this.tileMark[i] = 0;
    this.tiles = []; this.roadTiles = [];
    this.buildingIds.clear(); this.parcels.clear();
    return c;
  }

  private markTile(idx: TileIndex, road: boolean): void {
    const m = this.tileMark[idx];
    if (m === 0) this.tiles.push(idx);
    if (road && (m & 2) === 0) this.roadTiles.push(idx);
    this.tileMark[idx] = m | 1 | (road ? 2 : 0);
  }
}

/** The open frontage tiles: `open[i]` is the zone a lot can start with at `i`, 0 when none can. */
export class Frontier {
  readonly open = new Uint8Array(N);
  /** Open tiles per (zone, row): rowCount[zone * MAP_H + z]. */
  private rowCount = new Uint16Array(ZONE_COUNT * MAP_H);
  private mark = new Uint8Array(N);
  private queue: TileIndex[] = [];

  constructor(private readonly w: World, private readonly roads: Uint8Array) {}

  /** Re-evaluates every tile. */
  rescan(): void {
    this.open.fill(0);
    this.rowCount.fill(0);
    for (let i = 0; i < N; i++) this.set(i);
  }

  /** Queues `idx` and every tile within MAX_LOT_SPAN of it (Chebyshev) for re-evaluation. */
  touch(idx: TileIndex): void {
    const x = tileX(idx), z = tileZ(idx), r = MAX_LOT_SPAN;
    const z0 = Math.max(0, z - r), z1 = Math.min(MAP_H - 1, z + r), x0 = Math.max(0, x - r), x1 = Math.min(MAP_W - 1, x + r);
    for (let tz = z0; tz <= z1; tz++) {
      for (let tx = x0; tx <= x1; tx++) {
        const i = tz * MAP_W + tx;
        if (this.mark[i]) continue;
        this.mark[i] = 1;
        this.queue.push(i);
      }
    }
  }

  /** Re-evaluates the queued tiles. */
  flush(): void {
    for (const i of this.queue) { this.mark[i] = 0; this.set(i); }
    this.queue.length = 0;
  }

  /**
   * The first open tile at or after `from` (tile index order, wrapping) whose zone is in
   * `zones`, or -1. Rows without such tiles are skipped by their counts.
   */
  next(from: TileIndex, zones: readonly Zone[]): TileIndex {
    if (!zones.length) return -1;
    const rc = this.rowCount, open = this.open;
    const row0 = tileZ(from), x0 = tileX(from);
    for (let k = 0; k <= MAP_H; k++) {
      const z = (row0 + k) % MAP_H;
      let n = 0;
      for (const zone of zones) n += rc[zone * MAP_H + z];
      if (n === 0) continue;
      const xs = k === 0 ? x0 : 0, xe = k === MAP_H ? x0 : MAP_W;
      for (let x = xs; x < xe; x++) {
        const o = open[z * MAP_W + x];
        if (o !== 0 && zones.includes(o)) return z * MAP_W + x;
      }
    }
    return -1;
  }

  /** Re-evaluates one tile now. */
  refresh(i: TileIndex): void {
    this.set(i);
  }

  private set(i: TileIndex): void {
    const now = hasLot(this.w, i, this.roads) ? this.w.zone[i] : 0;
    const was = this.open[i];
    if (now === was) return;
    const z = tileZ(i);
    if (was) this.rowCount[was * MAP_H + z]--;
    if (now) this.rowCount[now * MAP_H + z]++;
    this.open[i] = now;
  }
}

/** What the city needs from the Sim. */
export interface CityHost {
  readonly world: World;
  readonly rec: CityRecorder;
  readonly clock: Clock;
  readonly env: CityEnv;
  emit(e: SimEvent): void;
  /** The hook after any road change (tiles ascending); the Sim runs the access check here. */
  onRoadsChanged(tiles: readonly TileIndex[]): void;
  /** The hook after buildings were added, changed or removed (ids, any order); must not write to the world. */
  onBuildingsChanged(ids: readonly number[]): void;
}

/** Zones of each kind in ZONE_KINDS order. */
const ZONES_OF_KIND: readonly Zone[][] = ZONE_KINDS.map((k) => [1, 2, 3, 4, 5, 6].filter((z) => KIND_OF_ZONE[z] === k) as Zone[]);

export class City implements CityCtx {
  readonly state: CityState;
  readonly frontier: Frontier;
  private readonly schedule = new BuildingSchedule();

  constructor(private readonly host: CityHost, init: CitySave | Rng) {
    this.state = init instanceof Rng ? new CityState(init) : CityState.from(init);
    this.frontier = new Frontier(host.world, host.rec.roadCount);
    this.rebuild();
  }

  get world(): World { return this.host.world; }
  get rec(): CityRecorder { return this.host.rec; }
  get env(): CityEnv { return this.host.env; }
  get tick(): number { return this.host.clock.tick; }
  emit(e: SimEvent): void { this.host.emit(e); }

  /** Rebuilds everything derived from the world (road counts, frontier, missing timers). */
  rebuild(): void {
    this.rec.recount();
    this.frontier.rescan();
    this.state.sync(this.world, this.world.buildings.keys(), this.tick);
    this.schedule.rebuild(this.world, this.state.lives, this.tick);
  }

  /**
   * Processes the writes since the last flush: re-evaluates the frontier around changed tiles,
   * syncs timers with added/removed buildings, then calls the building hook for changed buildings
   * and the road hook for changed road tiles.
   * Commands call it after their edit (inside the undo capture, so consequences undo with it).
   */
  flush(): void {
    for (let c = this.rec.takeChanges(); c; c = this.rec.takeChanges()) {
      for (const i of c.tiles) this.frontier.touch(i);
      for (const p of c.parcels) {
        const px = (p % PARCELS_PER_SIDE) * PARCEL, pz = Math.floor(p / PARCELS_PER_SIDE) * PARCEL;
        for (let z = pz; z < pz + PARCEL; z++) for (let x = px; x < px + PARCEL; x++) this.frontier.touch(tileIdx(x, z));
      }
      this.frontier.flush();
      this.state.sync(this.world, c.buildings, this.tick);
      for (const id of c.buildings) this.schedule.update(this.world, this.state.lives, id, this.tick);
      if (c.buildings.length) this.host.onBuildingsChanged(c.buildings);
      if (c.roadTiles.length) this.host.onRoadsChanged([...c.roadTiles].sort((a, b) => a - b));
    }
  }

  /**
   * The access check for buildings on or beside `tiles` (see checkAccess in buildings.ts).
   * Notifies once when buildings were abandoned for it, and once when facilities lost their road.
   */
  checkAccess(tiles: readonly TileIndex[]): void {
    const ids = new Set<number>();
    const w = this.world;
    for (const t of tiles) {
      const x = tileX(t), z = tileZ(t);
      if (w.buildingAt[t]) ids.add(w.buildingAt[t]);
      for (let d = 0; d < 4; d++) {
        const nx = x + DX[d], nz = z + DZ[d];
        if (nx < 0 || nz < 0 || nx >= MAP_W || nz >= MAP_H) continue;
        const id = w.buildingAt[tileIdx(nx, nz)];
        if (id) ids.add(id);
      }
    }
    const { abandoned, unlinked } = checkAccess(this, [...ids].sort((a, b) => a - b));
    if (abandoned.length) this.emit({ t: 'notify', key: 'notify.city.noRoadAccess', params: { n: abandoned.length }, level: 'warn' });
    if (unlinked.length) {
      const f = w.buildings.get(unlinked[0])!;
      this.emit({ t: 'notify', key: 'notify.facility.noRoad', params: { n: unlinked.length }, level: 'warn', x: f.x, z: f.z });
    }
  }

  /** One growth step (every CITY_INTERVAL ticks). */
  step(): void {
    this.flush();
    const { world, state, tick } = this;
    const phase = Math.floor(tick / CITY_INTERVAL) % STEPS_PER_DAY;
    if (phase === 0) state.levelUps = Math.ceil(LEVEL_UP.maxSharePerDay * state.lives.size); // zone buildings only
    for (const id of this.schedule.takeDue(tick)) {
      const b = world.buildings.get(id), life = state.lives.get(id);
      if (b?.state !== 'building' || !life) continue;
      advanceConstruction(this, b, life);
      if (world.buildings.get(id)?.state === 'building') this.schedule.scheduleConstruction(life, tick);
    }
    for (const id of [...this.schedule.dailyAt(tick)]) {
      const b = world.buildings.get(id), life = state.lives.get(id);
      if (b && life) dailyCheck(this, b, life);
    }
    this.flush();
    for (let k = 0; k < ZONE_KINDS.length; k++) this.startKind(k, ZONE_KINDS[k]);
  }

  /** Starts up to ceil(demand × GROWTH.startsPerDemand) buildings of one kind. */
  private startKind(k: number, kind: ZoneKind): void {
    const { env, state, frontier } = this;
    const demand = env.demand(kind);
    if (!(demand > GROWTH.minDemand)) return;
    const unlocked = env.highDensityUnlocked(kind);
    const zones = ZONES_OF_KIND[k].filter((z) => unlocked || !LOCKED_ZONES.includes(z));
    const starts = Math.ceil(demand * GROWTH.startsPerDemand);
    for (let s = 0; s < starts; s++) {
      const t = frontier.next(state.cursors[k], zones);
      if (t < 0) return;
      const lots = lotCandidates(this.world, t, this.rec.roadCount);
      if (!lots.length) {
        // The frontier is out of date here (a bug; the tests' invariant checker compares it with a
        // full rescan). In the running game, re-evaluate the tile and go on rather than stop the sim.
        frontier.refresh(t);
        continue;
      }
      const pick = lots.length === 1 || state.rng.next() < GROWTH.largestLotChance ? 0 : 1 + state.rng.int(lots.length - 1);
      startBuilding(this, lots[pick]);
      state.cursors[k] = (t + GROWTH.cursorStride) % N;
      this.flush();
    }
  }
}
