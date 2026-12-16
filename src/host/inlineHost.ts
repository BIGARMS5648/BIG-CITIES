// SimHost on the main thread (tests, `?inline=1`, and the fallback when no Worker can start).
// Same endpoint and same message path as the worker, including structured cloning and buffer
// transfer, so both modes behave alike. The app loop drives it with pump(dtMs).
import type { SimStart } from '../sim/protocol';
import { createSimEndpoint, type SimEndpoint } from './simEndpoint';
import type { FromSim } from './simHost';
import { PortHost, type HostPort } from './workerHost';

interface InlineLink { port: HostPort; endpoint: SimEndpoint; clock: { now: number } }

function inlineLink(): InlineLink {
  let closed = false;
  let toHost: ((m: FromSim) => void) | null = null;
  const clock = { now: 0 };
  const endpoint = createSimEndpoint((msg, transfer) => {
    if (closed) return;
    toHost?.(structuredClone(msg, { transfer: transfer ?? [] })); // synchronous: results are visible right after pump()
  }, () => clock.now);
  const port: HostPort = {
    post(msg, transfer) {
      const copy = structuredClone(msg, { transfer: transfer ?? [] });
      queueMicrotask(() => { if (!closed) endpoint.handle(copy); }); // asynchronous like a worker: no re-entrancy
    },
    listen(onMessage) { toHost = onMessage; },
    close() { closed = true; },
  };
  return { port, endpoint, clock };
}

export class InlineHost extends PortHost {
  private readonly link: InlineLink;

  constructor(start: SimStart, now?: () => number) {
    const link = inlineLink();
    super(link.port, start, now);
    this.link = link;
  }

  /** Advances the simulation by `dtMs` of real time (at the current speed, capped like the worker). */
  override pump(dtMs: number): void {
    if (dtMs > 0 && Number.isFinite(dtMs)) this.link.clock.now += dtMs;
    this.link.endpoint.tick();
  }
}
