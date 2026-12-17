// Struct-of-arrays columns described by one field table, so growth, save, load checks and the hash
// all follow the same list (adding a field to the table is the only change needed).
export type ArrayCtor = Uint8ArrayConstructor | Uint16ArrayConstructor | Int32ArrayConstructor | Float64ArrayConstructor;
export type FieldTable = Readonly<Record<string, ArrayCtor>>;
export type Columns<T extends FieldTable> = { [K in keyof T]: InstanceType<T[K]> };

/** Fresh columns of length n (zero-filled, then each field's `fill` value). */
export function allocColumns<T extends FieldTable>(t: T, n: number, fill: Partial<Record<keyof T, number>> = {}): Columns<T> {
  const cols = {} as Record<string, Uint8Array | Uint16Array | Int32Array | Float64Array>;
  for (const k of Object.keys(t)) {
    const a = new t[k](n);
    const f = fill[k as keyof T];
    if (f) a.fill(f);
    cols[k] = a;
  }
  return cols as unknown as Columns<T>;
}

/** Columns of length n holding the first `keep` entries of `cols` (the rest at their fill value). */
export function growColumns<T extends FieldTable>(t: T, cols: Columns<T>, n: number, keep: number, fill: Partial<Record<keyof T, number>> = {}): Columns<T> {
  const grown = allocColumns(t, n, fill);
  for (const k of Object.keys(t)) (grown[k] as Int32Array).set((cols[k] as Int32Array).subarray(0, keep));
  return grown;
}

/** Copies of the first n entries of every column (a save section). */
export function saveColumns<T extends FieldTable>(t: T, cols: Columns<T>, n: number): Columns<T> {
  const copy = {} as Record<string, unknown>;
  for (const k of Object.keys(t)) copy[k] = (cols[k] as Int32Array).slice(0, n);
  return copy as Columns<T>;
}

/** Typed-array check that survives realm boundaries (no `instanceof`). */
export function isTyped(v: unknown, ctor: string, length: number): boolean {
  return ArrayBuffer.isView(v) && Object.prototype.toString.call(v) === `[object ${ctor}]` && (v as unknown as { length: number }).length === length;
}

/** Name of the field (or null) whose saved column is not a `t[field]` array of length n. */
export function badColumn<T extends FieldTable>(t: T, data: Record<string, unknown>, n: number): string | null {
  for (const k of Object.keys(t)) if (!isTyped(data[k], t[k].name, n)) return k;
  return null;
}

/** Loads saved columns (checked with badColumn first) into fresh columns of capacity `cap` ≥ n. */
export function loadColumns<T extends FieldTable>(t: T, data: Columns<T>, n: number, cap: number, fill: Partial<Record<keyof T, number>> = {}): Columns<T> {
  const cols = allocColumns(t, cap, fill);
  for (const k of Object.keys(t)) (cols[k] as Int32Array).set((data[k] as Int32Array).subarray(0, n));
  return cols;
}

/** Two-lane FNV-1a over float64 bit patterns (as the traffic hash). */
export class Hasher {
  private a = 0x811c9dc5;
  private b = 0x9e3779b9;
  private readonly f = new Float64Array(1);
  private readonly u = new Uint32Array(this.f.buffer);

  num(v: number): void {
    this.f[0] = v;
    this.word(this.u[0]);
    this.word(this.u[1]);
  }

  columns<T extends FieldTable>(t: T, cols: Columns<T>, n: number): void {
    for (const k of Object.keys(t)) {
      const a = cols[k] as Int32Array;
      this.num(n);
      for (let i = 0; i < n; i++) this.num(a[i]);
    }
  }

  private word(x: number): void {
    for (let s = 0; s < 32; s += 8) {
      const byte = (x >>> s) & 0xff;
      this.a = Math.imul(this.a ^ byte, 0x01000193);
      this.b = Math.imul(this.b ^ byte, 0x85ebca6b) ^ (this.b >>> 13);
    }
  }

  hex(): string {
    return (this.a >>> 0).toString(16).padStart(8, '0') + (this.b >>> 0).toString(16).padStart(8, '0');
  }
}
