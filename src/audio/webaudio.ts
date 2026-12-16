/**
 * The small slice of WebAudio the engine uses. The real AudioContext satisfies it
 * structurally; tests inject a fake.
 */
export interface ParamLike {
  value: number;
  setValueAtTime(v: number, t: number): unknown;
  linearRampToValueAtTime(v: number, t: number): unknown;
  setValueCurveAtTime(curve: Float32Array, t: number, duration: number): unknown;
  cancelScheduledValues(t: number): unknown;
  /** Where supported: cancels scheduled changes but keeps the value reached at `t`. */
  cancelAndHoldAtTime?(t: number): unknown;
}
export interface NodeLike {
  connect(dest: NodeLike): unknown;
  disconnect(): void;
}
export interface GainNodeLike extends NodeLike {
  readonly gain: ParamLike;
}
export interface CompressorNodeLike extends NodeLike {
  readonly threshold: ParamLike;
  readonly knee: ParamLike;
  readonly ratio: ParamLike;
  readonly attack: ParamLike;
  readonly release: ParamLike;
}
export interface PannerNodeLike extends NodeLike {
  readonly pan: ParamLike;
}
export interface BufferLike {
  readonly duration: number;
}
export interface SourceNodeLike extends NodeLike {
  buffer: BufferLike | null;
  loop: boolean;
  readonly playbackRate: ParamLike;
  onended: (() => void) | null;
  start(when?: number, offset?: number): void;
  stop(when?: number): void;
}
export interface ContextLike {
  readonly currentTime: number;
  readonly state: string;
  readonly destination: NodeLike;
  createGain(): GainNodeLike;
  createStereoPanner(): PannerNodeLike;
  createBufferSource(): SourceNodeLike;
  createDynamicsCompressor(): CompressorNodeLike;
  decodeAudioData(data: ArrayBuffer): Promise<BufferLike>;
  resume(): Promise<void>;
  suspend(): Promise<void>;
  close(): Promise<void>;
}
