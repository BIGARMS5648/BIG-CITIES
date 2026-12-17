// The simulation side of the host protocol, independent of the transport: the worker shim
// (sim.worker.ts) and InlineHost both drive it. Owns the Sim, the fixed stepper and the frame
// buffer pool.
import { FixedStepper } from '../app/loop';
import { transferablesOf } from '../sim/delta';
import { SPEED_MULS, TICK_HZ, type SimStart } from '../sim/protocol';
import { Sim } from '../sim/sim';
import { snapshotTransferables } from '../sim/world';
import type { FromSim, ToSim } from './simHost';

/** Most ticks one loop iteration runs; the rest of a backlog is dropped. */
export const MAX_STEPS_PER_FRAME = 8;
/** Real time between stats messages (4 per second). */
export const STATS_INTERVAL_MS = 250;
/** Worker loop period. */
export const LOOP_MS = 10;

export type PostFn = (msg: FromSim, transfer?: Transferable[]) => void;

/** A few reusable frame buffers, so a busy city does not allocate a new one every tick. */
export class FramePool {
  private bufs: ArrayBuffer[] = [];

  constructor(private readonly capacity = 4) {}

  get size(): number {
    return this.bufs.length;
  }

  /** A view of exactly `floats` floats, on a pooled buffer when one is large enough. */
  take(floats: number): Float32Array {
    if (floats === 0) return new Float32Array(0);
    const bytes = floats * 4;
    const i = this.bufs.findIndex((b) => b.byteLength >= bytes);
    if (i < 0) return new Float32Array(floats);
    const [buf] = this.bufs.splice(i, 1);
    return new Float32Array(buf, 0, floats);
  }

  give(buf: ArrayBuffer): void {
    if (!(buf instanceof ArrayBuffer) || buf.byteLength === 0) return; // empty or detached
    this.bufs.push(buf);
    if (this.bufs.length > this.capacity) {
      this.bufs.sort((a, b) => b.byteLength - a.byteLength);
      this.bufs.length = this.capacity; // keep the largest
    }
  }
}

export interface SimEndpoint {
  handle(msg: ToSim): void;
  /** One loop iteration: run the due ticks and post their results. */
  tick(): void;
  /** The running Sim (null before init and after a fatal error). For tests and tools. */
  readonly sim: Sim | null;
  readonly poolSize: number;
}

const errorMessage = (e: unknown) => (e instanceof Error ? e.message : String(e));

function startSim(start: SimStart): Sim {
  return 'load' in start ? Sim.load(start.load) : new Sim({ seed: start.seed, preset: start.preset, sandbox: start.sandbox });
}

export function createSimEndpoint(post: PostFn, now: () => number): SimEndpoint {
  let sim: Sim | null = null;
  let stopped = false;
  const stepper = new FixedStepper(TICK_HZ, MAX_STEPS_PER_FRAME);
  const pool = new FramePool();
  const take = (n: number) => pool.take(n);
  let lastNow = 0;
  let lastStats = 0;

  const fatal = (e: unknown) => {
    stopped = true;
    sim = null;
    post({ k: 'fatal', message: errorMessage(e) });
  };

  const postFrame = (s: Sim) => {
    const frame = s.frame(take);
    post({ k: 'frame', frame, mul: SPEED_MULS[s.speed] }, frame.data.byteLength ? [frame.data.buffer as ArrayBuffer] : []);
  };

  /** Posts the pending delta and events (the delta first, so the mirror is current for event handlers). */
  const flush = (s: Sim) => {
    const delta = s.takeDelta();
    if (delta) post({ k: 'delta', delta }, transferablesOf(delta));
    const events = s.takeEvents();
    if (events.length) post({ k: 'events', events });
  };

  const init = (start: SimStart) => {
    if (sim || stopped) { fatal(new Error('Simulation already initialized')); return; }
    let s: Sim;
    try {
      s = startSim(start);
    } catch (e) {
      fatal(e);
      return;
    }
    sim = s;
    s.takeDelta(); // the snapshot already contains everything
    const world = s.world.snapshot();
    post({ k: 'ready', world, stats: s.stats() }, snapshotTransferables(world));
    postFrame(s);
    lastNow = lastStats = now();
  };

  const request = (id: number, run: (s: Sim) => unknown, afterOk?: (s: Sim) => void) => {
    const s = sim;
    if (!s) {
      post({ k: 'result', id, error: stopped ? 'Simulation stopped' : 'Simulation not initialized' });
      return;
    }
    let value: unknown;
    try {
      value = run(s);
    } catch (e) {
      flush(s);
      post({ k: 'result', id, error: errorMessage(e) });
      return;
    }
    flush(s);
    afterOk?.(s);
    post({ k: 'result', id, value });
  };

  return {
    get sim() { return sim; },
    get poolSize() { return pool.size; },

    handle(msg) {
      switch (msg.k) {
        case 'init': init(msg.start); break;
        case 'cmd':
          request(msg.id, (s) => s.apply(msg.cmd), (s) => {
            post({ k: 'stats', stats: s.stats() });
            // A command can remove vehicles (a road edit) while no tick runs (paused): show it now.
            postFrame(s);
          });
          break;
        case 'preview': request(msg.id, (s) => s.preview(msg.cmd)); break;
        case 'query': request(msg.id, (s) => s.query(msg.q)); break;
        case 'recycle': pool.give(msg.buf); break;
      }
    },

    tick() {
      const s = sim;
      if (!s) return;
      const t = now();
      const { steps } = stepper.advance(t - lastNow, SPEED_MULS[s.speed]);
      lastNow = t;
      try {
        for (let i = 0; i < steps; i++) s.step();
      } catch (e) {
        fatal(e);
        return;
      }
      flush(s);
      if (steps > 0) postFrame(s);
      if (t - lastStats >= STATS_INTERVAL_MS) {
        lastStats = t;
        post({ k: 'stats', stats: s.stats() });
      }
    },
  };
}
