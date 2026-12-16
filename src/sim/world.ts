import { generate, type MapPresetId } from './mapgen/generate';
import { PRESET_IDS } from './mapgen/presets';
import {
  Dir, LEVEL_H, MAP_H, MAP_W, PARCEL_COUNT, START_PARCEL, parcelOf, roadKey,
  type Building, type LayerName, type RoadPiece, type TileIndex,
} from './types';
import type { WorldDelta } from './delta';

const N = MAP_W * MAP_H;

/** Uint8 tile layers copied by snapshots (buildingAt is the Int32 one). */
const U8_LAYERS = ['height', 'water', 'flow', 'ground', 'resource', 'feature', 'zone', 'reserved'] as const;

/**
 * A full, independent copy of a world: the payload of the worker's `ready` message (the
 * main-thread mirror is built from it) and the world part of a save. Structured-clone friendly.
 * Map entries keep the world's insertion order so iteration stays deterministic after a load.
 */
export interface WorldSnapshot {
  seed: number;
  preset: MapPresetId;
  entry: { idx: TileIndex; dir: Dir; length: number };
  height: Uint8Array; water: Uint8Array; flow: Uint8Array; ground: Uint8Array;
  resource: Uint8Array; feature: Uint8Array; zone: Uint8Array; reserved: Uint8Array;
  buildingAt: Int32Array;
  owned: Uint8Array;
  roads: RoadPiece[];
  buildings: Building[];
}

/** Buffers of a snapshot's layers, for a zero-copy postMessage. */
export function snapshotTransferables(s: WorldSnapshot): ArrayBuffer[] {
  return [...U8_LAYERS.map((n) => s[n].buffer as ArrayBuffer), s.buildingAt.buffer as ArrayBuffer, s.owned.buffer as ArrayBuffer];
}

function badSnapshot(what: string): never {
  throw new Error(`Corrupt world snapshot: ${what}`);
}

export class World {
  /** 지형 층 0..MAX_LEVEL. 땅 윗면의 월드 Y = height * LEVEL_H. */
  height = new Uint8Array(N);
  /** Water 열거형. 물 타일은 자기 층에서 수면이 물인 타일(얕음: 같은 층 땅 윗면보다 조금 아래). 바다는 항상 층 0. */
  water = new Uint8Array(N);
  /** 강 흐름. 0 = 없음, 아니면 하류 이웃의 Dir + 1. */
  flow = new Uint8Array(N);
  /** Ground 열거형. */
  ground = new Uint8Array(N);
  /** Resource 열거형. */
  resource = new Uint8Array(N);
  /** 자연 장식(Feature 열거형). 모델 변형은 렌더 때 타일 인덱스 해시로 고른다. */
  feature = new Uint8Array(N);
  /** Zone 열거형. */
  zone = new Uint8Array(N);
  /**
   * Tiles taken without a road piece or building (later tasks treat them as occupied).
   * 0 = free, 1 = roundabout centre.
   */
  reserved = new Uint8Array(N);
  /** 타일을 차지한 건물 id, 0 = 없음. 건물 id는 1부터. */
  buildingAt = new Int32Array(N);
  /** 25개 구획의 소유 여부(1 = 소유). 구획 인덱스 = pz * 5 + px. */
  owned = new Uint8Array(PARCEL_COUNT);
  roads = new Map<number, RoadPiece>();
  buildings = new Map<number, Building>();

  constructor(
    readonly seed: number = 0,
    readonly preset: MapPresetId = 'plains',
    public entry: { idx: TileIndex; dir: Dir; length: number } = { idx: 0, dir: Dir.S, length: 0 },
  ) {}

  static create(seed: number, preset: MapPresetId): World {
    const g = generate(seed, preset);
    const w = new World(seed, preset, { ...g.entry });
    w.height.set(g.height);
    w.water.set(g.water);
    w.flow.set(g.flow);
    w.ground.set(g.ground);
    w.resource.set(g.resource);
    w.feature.set(g.feature);
    w.owned[START_PARCEL] = 1;
    return w;
  }

  /** 모든 층이 0이고 아무것도 소유하지 않은 빈 세계(테스트용 지도·저장 불러오기). */
  static empty(): World {
    return new World(0, 'plains');
  }

  /** Deep copy of the whole world (see WorldSnapshot). */
  snapshot(): WorldSnapshot {
    return {
      seed: this.seed,
      preset: this.preset,
      entry: { ...this.entry },
      height: this.height.slice(), water: this.water.slice(), flow: this.flow.slice(), ground: this.ground.slice(),
      resource: this.resource.slice(), feature: this.feature.slice(), zone: this.zone.slice(), reserved: this.reserved.slice(),
      buildingAt: this.buildingAt.slice(),
      owned: this.owned.slice(),
      roads: [...this.roads.values()].map((p) => ({ ...p })),
      buildings: [...this.buildings.values()].map((b) => ({ ...b })),
    };
  }

  /** Builds an independent world from a snapshot; throws on a malformed one (e.g. a damaged save). */
  static fromSnapshot(s: WorldSnapshot): World {
    if (typeof s !== 'object' || s === null) badSnapshot('not an object');
    if (typeof s.seed !== 'number' || !Number.isFinite(s.seed)) badSnapshot('seed');
    if (!PRESET_IDS.includes(s.preset)) badSnapshot('preset');
    const e = s.entry;
    if (typeof e !== 'object' || e === null || typeof e.idx !== 'number' || typeof e.dir !== 'number' || typeof e.length !== 'number') {
      badSnapshot('entry');
    }
    for (const n of U8_LAYERS) if (!(s[n] instanceof Uint8Array) || s[n].length !== N) badSnapshot(n);
    if (!(s.buildingAt instanceof Int32Array) || s.buildingAt.length !== N) badSnapshot('buildingAt');
    if (!(s.owned instanceof Uint8Array) || s.owned.length !== PARCEL_COUNT) badSnapshot('owned');
    if (!Array.isArray(s.roads)) badSnapshot('roads');
    if (!Array.isArray(s.buildings)) badSnapshot('buildings');

    const w = new World(s.seed, s.preset, { idx: e.idx, dir: e.dir, length: e.length });
    for (const n of U8_LAYERS) w[n].set(s[n]);
    w.buildingAt.set(s.buildingAt);
    w.owned.set(s.owned);
    for (const p of s.roads) {
      if (typeof p !== 'object' || p === null || typeof p.idx !== 'number' || typeof p.q !== 'number' || typeof p.exits !== 'number') {
        badSnapshot('road');
      }
      w.roads.set(roadKey(p.idx, p.q), { ...p });
    }
    for (const b of s.buildings) {
      if (typeof b !== 'object' || b === null || typeof b.id !== 'number') badSnapshot('building');
      w.buildings.set(b.id, { ...b });
    }
    return w;
  }

  isOwned(idx: TileIndex): boolean {
    return this.owned[parcelOf(idx)] === 1;
  }

  groundY(idx: TileIndex): number {
    return this.height[idx] * LEVEL_H;
  }

  layer(name: LayerName): Uint8Array | Int32Array {
    return this[name];
  }

  applyDelta(d: WorldDelta): void {
    if (d.layers) {
      for (const l of d.layers) {
        const arr = this.layer(l.name);
        for (let i = 0; i < l.idx.length; i++) arr[l.idx[i]] = l.val[i];
      }
    }
    if (d.roadsDel) for (const k of d.roadsDel) this.roads.delete(k);
    if (d.roadsSet) for (const p of d.roadsSet) this.roads.set(roadKey(p.idx, p.q), { ...p });
    if (d.buildingsDel) for (const id of d.buildingsDel) this.buildings.delete(id);
    if (d.buildingsSet) for (const b of d.buildingsSet) this.buildings.set(b.id, { ...b });
    if (d.owned) for (let i = 0; i < PARCEL_COUNT; i++) this.owned[i] = d.owned[i] ? 1 : 0;
  }
}
