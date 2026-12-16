// ffmpeg filter-chain pieces for the music and ambience build (build-music.mjs). Pure string and number work.

export const MUSIC_FADE_IN = 0.015;
export const MUSIC_FADE_OUT = 1.5;
export const LOOP_MIN = 20;
export const LOOP_MAX = 60;
export const FADE_MIN = 1.5;
export const FADE_MAX = 3;

const num = (v) => String(Math.round(v * 1e6) / 1e6);

/** Reads the JSON block `loudnorm=print_format=json` writes at the end of ffmpeg's log. */
export function parseLoudnormJson(stderr) {
  const end = stderr.lastIndexOf('}');
  const start = stderr.lastIndexOf('{', end);
  if (start < 0 || end < 0) throw new Error('loudnorm printed no JSON block');
  const raw = JSON.parse(stderr.slice(start, end + 1));
  const out = { normalization_type: raw.normalization_type };
  for (const k of ['input_i', 'input_tp', 'input_lra', 'input_thresh', 'output_i', 'output_tp', 'output_lra', 'output_thresh', 'target_offset']) {
    const v = Number(raw[k]);
    if (!Number.isFinite(v)) throw new Error(`loudnorm ${k} is ${JSON.stringify(raw[k])}: the input is silent or not finite`);
    out[k] = v;
  }
  return out;
}

/**
 * `loudnorm` filter. Without `measured` it is the measuring pass; with it, the second pass that applies one
 * constant gain (`linear=true`, so a loop seam or a fade is not reshaped).
 */
export function loudnormFilter({ I, TP, LRA }, measured) {
  let f = `loudnorm=I=${num(I)}:TP=${num(TP)}:LRA=${num(LRA)}`;
  if (measured) {
    f += `:measured_I=${num(measured.input_i)}:measured_TP=${num(measured.input_tp)}:measured_LRA=${num(measured.input_lra)}:measured_thresh=${num(measured.input_thresh)}:offset=${num(measured.target_offset)}:linear=true`;
  }
  return `${f}:print_format=json`;
}

/** Short fade-in and a fade-out that ends on the last sample of a track of `duration` seconds. */
export function musicFadeFilter(duration) {
  if (!(duration > MUSIC_FADE_OUT * 2)) throw new Error(`track of ${duration} s is too short for the fade-out`);
  return `afade=t=in:d=${MUSIC_FADE_IN},afade=t=out:st=${num(duration - MUSIC_FADE_OUT)}:d=${MUSIC_FADE_OUT}`;
}

/**
 * Validates a loop description: `start` of the section in the source, `loop` length of the output,
 * `fade` length of the tail-into-head crossfade. The section read from the source is `loop + fade` long.
 * `sourceDuration` (optional) makes the section-past-the-end check.
 */
export function planLoop({ start, loop, fade }, sourceDuration) {
  if (!(start >= 0)) throw new Error(`loop start ${start} must be >= 0`);
  if (!(loop >= LOOP_MIN && loop <= LOOP_MAX)) throw new Error(`loop length ${loop} s must be ${LOOP_MIN}..${LOOP_MAX} s`);
  if (!(fade >= FADE_MIN && fade <= FADE_MAX)) throw new Error(`crossfade ${fade} s must be ${FADE_MIN}..${FADE_MAX} s`);
  const section = loop + fade;
  if (sourceDuration !== undefined && start + section > sourceDuration + 1e-6) {
    throw new Error(`the section ends at ${num(start + section)} s but the source is only ${num(sourceDuration)} s long`);
  }
  return { start, loop, fade, section };
}

/**
 * filter_complex for a seamless loop of `loop` seconds from `section = loop + fade` seconds of source:
 * body = section[fade, loop]; the crossfade blends the tail section[loop, loop + fade] (fading out) into the
 * head section[0, fade] (fading in), equal power; output = body + crossfade. The last output sample is
 * section[fade - 1 sample], the first is section[fade], so looping continues the source without a step.
 * The 40 Hz high-pass runs before cutting so its start-up never lands on the seam.
 */
export function ambienceLoopGraph({ start, loop, fade, section }) {
  return [
    `[0:a]aformat=sample_fmts=fltp:channel_layouts=stereo,aresample=44100,highpass=f=40,atrim=start=${num(start)}:duration=${num(section)},asetpts=PTS-STARTPTS,asplit=3[a][b][c]`,
    `[a]atrim=start=${num(fade)}:end=${num(loop)},asetpts=PTS-STARTPTS[body]`,
    `[b]atrim=start=${num(loop)}:end=${num(section)},asetpts=PTS-STARTPTS[tail]`,
    `[c]atrim=start=0:end=${num(fade)},asetpts=PTS-STARTPTS[head]`,
    `[tail]afade=t=out:st=0:d=${num(fade)}:curve=qsin[t]`,
    `[head]afade=t=in:st=0:d=${num(fade)}:curve=qsin[h]`,
    `[t][h]amix=inputs=2:duration=longest:normalize=0[xf]`,
    `[body][xf]concat=n=2:v=0:a=1[loop]`,
  ].join(';');
}
