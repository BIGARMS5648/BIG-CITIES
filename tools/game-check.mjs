// Real-browser check of the game shell: node tools/game-check.mjs   (npm run game:check)
// Builds dist/ when stale, serves it with `vite preview` (and, for the sub-path check, from a tiny
// static server mounted at /some/deep/path/), drives headless Chromium and prints one line per
// check. Exits 1 when any check fails. Also leaves screenshots of the notices in .shots/
// (game-check-<notice>-<W>x<H>.png). The servers it started are always stopped.
//   a. default route, worker mode: ready, no console/page errors, ~20 ticks per second
//   b. speed 3 -> 4x, speed 0 -> stopped, back to 1 -> 1x
//   c. ?inline=1: the same as (a) with the host on the main thread
//   d. served from /some/deep/path/: the same as (a), and no request fails
//   e. hidden tab: the simulation pauses, and runs again at the same speed when visible
//   f. worker script blocked: a notice with a reload button, never a blank page
//   g. ?preset=nope: the start-failure notice
//   h. npm run shot -- game-valley / gallery succeed
//   i. a crashed worker after the start: the fatal notice, the last image stays
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright';
import { root, startPreview } from './lib/preview.mjs';

const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  console.log(`${ok ? 'ok     ' : 'FAILED '} ${name}${detail ? ` (${detail})` : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// The sandbox renders on the CPU. The timing checks use a small window so that a frame stays far
// shorter than the 250 ms between two stats messages; the screenshots use the real sizes.
const TIMING_SIZE = [640, 360];
const SHOTS = path.join(root, '.shots');

const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png',
  '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.glb': 'model/gltf-binary', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.cur': 'image/x-icon',
};

/** Serves dist/ at `<mount>` (default /some/deep/path/); everything else is a 404, like a real sub-path host. */
function serveSubPath(mount = '/some/deep/path/') {
  const dist = path.join(root, 'dist');
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (!url.pathname.startsWith(mount)) {
      res.writeHead(404).end('not found');
      return;
    }
    let rel = decodeURIComponent(url.pathname.slice(mount.length)) || 'index.html';
    if (rel.endsWith('/')) rel += 'index.html';
    const file = path.join(dist, rel);
    if (!file.startsWith(dist) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404).end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ base: `http://127.0.0.1:${server.address().port}${mount}`, stop: () => new Promise((r) => server.close(r)) });
    });
  });
}

/** Opens a page and collects what a player would call a problem. `problems` is a live array. */
async function open(browser, url, { size = [1600, 900], init, route, expectFailures = false } = {}) {
  const page = await browser.newPage({ viewport: { width: size[0], height: size[1] } });
  const problems = [];
  const warnings = [];
  page.on('console', (m) => {
    if (m.type() === 'error' && !expectFailures) problems.push(`console error: ${m.text()}`);
    else if (m.type() === 'warning') warnings.push(m.text());
  });
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  page.on('response', (r) => {
    if (r.status() >= 400) problems.push(`HTTP ${r.status()}: ${r.url()}`);
  });
  page.on('requestfailed', (r) => {
    if (!expectFailures) problems.push(`request failed: ${r.url()} (${r.failure()?.errorText})`);
  });
  if (init) await page.addInitScript(init);
  if (route) await route(page);
  await page.goto(url);
  return { page, problems, warnings };
}

const ready = (page, timeout = 60000) => page.waitForFunction(() => window.__ready === true, null, { timeout, polling: 250 });
const tick = (page) => page.evaluate(() => window.__game.host.lastStats()?.tick ?? -1);
const speed = (page, n) => page.evaluate((s) => window.__game.host.send({ t: 'speed', speed: s }), n);
/** Ticks advanced over `ms` of real time, normalised to the wall-clock time that really passed between the samples. */
async function ticksOver(page, ms = 2000) {
  const a = await tick(page);
  const t0 = Date.now();
  await sleep(ms);
  const b = await tick(page);
  return Math.round(((b - a) * ms) / (Date.now() - t0));
}
const near = (v, target, tol) => Math.abs(v - target) <= tol;

/** Checks of (a) against `url`; `label` names them. */
async function basicRun(browser, url, label, mode) {
  const { page, problems, warnings } = await open(browser, url, { size: TIMING_SIZE });
  try {
    await ready(page);
    check(`${label}: ready, mode is ${mode}`, (await page.evaluate(() => window.__game.mode)) === mode);
    await sleep(2000); // the first frames compile shaders: let the page settle before measuring
    const d = await ticksOver(page);
    check(`${label}: 1x runs 20 ticks per second`, near(d, 40, 8), `${d} ticks in 2 s`);
    return { page, problems, warnings };
  } catch (e) {
    check(`${label}: starts`, false, e.message);
    return { page, problems, warnings };
  }
}

async function problemsCheck(label, { problems, warnings }) {
  check(`${label}: zero console errors, page errors and failed requests`, problems.length === 0, problems.slice(0, 3).join(' | '));
  for (const w of warnings) console.log(`         note: ${label}: console warning: ${w}`);
}

async function noticeVisible(page, kind, timeout = 30000) {
  await page.waitForSelector(`.boot-notice--${kind}`, { state: 'visible', timeout });
  const card = page.locator(`.boot-notice--${kind}`);
  const text = (await card.innerText()).trim();
  const button = page.locator(`.boot-notice--${kind} button`);
  return { text, hasButton: (await button.count()) === 1 && (await button.isVisible()) && (await button.isEnabled()) };
}

async function main() {
  fs.mkdirSync(SHOTS, { recursive: true });
  const preview = await startPreview();
  const sub = await serveSubPath();
  const browser = await chromium.launch();
  try {
    // a + b
    {
      const run = await basicRun(browser, preview.base, 'a. default route', 'worker');
      const { page } = run;
      await speed(page, 3);
      await sleep(600);
      const fast = await ticksOver(page);
      check('b. speed 3 runs at 4x', near(fast, 160, 32), `${fast} ticks in 2 s`);
      await speed(page, 0);
      await sleep(600);
      const stopped = await ticksOver(page);
      check('b. speed 0 stops the simulation', stopped === 0, `${stopped} ticks in 2 s`);
      await speed(page, 1);
      await sleep(600);
      const back = await ticksOver(page);
      check('b. back to speed 1 runs at 1x', near(back, 40, 8), `${back} ticks in 2 s`);
      const err = await page.evaluate(() => document.querySelector('.boot-notice') !== null);
      check('a. no notice is left on screen', !err);
      await problemsCheck('a/b', run);
      await page.close();
    }
    // c
    {
      // quality=low: the inline host only follows real time while a frame takes less than its 8-step
      // catch-up cap (400 ms at 1x), and the CPU-rendered 'high' tier can be slower than that here.
      const run = await basicRun(browser, `${preview.base}?inline=1&quality=low`, 'c. ?inline=1 (quality=low)', 'inline');
      await problemsCheck('c', run);
      await run.page.close();
    }
    // d
    {
      const run = await basicRun(browser, sub.base, 'd. /some/deep/path/', 'worker');
      const { page } = run;
      await page.mouse.click(400, 300); // first gesture: starts the audio, which then fetches its sounds
      await sleep(2500);
      const fonts = await page.evaluate(async () => {
        await document.fonts.ready;
        return [...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family);
      });
      check('d. fonts loaded from the sub-path', fonts.length > 0, fonts.join(','));
      const probe = await page.evaluate(async () => {
        const urls = ['assets/manifest.json', 'assets/audio/ambience/nature.mp3', 'assets/fonts/fonts.css'];
        return Promise.all(urls.map(async (u) => [u, (await fetch(new URL(u, document.baseURI))).status]));
      });
      check('d. manifest, audio and font css resolve', probe.every(([, s]) => s === 200), JSON.stringify(probe));
      await problemsCheck('d', run);
      await page.close();
    }
    // e
    {
      const { page, problems } = await open(browser, preview.base, { size: TIMING_SIZE });
      await ready(page);
      await speed(page, 3);
      await sleep(800);
      const setVisibility = (v) =>
        page.evaluate((state) => {
          Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
          Object.defineProperty(document, 'hidden', { configurable: true, get: () => state === 'hidden' });
          document.dispatchEvent(new Event('visibilitychange'));
        }, v);
      await setVisibility('hidden');
      await sleep(800);
      const hiddenTicks = await ticksOver(page, 1500);
      check('e. hidden tab: the simulation stops', hiddenTicks === 0, `${hiddenTicks} ticks in 1.5 s`);
      await setVisibility('visible');
      await sleep(800);
      const visibleTicks = await ticksOver(page);
      check('e. visible again: runs at the speed it had (4x)', near(visibleTicks, 160, 32), `${visibleTicks} ticks in 2 s`);
      await speed(page, 0);
      await sleep(600);
      await setVisibility('hidden');
      await setVisibility('visible');
      await sleep(600);
      check('e. a paused simulation stays paused after hide/show', (await ticksOver(page, 1500)) === 0);
      check('e. no problems', problems.length === 0, problems.slice(0, 3).join(' | '));
      await page.close();
    }
    // f: the worker script cannot be loaded
    const blockWorker = (page) => page.route(/sim\.worker/, (r) => r.abort());
    for (const size of [[1600, 900], [1280, 720]]) {
      const { page, problems } = await open(browser, preview.base, { size, route: blockWorker, expectFailures: true });
      try {
        const n = await noticeVisible(page, 'startFailed');
        check(`f. blocked worker (${size.join('x')}): start-failure notice with a reload button`, n.hasButton && n.text.length > 0, n.text.replace(/\s+/g, ' ').slice(0, 90));
        const blank = await page.evaluate(() => document.body.innerText.trim().length === 0);
        check(`f. blocked worker (${size.join('x')}): the page is not blank`, !blank);
        await page.screenshot({ path: path.join(SHOTS, `game-check-startFailed-${size.join('x')}.png`) });
      } catch (e) {
        check(`f. blocked worker (${size.join('x')})`, false, e.message);
      }
      const unhandled = problems.filter((p) => p.startsWith('page error'));
      check(`f. blocked worker (${size.join('x')}): no uncaught error`, unhandled.length === 0, unhandled.join(' | '));
      await page.close();
    }
    // g
    {
      const { page, problems } = await open(browser, `${preview.base}?preset=nope`, { expectFailures: true });
      try {
        const n = await noticeVisible(page, 'startFailed');
        check('g. ?preset=nope: start-failure notice naming the preset', n.hasButton && /nope/.test(n.text), n.text.replace(/\s+/g, ' ').slice(0, 100));
      } catch (e) {
        check('g. ?preset=nope', false, e.message);
      }
      const unhandled = problems.filter((p) => p.startsWith('page error'));
      check('g. no uncaught error', unhandled.length === 0, unhandled.join(' | '));
      await page.close();
    }
    // loading notice, held on screen by a worker that answers late
    for (const size of [[1600, 900], [1280, 720]]) {
      let release = () => {};
      const held = new Promise((r) => (release = r));
      const { page } = await open(browser, preview.base, {
        size,
        route: (p) => p.route(/sim\.worker/, async (r) => { await held; await r.continue(); }),
      });
      try {
        await page.waitForSelector('.boot-notice--loading', { state: 'visible', timeout: 15000 });
        await sleep(300);
        await page.screenshot({ path: path.join(SHOTS, `game-check-loading-${size.join('x')}.png`) });
        release();
        await ready(page);
        const gone = await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(document.querySelector('.boot-notice--loading') === null)))));
        check(`loading notice (${size.join('x')}): shown while starting, gone after the first frame`, gone);
      } catch (e) {
        check(`loading notice (${size.join('x')})`, false, e.message);
      }
      release();
      await page.close();
    }
    // i: the worker crashes after the start
    for (const size of [[1600, 900], [1280, 720]]) {
      const { page } = await open(browser, preview.base, {
        size,
        init: () => {
          const Real = window.Worker;
          window.__workers = [];
          window.Worker = class extends Real { constructor(...a) { super(...a); window.__workers.push(this); } };
        },
        expectFailures: true,
      });
      try {
        await ready(page);
        await sleep(500);
        await page.evaluate(() => window.__workers[0].dispatchEvent(new ErrorEvent('error', { message: 'simulated worker crash' })));
        const n = await noticeVisible(page, 'fatal', 10000);
        const t1 = await tick(page);
        await sleep(1000);
        const frozen = (await tick(page)) === t1;
        check(`i. crashed worker (${size.join('x')}): fatal notice with a reload button`, n.hasButton, n.text.replace(/\s+/g, ' ').slice(0, 90));
        check(`i. crashed worker (${size.join('x')}): the simulation no longer advances`, frozen);
        await page.screenshot({ path: path.join(SHOTS, `game-check-fatal-${size.join('x')}.png`) });
      } catch (e) {
        check(`i. crashed worker (${size.join('x')})`, false, e.message);
      }
      await page.close();
    }
  } finally {
    await browser.close().catch(() => {});
    await sub.stop();
    await preview.stop();
  }
  // h: the screenshot tool (starts its own server)
  for (const scene of ['game-valley', 'gallery']) {
    const r = spawnSync(process.execPath, [path.join(root, 'tools/shot.mjs'), scene], { cwd: root, encoding: 'utf8' });
    check(`h. npm run shot -- ${scene}`, r.status === 0, r.status === 0 ? (r.stdout.split('\n')[0] ?? '') : (r.stderr || r.stdout).split('\n').slice(0, 3).join(' | '));
  }
}

main()
  .catch((err) => {
    console.error(`game-check: ${err.stack ?? err.message}`);
    results.push(false);
  })
  .finally(() => {
    const failed = results.filter((r) => !r).length;
    console.log(failed ? `game-check: ${failed} of ${results.length} checks FAILED` : `game-check: all ${results.length} checks passed`);
    process.exit(failed ? 1 : 0);
  });
