import { generate, type MapPresetId } from './mapgen/generate';
import {
  Dir, LEVEL_H, MAP_H, MAP_W, PARCEL_COUNT, START_PARCEL, parcelOf, roadKey,
  type Building, type LayerName, type RoadPiece, type TileIndex,
} from './types';
import type { WorldDelta } from './delta';

const N = MAP_W * MAP_H;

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
