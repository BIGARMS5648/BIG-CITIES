// Utility networks: the road pieces as a dense graph under roadNeighbour links (direction of travel
// ignored, so bridges, tunnels, ramps and highways carry utilities), split into connected networks,
// and a reusable breadth-first hop search whose cost scales with the network it walks.
import type { World } from '../world';
import { Dir } from '../types';
import { roadNeighbour } from '../roads/network';

const SIDES = [Dir.N, Dir.E, Dir.S, Dir.W] as const;

export interface RoadNetworks {
  /** Dense index of every road piece by roadKey. */
  index: Map<number, number>;
  /** nb[4 × i + side] = index of the piece connected through `side`, or −1. */
  nb: Int32Array;
  /** Network of each piece, numbered in map order. */
  net: Int32Array;
  /** Pieces per network. */
  size: Int32Array;
  count: number;
}

/** Network of the piece `key`, or −1 when there is no such piece. */
export function netOf(g: RoadNetworks, key: number): number {
  const p = g.index.get(key);
  return p === undefined ? -1 : g.net[p];
}

export function buildNetworks(w: World): RoadNetworks {
  const index = new Map<number, number>();
  for (const key of w.roads.keys()) index.set(key, index.size);
  const n = index.size;
  const nb = new Int32Array(4 * n).fill(-1);
  let i = 0;
  for (const key of w.roads.keys()) {
    for (const side of SIDES) {
      const nk = roadNeighbour(w, key, side);
      if (nk >= 0) nb[4 * i + side] = index.get(nk)!;
    }
    i++;
  }
  const net = new Int32Array(n).fill(-1);
  const stack = new Int32Array(n);
  const sizes: number[] = [];
  for (let start = 0; start < n; start++) {
    if (net[start] >= 0) continue;
    const id = sizes.length;
    let size = 0, top = 0;
    net[start] = id;
    stack[top++] = start;
    while (top) {
      const p = stack[--top];
      size++;
      for (let s = 4 * p; s < 4 * p + 4; s++) {
        const q = nb[s];
        if (q >= 0 && net[q] < 0) { net[q] = id; stack[top++] = q; }
      }
    }
    sizes.push(size);
  }
  return { index, nb, net, size: Int32Array.from(sizes), count: sizes.length };
}

/**
 * Piece hops from the nearest of some source pieces, over one RoadNetworks. The buffers are
 * allocated once per graph; each search resets only the pieces the previous one reached.
 */
export class HopSearch {
  private readonly dist: Int32Array;
  private readonly queue: Int32Array;
  private reached = 0;

  constructor(private readonly g: RoadNetworks) {
    this.dist = new Int32Array(g.net.length).fill(-1);
    this.queue = new Int32Array(g.net.length);
  }

  /** Runs the search from `sources` (piece indices); then `hops(piece)` answers until the next run. */
  run(sources: readonly number[]): void {
    const { dist, queue } = this;
    for (let i = 0; i < this.reached; i++) dist[queue[i]] = -1;
    let head = 0, tail = 0;
    for (const s of sources) if (dist[s] < 0) { dist[s] = 0; queue[tail++] = s; }
    const nb = this.g.nb;
    while (head < tail) {
      const p = queue[head++];
      for (let s = 4 * p; s < 4 * p + 4; s++) {
        const q = nb[s];
        if (q >= 0 && dist[q] < 0) { dist[q] = dist[p] + 1; queue[tail++] = q; }
      }
    }
    this.reached = tail;
  }

  /** Hops of piece `p` from the nearest source, −1 when unreached. */
  hops(p: number): number {
    return this.dist[p];
  }
}
