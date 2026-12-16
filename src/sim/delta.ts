import type { World } from './world';
import { PARCEL_COUNT, roadKey, type Building, type LayerName, type RoadPiece } from './types';

export interface WorldDelta {
  layers?: { name: LayerName; idx: Uint32Array; val: Int32Array }[];
  roadsSet?: RoadPiece[];
  roadsDel?: number[];
  buildingsSet?: Building[];
  buildingsDel?: number[];
  /** 25칸 전체 스냅샷. 소유가 바뀐 때만 있다. */
  owned?: number[];
}

/** 시뮬레이션 쪽 변경의 유일한 쓰기 경로: 세계를 바꾸고 그 변경을 기록한다. */
export class DeltaRecorder {
  private layers = new Map<LayerName, Map<number, number>>();
  private roadsSet = new Map<number, RoadPiece>();
  private roadsDel = new Set<number>();
  private buildingsSet = new Map<number, Building>();
  private buildingsDel = new Set<number>();
  private ownedChanged = false;

  constructor(private w: World) {}

  setLayer(name: LayerName, idx: number, val: number): void {
    const arr = this.w.layer(name);
    if (arr[idx] === val) return;
    arr[idx] = val;
    let m = this.layers.get(name);
    if (!m) this.layers.set(name, (m = new Map()));
    m.set(idx, val);
  }

  setRoad(p: RoadPiece): void {
    const k = roadKey(p.idx, p.q);
    const copy = { ...p };
    this.w.roads.set(k, copy);
    this.roadsDel.delete(k);
    this.roadsSet.set(k, { ...p });
  }

  delRoad(key: number): void {
    this.w.roads.delete(key);
    this.roadsSet.delete(key);
    this.roadsDel.add(key);
  }

  setBuilding(b: Building): void {
    this.w.buildings.set(b.id, { ...b });
    this.buildingsDel.delete(b.id);
    this.buildingsSet.set(b.id, { ...b });
  }

  delBuilding(id: number): void {
    this.w.buildings.delete(id);
    this.buildingsSet.delete(id);
    this.buildingsDel.add(id);
  }

  setOwned(parcel: number, owned: boolean): void {
    const v = owned ? 1 : 0;
    if (this.w.owned[parcel] === v) return;
    this.w.owned[parcel] = v;
    this.ownedChanged = true;
  }

  /** 지금까지의 변경을 꺼내고 초기화한다. 변경이 없으면 null. */
  take(): WorldDelta | null {
    const d: WorldDelta = {};
    if (this.layers.size) {
      d.layers = [];
      for (const [name, m] of this.layers) {
        const idx = new Uint32Array(m.size), val = new Int32Array(m.size);
        let i = 0;
        for (const [k, v] of m) { idx[i] = k; val[i] = v; i++; }
        d.layers.push({ name, idx, val });
      }
    }
    if (this.roadsSet.size) d.roadsSet = [...this.roadsSet.values()];
    if (this.roadsDel.size) d.roadsDel = [...this.roadsDel];
    if (this.buildingsSet.size) d.buildingsSet = [...this.buildingsSet.values()];
    if (this.buildingsDel.size) d.buildingsDel = [...this.buildingsDel];
    if (this.ownedChanged) d.owned = Array.from(this.w.owned.subarray(0, PARCEL_COUNT));
    this.layers.clear(); this.roadsSet.clear(); this.roadsDel.clear();
    this.buildingsSet.clear(); this.buildingsDel.clear(); this.ownedChanged = false;
    return Object.keys(d).length ? d : null;
  }
}

/** postMessage 전송 목록: 층 델타의 버퍼들. */
export function transferablesOf(d: WorldDelta): ArrayBuffer[] {
  const out: ArrayBuffer[] = [];
  if (d.layers) for (const l of d.layers) out.push(l.idx.buffer as ArrayBuffer, l.val.buffer as ArrayBuffer);
  return out;
}
