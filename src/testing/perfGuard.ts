// Wall-clock performance guards that survive a busy machine.
//
// Other processes (other agents' headless browsers, parallel test workers) share the machine, so a
// fixed millisecond limit flakes under load. A guard times a fixed reference workload right before
// its measurement and allows `limit × factor`, where factor = clamp(reference now / reference idle,
// 1, 4). On an idle machine factor is 1 and the limit is the limit; the clamp keeps a guard from
// ever being loosened more than 4×. The limits themselves never change.

/** Rounds of the reference workload. */
export const REFERENCE_ROUNDS = 1000;

/**
 * The reference workload's time on an idle machine, in ms. Measured on the development machine
 * (4 cores, Node 22) on 2026-12-17 with the load average at 2.5 and no other test running: the
 * median of 15 timed runs of `referenceWorkload()` after 3 warm-up runs, twice each, was
 * 4.35–4.60 ms under tsx and 4.59–4.61 ms inside a vitest worker.
 */
export const REFERENCE_IDLE_MS = 4.6;

/** The most a guard's limit may be scaled up. */
export const MAX_FACTOR = 4;

/** Pure integer arithmetic over a typed array, REFERENCE_ROUNDS × 4096 steps (no allocation in the loop). */
export function referenceWorkload(): number {
  const a = new Int32Array(4096);
  for (let i = 0; i < a.length; i++) a[i] = Math.imul(i, 0x9e3779b1);
  let s = 0;
  for (let r = 0; r < REFERENCE_ROUNDS; r++) {
    for (let i = 0; i < a.length; i++) {
      s = Math.imul(s ^ a[i], 16777619);
      a[i] = s ^ (a[(i * 7 + r) & 4095] >>> 3);
    }
  }
  return s;
}

export interface LoadFactorOptions {
  /** The clock (ms); default performance.now. */
  now?: () => number;
  /** The workload; default referenceWorkload. */
  work?: () => unknown;
  /** Timed runs; the median counts (default 3, after one untimed warm-up run). */
  runs?: number;
}

const clamp = (f: number) => Math.min(MAX_FACTOR, Math.max(1, f));

/** The median reference time over REFERENCE_IDLE_MS, unclamped, timed now. */
function loadRatio(opts: LoadFactorOptions): number {
  const now = opts.now ?? (() => performance.now());
  const work = opts.work ?? referenceWorkload;
  const runs = opts.runs ?? 3;
  work();
  const ms: number[] = [];
  for (let k = 0; k < runs; k++) {
    const t = now();
    work();
    ms.push(now() - t);
  }
  ms.sort((a, b) => a - b);
  return ms[ms.length >> 1] / REFERENCE_IDLE_MS;
}

/** clamp(median reference time / REFERENCE_IDLE_MS, 1, MAX_FACTOR), timed now (for a short measurement). */
export function loadFactor(opts: LoadFactorOptions = {}): number {
  return clamp(loadRatio(opts));
}

/**
 * The load factor over a longer measurement: `sample()` right before it, between its parts (outside
 * the timed code) and right after; `factor()` is the clamped mean, so load that comes and goes
 * while the measurement runs counts as much as it lasted.
 */
export class LoadMeter {
  private ratios: number[] = [];
  constructor(private readonly opts: LoadFactorOptions = {}) {}

  sample(): void {
    this.ratios.push(loadRatio(this.opts));
  }

  factor(): number {
    if (!this.ratios.length) throw new Error('LoadMeter: no sample');
    return clamp(this.ratios.reduce((a, b) => a + b, 0) / this.ratios.length);
  }
}

/** Whether `measuredMs` is within `limitMs` scaled by the load factor. */
export function withinLimit(measuredMs: number, limitMs: number, factor: number): boolean {
  return measuredMs <= limitMs * factor;
}
