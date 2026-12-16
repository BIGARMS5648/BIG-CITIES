// Loop-seam measurements on decoded mono samples (the left channel, or a mix): how a file sounds when it
// plays again from its first sample right after its last one.

/** RMS level in dB (full scale = 0) of `count` samples from `from`; -Infinity for silence. */
export function rmsDb(samples, from, count) {
  let sum = 0;
  for (let i = from; i < from + count; i++) sum += samples[i] * samples[i];
  return sum === 0 ? -Infinity : 10 * Math.log10(sum / count);
}

/** Milliseconds of (near) silence, below -70 dBFS, from the start (or the end) of the samples. */
function silenceMs(samples, sampleRate, fromEnd) {
  const limit = 10 ** (-70 / 20);
  let n = 0;
  const len = samples.length;
  while (n < len && Math.abs(samples[fromEnd ? len - 1 - n : n]) < limit) n++;
  return (n / sampleRate) * 1000;
}

/**
 * - `edgeDeltaDb`   RMS of the first 50 ms minus RMS of the last 50 ms.
 * - `seamStep`      |first sample - last sample|, the jump the ear gets at the loop point.
 * - `maxInnerStep`  the largest sample-to-sample step inside the file, for scale.
 * - `p9999Step`     the 99.99th percentile of the inner steps, a fairer scale for noisy material.
 * - `windowDeltaP99Db`  the 99th percentile of the level jump between neighbouring 50 ms windows inside the file:
 *                   the scale against which `edgeDeltaDb` is judged (birdsong jumps more than wind).
 * - `headSilenceMs`, `tailSilenceMs`  digital silence at the ends (mp3 encoder delay and padding show up here).
 */
export function seamReport(samples, sampleRate) {
  const n = samples.length;
  const win = Math.round(sampleRate * 0.05);
  const steps = new Float32Array(n - 1);
  let maxInnerStep = 0;
  for (let i = 0; i < n - 1; i++) {
    const d = Math.abs(samples[i + 1] - samples[i]);
    steps[i] = d;
    if (d > maxInnerStep) maxInnerStep = d;
  }
  const sorted = Float32Array.from(steps).sort();
  const p9999Step = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.9999))];
  const levels = [];
  for (let i = 0; i + win <= n; i += win) levels.push(rmsDb(samples, i, win));
  const jumps = [];
  for (let i = 1; i < levels.length; i++) if (Number.isFinite(levels[i]) && Number.isFinite(levels[i - 1])) jumps.push(Math.abs(levels[i] - levels[i - 1]));
  jumps.sort((a, b) => a - b);
  return {
    windowDeltaP99Db: jumps.length ? jumps[Math.min(jumps.length - 1, Math.floor(jumps.length * 0.99))] : 0,
    edgeDeltaDb: rmsDb(samples, 0, win) - rmsDb(samples, n - win, win),
    seamStep: Math.abs(samples[0] - samples[n - 1]),
    maxInnerStep,
    p9999Step,
    headSilenceMs: silenceMs(samples, sampleRate, false),
    tailSilenceMs: silenceMs(samples, sampleRate, true),
  };
}
