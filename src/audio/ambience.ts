import type { AmbienceLayer } from '../content/music';
import type { BufferLike, ContextLike, GainNodeLike, NodeLike } from './webaudio';

export interface AmbienceScene {
  /** Camera height above ground. */
  height: number;
  /** Shares 0..1 of the tiles near the camera target. */
  road: number;
  nature: number;
  water: number;
  buildings: number;
}

export interface AmbienceMixer {
  setScene(s: AmbienceScene): void;
  update(dt: number): void;
}

export const AMBIENCE_LAYERS: readonly AmbienceLayer[] = ['traffic', 'nature', 'water', 'wind', 'city'];

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

/** Target gain per layer: wind rises with height while the ground layers fall. */
export function ambienceTargets(s: AmbienceScene): Record<AmbienceLayer, number> {
  const t = clamp01((s.height - 20) / 130);
  const high = t * t * (3 - 2 * t);
  const ground = 1 - 0.75 * high;
  return {
    wind: clamp01(0.08 + 0.92 * high),
    traffic: clamp01(s.road * 2.5) * ground,
    nature: clamp01(s.nature * 1.5) * ground,
    water: clamp01(s.water * 2) * ground,
    city: clamp01(s.buildings * 1.5) * ground,
  };
}

export const AMBIENCE_TIME_CONSTANT = 0.5;
const START_THRESHOLD = 0.01;

export interface AmbienceDeps {
  /** Context and bus input, or null before unlock. */
  host(): { ctx: ContextLike; out: NodeLike } | null;
  /** Loop file per layer (content table); layers without a file are skipped. */
  files: Partial<Record<AmbienceLayer, string>>;
  load(file: string): Promise<BufferLike | null>;
  random(): number;
}

interface LayerState {
  gain: number;
  node: GainNodeLike | null;
  starting: boolean;
}

export function createAmbienceMixer(deps: AmbienceDeps): AmbienceMixer {
  let targets = ambienceTargets({ height: 20, road: 0, nature: 0, water: 0, buildings: 0 });
  const layers = new Map<AmbienceLayer, LayerState>();
  for (const l of AMBIENCE_LAYERS) layers.set(l, { gain: 0, node: null, starting: false });

  const startLayer = (layer: AmbienceLayer, st: LayerState, file: string): void => {
    st.starting = true;
    void deps.load(file).then((buffer) => {
      const host = deps.host();
      if (!buffer || !host) return; // stays `starting`: a failed layer is not retried
      const node = host.ctx.createGain();
      node.gain.value = st.gain;
      node.connect(host.out);
      const src = host.ctx.createBufferSource();
      src.buffer = buffer;
      src.loop = true;
      src.connect(node);
      src.start(0, deps.random() * buffer.duration);
      st.node = node;
    });
  };

  return {
    setScene(s) {
      targets = ambienceTargets(s);
    },
    update(dt) {
      const host = deps.host();
      if (!host) return;
      const k = 1 - Math.exp(-Math.max(0, dt) / AMBIENCE_TIME_CONSTANT);
      for (const layer of AMBIENCE_LAYERS) {
        const st = layers.get(layer)!;
        st.gain += (targets[layer] - st.gain) * k;
        const file = deps.files[layer];
        if (!file) continue;
        if (!st.node && !st.starting && targets[layer] > START_THRESHOLD) startLayer(layer, st, file);
        if (st.node) st.node.gain.value = st.gain;
      }
    },
  };
}
