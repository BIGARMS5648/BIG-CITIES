// Builds the background music and the ambience loops (downloaded from opengameart.org by assets:fetch).
// What to build is data: assets-src/select.json ("music" and "ambience" lists); files come from
// .cache/dl/<source slug>/<file>. Incremental: an output is kept while its entry, the source hash and the
// settings below are unchanged. Inputs are only needed for outputs that have to be rebuilt.
//
//   node tools/assets/build-music.mjs
//
// To swap a track or a loop (the file name must stay lowercase kebab-case ASCII):
//   1. find a work on opengameart.org whose page lists CC0 and read the licence field on the page itself;
//   2. add it to assets-src/sources.json ({ slug = the page's last path segment, kind "music" | "ambience", page,
//      license "CC0-1.0", files: [{ url }] }) and run `npm run assets:fetch -- <slug>` (records the sha256);
//   3. point the entry in assets-src/select.json ("music" / "ambience") at the new source and file, and keep or
//      change its `to`; for a loop choose `start`, `loop` (20..60 s) and `fade` (1.5..3 s) in a steady stretch;
//   4. run `npm run assets:build`, then `node tools/audio-check.mjs`;
//   5. update src/content/music.ts (title, author, mood), assets-src/credits.json (one entry per work: id = slug,
//      page URL, author, CC0-1.0, date, files) and `npm run audit:credits -- --write`.
//   Replacing only the processing target of an existing entry needs steps 3 and 4 only.
//
// Music:    trim head/tail silence below -50 dB, 15 ms fade-in, 1.5 s fade-out, two-pass loudnorm to
//           -18 LUFS (true peak target -3 dBTP: the mp3 encoder adds up to ~1 dB of overshoot, the result stays <= -1.5), stereo 44.1 kHz, mp3 VBR q5.
// Ambience: 40 Hz high-pass, a steady section cut so its tail crossfades (equal power) into its head, so the
//           file's last sample flows into its first; two-pass linear loudnorm to -26 LUFS (true peak target
//           -4 dBTP), stereo 44.1 kHz, mp3 VBR q6.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ambienceLoopGraph, loudnormFilter, musicFadeFilter, parseLoudnormJson, planLoop } from './lib/audio-chain.mjs';
import { prune } from './lib/files.mjs';
import { localFileName } from './lib/oga.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DL = path.join(ROOT, '.cache/dl');
const TMP = path.join(ROOT, '.cache/tmp-music');
const OUT = path.join(ROOT, 'public/assets');
const STAMP = path.join(ROOT, '.cache/music-build.json');
/** Bump when the processing changes; every output is then rebuilt. */
const SETTINGS = 'v1 music(-18 LUFS tp-3 q5 trim-50dB fade15ms/1.5s) ambience(-26 LUFS tp-4 q6 hp40 loop-xfade)';
const MUSIC_TARGET = { I: -18, TP: -3, LRA: 14 };
const AMBIENCE_TARGET = { I: -26, TP: -4, LRA: 20 };
const PARALLEL = 3;
const ENCODE = ['-ac', '2', '-ar', '44100', '-codec:a', 'libmp3lame', '-map_metadata', '-1', '-fflags', '+bitexact', '-flags:a', '+bitexact'];

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, cmd === 'ffmpeg' ? ['-hide_banner', '-nostdin', ...args] : args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve({ out, err }) : reject(new Error(`${cmd} ${args.join(' ')} failed:\n${err.split('\n').slice(-6).join('\n')}`))));
  });
}
const ffmpeg = (args) => run('ffmpeg', args).then((r) => r.err);
const duration = async (file) => Number((await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file])).out.trim());

/** Two-pass loudnorm on `wav`, encoding to `dst` (mp3). `pre` is a filter chain run before loudnorm. */
async function normaliseAndEncode(wav, pre, target, quality, dst, requireLinear) {
  const chain = (m) => [pre, loudnormFilter(target, m), 'aresample=44100'].filter(Boolean).join(',');
  const measured = parseLoudnormJson(await ffmpeg(['-i', wav, '-af', chain(), '-f', 'null', '-']));
  const tmp = `${dst}.part.mp3`;
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  const second = parseLoudnormJson(await ffmpeg(['-y', '-i', wav, '-af', chain(measured), ...ENCODE, '-q:a', String(quality), tmp]));
  if (requireLinear && second.normalization_type !== 'linear') throw new Error(`${path.basename(dst)}: loudnorm fell back to dynamic mode; the loop seam would be reshaped`);
  fs.renameSync(tmp, dst);
}

async function buildMusic(src, dst) {
  fs.mkdirSync(TMP, { recursive: true });
  const trimmed = path.join(TMP, `${path.basename(dst, '.mp3')}.wav`);
  const trim = 'silenceremove=start_periods=1:start_threshold=-50dB:detection=peak';
  await ffmpeg(['-y', '-i', src, '-af', `aformat=sample_fmts=fltp:channel_layouts=stereo,aresample=44100,${trim},areverse,${trim},areverse`, '-c:a', 'pcm_f32le', trimmed]);
  try {
    await normaliseAndEncode(trimmed, musicFadeFilter(await duration(trimmed)), MUSIC_TARGET, 5, dst, false);
  } finally {
    fs.rmSync(trimmed, { force: true });
  }
}

async function buildAmbience(entry, src, dst) {
  const plan = planLoop(entry, await duration(src));
  fs.mkdirSync(TMP, { recursive: true });
  const loop = path.join(TMP, `${path.basename(dst, '.mp3')}.wav`);
  await ffmpeg(['-y', '-i', src, '-filter_complex', ambienceLoopGraph(plan), '-map', '[loop]', '-c:a', 'pcm_f32le', loop]);
  try {
    await normaliseAndEncode(loop, '', AMBIENCE_TARGET, 6, dst, true);
  } finally {
    fs.rmSync(loop, { force: true });
  }
}

async function main() {
  if (spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status !== 0) throw new Error('ffmpeg was not found on PATH. Install ffmpeg (with libmp3lame) to build the audio.');
  const select = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets-src/select.json'), 'utf8'));
  const { sources } = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets-src/sources.json'), 'utf8'));
  const plan = [
    ...(select.music ?? []).map((e) => ({ kind: 'music', e })),
    ...(select.ambience ?? []).map((e) => ({ kind: 'ambience', e })),
  ].map(({ kind, e }) => {
    const source = sources.find((s) => s.slug === e.source);
    if (!source || source.kind !== kind) throw new Error(`select: ${kind} entry ${JSON.stringify(e.to)} names "${e.source}", which is not a ${kind} source`);
    const file = source.files.find((f) => localFileName(f.url) === e.file);
    if (!file) throw new Error(`select: source "${e.source}" has no file ${JSON.stringify(e.file)}`);
    if (!file.sha256) throw new Error(`source "${e.source}" file ${e.file} has no sha256; run npm run assets:fetch`);
    if (!/^audio\/(music|ambience)\/[a-z0-9]+(-[a-z0-9]+)*\.mp3$/.test(e.to) || !e.to.startsWith(`audio/${kind}/`)) throw new Error(`select: output ${JSON.stringify(e.to)} must be audio/${kind}/<kebab-case>.mp3`);
    const key = createHash('sha256').update(JSON.stringify([SETTINGS, kind, e, file.sha256])).digest('hex');
    return { kind, e, src: path.join(DL, e.source, e.file), sha: file.sha256, key, dst: path.join(OUT, e.to) };
  });
  const outs = plan.map((p) => p.e.to);
  if (new Set(outs).size !== outs.length) throw new Error('select: two entries write the same output');

  const stamp = fs.existsSync(STAMP) ? JSON.parse(fs.readFileSync(STAMP, 'utf8')) : {};
  const todo = plan.filter((p) => !(stamp[p.e.to] === p.key && fs.existsSync(p.dst)));
  let next = 0;
  const worker = async () => {
    while (next < todo.length) {
      const p = todo[next++];
      if (!fs.existsSync(p.src)) throw new Error(`${path.relative(ROOT, p.src)} is missing; run npm run assets:fetch`);
      const got = createHash('sha256').update(fs.readFileSync(p.src)).digest('hex');
      if (got !== p.sha) throw new Error(`${path.relative(ROOT, p.src)}: sha256 ${got} differs from sources.json; run npm run assets:fetch`);
      await (p.kind === 'music' ? buildMusic(p.src, p.dst) : buildAmbience(p.e, p.src, p.dst));
      stamp[p.e.to] = p.key;
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));
  fs.mkdirSync(path.dirname(STAMP), { recursive: true });
  fs.writeFileSync(STAMP, `${JSON.stringify(stamp, null, 1)}\n`);
  fs.rmSync(TMP, { recursive: true, force: true });

  const removed = prune(OUT, ['audio/music', 'audio/ambience'], new Set(outs));
  console.log(`build-music: ${plan.length} files (${todo.length} built, ${plan.length - todo.length} up to date, ${removed} removed)`);
}

main().catch((err) => {
  console.error(`build-music failed: ${err.message}`);
  process.exit(1);
});
