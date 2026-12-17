// Screenshot of a scene: npm run shot -- <scene> [--quality low|medium|high|ultra] [--pose <name>] [--res 0.5]
//                                          [--size 1600x900] [--out <file>] [--dominant]
// Builds dist/ when it is missing or older than the sources, serves it with `vite preview` on a free
// port, opens `?scene=<scene>` in headless Chromium, waits for window.__ready, saves
// .shots/<scene>[-<pose>].png (or --out) and prints window.__stats. Exits 1 on any console error
// or page error. The preview server it started is always stopped.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { dominantColor } from './dominant.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function parseArgs(argv) {
  const opts = { scene: null, quality: 'high', pose: null, res: null, size: [1600, 900], out: null, dominant: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === '--quality') opts.quality = next();
    else if (a === '--pose') opts.pose = next();
    else if (a === '--res') opts.res = next();
    else if (a === '--out') opts.out = next();
    else if (a === '--dominant') opts.dominant = true;
    else if (a === '--size') {
      const m = /^(\d+)x(\d+)$/.exec(next());
      if (!m) throw new Error('--size must look like 1600x900');
      opts.size = [Number(m[1]), Number(m[2])];
    } else if (a.startsWith('--')) throw new Error(`unknown option ${a}`);
    else if (!opts.scene) opts.scene = a;
    else throw new Error(`unexpected argument ${a}`);
  }
  if (!opts.scene) throw new Error('usage: npm run shot -- <scene> [--quality q] [--pose p] [--size WxH] [--out file]');
  if (!['low', 'medium', 'high', 'ultra'].includes(opts.quality)) throw new Error(`unknown quality ${opts.quality}`);
  return opts;
}

/** Newest modification time under a path (files only). */
function newest(p) {
  if (!fs.existsSync(p)) return 0;
  const st = fs.statSync(p);
  if (!st.isDirectory()) return st.mtimeMs;
  let t = 0;
  for (const e of fs.readdirSync(p)) t = Math.max(t, newest(path.join(p, e)));
  return t;
}

function ensureBuild() {
  const built = fs.existsSync(path.join(root, 'dist', 'index.html')) ? newest(path.join(root, 'dist')) : 0;
  // Everything that ends up in dist/: sources, served assets, build config and tooling.
  const inputs = ['src', 'public', 'index.html', 'vite.config.ts', 'package.json', 'tools'];
  const sources = Math.max(...inputs.map((p) => newest(path.join(root, p))));
  if (built && built >= sources) return;
  console.log('shot: building dist/ ...');
  const r = spawnSync(process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js'), 'build', '--logLevel', 'warn'], { cwd: root, stdio: 'inherit' });
  if (r.status !== 0) throw new Error('vite build failed');
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

async function waitForServer(url, child, timeoutMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (child.exitCode !== null) throw new Error(`vite preview exited with code ${child.exitCode}`);
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('vite preview did not start in time');
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  ensureBuild();
  const port = await freePort();
  const server = spawn(
    process.execPath,
    [path.join(root, 'node_modules/vite/bin/vite.js'), 'preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort'],
    { cwd: root, stdio: ['ignore', 'ignore', 'pipe'] },
  );
  let serverErr = '';
  server.stderr.on('data', (d) => (serverErr += d));
  let browser = null;
  const problems = [];
  const warnings = [];
  try {
    const base = `http://127.0.0.1:${port}/`;
    await waitForServer(base, server);
    browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: opts.size[0], height: opts.size[1] } });
    page.on('console', (m) => {
      if (m.type() === 'error') problems.push(`console error: ${m.text()}`);
      else if (m.type() === 'warning') warnings.push(m.text());
    });
    page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
    const q = new URLSearchParams({ scene: opts.scene, quality: opts.quality });
    if (opts.pose) q.set('pose', opts.pose);
    if (opts.res) q.set('res', opts.res);
    const t0 = Date.now();
    await page.goto(`${base}?${q}`);
    await page.waitForFunction(() => window.__ready === true || document.querySelector('.unsupported') !== null, null, {
      timeout: 120000,
      polling: 500,
    });
    if (await page.evaluate(() => document.querySelector('.unsupported') !== null)) problems.push('WebGL2 is not available');
    const out = opts.out ?? path.join(root, '.shots', `${opts.scene}${opts.pose ? `-${opts.pose}` : ''}.png`);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    await page.screenshot({ path: out });
    const stats = await page.evaluate(() => window.__stats ?? null);
    console.log(`shot: ${path.relative(root, out)} (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
    console.log(`shot: stats ${JSON.stringify(stats)}`);
    if (opts.dominant) {
      const { rgb, share } = dominantColor(fs.readFileSync(out));
      console.log(`shot: dominant rgb(${rgb.join(', ')}) ${(share * 100).toFixed(1)} %`);
    }
    for (const w of warnings) console.log(`shot: console warning: ${w}`);
  } finally {
    await browser?.close().catch(() => {});
    if (server.exitCode === null) server.kill('SIGTERM');
    await new Promise((r) => (server.exitCode !== null ? r() : server.once('exit', r)));
  }
  if (problems.length) {
    for (const p of problems) console.error(`shot: ${p}`);
    if (serverErr.trim()) console.error(serverErr.trim());
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(`shot: ${err.message}`);
  process.exitCode = 1;
});
