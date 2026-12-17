// Fixed-step timing, frame interpolation and the animation-frame loop. Pure: callers pass all
// times (and the window) in, so both hosts, the scenes, the game and tests share it.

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
    if (this.cur && frame.tick === this.cur.tick) {
      // The same tick again (a frame after a command): it is the newer word on that tick (vehicles may be gone),
      // and the glide from prev to it goes on as it was: same arrival time, same multiplier.
      const old = this.cur;
      this.cur = frame;
      return old;
    }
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
    const ticks = cur.tick - prev.tick;
    // A long gap between frames that span several ticks (a stalled tab, a pause) is not worth sliding; one tick is.
    if (this.tCur - this.tPrev > SNAP_GAP_MS && ticks > 1) return 1;
    if (ticks <= 0) return 1;
    const duration = (ticks * 1000) / (this.hz * this.mul);
    const a = (now - this.tCur) / duration;
    return a <= 0 ? 0 : a >= 1 ? 1 : a;
  }
}

/** The part of `window` the frame loop needs. */
export interface FrameWindow {
  requestAnimationFrame(cb: (now: number) => void): number;
  cancelAnimationFrame(id: number): void;
}

/** The longest frame step passed on to `frame`, in seconds: a stalled tab must not jump the camera or effects. */
export const MAX_FRAME_DT = 0.1;

/**
 * Runs `frame(dtSeconds, nowMs)` on every animation frame (the first with dt = 1/60). Returns a
 * function that stops the loop; stopping from inside `frame` is fine. To resume after a stop
 * (e.g. a restored WebGL context), start a new loop.
 */
export function startFrameLoop(win: FrameWindow, frame: (dtSeconds: number, nowMs: number) => void): () => void {
  let raf = 0;
  let last: number | null = null;
  let stopped = false;
  const step = (now: number) => {
    raf = 0;
    if (stopped) return;
    const dt = last !== null ? Math.min(MAX_FRAME_DT, (now - last) / 1000) : 1 / 60;
    last = now;
    frame(dt, now);
    if (!stopped) raf = win.requestAnimationFrame(step);
  };
  raf = win.requestAnimationFrame(step);
  return () => {
    stopped = true;
    if (raf) win.cancelAnimationFrame(raf);
    raf = 0;
  };
}
