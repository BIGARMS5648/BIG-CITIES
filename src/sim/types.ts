export const MAP_W = 240, MAP_H = 240, PARCEL = 48, LEVEL_H = 0.5, Q_H = 0.25, MAX_LEVEL = 7;
/** 구획 격자 한 변의 개수 (MAP_W / PARCEL). */
export const PARCELS_PER_SIDE = MAP_W / PARCEL;
export const PARCEL_COUNT = PARCELS_PER_SIDE * PARCELS_PER_SIDE;
/** 시작 구획 (2,2)의 구획 인덱스. */
export const START_PARCEL = 2 * PARCELS_PER_SIDE + 2;

export const enum Dir { N = 0, E = 1, S = 2, W = 3 }
export const DX = [0, 1, 0, -1], DZ = [-1, 0, 1, 0];
/** The side facing `d`. */
export const opposite = (d: Dir): Dir => ((d + 2) & 3) as Dir;
/** Turning right when heading `d` (clockwise seen from above, north up). */
export const rightOf = (d: Dir): Dir => ((d + 1) & 3) as Dir;
/** Turning left when heading `d`. */
export const leftOf = (d: Dir): Dir => ((d + 3) & 3) as Dir;
/**
 * Highest road q: an elevated deck one level above the highest ground (2 × MAX_LEVEL + 2).
 * Every road piece has 0 ≤ q and q + ramp ≤ MAX_Q, so scanning q = 0..MAX_Q finds all pieces of a tile.
 */
export const MAX_Q = 2 * MAX_LEVEL + 2;
export type TileIndex = number; // z * MAP_W + x
export const enum Water { None = 0, Sea = 1, River = 2, Lake = 3 }
export const enum Ground { Grass = 0, Sand = 1, Rock = 2 }
export const enum Resource { None = 0, Fertile = 1, Forest = 2, Ore = 3, Fish = 4 }
export const enum Feature { None = 0, Tree = 1, Pine = 2, Palm = 3, Bush = 4, Rock = 5, Stone = 6, Flowers = 7 }
export const enum Zone { None = 0, ResLow = 1, ResHigh = 2, ComLow = 3, ComHigh = 4, Industry = 5, Office = 6 }
export type RoadTypeId = 'dirt' | 'street' | 'oneway' | 'highway';
export const enum Ctrl { None = 0, Signal = 1, StopNS = 2, StopEW = 3 } // StopNS = 남북 방향이 양보

export interface RoadPiece {
  idx: TileIndex;
  q: number;
  type: RoadTypeId;
  conn: number; // Dir 비트마스크
  /** 0 = flat (surface at q), 1 = gentle (+1 q over the tile), 2 = steep (+2 q). A ramp's q is its LOW edge. */
  ramp: 0 | 1 | 2;
  /** Direction of ascent (ramps only; flat pieces keep Dir.N). */
  rampDir: Dir;
  /** Dir bitmask, always a subset of conn: the sides traffic may LEAVE through. Equal to conn on two-way roads. */
  exits: number;
  ctrl: Ctrl;
}
export interface Building {
  id: number; def: string; x: number; z: number; w: number; d: number; rot: Dir;
  level: 1 | 2 | 3; state: 'building' | 'active' | 'abandoned' | 'burning'; progress: number;
  access: number; // roadKey
}
export const roadKey = (idx: TileIndex, q: number) => q * 65536 + idx;

/** 타일 좌표 ↔ 인덱스. */
export const tileIdx = (x: number, z: number): TileIndex => z * MAP_W + x;
export const tileX = (idx: TileIndex): number => idx % MAP_W;
export const tileZ = (idx: TileIndex): number => Math.floor(idx / MAP_W);
export const inBounds = (x: number, z: number): boolean => x >= 0 && z >= 0 && x < MAP_W && z < MAP_H;
/** 타일이 속한 구획 인덱스 (pz * 5 + px). */
export const parcelOf = (idx: TileIndex): number =>
  Math.floor(tileZ(idx) / PARCEL) * PARCELS_PER_SIDE + Math.floor(tileX(idx) / PARCEL);

/** 델타로 바꿀 수 있는 타일 층의 이름. */
export type LayerName = 'height' | 'water' | 'flow' | 'ground' | 'resource' | 'feature' | 'zone' | 'buildingAt' | 'reserved';
