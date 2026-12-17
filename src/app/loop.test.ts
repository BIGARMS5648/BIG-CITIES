import { describe, expect, test } from 'vitest';
import { FixedStepper, FrameInterp, SNAP_GAP_MS, startFrameLoop } from './loop';

describe('FixedStepper', () => {
  test('FixedStepper caps catch-up and drops the backlog', () => {
    const f = new FixedStepper(20, 5);
    expect(f.advance(10_000, 1).steps).toBe(5); // tab hidden for 10 s
    expect(f.advance(50, 1).steps).toBe(1); // the backlog was dropped
    expect(f.advance(50, 0).steps).toBe(0); // paused
  });

  test('accumulates partial steps and reports alpha', () => {
    const f = new FixedStepper(20, 8);
    let r = f.advance(20, 1);
    expect(r.steps).toBe(0);
    expect(r.alpha).toBeCloseTo(0.4);
    r = f.advance(40, 1);
    expect(r.steps).toBe(1);
    expect(r.alpha).toBeCloseTo(0.2);
  });

  test('speed multiplier scales steps per real second', () => {
    const count = (mul: number) => {
      const f = new FixedStepper(20, 8);
      let n = 0;
      for (let i = 0; i < 100; i++) n += f.advance(10, mul).steps; // 1 s of 10 ms frames
      return n;
    };
    expect(count(1)).toBe(20);
    expect(count(2)).toBe(40);
    expect(count(4)).toBe(80);
    expect(count(0)).toBe(0);
  });

  test('pausing keeps the accumulator and bad dt values are ignored', () => {
    const f = new FixedStepper(20, 8);
    f.advance(30, 1);
    expect(f.advance(1000, 0)).toEqual({ steps: 0, alpha: expect.closeTo(0.6) });
    expect(f.advance(Number.NaN, 1).steps).toBe(0);
    expect(f.advance(-500, 1).steps).toBe(0);
    expect(f.advance(Number.POSITIVE_INFINITY, 1).steps).toBe(0);
    expect(f.advance(20, 1).steps).toBe(1);
  });

  test('rejects invalid construction', () => {
    expect(() => new FixedStepper(0, 5)).toThrow(RangeError);
    expect(() => new FixedStepper(20, 0)).toThrow(RangeError);
  });
});

describe('FrameInterp', () => {
  const fr = (tick: number) => ({ tick });

  test('alpha is 1 until two frames exist', () => {
    const fi = new FrameInterp<{ tick: number }>(20);
    expect(fi.alpha(0)).toBe(1);
    fi.push(fr(1), 100, 1);
    expect(fi.alpha(100)).toBe(1);
    expect(fi.cur?.tick).toBe(1);
    expect(fi.prev).toBeNull();
  });

  test('interpolates from prev to cur over one tick interval after cur arrives', () => {
    const fi = new FrameInterp<{ tick: number }>(20);
    fi.push(fr(1), 1000, 1);
    fi.push(fr(2), 1050, 1);
    expect(fi.alpha(1050)).toBe(0);
    expect(fi.alpha(1075)).toBeCloseTo(0.5);
    expect(fi.alpha(1100)).toBe(1);
    expect(fi.alpha(5000)).toBe(1);
    expect(fi.alpha(900)).toBe(0);
  });

  test('the interval follows the speed multiplier and the tick gap', () => {
    const fi = new FrameInterp<{ tick: number }>(20);
    fi.push(fr(1), 1000, 4);
    fi.push(fr(3), 1025, 4); // two ticks at 4x = 25 ms
    expect(fi.alpha(1025 + 12.5)).toBeCloseTo(0.5);
  });

  test('snaps after a stall instead of interpolating across the gap', () => {
    const fi = new FrameInterp<{ tick: number }>(20);
    fi.push(fr(1), 1000, 1);
    fi.push(fr(4), 1000 + SNAP_GAP_MS + 1, 1); // several ticks happened at once (catch-up)
    expect(fi.alpha(1000 + SNAP_GAP_MS + 1)).toBe(1);
    // The next regular frame interpolates again.
    fi.push(fr(5), 1000 + SNAP_GAP_MS + 51, 1);
    expect(fi.alpha(1000 + SNAP_GAP_MS + 51)).toBe(0);
  });

  test('resuming after a pause (one tick after a long gap) slides that tick instead of jumping it', () => {
    const fi = new FrameInterp<{ tick: number }>(20);
    fi.push(fr(1), 0, 1);
    fi.push(fr(2), 1000, 1); // the first tick after a one-second pause or a tab return
    expect(fi.alpha(1000)).toBe(0);
    expect(fi.alpha(1025)).toBeCloseTo(0.5);
    expect(fi.alpha(1050)).toBe(1);
  });

  test('a frame with the tick the newest one has (sent after a command) replaces it and the glide goes on', () => {
    const fi = new FrameInterp<{ tick: number; tag?: string }>(20);
    fi.push({ tick: 1 }, 1000, 1);
    const cur = { tick: 2, tag: 'ticked' };
    fi.push(cur, 1050, 1);
    expect(fi.alpha(1075)).toBeCloseTo(0.5);
    const again = { tick: 2, tag: 'after the command' };
    expect(fi.push(again, 1075, 0)).toBe(cur); // the replaced frame is handed back for recycling
    expect(fi.cur).toBe(again);
    expect(fi.prev?.tick).toBe(1);
    expect(fi.alpha(1075)).toBeCloseTo(0.5); // no jump to 1 (not even with speed 0 in the message)
    expect(fi.alpha(1100)).toBe(1);
  });

  test('paused or non-advancing frames show the newest frame', () => {
    const fi = new FrameInterp<{ tick: number }>(20);
    fi.push(fr(5), 1000, 1);
    fi.push(fr(5), 1050, 1);
    expect(fi.alpha(1050)).toBe(1);
    fi.push(fr(6), 1100, 0);
    expect(fi.alpha(1100)).toBe(1);
  });

  test('push returns the frame that dropped out so its buffer can be recycled', () => {
    const fi = new FrameInterp<{ tick: number }>(20);
    const a = fr(1), b = fr(2), c = fr(3);
    expect(fi.push(a, 0, 1)).toBeNull();
    expect(fi.push(b, 50, 1)).toBeNull();
    expect(fi.push(c, 100, 1)).toBe(a);
    expect(fi.prev).toBe(b);
    expect(fi.cur).toBe(c);
  });
});

describe('startFrameLoop', () => {
  function fakeWin() {
    let next = 1;
    const pending = new Map<number, (t: number) => void>();
    return {
      requestAnimationFrame: (cb: (t: number) => void) => { pending.set(next, cb); return next++; },
      cancelAnimationFrame: (id: number) => { pending.delete(id); },
      pendingCount: () => pending.size,
      run(t: number) {
        const cbs = [...pending.values()];
        pending.clear();
        for (const cb of cbs) cb(t);
      },
    };
  }

  test('calls the frame with dt in seconds (first frame 1/60) and the timestamp', () => {
    const win = fakeWin();
    const calls: Array<[number, number]> = [];
    startFrameLoop(win, (dt, now) => calls.push([dt, now]));
    win.run(1000);
    win.run(1016);
    expect(calls[0]![0]).toBeCloseTo(1 / 60);
    expect(calls[1]).toEqual([expect.closeTo(0.016, 6), 1016]);
  });

  test('clamps dt to 0.1 s after a stall', () => {
    const win = fakeWin();
    const dts: number[] = [];
    startFrameLoop(win, (dt) => dts.push(dt));
    win.run(0);
    win.run(5000);
    expect(dts[1]).toBe(0.1);
  });

  test('stop cancels the pending frame and nothing runs afterwards', () => {
    const win = fakeWin();
    let n = 0;
    const stop = startFrameLoop(win, () => { n++; });
    win.run(0);
    stop();
    expect(win.pendingCount()).toBe(0);
    win.run(16);
    expect(n).toBe(1);
    stop(); // twice is fine
  });

  test('stopping from inside the frame does not schedule another one', () => {
    const win = fakeWin();
    let stop = () => {};
    stop = startFrameLoop(win, () => stop());
    win.run(0);
    expect(win.pendingCount()).toBe(0);
  });
});
