// Real-browser check of the audio engine on the shipped music and ambience files (Playwright Chromium,
// the one that is already installed). Starts the Vite dev server on a free port, opens tools/audio-check.html,
// unlocks the engine with a click, starts the music and every ambience layer, waits a few seconds, then reports:
// the context state, that every file decodes to a non-empty buffer (and, for the loops, the frame count and the
// seam as the browser decodes it), memory growth while two tracks are decoded, and any console error or warning.
// The dev server is stopped by its process id at the end.
//
//   node tools/audio-browser-check.mjs
import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WAIT_MS = Number(process.env.AUDIO_CHECK_WAIT_MS ?? 6000);

const freePort = () =>
  new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
    s.on('error', reject);
  });

/** Resident memory (MiB) of a process and all its descendants. */
function treeRssMiB(pid) {
  const rows = spawnSync('ps', ['-eo', 'pid=,ppid=,rss='], { encoding: 'utf8' }).stdout.trim().split('\n').map((l) => l.trim().split(/\s+/).map(Number));
  const kids = new Map();
  for (const [p, pp] of rows) kids.set(pp, [...(kids.get(pp) ?? []), p]);
  const rss = new Map(rows.map(([p, , r]) => [p, r]));
  let sum = 0;
  const walk = (p) => {
    sum += rss.get(p) ?? 0;
    for (const k of kids.get(p) ?? []) walk(k);
  };
  walk(pid);
  return sum / 1024;
}

/** The browser's processes: everything below this script except the dev server (Playwright no longer exposes the browser pid). */
const browserRss = () => treeRssMiB(process.pid) - treeRssMiB(server.pid) - process.memoryUsage.rss() / 1048576;

const port = await freePort();
const server = spawn(process.execPath, [path.join(ROOT, 'node_modules/vite/bin/vite.js'), '--port', String(port), '--strictPort', '--host', '127.0.0.1'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
console.log(`vite dev server pid ${server.pid} on port ${port}`);
let serverLog = '';
server.stdout.on('data', (d) => (serverLog += d));
server.stderr.on('data', (d) => (serverLog += d));

let browser;
let failed = false;
try {
  const origin = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i++) {
    try {
      if ((await fetch(`${origin}/tools/audio-check.html`)).ok) break;
    } catch {
      /* not up yet */
    }
    if (i > 100) throw new Error(`dev server did not come up:\n${serverLog}`);
    await new Promise((r) => setTimeout(r, 100));
  }

  browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage();
  const problems = [];
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') problems.push(`${m.type()}: ${m.text()}`);
  });
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('requestfailed', (r) => problems.push(`request failed: ${r.url()}`));
  page.on('response', (r) => {
    if (r.status() >= 400) problems.push(`HTTP ${r.status()}: ${r.url()}`);
  });

  await page.goto(`${origin}/tools/audio-check.html`);
  await page.waitForFunction(() => window.__ready === true);
  const rssBefore = browserRss();
  await page.click('#go');
  await page.waitForFunction(() => window.__log.started === true);
  await page.waitForTimeout(WAIT_MS);

  const state = await page.evaluate(() => window.__log.stateAfterUnlock);
  const engineBuffers = await page.evaluate(() => window.__log.engineBuffers);
  const rssPlaying = browserRss();
  console.log(`\naudio context state after the click: ${state}`);
  console.log(`buffers the engine decoded within ${WAIT_MS} ms (music + ambience layers):`);
  for (const b of engineBuffers) console.log(`  ${b.url.padEnd(26)} ${b.duration.toFixed(2).padStart(7)} s  ${String(b.length).padStart(8)} frames  ${b.channels} ch  ${b.sampleRate} Hz`);
  if (state !== 'running') {
    failed = true;
    console.log('NOT OK: the context is not running');
  }
  const layers = engineBuffers.filter((b) => b.url.startsWith('ambience/')).length;
  const expectedLayers = await page.evaluate(() => window.__files.filter((f) => f.startsWith('ambience/')).length);
  if (layers !== expectedLayers || !engineBuffers.some((b) => b.url.startsWith('music/'))) {
    failed = true;
    console.log(`NOT OK: engine decoded ${layers}/${expectedLayers} ambience layers, music ${engineBuffers.some((b) => b.url.startsWith('music/'))}`);
  }

  console.log('\nevery shipped file decoded by the browser (frames as decoded; loops: seam on the browser-decoded samples):');
  const files = await page.evaluate(() => window.__files);
  const before = browserRss();
  const decoded = [];
  for (const f of files) decoded.push(await page.evaluate((x) => window.__decodeFile(x), f));
  for (const d of decoded) {
    let line = `  ${d.file.padEnd(26)} ${d.duration.toFixed(3).padStart(8)} s  ${String(d.frames).padStart(8)} frames  ${d.channels} ch  ${d.sampleRate} Hz  peak ${d.peakDb.toFixed(1)} dBFS`;
    if (d.seam) line += `\n      seam: step ${d.seam.seamStep.toExponential(2)} (largest inner ${d.seam.maxInnerStep.toExponential(2)}), edge level diff ${d.seam.edgeDeltaDb.toFixed(2)} dB, silence head ${d.seam.headSilenceMs.toFixed(2)} ms / tail ${d.seam.tailSilenceMs.toFixed(2)} ms`;
    console.log(line);
    if (!(d.duration > 0) || d.frames === 0) {
      failed = true;
      console.log('    NOT OK: empty buffer');
    }
  }
  const mib = (frames, ch) => (frames * ch * 4) / 1048576;
  const musicSizes = decoded.filter((d) => d.file.startsWith('music/')).map((d) => mib(d.frames, d.channels));
  const ambSizes = decoded.filter((d) => d.file.startsWith('ambience/')).map((d) => mib(d.frames, d.channels));
  const sum = (a) => a.reduce((x, y) => x + y, 0);
  console.log(`\ndecoded size (Float32, what AudioBuffer holds): music ${sum(musicSizes).toFixed(1)} MiB for all ${musicSizes.length} tracks (${Math.max(...musicSizes).toFixed(1)} MiB the largest, two largest ${musicSizes.sort((a, b) => b - a).slice(0, 2).reduce((x, y) => x + y, 0).toFixed(1)} MiB), ambience ${sum(ambSizes).toFixed(1)} MiB`);
  console.log(`browser process tree RSS: ${rssBefore.toFixed(0)} MiB at load, ${rssPlaying.toFixed(0)} MiB after ${WAIT_MS} ms of music + layers, ${before.toFixed(0)} -> ${browserRss().toFixed(0)} MiB while decoding all ${files.length} files again`);

  console.log(`\nconsole errors/warnings: ${problems.length}`);
  for (const p of problems) console.log(`  ${p}`);
  if (problems.length) failed = true;
} catch (err) {
  failed = true;
  console.error(err);
} finally {
  await browser?.close();
  server.kill('SIGTERM');
  await new Promise((r) => setTimeout(r, 300));
  try {
    process.kill(server.pid, 0);
    process.kill(server.pid, 'SIGKILL');
  } catch {
    /* already gone */
  }
}
console.log(failed ? '\naudio-browser-check FAILED' : '\naudio-browser-check ok');
process.exit(failed ? 1 : 0);
