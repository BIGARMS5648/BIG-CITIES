export interface Loudnorm {
  input_i: number;
  input_tp: number;
  input_lra: number;
  input_thresh: number;
  output_i: number;
  output_tp: number;
  output_lra: number;
  output_thresh: number;
  target_offset: number;
  normalization_type: string;
}
export interface LoudnormTarget {
  I: number;
  TP: number;
  LRA: number;
}
export interface LoopPlan {
  start: number;
  loop: number;
  fade: number;
  /** Seconds read from the source: loop + fade. */
  section: number;
}
export const MUSIC_FADE_IN: number;
export const MUSIC_FADE_OUT: number;
export const LOOP_MIN: number;
export const LOOP_MAX: number;
export const FADE_MIN: number;
export const FADE_MAX: number;
export function parseLoudnormJson(stderr: string): Loudnorm;
export function loudnormFilter(target: LoudnormTarget, measured?: Loudnorm): string;
export function musicFadeFilter(duration: number): string;
export function planLoop(p: { start: number; loop: number; fade: number }, sourceDuration?: number): LoopPlan;
export function ambienceLoopGraph(plan: LoopPlan): string;
