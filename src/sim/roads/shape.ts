// Which model a road piece is drawn with, and how it is turned.
//
// `rot` turns the canonical shape clockwise (seen from above, north up) by `rot` quarter turns,
// so a canonical side s ends up on side (s + rot) % 4.
//
// | shape         | canonical orientation                         | rot                          |
// |---------------|-----------------------------------------------|------------------------------|
// | end           | connects N (also: no connection at all, rot N) | the connected side           |
// | straight      | connects N + S                                | N (N+S) or E (E+W)           |
// | bend          | connects N + E                                | first side clockwise: N+E→N, E+S→E, S+W→S, W+N→W |
// | tee           | connects E + S + W (open to N)                | the missing side             |
// | cross         | all four sides                                | N                            |
// | ramp1, ramp2  | ascends toward N (low edge S, high edge N)    | rampDir                      |
// | bridge        | straight N + S, above ground or over water    | N or E                       |
// | tunnel        | straight N + S, below ground                  | N or E                       |
// | tunnel-portal | straight N + S, the mouth opens to N          | the side facing out of the hill |
import type { World } from '../world';
import { Dir } from '../types';
import { roadNeighbour } from './network';
import { pieceKind, sideCount } from './pieces';

export type RoadShapeName =
  | 'end' | 'straight' | 'bend' | 'tee' | 'cross' | 'ramp1' | 'ramp2' | 'bridge' | 'tunnel-portal' | 'tunnel';

export interface RoadShape { shape: RoadShapeName; rot: Dir }

const NS = (1 << Dir.N) | (1 << Dir.S), EW = (1 << Dir.E) | (1 << Dir.W);

export function roadShape(w: World, key: number): RoadShape {
  const p = w.roads.get(key);
  if (!p) throw new Error(`roadShape: no road piece at key ${key}`);
  if (p.ramp !== 0) return { shape: p.ramp === 1 ? 'ramp1' : 'ramp2', rot: p.rampDir };
  const c = p.conn;
  if (c === NS || c === EW) {
    const rot = c === NS ? Dir.N : Dir.E;
    const kind = pieceKind(w, p);
    if (kind === 'bridge') return { shape: 'bridge', rot };
    if (kind === 'tunnel') {
      for (let d = 0; d < 4; d++) {
        if (!((c >> d) & 1)) continue;
        const n = roadNeighbour(w, key, d as Dir);
        if (n === -1 || pieceKind(w, w.roads.get(n)!) !== 'tunnel') return { shape: 'tunnel-portal', rot: d as Dir };
      }
      return { shape: 'tunnel', rot };
    }
    return { shape: 'straight', rot };
  }
  switch (sideCount(c)) {
    case 0: return { shape: 'end', rot: Dir.N };
    case 1: return { shape: 'end', rot: (31 - Math.clz32(c)) as Dir };
    case 2: {
      // A bend: the side d whose clockwise neighbour (d + 1) is also connected.
      for (let d = 0; d < 4; d++) if (((c >> d) & 1) && ((c >> ((d + 1) & 3)) & 1)) return { shape: 'bend', rot: d as Dir };
      throw new Error(`roadShape: unexpected conn ${c}`);
    }
    case 3: return { shape: 'tee', rot: (31 - Math.clz32(~c & 0xf)) as Dir };
    default: return { shape: 'cross', rot: Dir.N };
  }
}
