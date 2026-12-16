// The main thread's handle on the simulation, and the messages between the host and the
// simulation endpoint (in a Web Worker, or on the main thread for InlineHost).
import type { WorldDelta } from '../sim/delta';
import type {
  Command, CommandResult, FrameSnapshot, Query, QueryResult, SimEvent, SimStart, StatsSnapshot,
} from '../sim/protocol';
import type { World, WorldSnapshot } from '../sim/world';
import { InlineHost } from './inlineHost';
import { spawnWorkerHost, type PortHost } from './workerHost';

export interface HostEvents {
  frame(f: FrameSnapshot): void;
  stats(s: StatsSnapshot): void;
  /** Called after the delta has been applied to the mirror world. */
  delta(d: WorldDelta): void;
  events(e: SimEvent[]): void;
  /** The simulation stopped (worker crash or a failing step); every later request rejects. */
  fatal(err: { message: string }): void;
}

export interface SimHost {
  send(cmd: Command): Promise<CommandResult>;
  /** Whether `cmd` would succeed and its cost, without changing state. */
  preview(cmd: Command): Promise<CommandResult>;
  on<K extends keyof HostEvents>(k: K, cb: HostEvents[K]): () => void;
  query<Q extends Query>(q: Q): Promise<QueryResult<Q>>;
  /** The two newest frames. Do not keep `data` of a frame once it has dropped out of this pair. */
  frames(): { prev: FrameSnapshot | null; cur: FrameSnapshot | null };
  /** Blend factor from `prev` to `cur` at `now` (default: the host clock, performance.now()). */
  frameAlpha(now?: number): number;
  /** The newest stats (from `ready` on), or null. */
  lastStats(): StatsSnapshot | null;
  /** Call every animation frame with the real elapsed ms. Drives InlineHost; a no-op for the worker. */
  pump(dtMs: number): void;
  dispose(): void;
}

/** Host → simulation. */
export type ToSim =
  | { k: 'init'; start: SimStart }
  | { k: 'cmd'; id: number; cmd: Command }
  | { k: 'preview'; id: number; cmd: Command }
  | { k: 'query'; id: number; q: Query }
  /** A frame buffer the host no longer uses (transferred back for reuse). */
  | { k: 'recycle'; buf: ArrayBuffer };

/** Simulation → host. */
export type FromSim =
  | { k: 'ready'; world: WorldSnapshot; stats: StatsSnapshot }
  | { k: 'result'; id: number; value: unknown }
  | { k: 'result'; id: number; error: string }
  /** `mul`: the speed multiplier the frame was produced at (for interpolation). */
  | { k: 'frame'; frame: FrameSnapshot; mul: number }
  | { k: 'stats'; stats: StatsSnapshot }
  | { k: 'delta'; delta: WorldDelta }
  | { k: 'events'; events: SimEvent[] }
  | { k: 'fatal'; message: string };

export type HostMode = 'worker' | 'inline';

let warnedFallback = false;

function modeFromUrl(): HostMode {
  const search = typeof location === 'undefined' ? '' : location.search;
  return new URLSearchParams(search).get('inline') === '1' ? 'inline' : 'worker';
}

/**
 * Starts a simulation and resolves once its mirror world is ready. `mode` defaults to 'worker'
 * ('inline' with `?inline=1` in the URL). If the Worker cannot be constructed, falls back to
 * inline (warning once per page).
 */
export async function createSimHost(start: SimStart, mode: HostMode = modeFromUrl()): Promise<{ host: SimHost; world: World }> {
  let host: PortHost;
  if (mode === 'worker') {
    try {
      host = spawnWorkerHost(start);
    } catch (err) {
      if (!warnedFallback) console.warn('Simulation worker unavailable, running on the main thread:', err);
      warnedFallback = true;
      host = new InlineHost(start);
    }
  } else {
    host = new InlineHost(start);
  }
  try {
    const world = await host.ready;
    return { host, world };
  } catch (err) {
    host.dispose();
    throw err;
  }
}
