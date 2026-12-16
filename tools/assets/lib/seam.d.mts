export interface SeamReport {
  edgeDeltaDb: number;
  windowDeltaP99Db: number;
  seamStep: number;
  maxInnerStep: number;
  p9999Step: number;
  headSilenceMs: number;
  tailSilenceMs: number;
}
export function rmsDb(samples: ArrayLike<number>, from: number, count: number): number;
export function seamReport(samples: Float32Array, sampleRate: number): SeamReport;
