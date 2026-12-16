/** In-memory WebAudio stand-ins for unit tests (there is no WebAudio in node). */
import type {
  BufferLike,
  ContextLike,
  CompressorNodeLike,
  GainNodeLike,
  NodeLike,
  ParamLike,
  PannerNodeLike,
  SourceNodeLike,
} from './webaudio';

export const flush = async (): Promise<void> => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
};

export class FakeParam implements ParamLike {
  calls: Array<[string, ...number[]]> = [];
  constructor(public value = 1) {}
  setValueAtTime(v: number, t: number): void {
    this.calls.push(['set', v, t]);
    this.value = v;
  }
  linearRampToValueAtTime(v: number, t: number): void {
    this.calls.push(['ramp', v, t]);
    this.value = v;
  }
  setValueCurveAtTime(curve: Float32Array, t: number, d: number): void {
    this.calls.push(['curve', curve[0], curve[curve.length - 1], t, d]);
  }
  cancelAndHoldAtTime?: (t: number) => void;
  cancelScheduledValues(t: number): void {
    this.calls.push(['cancel', t]);
  }
}

export class FakeNode implements NodeLike {
  outputs: NodeLike[] = [];
  disconnected = false;
  connect(dest: NodeLike): void {
    this.outputs.push(dest);
  }
  disconnect(): void {
    this.disconnected = true;
  }
}

export class FakeCompressor extends FakeNode implements CompressorNodeLike {
  readonly threshold = new FakeParam(-24);
  readonly knee = new FakeParam(30);
  readonly ratio = new FakeParam(12);
  readonly attack = new FakeParam(0.003);
  readonly release = new FakeParam(0.25);
}
export class FakeGain extends FakeNode implements GainNodeLike {
  readonly gain = new FakeParam(1);
}
export class FakePanner extends FakeNode implements PannerNodeLike {
  readonly pan = new FakeParam(0);
}
export class FakeSource extends FakeNode implements SourceNodeLike {
  buffer: BufferLike | null = null;
  loop = false;
  readonly playbackRate = new FakeParam(1);
  onended: (() => void) | null = null;
  startArgs: number[] | null = null;
  stopArgs: number[] | null = null;
  start(when?: number, offset?: number): void {
    this.startArgs = [when ?? 0, offset ?? 0];
  }
  stop(when?: number): void {
    this.stopArgs = [when ?? 0];
  }
  /** Simulates playback reaching its end. */
  end(): void {
    this.onended?.();
  }
}

export class FakeContext implements ContextLike {
  currentTime = 0;
  state = 'suspended';
  readonly destination = new FakeNode();
  gains: FakeGain[] = [];
  panners: FakePanner[] = [];
  sources: FakeSource[] = [];
  compressors: FakeCompressor[] = [];
  decoded: ArrayBuffer[] = [];
  /** Decoding throws for byte arrays that start with 0xff. */
  calls: string[] = [];
  createGain(): GainNodeLike {
    const g = new FakeGain();
    this.gains.push(g);
    return g;
  }
  createStereoPanner(): PannerNodeLike {
    const p = new FakePanner();
    this.panners.push(p);
    return p;
  }
  createBufferSource(): SourceNodeLike {
    const s = new FakeSource();
    this.sources.push(s);
    return s;
  }
  createDynamicsCompressor(): CompressorNodeLike {
    const c = new FakeCompressor();
    this.compressors.push(c);
    return c;
  }
  async decodeAudioData(data: ArrayBuffer): Promise<BufferLike> {
    this.decoded.push(data);
    if (new Uint8Array(data)[0] === 0xff) throw new Error('bad data');
    return { duration: 1 };
  }
  async resume(): Promise<void> {
    this.calls.push('resume');
    this.state = 'running';
  }
  async suspend(): Promise<void> {
    this.calls.push('suspend');
    this.state = 'suspended';
  }
  async close(): Promise<void> {
    this.calls.push('close');
    this.state = 'closed';
  }
}
