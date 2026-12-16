// Measures the shipped music and ambience files and checks them against the targets.
//
//   node tools/audio-check.mjs
//
// Per file: duration, decoded frame count, integrated loudness, loudness range, true peak, size.
// Ambience files also get the loop-seam measurements on the file played twice in a row: RMS of the last 50 ms
// against the first 50 ms, the sample step at the seam against the largest step inside the file (and its 99.99th
// percentile), and the digital silence at both ends (mp3 encoder delay and padding show up there).
// Exit code 1 when a target is missed.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listFiles } from './assets/lib/files.mjs';
import { seamReport } from './assets/lib/seam.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const AUDIO = path.join(ROOT, 'public/assets/audio');
const SR = 44100;
const MB = 1024 * 1024;

const TARGET = {
  music: { I: -18, tp: -1.5, minDur: 90, maxDur: 270, maxTotalBytes: 12 * MB },
  ambience: { I: -26, tp: -3, minDur: 20, maxDur: 60, maxTotalBytes: 2.5 * MB },
};

function ebur128(file) {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-nostdin', '-i', file, '-af', 'ebur128=peak=true', '-f', 'null', '-'], { encoding: 'utf8', maxBuffer: 1 << 26 });
  const tail = r.stderr.slice(r.stderr.lastIndexOf('Summary:'));
  const pick = (re) => Number(tail.match(re)?.[1]);
  return { I: pick(/I:\s+(-?[\d.]+) LUFS/), LRA: pick(/LRA:\s+(-?[\d.]+) LU/), TP: pick(/Peak:\s+(-?[\d.]+) dBFS/) };
}

function decode(file) {
  const r = spawnSync('ffmpeg', ['-v', 'error', '-nostdin', '-i', file, '-f', 'f32le', '-ac', '2', '-ar', String(SR), '-'], { maxBuffer: 1 << 30 });
  if (r.status !== 0) throw new Error(`cannot decode ${file}`);
  const all = new Float32Array(r.stdout.buffer, r.stdout.byteOffset, Math.floor(r.stdout.length / 4));
  const frames = all.length >> 1;
  const ch = [new Float32Array(frames), new Float32Array(frames)];
  for (let i = 0; i < frames; i++) {
    ch[0][i] = all[2 * i];
    ch[1][i] = all[2 * i + 1];
  }
  return { frames, ch };
}

const fmt = (v, d = 1) => (Number.isFinite(v) ? v.toFixed(d) : String(v));
const failures = [];
const fail = (file, msg) => failures.push(`${file}: ${msg}`);
const sizes = {};

for (const kind of ['music', 'ambience']) {
  const dir = path.join(AUDIO, kind);
  const files = listFiles(dir).filter((f) => f.endsWith('.mp3'));
  sizes[kind] = 0;
  console.log(`\n== ${kind} (${files.length} files)`);
  for (const f of files) {
    const abs = path.join(dir, f);
    const bytes = fs.statSync(abs).size;
    sizes[kind] += bytes;
    const { I, LRA, TP } = ebur128(abs);
    const { frames, ch } = decode(abs);
    const dur = frames / SR;
    const t = TARGET[kind];
    let line = `${f.padEnd(20)} ${fmt(dur, 2).padStart(7)} s  ${String(frames).padStart(8)} frames  I ${fmt(I).padStart(6)}  LRA ${fmt(LRA).padStart(4)}  TP ${fmt(TP).padStart(5)}  ${(bytes / 1024).toFixed(0).padStart(5)} KiB`;
    if (!(Math.abs(I - t.I) <= 1)) fail(f, `integrated loudness ${fmt(I)} LUFS is not within 1 LU of ${t.I}`);
    if (!(TP <= t.tp)) fail(f, `true peak ${fmt(TP)} dBTP is above ${t.tp}`);
    if (!(dur >= t.minDur && dur <= t.maxDur)) fail(f, `duration ${fmt(dur, 1)} s is outside ${t.minDur}..${t.maxDur}`);
    if (kind === 'music' && !(LRA <= 14)) fail(f, `loudness range ${fmt(LRA)} LU is above 14`);
    console.log(line);
    if (kind === 'ambience') {
      const reps = ch.map((c) => seamReport(c, SR));
      const worst = (k) => Math.max(...reps.map((r) => Math.abs(r[k])));
      const seamStep = worst('seamStep');
      const inner = Math.max(...reps.map((r) => r.maxInnerStep));
      const p9999 = Math.max(...reps.map((r) => r.p9999Step));
      const edge = Math.max(...reps.map((r) => Math.abs(r.edgeDeltaDb)));
      const natural = Math.max(...reps.map((r) => r.windowDeltaP99Db));
      const head = Math.max(...reps.map((r) => r.headSilenceMs));
      const tail = Math.max(...reps.map((r) => r.tailSilenceMs));
      console.log(`${''.padEnd(20)} seam: last-50ms vs first-50ms ${fmt(edge, 2)} dB (inside the file, neighbouring 50 ms windows differ by up to ${fmt(natural, 2)} dB, p99)   step at seam ${seamStep.toExponential(2)}  (largest inner step ${inner.toExponential(2)}, p99.99 ${p9999.toExponential(2)})   silence head ${fmt(head, 2)} ms / tail ${fmt(tail, 2)} ms`);
      if (edge > Math.max(3, natural)) fail(f, `edge level differs by ${fmt(edge, 2)} dB (more than 3 dB and more than the natural ${fmt(natural, 2)} dB inside the file)`);
      if (seamStep > inner) fail(f, `the step at the seam ${seamStep.toExponential(2)} is larger than any step inside the file ${inner.toExponential(2)}`);
      if (head > 2 || tail > 2) fail(f, `silence at an end: ${fmt(head, 2)} / ${fmt(tail, 2)} ms (> 2)`);
    }
  }
  const limit = TARGET[kind].maxTotalBytes;
  console.log(`total ${kind}: ${sizes[kind]} bytes (${(sizes[kind] / MB).toFixed(2)} MiB, limit ${(limit / MB).toFixed(1)} MiB)`);
  if (sizes[kind] > limit) fail(kind, `total ${sizes[kind]} bytes is over the limit`);
}

const assets = path.join(ROOT, 'public/assets');
const total = listFiles(assets).filter((f) => !f.startsWith('models/')).reduce((n, f) => n + fs.statSync(path.join(assets, f)).size, 0);
console.log(`\npublic/assets excluding models: ${total} bytes (${(total / MB).toFixed(2)} MiB)`);

if (failures.length) {
  console.error(`\naudio-check FAILED\n${failures.map((f) => `  ${f}`).join('\n')}`);
  process.exit(1);
}
console.log('\naudio-check ok');
