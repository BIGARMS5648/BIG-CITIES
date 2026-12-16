export const TARGET_PEAK_DB: number;
export const MAX_BOOST_DB: number;
/** Peak level in dB from ffmpeg volumedetect output (-Infinity for digital silence); null if not found. */
export function parseMaxVolume(ffmpegStderr: string): number | null;
/** Gain (dB) that brings `peakDb` to `target`, never boosting by more than `maxBoost`; non-finite peak → 0. */
export function gainFor(peakDb: number, target?: number, maxBoost?: number): number;
