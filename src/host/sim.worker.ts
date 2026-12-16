// Web Worker entry: wires the transport and a timer loop to the simulation endpoint.
import { LOOP_MS, createSimEndpoint } from './simEndpoint';
import type { ToSim } from './simHost';

const endpoint = createSimEndpoint((msg, transfer) => self.postMessage(msg, { transfer: transfer ?? [] }), () => performance.now());
self.onmessage = (e: MessageEvent<ToSim>) => endpoint.handle(e.data);

const loop = () => {
  try { endpoint.tick(); } finally { setTimeout(loop, LOOP_MS); }
};
setTimeout(loop, LOOP_MS);
