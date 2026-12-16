// Peak normalisation arithmetic for the audio build.
export const TARGET_PEAK_DB = -3;
export const MAX_BOOST_DB = 12;

/** Parses `max_volume: -4.2 dB` from ffmpeg's volumedetect output; null when absent. */
export function parseMaxVolume(ffmpegStderr) {
  const m = /max_volume:\s*(-?(?:\d+(?:\.\d+)?|inf))\s*dB/.exec(ffmpegStderr);
  if (!m) return null;
  const v = m[1] === '-inf' ? -Infinity : Number(m[1]);
  return v;
}

/** Gain in dB that brings the measured peak to the target, boosting by at most `maxBoost`. Silent input → 0. */
export function gainFor(peakDb, target = TARGET_PEAK_DB, maxBoost = MAX_BOOST_DB) {
  if (!Number.isFinite(peakDb)) return 0;
  return Math.min(target - peakDb, maxBoost);
}
