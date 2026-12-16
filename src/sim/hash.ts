import type { World } from './world';

/** 64비트 상태 해시: 서로 다른 오프셋의 FNV-1a 두 개 → 16자리 16진수. */
class Hasher {
  a = 0x811c9dc5;
  b = 0x9e3779b9;
  u32(v: number): void {
    for (let s = 0; s < 32; s += 8) {
      const byte = (v >>> s) & 0xff;
      this.a = Math.imul(this.a ^ byte, 0x01000193);
      this.b = Math.imul(this.b ^ byte, 0x85ebca6b) ^ (this.b >>> 13);
    }
  }
  num(v: number): void {
    // 정수는 하위 32비트 + 상위 부분, 비정수(진행도 등)는 비트 패턴으로 섞는다.
    if (Number.isInteger(v) && Math.abs(v) < 2 ** 31) { this.u32(v | 0); this.u32(0); return; }
    const f = new Float64Array([v]);
    const u = new Uint32Array(f.buffer);
    this.u32(u[0]); this.u32(u[1]);
  }
  str(s: string): void {
    this.u32(s.length);
    for (let i = 0; i < s.length; i++) this.u32(s.charCodeAt(i));
  }
  bytes(arr: Uint8Array | Int32Array): void {
    this.u32(arr.length);
    for (let i = 0; i < arr.length; i++) this.u32(arr[i]);
  }
  hex(): string {
    return (this.a >>> 0).toString(16).padStart(8, '0') + (this.b >>> 0).toString(16).padStart(8, '0');
  }
}

export function hashWorld(w: World): string {
  const h = new Hasher();
  h.bytes(w.height); h.bytes(w.water); h.bytes(w.flow); h.bytes(w.ground);
  h.bytes(w.resource); h.bytes(w.feature); h.bytes(w.zone); h.bytes(w.buildingAt);
  h.bytes(w.owned); h.bytes(w.reserved);
  const rk = [...w.roads.keys()].sort((x, y) => x - y);
  h.u32(rk.length);
  for (const k of rk) {
    const p = w.roads.get(k)!;
    h.num(k); h.num(p.idx); h.num(p.q); h.str(p.type); h.num(p.conn);
    h.num(p.ramp); h.num(p.rampDir); h.num(p.exits); h.num(p.ctrl);
  }
  const bk = [...w.buildings.keys()].sort((x, y) => x - y);
  h.u32(bk.length);
  for (const id of bk) {
    const b = w.buildings.get(id)!;
    h.num(b.id); h.str(b.def); h.num(b.x); h.num(b.z); h.num(b.w); h.num(b.d); h.num(b.rot);
    h.num(b.level); h.str(b.state); h.num(b.progress); h.num(b.access);
  }
  return h.hex();
}
