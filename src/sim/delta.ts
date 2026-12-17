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

/** An undo/redo step fitted to the world (DeltaRecorder.fit). */
export interface FittedStep { write: WorldDelta; check: WorldDelta; skipped: number }

/** Previous values of everything written while a capture is open (null = the entry did not exist). */
interface Capture {
  layers: Map<LayerName, Map<number, number>>;
  roads: Map<number, RoadPiece | null>;
  buildings: Map<number, Building | null>;
  owned: number[] | null;
}

/** Field-by-field equality of two flat records (road pieces, buildings). */
function sameRecord(a: object | null | undefined, b: object | null | undefined): boolean {
  if (!a || !b) return !a && !b;
  const ka = Object.keys(a), kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (const k of ka) if ((a as Record<string, unknown>)[k] !== (b as Record<string, unknown>)[k]) return false;
  return true;
}

/** Builds a layer list from name → (idx → value) maps. */
function layerList(m: Map<LayerName, Map<number, number>>): NonNullable<WorldDelta['layers']> {
  const out: NonNullable<WorldDelta['layers']> = [];
  for (const [name, cells] of m) {
    if (!cells.size) continue;
    const idx = new Uint32Array(cells.size), val = new Int32Array(cells.size);
    let i = 0;
    for (const [k, v] of cells) { idx[i] = k; val[i] = v; i++; }
    out.push({ name, idx, val });
  }
  return out;
}

/** 시뮬레이션 쪽 변경의 유일한 쓰기 경로: 세계를 바꾸고 그 변경을 기록한다. */
export class DeltaRecorder {
  private layers = new Map<LayerName, Map<number, number>>();
  private roadsSet = new Map<number, RoadPiece>();
  private roadsDel = new Set<number>();
  private buildingsSet = new Map<number, Building>();
  private buildingsDel = new Set<number>();
  private ownedChanged = false;
  private capture: Capture | null = null;

  constructor(private w: World) {}

  setLayer(name: LayerName, idx: number, val: number): void {
    const arr = this.w.layer(name);
    if (arr[idx] === val) return;
    const cap = this.capture;
    if (cap) {
      let prev = cap.layers.get(name);
      if (!prev) cap.layers.set(name, (prev = new Map()));
      if (!prev.has(idx)) prev.set(idx, arr[idx]);
    }
    arr[idx] = val;
    let m = this.layers.get(name);
    if (!m) this.layers.set(name, (m = new Map()));
    m.set(idx, val);
  }

  setRoad(p: RoadPiece): void {
    const k = roadKey(p.idx, p.q);
    this.keepRoad(k);
    const copy = { ...p };
    this.w.roads.set(k, copy);
    this.roadsDel.delete(k);
    this.roadsSet.set(k, { ...p });
  }

  delRoad(key: number): void {
    this.keepRoad(key);
    this.w.roads.delete(key);
    this.roadsSet.delete(key);
    this.roadsDel.add(key);
  }

  setBuilding(b: Building): void {
    this.keepBuilding(b.id);
    this.w.buildings.set(b.id, { ...b });
    this.buildingsDel.delete(b.id);
    this.buildingsSet.set(b.id, { ...b });
  }

  delBuilding(id: number): void {
    this.keepBuilding(id);
    this.w.buildings.delete(id);
    this.buildingsSet.delete(id);
    this.buildingsDel.add(id);
  }

  setOwned(parcel: number, owned: boolean): void {
    const v = owned ? 1 : 0;
    if (this.w.owned[parcel] === v) return;
    if (this.capture && !this.capture.owned) this.capture.owned = Array.from(this.w.owned);
    this.w.owned[parcel] = v;
    this.ownedChanged = true;
  }

  /** Writes a whole delta through this recorder (so it is recorded like any other change). */
  apply(d: WorldDelta): void {
    if (d.layers) for (const l of d.layers) for (let i = 0; i < l.idx.length; i++) this.setLayer(l.name, l.idx[i], l.val[i]);
    if (d.roadsDel) for (const k of d.roadsDel) this.delRoad(k);
    if (d.roadsSet) for (const p of d.roadsSet) this.setRoad(p);
    if (d.buildingsDel) for (const id of d.buildingsDel) this.delBuilding(id);
    if (d.buildingsSet) for (const b of d.buildingsSet) this.setBuilding(b);
    if (d.owned) for (let i = 0; i < PARCEL_COUNT; i++) this.setOwned(i, !!d.owned[i]);
  }

  /**
   * What an undo/redo step writes (`write`) and checks against the world (`check`, see
   * `matches`) once fitted to what grew outside the undo history since the entry was made, or
   * null when the entry no longer fits (undo/redo then refuse it as stale). `skipped` counts the
   * tiles left as they are. The base recorder knows of nothing such and takes the entry whole.
   */
  fit(write: WorldDelta, check: WorldDelta): FittedStep | null {
    return { write, check, skipped: 0 };
  }

  /** Whether the world currently holds every value `d` would write. */
  matches(d: WorldDelta): boolean {
    const w = this.w;
    if (d.layers) {
      for (const l of d.layers) {
        const arr = w.layer(l.name);
        for (let i = 0; i < l.idx.length; i++) if (arr[l.idx[i]] !== l.val[i]) return false;
      }
    }
    if (d.roadsDel?.some((k) => w.roads.has(k))) return false;
    if (d.roadsSet?.some((p) => !sameRecord(w.roads.get(roadKey(p.idx, p.q)), p))) return false;
    if (d.buildingsDel?.some((id) => w.buildings.has(id))) return false;
    if (d.buildingsSet?.some((b) => !sameRecord(w.buildings.get(b.id), b))) return false;
    if (d.owned) for (let i = 0; i < PARCEL_COUNT; i++) if (w.owned[i] !== (d.owned[i] ? 1 : 0)) return false;
    return true;
  }

  /**
   * Starts remembering the previous value of everything written from now on (for undo).
   * Captures do not nest.
   */
  beginCapture(): void {
    if (this.capture) throw new Error('DeltaRecorder: already capturing');
    this.capture = { layers: new Map(), roads: new Map(), buildings: new Map(), owned: null };
  }

  /**
   * Ends the capture: `forward` re-applies its net changes, `inverse` undoes them.
   * Entries that ended where they started are left out.
   */
  endCapture(): { forward: WorldDelta; inverse: WorldDelta } {
    const cap = this.capture;
    if (!cap) throw new Error('DeltaRecorder: not capturing');
    this.capture = null;
    const w = this.w;
    const forward: WorldDelta = {}, inverse: WorldDelta = {};
    const fl = new Map<LayerName, Map<number, number>>(), il = new Map<LayerName, Map<number, number>>();
    for (const [name, cells] of cap.layers) {
      const arr = w.layer(name);
      for (const [idx, prev] of cells) {
        if (arr[idx] === prev) continue;
        if (!fl.has(name)) { fl.set(name, new Map()); il.set(name, new Map()); }
        fl.get(name)!.set(idx, arr[idx]);
        il.get(name)!.set(idx, prev);
      }
    }
    if (fl.size) { forward.layers = layerList(fl); inverse.layers = layerList(il); }
    for (const [key, prev] of cap.roads) {
      const cur = w.roads.get(key) ?? null;
      if (sameRecord(cur, prev)) continue;
      if (cur) (forward.roadsSet ??= []).push({ ...cur }); else (forward.roadsDel ??= []).push(key);
      if (prev) (inverse.roadsSet ??= []).push({ ...prev }); else (inverse.roadsDel ??= []).push(key);
    }
    for (const [id, prev] of cap.buildings) {
      const cur = w.buildings.get(id) ?? null;
      if (sameRecord(cur, prev)) continue;
      if (cur) (forward.buildingsSet ??= []).push({ ...cur }); else (forward.buildingsDel ??= []).push(id);
      if (prev) (inverse.buildingsSet ??= []).push({ ...prev }); else (inverse.buildingsDel ??= []).push(id);
    }
    if (cap.owned && cap.owned.some((v, i) => v !== w.owned[i])) {
      forward.owned = Array.from(w.owned);
      inverse.owned = cap.owned;
    }
    return { forward, inverse };
  }

  /** 지금까지의 변경을 꺼내고 초기화한다. 변경이 없으면 null. */
  take(): WorldDelta | null {
    const d: WorldDelta = {};
    if (this.layers.size) d.layers = layerList(this.layers);
    if (this.roadsSet.size) d.roadsSet = [...this.roadsSet.values()];
    if (this.roadsDel.size) d.roadsDel = [...this.roadsDel];
    if (this.buildingsSet.size) d.buildingsSet = [...this.buildingsSet.values()];
    if (this.buildingsDel.size) d.buildingsDel = [...this.buildingsDel];
    if (this.ownedChanged) d.owned = Array.from(this.w.owned.subarray(0, PARCEL_COUNT));
    this.layers.clear(); this.roadsSet.clear(); this.roadsDel.clear();
    this.buildingsSet.clear(); this.buildingsDel.clear(); this.ownedChanged = false;
    return Object.keys(d).length ? d : null;
  }

  private keepRoad(key: number): void {
    const cap = this.capture;
    if (cap && !cap.roads.has(key)) {
      const p = this.w.roads.get(key);
      cap.roads.set(key, p ? { ...p } : null);
    }
  }

  private keepBuilding(id: number): void {
    const cap = this.capture;
    if (cap && !cap.buildings.has(id)) {
      const b = this.w.buildings.get(id);
      cap.buildings.set(id, b ? { ...b } : null);
    }
  }
}

/** postMessage 전송 목록: 층 델타의 버퍼들. */
export function transferablesOf(d: WorldDelta): ArrayBuffer[] {
  const out: ArrayBuffer[] = [];
  if (d.layers) for (const l of d.layers) out.push(l.idx.buffer as ArrayBuffer, l.val.buffer as ArrayBuffer);
  return out;
}
