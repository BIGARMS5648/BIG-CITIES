// Converts the selected Kenney ogg sounds to mp3 (ffmpeg, -q:a 4) with peak normalisation to -3 dBFS.
// What to convert is data: assets-src/select.json ("audio" list). Incremental: an output newer than its
// source (and built with the same settings) is kept.
//
//   node tools/assets/build-audio.mjs
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listFiles, prune } from './lib/files.mjs';
import { gainFor, parseMaxVolume } from './lib/gain.mjs';
import { planSelection } from './lib/select.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const EXTRACTED = path.join(ROOT, '.cache/extracted');
const OUT = path.join(ROOT, 'public/assets');
const STAMP = path.join(ROOT, '.cache/audio-build.json');
/** Bump when the conversion settings change; every output is then rebuilt. */
const SETTINGS = 'v1 libmp3lame q4 stereo 44100 peak-3dB max+12dB';
const PARALLEL = 4;

function run(args) {
  return new Promise((resolve, reject) => {
    const p = spawn('ffmpeg', ['-hide_banner', '-nostdin', ...args], { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => (err += d));
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve(err) : reject(new Error(`ffmpeg ${args.join(' ')} failed:\n${err.split('\n').slice(-6).join('\n')}`))));
  });
}

async function convert(src, dst) {
  const peak = parseMaxVolume(await run(['-i', src, '-af', 'volumedetect', '-f', 'null', '-']));
  if (peak === null) throw new Error(`${src}: ffmpeg reported no peak level`);
  const gain = gainFor(peak);
  const filter = gain === 0 ? [] : ['-af', `volume=${gain.toFixed(2)}dB`];
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  const tmp = `${dst}.part.mp3`;
  await run(['-y', '-i', src, ...filter, '-ac', '2', '-ar', '44100', '-codec:a', 'libmp3lame', '-q:a', '4', '-map_metadata', '-1', '-fflags', '+bitexact', '-flags:a', '+bitexact', tmp]);
  fs.renameSync(tmp, dst);
}

async function main() {
  if (spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status !== 0) {
    throw new Error('ffmpeg was not found on PATH. Install ffmpeg (with libmp3lame) to build the audio.');
  }
  const entries = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets-src/select.json'), 'utf8')).audio ?? [];
  const filesByPack = {};
  for (const pack of new Set(entries.map((e) => e.pack))) {
    const dir = path.join(EXTRACTED, pack);
    if (!fs.existsSync(dir)) throw new Error(`pack "${pack}" is not extracted; run npm run assets:fetch`);
    filesByPack[pack] = listFiles(dir);
  }
  const plan = planSelection(entries, filesByPack, '.mp3');

  const sameSettings = fs.existsSync(STAMP) && fs.readFileSync(STAMP, 'utf8') === SETTINGS;
  const todo = plan.filter(({ pack, rel, out }) => {
    const dst = path.join(OUT, out);
    return !(sameSettings && fs.existsSync(dst) && fs.statSync(dst).mtimeMs >= fs.statSync(path.join(EXTRACTED, pack, rel)).mtimeMs);
  });

  let next = 0;
  const worker = async () => {
    while (next < todo.length) {
      const { pack, rel, out } = todo[next++];
      await convert(path.join(EXTRACTED, pack, rel), path.join(OUT, out));
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));
  fs.mkdirSync(path.dirname(STAMP), { recursive: true });
  fs.writeFileSync(STAMP, SETTINGS);

  const removed = prune(OUT, ['audio/sfx'], new Set(plan.map((p) => p.out)));
  console.log(`build-audio: ${plan.length} files (${todo.length} converted, ${plan.length - todo.length} up to date, ${removed} removed)`);
}

main().catch((err) => {
  console.error(`build-audio failed: ${err.message}`);
  process.exit(1);
});
