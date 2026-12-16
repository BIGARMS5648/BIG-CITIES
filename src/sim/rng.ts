/** sfc32 난수기. 상태는 uint32 4개, 시드는 splitmix32를 거쳐 채운다. */
function splitmix32(a: number): () => number {
  return () => {
    a = (a + 0x9e3779b9) | 0;
    let t = a ^ (a >>> 16);
    t = Math.imul(t, 0x21f0aaad);
    t ^= t >>> 15;
    t = Math.imul(t, 0x735a2d97);
    t ^= t >>> 15;
    return t >>> 0;
  };
}

function hashLabel(label: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < label.length; i++) {
    h ^= label.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export class Rng {
  private s: Uint32Array;

  constructor(seed: number) {
    const sm = splitmix32(seed | 0);
    this.s = new Uint32Array([sm(), sm(), sm(), sm()]);
    for (let i = 0; i < 12; i++) this.u32();
  }

  private u32(): number {
    const s = this.s;
    const t = (((s[0] + s[1]) >>> 0) + s[3]) >>> 0;
    s[3] = (s[3] + 1) >>> 0;
    s[0] = s[1] ^ (s[1] >>> 9);
    s[1] = (s[2] + (s[2] << 3)) >>> 0;
    s[2] = (((s[2] << 21) | (s[2] >>> 11)) + t) >>> 0;
    return t;
  }

  /** [0, 1) */
  next(): number {
    return this.u32() / 4294967296;
  }

  /** [0, n) 균등 정수. n ≥ 1. */
  int(n: number): number {
    if (!Number.isInteger(n) || n < 1) throw new RangeError(`Rng.int: n must be an integer >= 1, got ${n}`);
    return Math.floor(this.next() * n);
  }

  pick<T>(a: readonly T[]): T {
    if (a.length === 0) throw new RangeError('Rng.pick: empty array');
    return a[this.int(a.length)];
  }

  /** 현재 상태와 라벨에서 자식을 만든다. 부모는 전진하지 않는다. */
  fork(label: string): Rng {
    const h = hashLabel(label);
    const sm = splitmix32((this.s[0] ^ Math.imul(this.s[1], 3) ^ Math.imul(this.s[2], 5) ^ Math.imul(this.s[3], 7) ^ h) | 0);
    const child = new Rng(0);
    child.s = new Uint32Array([sm() ^ h, sm(), sm(), sm()]);
    for (let i = 0; i < 12; i++) child.u32();
    return child;
  }

  state(): number[] {
    return Array.from(this.s);
  }

  static from(state: number[]): Rng {
    if (state.length !== 4) throw new RangeError('Rng.from: state must have 4 entries');
    const r = new Rng(0);
    r.s = new Uint32Array(state);
    return r;
  }
}
