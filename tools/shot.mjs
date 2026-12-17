// Screenshot of a scene: npm run shot -- <scene> [--quality low|medium|high|ultra] [--pose <name>] [--res 0.5]
//                                          [--size 1600x900] [--out <file>] [--dominant] [--then-quality <tier>]
//                                          [--query "k=v&k2=v2"] [--wait <global>] [--frame-time [batches]]
// --then-quality switches the tier at runtime (renderer.setQuality) after the first frame and
// waits two frames before the shot.
// --frame-time [batches] renders batches of 30 frames back to back (each GPU-synced) and prints
// ms per frame: median, min, max. A plausibility measurement, not a guard (noisy, software GL more so).
// Builds dist/ when it is missing or older than the sources, serves it with `vite preview` on a free
// port, opens `?scene=<scene>` (plus the --query parameters) in headless Chromium, waits for
// window.__ready (and, with --wait, until window[<global>] is set, which it prints), saves
// .shots/<scene>[-<pose>][-<query>].png (or --out) and prints window.__stats. Exits 1 on any console
// error or page error. The preview server it started is always stopped.
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { dominantColor } from './dominant.mjs';
import { root, startPreview } from './lib/preview.mjs';

function parseArgs(argv) {
  const opts = { scene: null, quality: 'high', pose: null, res: null, size: [1600, 900], out: null, dominant: false, query: null, wait: null, thenQuality: null, frameTime: 0 };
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
    else if (a === '--query') opts.query = next();
    else if (a === '--wait') opts.wait = next();
    else if (a === '--then-quality') opts.thenQuality = next();
    else if (a === '--frame-time') opts.frameTime = /^\d+$/.test(argv[i + 1] ?? '') ? Number(argv[++i]) : 5;
    else if (a === '--size') {
      const m = /^(\d+)x(\d+)$/.exec(next());
      if (!m) throw new Error('--size must look like 1600x900');
      opts.size = [Number(m[1]), Number(m[2])];
    } else if (a.startsWith('--')) throw new Error(`unknown option ${a}`);
    else if (!opts.scene) opts.scene = a;
    else throw new Error(`unexpected argument ${a}`);
  }
  if (!opts.scene) throw new Error('usage: npm run shot -- <scene> [--quality q] [--pose p] [--size WxH] [--out file]');
  for (const q of [opts.quality, opts.thenQuality ?? opts.quality])
    if (!['low', 'medium', 'high', 'ultra'].includes(q)) throw new Error(`unknown quality ${q}`);
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const server = await startPreview();
  let browser = null;
  const problems = [];
  const warnings = [];
  try {
    const base = server.base;
    browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: opts.size[0], height: opts.size[1] } });
    page.on('console', (m) => {
      if (m.type() === 'error') problems.push(`console error: ${m.text()}`);
      else if (m.type() === 'warning') warnings.push(m.text());
    });
    // A page error (e.g. a scene rejecting its parameters) ends the wait at once instead of timing out.
    let pageFailed;
    const failed = new Promise((_, reject) => (pageFailed = reject));
    failed.catch(() => {});
    page.on('pageerror', (e) => {
      problems.push(`page error: ${e.message}`);
      pageFailed(new Error('the page failed (see the page error)'));
    });
    const q = new URLSearchParams({ scene: opts.scene, quality: opts.quality });
    if (opts.pose) q.set('pose', opts.pose);
    if (opts.res) q.set('res', opts.res);
    const extra = new URLSearchParams(opts.query ?? '');
    for (const [k, v] of extra) {
      if (k === 'scene' || k === 'quality' || k === 'pose' || k === 'res') throw new Error(`--query: use the ${k} option instead`);
      q.set(k, v);
    }
    const t0 = Date.now();
    await page.goto(`${base}?${q}`);
    await Promise.race([
      page.waitForFunction(() => window.__ready === true || document.querySelector('.unsupported') !== null, null, {
        timeout: 120000,
        polling: 500,
      }),
      failed,
    ]);
    if (await page.evaluate(() => document.querySelector('.unsupported') !== null)) problems.push('WebGL2 is not available');
    else if (opts.thenQuality) {
      await page.evaluate(async (tier) => {
        window.__setQuality(tier);
        for (let i = 0; i < 2; i++) await new Promise((res) => requestAnimationFrame(res));
      }, opts.thenQuality);
      console.log(`shot: switched to ${opts.thenQuality}`);
    }
    if (opts.wait) {
      await Promise.race([page.waitForFunction((g) => window[g] !== undefined, opts.wait, { timeout: 60000, polling: 100 }), failed]);
      console.log(`shot: ${opts.wait} ${JSON.stringify(await page.evaluate((g) => window[g], opts.wait))}`);
    }
    const tag = [...extra].map(([k, v]) => (v ? `${k}_${v}` : k)).join('-').replace(/[^\w.,=-]+/g, '_');
    const name = `${opts.scene}${opts.pose ? `-${opts.pose}` : ''}${tag ? `-${tag}` : ''}.png`;
    const out = opts.out ?? path.join(root, '.shots', name);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    await page.screenshot({ path: out });
    const stats = await page.evaluate(() => window.__stats ?? null);
    if (opts.frameTime > 0) {
      const ms = await page.evaluate((n) => {
        window.__benchFrames(10); // warm-up
        return Array.from({ length: n }, () => window.__benchFrames(30));
      }, opts.frameTime);
      ms.sort((a, b) => a - b);
      const f = (v) => v.toFixed(2);
      console.log(`shot: frame time ms median ${f(ms[ms.length >> 1])} min ${f(ms[0])} max ${f(ms[ms.length - 1])} (${opts.frameTime}×30 frames)`);
    }
    console.log(`shot: ${path.relative(root, out)} (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
    console.log(`shot: stats ${JSON.stringify(stats)}`);
    if (opts.dominant) {
      const { rgb, share } = dominantColor(fs.readFileSync(out));
      console.log(`shot: dominant rgb(${rgb.join(', ')}) ${(share * 100).toFixed(1)} %`);
    }
    for (const w of warnings) console.log(`shot: console warning: ${w}`);
  } catch (err) {
    problems.push(err.message);
  } finally {
    await browser?.close().catch(() => {});
    await server.stop();
  }
  if (problems.length) {
    for (const p of problems) console.error(`shot: ${p}`);
    if (server.stderr().trim()) console.error(server.stderr().trim());
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(`shot: ${err.message}`);
  process.exitCode = 1;
});
