import { Dir, MAP_H, MAP_W, type TileIndex } from '../types';

export type MapPresetId = 'plains' | 'valley' | 'bay' | 'highlands' | 'islands';

export interface GeneratedMap {
  height: Uint8Array; water: Uint8Array; flow: Uint8Array; ground: Uint8Array;
  resource: Uint8Array; feature: Uint8Array;
  entry: { idx: TileIndex; dir: Dir; length: number };
}

/** 임시 생성기: 높이 1의 평지. Task 5가 교체한다. */
export function generate(_seed: number, _preset: MapPresetId): GeneratedMap {
  const n = MAP_W * MAP_H;
  return {
    height: new Uint8Array(n).fill(1),
    water: new Uint8Array(n),
    flow: new Uint8Array(n),
    ground: new Uint8Array(n),
    resource: new Uint8Array(n),
    feature: new Uint8Array(n),
    entry: { idx: 119, dir: Dir.S, length: 98 },
  };
}
