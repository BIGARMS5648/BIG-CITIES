// SimHost over a message port: request ids, the mirror world, frame interpolation and buffer
// recycling. spawnWorkerHost connects it to a real Web Worker; InlineHost to an in-memory endpoint.
import { FrameInterp } from '../app/loop';
import type {
  Command, CommandResult, FrameSnapshot, Query, QueryResult, SimStart, StatsSnapshot,
} from '../sim/protocol';
import { TICK_HZ } from '../sim/protocol';
import { World } from '../sim/world';
import type { FromSim, HostEvents, SimHost, ToSim } from './simHost';

/** The host's side of a transport. */
export interface HostPort {
  post(msg: ToSim, transfer?: Transferable[]): void;
  /** Registers the message handler and the handler for transport failures. Called once. */
  listen(onMessage: (msg: FromSim) => void, onError: (message: string) => void): void;
  /** Stops delivery in both directions (terminates a worker). */
  close(): void;
}

interface Pending { resolve(v: unknown): void; reject(e: Error): void }
type Listeners = { [K in keyof HostEvents]: Set<HostEvents[K]> };

export class PortHost implements SimHost {
  /** Resolves with the mirror world once the simulation is running; rejects if it cannot start. */
  readonly ready: Promise<World>;
  /** The main-thread mirror (null until ready). Updated from deltas; read-only for everyone else. */
  world: World | null = null;

  private nextId = 1;
  private pending = new Map<number, Pending>();
  private listeners: Listeners = { frame: new Set(), stats: new Set(), delta: new Set(), events: new Set(), fatal: new Set() };
  private interp = new FrameInterp<FrameSnapshot>(TICK_HZ);
  private stats: StatsSnapshot | null = null;
  /** Set once disposed or failed; every request rejects with it. */
  private dead: Error | null = null;
  private disposed = false;
  private settleReady!: { resolve(w: World): void; reject(e: Error): void };

  constructor(private readonly port: HostPort, start: SimStart, private readonly now: () => number = () => performance.now()) {
    this.ready = new Promise<World>((resolve, reject) => { this.settleReady = { resolve, reject }; });
    this.ready.catch(() => {}); // a failed start is reported to whoever awaits `ready`
    port.listen((m) => this.onMessage(m), (message) => this.fail(message));
    port.post({ k: 'init', start });
  }

  send(cmd: Command): Promise<CommandResult> {
    return this.request<CommandResult>((id) => ({ k: 'cmd', id, cmd }));
  }

  preview(cmd: Command): Promise<CommandResult> {
    return this.request<CommandResult>((id) => ({ k: 'preview', id, cmd }));
  }

  query<Q extends Query>(q: Q): Promise<QueryResult<Q>> {
    return this.request<QueryResult<Q>>((id) => ({ k: 'query', id, q }));
  }

  on<K extends keyof HostEvents>(k: K, cb: HostEvents[K]): () => void {
    const set = this.listeners[k] as Set<HostEvents[K]>;
    set.add(cb);
    return () => { set.delete(cb); };
  }

  frames(): { prev: FrameSnapshot | null; cur: FrameSnapshot | null } {
    return { prev: this.interp.prev, cur: this.interp.cur };
  }

  frameAlpha(now: number = this.now()): number {
    return this.interp.alpha(now);
  }

  lastStats(): StatsSnapshot | null {
    return this.stats;
  }

  pump(_dtMs: number): void {}

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (!this.dead) this.kill(new Error('SimHost disposed'));
    this.port.close();
    for (const set of Object.values(this.listeners)) set.clear();
  }

  private request<T>(make: (id: number) => ToSim): Promise<T> {
    if (this.dead) return Promise.reject(this.dead);
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.port.post(make(id));
    });
  }

  private emit<K extends keyof HostEvents>(k: K, ...args: Parameters<HostEvents[K]>): void {
    for (const cb of this.listeners[k]) {
      try {
        (cb as (...a: Parameters<HostEvents[K]>) => void)(...args);
      } catch (e) {
        queueMicrotask(() => { throw e; }); // report without starving the other listeners
      }
    }
  }

  private onMessage(m: FromSim): void {
    if (this.dead) return;
    switch (m.k) {
      case 'ready': {
        let w: World;
        try {
          w = World.fromSnapshot(m.world);
        } catch (e) {
          this.fail(e instanceof Error ? e.message : String(e));
          break;
        }
        this.world = w;
        this.stats = m.stats;
        this.settleReady.resolve(w);
        break;
      }
      case 'result': {
        const p = this.pending.get(m.id);
        if (!p) break;
        this.pending.delete(m.id);
        if ('error' in m) p.reject(new Error(m.error));
        else p.resolve(m.value);
        break;
      }
      case 'frame': {
        const dropped = this.interp.push(m.frame, this.now(), m.mul);
        const buf = dropped?.data.buffer;
        if (buf && buf.byteLength > 0) this.port.post({ k: 'recycle', buf: buf as ArrayBuffer }, [buf as ArrayBuffer]);
        this.emit('frame', m.frame);
        break;
      }
      case 'stats':
        this.stats = m.stats;
        this.emit('stats', m.stats);
        break;
      case 'delta':
        this.world?.applyDelta(m.delta);
        this.emit('delta', m.delta);
        break;
      case 'events':
        this.emit('events', m.events);
        break;
      case 'fatal':
        this.fail(m.message);
        break;
    }
  }

  private fail(message: string): void {
    if (this.dead) return;
    this.kill(new Error(message));
    this.emit('fatal', { message });
  }

  private kill(err: Error): void {
    this.dead = err;
    this.settleReady.reject(err);
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
  }
}

/** A worker-backed host. Throws if the Worker cannot be constructed (createSimHost falls back to inline). */
export function spawnWorkerHost(start: SimStart): PortHost {
  const worker = new Worker(new URL('./sim.worker.ts', import.meta.url), { type: 'module' });
  const port: HostPort = {
    post: (msg, transfer) => worker.postMessage(msg, transfer ?? []),
    listen(onMessage, onError) {
      worker.onmessage = (e: MessageEvent<FromSim>) => onMessage(e.data);
      worker.onerror = (e: ErrorEvent) => onError(e.message || 'Simulation worker error');
      worker.onmessageerror = () => onError('Simulation worker message could not be read');
    },
    close: () => worker.terminate(),
  };
  return new PortHost(port, start);
}
