// Fixed-step timing and frame interpolation. Pure: callers pass all times in, so both hosts
// (and tests) share it.

/**
 * Turns real elapsed time into a whole number of fixed simulation steps. Catch-up after a stall
 * is capped at `maxStepsPerFrame`; the rest of the backlog is dropped, not carried over.
 */
export class FixedStepper {
  private acc = 0;
  private readonly stepMs: number;

  constructor(hz: number, private readonly maxStepsPerFrame: number) {
    if (!(hz > 0) || !Number.isFinite(hz)) throw new RangeError(`FixedStepper: hz must be > 0, got ${hz}`);
    if (!Number.isInteger(maxStepsPerFrame) || maxStepsPerFrame < 1) {
      throw new RangeError(`FixedStepper: maxStepsPerFrame must be an integer >= 1, got ${maxStepsPerFrame}`);
    }
    this.stepMs = 1000 / hz;
  }

  /**
   * `dtMs`: real time since the last call; `speedMul`: 0 = paused. Returns the steps to run now
   * and the fraction of the next step already accumulated. Invalid dt values count as 0.
   */
  advance(dtMs: number, speedMul: number): { steps: number; alpha: number } {
    if (speedMul > 0 && dtMs > 0 && Number.isFinite(dtMs) && Number.isFinite(speedMul)) this.acc += dtMs * speedMul;
    let steps = Math.floor(this.acc / this.stepMs + 1e-9);
    if (steps > this.maxStepsPerFrame) {
      steps = this.maxStepsPerFrame;
      this.acc = 0; // drop the backlog
    } else {
      this.acc = Math.max(0, this.acc - steps * this.stepMs);
    }
    return { steps, alpha: Math.min(1, this.acc / this.stepMs) };
  }
}

/** A frame arriving later than this after the previous one is shown as is (no interpolation across the gap). */
export const SNAP_GAP_MS = 250;

/**
 * Keeps the two newest frames and their arrival times and says how far to blend from `prev`
 * to `cur`. Rendering runs one frame behind: alpha is 0 when `cur` arrives and reaches 1 after
 * the real time the ticks between the two frames take at the current speed.
 */
export class FrameInterp<F extends { tick: number }> {
  prev: F | null = null;
  cur: F | null = null;
  private tPrev = 0;
  private tCur = 0;
  private mul = 1;

  constructor(private readonly hz: number) {}

  /** Adds the newest frame; returns the frame that dropped out (to recycle its buffer), if any. */
  push(frame: F, arrivedAt: number, speedMul: number): F | null {
    const dropped = this.prev;
    this.prev = this.cur;
    this.tPrev = this.tCur;
    this.cur = frame;
    this.tCur = arrivedAt;
    this.mul = speedMul;
    return dropped;
  }

  alpha(now: number): number {
    const { prev, cur } = this;
    if (!prev || !cur || !(this.mul > 0)) return 1;
    if (this.tCur - this.tPrev > SNAP_GAP_MS) return 1;
    const ticks = cur.tick - prev.tick;
    if (ticks <= 0) return 1;
    const duration = (ticks * 1000) / (this.hz * this.mul);
    const a = (now - this.tCur) / duration;
    return a <= 0 ? 0 : a >= 1 ? 1 : a;
  }
}
