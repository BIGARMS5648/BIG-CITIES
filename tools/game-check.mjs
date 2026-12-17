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
//   j. save, then ?load=<slot> in a fresh page: the simulation hash is the saved one (real IndexedDB)
//   k. autosave rotates auto-0..2 (the fourth replaces the oldest); an unchanged city is not saved again
//   l. ?load=nope: the load-failure notice
//   m. hiding the tab after ticking: paused, and an autosave slot appears
//   n. the saved thumbnail is a 320x180 JPEG that is not one flat colour (saved to .shots/game-check-thumb.jpg)
//   o. the main-thread cost of one save of the default valley game (reported; bounded at quality=low in a small window)
//   p. the build tools with the real mouse (window.__game.tools, tiles found on the running map): a street
//      dragged (hint with the cost, white preview drawn, built on release: mirror and hash change, the road
//      drawn), a refused drag (red, the simulation's refusal key, nothing built), a right click cancelling a
//      drag, a roundabout placed, junction control cycling, a bulldoze rectangle, Esc twice; screenshots
//      in .shots/game-check-tools-<moment>.png
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import { countDraws, dragTiles, drawn, findRoundabout, findRuns, frames, ghostShown, piecesAt, pointOnScreen, resetDrawn, tileOnScreen } from './lib/game-tools.mjs';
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
async function open(browser, url, { size = [1600, 900], init, route, expectFailures = false, context } = {}) {
  const page = context ? await context.newPage() : await browser.newPage();
  await page.setViewportSize({ width: size[0], height: size[1] });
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

const hash = (page) => page.evaluate(() => window.__game.host.query({ q: 'hash' }));
const hideTab = (page) =>
  page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
const listSlots = (page) => page.evaluate(async () => (await window.__game.slots.list()).map((i) => ({ slot: i.slot, savedAt: i.meta.savedAt, thumb: i.meta.thumb ?? null })));

/** Checks j-o. Each uses its own browser context, so IndexedDB starts empty. */
async function saveChecks(browser, base) {
  // j + n: save, load in a fresh page of the same context, compare the hash
  {
    const context = await browser.newContext();
    const a = await open(browser, `${base}?preset=plains`, { size: TIMING_SIZE, context });
    try {
      await ready(a.page);
      await sleep(1500);
      await speed(a.page, 0); // a paused city: the hash cannot move between reading it and saving
      await sleep(800);
      const before = await hash(a.page);
      const info = await a.page.evaluate(() => window.__game.save('manual-5').then((i) => ({ slot: i.slot, kind: i.kind, bytes: i.bytes })));
      check('j. save(manual-5) wrote a manual slot', info.slot === 'manual-5' && info.kind === 'manual' && info.bytes > 0, JSON.stringify(info));
      await problemsCheck('j (saving page)', a);
      const b = await open(browser, `${base}?load=manual-5`, { size: TIMING_SIZE, context });
      await ready(b.page);
      const after = await hash(b.page);
      check('j. ?load=manual-5: the simulation hash is the saved one', after === before, before === after ? before.slice(0, 24) : `${before} != ${after}`);
      await problemsCheck('j (loaded page)', b);
      await b.page.close();
      // n: the thumbnail of that slot
      const thumb = (await listSlots(a.page)).find((i) => i.slot === 'manual-5')?.thumb ?? null;
      check('n. the slot has a JPEG data URL thumbnail', typeof thumb === 'string' && thumb.startsWith('data:image/jpeg;base64,'), thumb ? `${thumb.length} chars` : 'none');
      if (thumb) {
        const px = await a.page.evaluate(async (url) => {
          const img = new Image();
          img.src = url;
          await img.decode();
          const c = document.createElement('canvas');
          c.width = img.naturalWidth;
          c.height = img.naturalHeight;
          const g = c.getContext('2d');
          g.drawImage(img, 0, 0);
          const d = g.getImageData(0, 0, c.width, c.height).data;
          let mean = 0, n = 0;
          for (let i = 0; i < d.length; i += 4) { mean += (d[i] + d[i + 1] + d[i + 2]) / 3; n++; }
          mean /= n;
          let v = 0;
          for (let i = 0; i < d.length; i += 4) v += ((d[i] + d[i + 1] + d[i + 2]) / 3 - mean) ** 2;
          return { w: img.naturalWidth, h: img.naturalHeight, variance: v / n };
        }, thumb);
        check('n. the thumbnail is 320x180 and not one flat colour', px.w === 320 && px.h === 180 && px.variance > 20, `${px.w}x${px.h}, luminance variance ${px.variance.toFixed(1)}`);
        fs.writeFileSync(path.join(SHOTS, 'game-check-thumb.jpg'), Buffer.from(thumb.split(',')[1], 'base64'));
      }
    } catch (e) {
      check('j/n. save and load', false, e.message);
    }
    await context.close();
  }
  // k: autosave rotation and the skip rule
  {
    const context = await browser.newContext();
    const { page, problems } = await open(browser, base, { size: TIMING_SIZE, context });
    try {
      await ready(page);
      const stamps = [];
      for (let i = 0; i < 3; i++) {
        await sleep(700);
        await page.evaluate(() => window.__game.autosave());
        stamps.push(Math.max(...(await listSlots(page)).map((s) => s.savedAt)));
      }
      let slots = await listSlots(page);
      check('k. three autosaves fill auto-0, auto-1 and auto-2', ['auto-0', 'auto-1', 'auto-2'].every((n) => slots.some((s) => s.slot === n)), slots.map((s) => s.slot).join(','));
      await speed(page, 0);
      await sleep(800);
      await page.evaluate(() => window.__game.autosave());
      slots = await listSlots(page);
      check('k. the fourth autosave replaced the oldest of the three', slots.length === 3 && !slots.some((s) => s.savedAt === stamps[0]) && slots.some((s) => s.savedAt === stamps[2]), slots.map((s) => `${s.slot}@${s.savedAt}`).join(' '));
      await page.evaluate(() => window.__game.autosave());
      const again = await listSlots(page);
      check('k. an autosave with no change since the last one is skipped', JSON.stringify(again) === JSON.stringify(slots));
      check('k. no problems', problems.length === 0, problems.slice(0, 3).join(' | '));
    } catch (e) {
      check('k. autosave', false, e.message);
    }
    await context.close();
  }
  // l: a slot that does not exist
  {
    const context = await browser.newContext();
    const { page, problems } = await open(browser, `${base}?load=nope`, { size: [1280, 720], context, expectFailures: true });
    try {
      const n = await noticeVisible(page, 'loadFailed');
      check('l. ?load=nope: the load-failure notice with a reload button', n.hasButton && /nope/.test(n.text), n.text.replace(/\s+/g, ' ').slice(0, 100));
      await page.screenshot({ path: path.join(SHOTS, 'game-check-loadFailed-1280x720.png') });
      const unhandled = problems.filter((p) => p.startsWith('page error'));
      check('l. no uncaught error', unhandled.length === 0, unhandled.join(' | '));
    } catch (e) {
      check('l. ?load=nope', false, e.message);
    }
    await context.close();
  }
  // m: a hidden tab is paused and autosaved
  {
    const context = await browser.newContext();
    const { page, problems } = await open(browser, base, { size: TIMING_SIZE, context });
    try {
      await ready(page);
      await sleep(1500);
      await hideTab(page);
      const deadline = Date.now() + 15000;
      let slots = [];
      while (Date.now() < deadline && slots.length === 0) {
        await sleep(300);
        slots = await listSlots(page);
      }
      check('m. hiding the tab wrote an autosave slot', slots.length === 1 && slots[0].slot.startsWith('auto-'), slots.map((s) => s.slot).join(','));
      const frozen = await ticksOver(page, 1500);
      check('m. and the game is paused', frozen === 0, `${frozen} ticks in 1.5 s`);
      check('m. no problems', problems.length === 0, problems.slice(0, 3).join(' | '));
    } catch (e) {
      check('m. hidden tab autosave', false, e.message);
    }
    await context.close();
  }
  // o: the cost of one save on the main thread (default valley game). Frames of the CPU-rendered
  // sandbox are long tasks themselves, so a save is judged against the same page without a save.
  for (const [label, query, size, bounded] of [['quality=low, 640x360', '?quality=low', TIMING_SIZE, true], ['default quality, 1600x900', '', [1600, 900], false]]) {
    const context = await browser.newContext();
    const { page } = await open(browser, `${base}${query}`, { size, context });
    try {
      await ready(page);
      await sleep(2000);
      const cost = await page.evaluate(async () => {
        const longTasks = [];
        const obs = new PerformanceObserver((l) => l.getEntries().forEach((e) => longTasks.push(e.duration)));
        try { obs.observe({ type: 'longtask', buffered: false }); } catch { /* not supported */ }
        const sync = { toDataURL: 0, drawImage: 0, put: 0, render: 0 };
        const wrap = (obj, name, key) => {
          const orig = obj[name];
          obj[name] = function (...a) { const t = performance.now(); try { return orig.apply(this, a); } finally { sync[key] += performance.now() - t; } };
        };
        // Quiet window: the frames alone.
        await new Promise((r) => setTimeout(r, 3000));
        const baseline = longTasks.splice(0);
        wrap(HTMLCanvasElement.prototype, 'toDataURL', 'toDataURL');
        wrap(CanvasRenderingContext2D.prototype, 'drawImage', 'drawImage');
        wrap(IDBObjectStore.prototype, 'put', 'put');
        wrap(window.__game.renderer, 'render', 'render');
        const t0 = performance.now();
        await window.__game.save('manual-1');
        const total = performance.now() - t0;
        await new Promise((r) => setTimeout(r, 500));
        obs.disconnect();
        return { total, baseline, during: longTasks, sync };
      });
      const worst = (a) => Math.max(0, ...a);
      const fmt = (a) => (a.length ? a.map((d) => d.toFixed(0)).join('/') : 'none');
      const sy = cost.sync;
      console.log(`         note: o. [${label}] one save took ${cost.total.toFixed(0)} ms start to finish. Main thread, synchronous: render for the thumbnail (all render calls in the save window, frames included) ${sy.render.toFixed(1)} ms, drawImage ${sy.drawImage.toFixed(1)} ms, toDataURL ${sy.toDataURL.toFixed(1)} ms, IndexedDB put ${sy.put.toFixed(1)} ms. Long tasks: without a save ${fmt(cost.baseline)}; during the save ${fmt(cost.during)}`);
      if (bounded) {
        const extra = worst(cost.during) - worst(cost.baseline);
        check(`o. one save adds less than 100 ms to the longest main-thread task [${label}]`, extra < 100, `longest ${worst(cost.during).toFixed(0)} ms vs ${worst(cost.baseline).toFixed(0)} ms without a save`);
      }
    } catch (e) {
      check(`o. save cost [${label}]`, false, e.message);
    }
    await context.close();
  }
}

/** Mean colour [r, g, b] of a 9×9 pixel patch of the page around each point. */
async function patchMeans(page, pts, r = 4) {
  const out = [];
  for (const p of pts) {
    const png = PNG.sync.read(await page.screenshot({ clip: { x: Math.round(p.x) - r, y: Math.round(p.y) - r, width: 2 * r + 1, height: 2 * r + 1 } }));
    const m = [0, 0, 0];
    for (let i = 0; i < png.data.length; i += 4) for (let c = 0; c < 3; c++) m[c] += png.data[i + c] / (png.data.length / 4);
    out.push(m);
  }
  return out;
}

/** Mean absolute difference (0..255, per channel) of two same-sized PNG buffers. */
function meanDiff(a, b) {
  const pa = PNG.sync.read(a), pb = PNG.sync.read(b);
  let s = 0;
  for (let i = 0; i < pa.data.length; i += 4) for (let c = 0; c < 3; c++) s += Math.abs(pa.data[i + c] - pb.data[i + c]);
  return s / ((pa.data.length / 4) * 3);
}

/** How much red stands out of a pixel: R minus the larger of G and B (0..255; negative when not red). */
const redness = (c) => c[0] - Math.max(c[1], c[2]);
/** The redness every tile of a refused plan's marks reaches at the default pose (calibrated in fix round 2 of task 12B). */
const RED_MIN = 60;

/** The page clip around screen points (a margin of `m` CSS px). */
const clipAround = (pts, m) => {
  const x = Math.round(Math.min(...pts.map((p) => p.x)) - m), y = Math.round(Math.min(...pts.map((p) => p.y)) - m);
  return { x, y, width: Math.round(Math.max(...pts.map((p) => p.x)) + m) - x, height: Math.round(Math.max(...pts.map((p) => p.y)) + m) - y };
};

/** p: the build tools, driven with the real mouse; every tile is found on the running map. */
async function toolChecks(browser, base) {
  const o = await open(browser, `${base}?preset=plains`, { size: [1280, 720] });
  const { page } = o;
  const shot = (name) => page.screenshot({ path: path.join(SHOTS, `game-check-tools-${name}.png`) });
  const hint = () => page.evaluate(() => window.__game.tools.hint.value);
  const roadCount = () => page.evaluate(() => window.__game.world.roads.size);
  /** Polls `fn` until it returns true; false after `ms`. */
  const until = async (fn, ms = 8000) => {
    for (const t = Date.now(); Date.now() - t < ms; await sleep(100)) if (await fn()) return true;
    return false;
  };
  const select = (id) => page.evaluate((id) => window.__game.tools.select(id), id);
  /** Pretends the city has `m` (null: its real balance again), as the tools read it (host.lastStats().money). */
  const setMoney = (m) =>
    page.evaluate((m) => {
      const h = window.__game.host;
      window.__realStats ??= h.lastStats;
      h.lastStats = m === null ? window.__realStats : () => ({ ...(window.__realStats.call(h) ?? {}), money: m });
    }, m);
  /** Waits until the mirror's road count is no longer `n` (a command's delta arrived); false on timeout. */
  const roadsChange = async (n, ms = 8000) => {
    for (const t = Date.now(); Date.now() - t < ms; await sleep(100)) if ((await roadCount()) !== n) return true;
    return false;
  };
  /** The frames three draws over the next two frames, per road batch. */
  const drawsNow = async () => {
    await frames(page, 2);
    await resetDrawn(page);
    await frames(page, 2);
    return drawn(page);
  };
  try {
    await ready(page);
    await speed(page, 0);
    await sleep(1500);
    await countDraws(page);
    const ids = await page.evaluate(() => {
      const t = window.__game.tools;
      let threw = false;
      try { t.select('nope'); } catch { threw = true; }
      return { ids: t.ids(), threw, active: t.active.value };
    });
    check('p. tools: the seven build-menu tools; an unknown id is refused', ids.ids.length === 7 && ids.threw && ids.active === null, ids.ids.join(','));

    // A street, dragged.
    const [run, spare] = await findRuns(page, { len: 8, count: 2, within: 16 });
    if (!run || !spare) throw new Error('no buildable run of 8 tiles near the screen centre');
    await select('road.street');
    const cursor = await page.evaluate(() => getComputedStyle(window.__game.renderer.gl.domElement).cursor);
    check('p. street tool: the canvas shows the tool cursor', cursor.includes('assets/cursors/'), cursor.slice(0, 80));
    // Pixels on the middle of the run, before and after: the proof that the road is on screen.
    const alongX = run.from[1] === run.to[1];
    const runTile = (i) => (alongX ? [run.from[0] + i, run.from[1]] : [run.from[0], run.from[1] + i]);
    const mids = [];
    for (let i = 2; i <= 5; i++) mids.push(await tileOnScreen(page, ...runTile(i)));
    // The same run previewed as a highway first: the two previews must differ on screen (the models'
    // own colours show: lane lines vs the median barrier), not be one glowing shape.
    const runPts = [];
    for (let i = 0; i < 8; i++) runPts.push(await tileOnScreen(page, ...runTile(i)));
    const runClip = clipAround(runPts.filter(Boolean), 10);
    await select('road.highway');
    await dragTiles(page, run.from, run.to, { release: false });
    await frames(page, 3);
    const highwayDraws = await drawsNow();
    const highwayClip = await page.screenshot({ clip: runClip });
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await select('road.street');
    await page.mouse.move(2, 2); // the cursor's tile marker away from the run
    await frames(page, 3);
    const groundPx = await patchMeans(page, mids);
    const groundClip = await page.screenshot({ clip: runClip });
    // The same run when the city cannot pay for it: every tile could be built (no failing tile), so the
    // plan as a whole must read refused, red on every tile, not a faint road (fix round 2 of task 12B).
    await setMoney(50);
    await dragTiles(page, run.from, run.to, { release: false });
    const poorDraws = await drawsNow();
    const poorHint = await hint();
    const poorPx = await patchMeans(page, mids, 2);
    await shot('no-money');
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await setMoney(null);
    const h0 = await hash(page), n0 = await roadCount();
    await dragTiles(page, run.from, run.to, { release: false });
    const dragDraws = await drawsNow();
    const during = await hint();
    const okGhost = await ghostShown(page, 'ok');
    const streetClip = await page.screenshot({ clip: runClip });
    const okPx = await patchMeans(page, mids, 2);
    check('p. street drag: the hint shows the length and the cost while dragging', during?.ok === true && during.textKey === 'hint.road' && during.cost === run.cost && during.params?.n === 8, JSON.stringify(during));
    const covered = Array.from({ length: 8 }, (_, i) => runTile(i)).filter(([x, z]) => okGhost.shown.some((p) => p.id !== okGhost.slab && Math.floor(p.x) === x && Math.floor(p.z) === z));
    check('p. street drag: the preview is drawn, a road piece on every tile of the run, nothing refused', dragDraws['road-ghost-ok'] > 0 && dragDraws['road-ghost-bad'] === 0 && dragDraws['road-ghost-fail'] === 0 && covered.length === 8, `${covered.length}/8 tiles; ${JSON.stringify(dragDraws)}`);
    const typeDiff = meanDiff(streetClip, highwayClip), previewDiff = meanDiff(streetClip, groundClip);
    // Measured at the default pose (fix round 1 of task 12B): built roads 0.20 of their contrast with the
    // ground, the previews 0.17; the old glowing white previews 0.03. Both previews must be buildable
    // ones (a refused highway would differ for the wrong reason).
    const highwayOk = highwayDraws['road-ghost-ok'] > 0 && highwayDraws['road-ghost-bad'] === 0 && highwayDraws['road-ghost-deny'] === 0;
    check('p. street vs highway preview: both buildable, they differ on screen (over a tenth of the preview\'s contrast with the bare ground)', highwayOk && typeDiff > 0.1 * previewDiff && previewDiff > 4, `mean |street − highway| ${typeDiff.toFixed(2)}, |street − ground| ${previewDiff.toFixed(2)} (per channel, 0–255, over the run); highway drag ${JSON.stringify(highwayDraws)}`);
    const fmtPx = (cs) => cs.map((c) => c.map(Math.round).join(',')).join(' ');
    check('p. street drag the city cannot pay for: err.noMoney, red on every tile; the same drag it can pay for is not red', poorHint?.textKey === 'err.noMoney' && poorDraws['road-ghost-deny'] > 0 && poorDraws['road-ghost-fail'] === 0 && poorDraws['road-ghost-ok'] === 0 && poorPx.length === 4 && poorPx.every((c) => redness(c) > RED_MIN) && okPx.every((c) => redness(c) < RED_MIN / 4), `no money ${fmtPx(poorPx)} | can pay ${fmtPx(okPx)} | bare ${fmtPx(groundPx)}; ${JSON.stringify(poorHint)}; ${JSON.stringify(poorDraws)}`);
    await shot('drag');
    await page.mouse.up();
    const built = await roadsChange(n0);
    await shot('settling');
    await sleep(1500);
    await page.mouse.move(2, 2);
    const builtDraws = await drawsNow();
    const roadPx = await patchMeans(page, mids);
    const n1 = await roadCount(), h1 = await hash(page);
    check('p. street drag: release builds it (mirror World and simulation hash change)', built && n1 - n0 === 8 && h1 !== h0, `${n0} -> ${n1} pieces`);
    const moved = groundPx.map((a, i) => Math.hypot(a[0] - roadPx[i][0], a[1] - roadPx[i][1], a[2] - roadPx[i][2]));
    check('p. street drag: the new road is drawn (its tiles changed colour on screen; road batches drawn)', moved.every((d) => d > 25) && builtDraws.roads > 0, `colour change ${moved.map((d) => d.toFixed(0)).join(',')}; ${JSON.stringify(builtDraws)}`);

    // A refused drag, with tiles that pass and tiles that fail.
    const [bad] = await findRuns(page, { len: 6, count: 1, filter: 'partial', within: 16, avoid: [run.from, run.to, spare.from, spare.to] });
    if (!bad) check('p. refused drag: a refused run near the screen centre', false, 'none found');
    else {
      const nb = await roadCount();
      await dragTiles(page, bad.from, bad.to, { release: false });
      const badDraws = await drawsNow();
      const hb = await hint();
      check('p. refused drag: a muted preview, its failing tiles marked, with the simulation\'s refusal key', hb?.ok === false && hb.textKey === bad.reason && badDraws['road-ghost-bad'] > 0 && badDraws['road-ghost-fail'] > 0 && badDraws['road-ghost-ok'] === 0, `${JSON.stringify(hb)} (plan: ${bad.reason}); ${JSON.stringify(badDraws)}`);
      // On screen, a failing tile stands out from a passing one: opaque red against the muted road.
      // The markers are read where the preview put them (lifted to the highest road surface of their
      // tile); a tile is about 10 px wide at this pose, so the patches are 5 px.
      const marks = await ghostShown(page, 'fail');
      const failing = bad.plan.filter((t) => !t.valid);
      const marked = failing.filter((t) => marks.shown.some((p) => p.id === marks.slab && Math.floor(p.x) === t.x && Math.floor(p.z) === t.z));
      const passPts = (await Promise.all(bad.plan.filter((t) => t.valid).map((t) => pointOnScreen(page, t.x + 0.5, t.q * 0.25 + 0.02, t.z + 0.5)))).filter(Boolean);
      const failPts = (await Promise.all(marks.shown.map((p) => pointOnScreen(page, p.x, p.y, p.z)))).filter(Boolean);
      const passPx = await patchMeans(page, passPts, 2), failPx = await patchMeans(page, failPts, 2);
      const gap = Math.min(...failPx.flatMap((f) => passPx.map((p) => Math.hypot(f[0] - p[0], f[1] - p[1], f[2] - p[2]))));
      // Measured at the default pose (fix round 1 of task 12B): before, passing (233,105,59) against
      // failing (244,79,60), a gap of about 28; after, a gap over 130.
      check('p. refused drag: every failing tile is marked and reads apart from every passing tile on screen (red marker vs muted road)', marked.length === failing.length && passPx.length > 0 && failPx.length > 0 && gap > 60 && failPx.every((c) => redness(c) > 90), `${marked.length}/${failing.length} failing tiles marked; pass ${fmtPx(passPx)} | fail ${fmtPx(failPx)}; nearest gap ${gap.toFixed(0)}`);
      await shot('refused');
      await page.mouse.up();
      await sleep(800);
      check('p. refused drag: release builds nothing', (await roadCount()) === nb);
    }

    // A right click during a drag cancels it.
    {
      const n2 = await roadCount(), h2 = await hash(page);
      await dragTiles(page, spare.from, spare.to, { release: false });
      await page.mouse.down({ button: 'right' });
      await page.mouse.up({ button: 'right' });
      await page.mouse.up();
      await sleep(800);
      const hc = await hint();
      check('p. right click cancels a drag: nothing is built', (await roadCount()) === n2 && (await hash(page)) === h2 && hc?.textKey === 'hint.road.start', JSON.stringify(hc));
    }

    // A tee onto the street's middle, then junction control cycles none → signal → stop N-S → stop E-W → none.
    const mid = alongX ? [run.from[0] + 3, run.from[1]] : [run.from[0], run.from[1] + 3];
    let stub = null;
    for (const s of [1, -1]) {
      const from = alongX ? [mid[0], mid[1] + 4 * s] : [mid[0] + 4 * s, mid[1]];
      const plan = await page.evaluate(([f, t]) => window.__game.host.query({ q: 'roadPlan', type: 'street', from: f[1] * 240 + f[0], to: t[1] * 240 + t[0], mode: 'auto' }), [from, mid]);
      if (plan.ok && (await tileOnScreen(page, ...from))) { stub = from; break; }
    }
    if (!stub) check('p. junction control: a tee onto the new street', false, 'no side street fits');
    else {
      const nt = await roadCount();
      await dragTiles(page, stub, mid);
      await roadsChange(nt);
      await sleep(600);
      await select('road.control');
      const pm = await tileOnScreen(page, ...mid);
      await page.mouse.move(pm.x, pm.y);
      await frames(page, 2);
      const hj = await hint();
      const states = [];
      for (let i = 0; i < 4; i++) {
        const want = (i + 1) % 4;
        await page.mouse.down();
        await page.mouse.up();
        await until(async () => (await piecesAt(page, ...mid))[0]?.ctrl === want);
        states.push((await piecesAt(page, ...mid))[0]?.ctrl);
        if (i === 0) await shot('signal');
      }
      check('p. junction control: hover names the next state; clicks cycle it (1, 2, 3, 0)', hj?.textKey === 'hint.control.signal' && states.join(',') === '1,2,3,0', `${JSON.stringify(hj)}; ${states.join(',')}`);
    }

    // A roundabout.
    await select('road.roundabout');
    const rb = await findRoundabout(page, [run.from, run.to, mid, ...(stub ? [stub] : [])]);
    if (!rb) check('p. roundabout: a free spot near the screen centre', false, 'none found');
    else {
      const p = await tileOnScreen(page, rb.x, rb.z);
      // First as if the city could not pay for it: the muted ring, its nine tiles red.
      const rbPts = [];
      for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) rbPts.push(await tileOnScreen(page, rb.x + dx, rb.z + dz));
      await setMoney(50);
      await page.mouse.move(p.x, p.y);
      const poorRb = await drawsNow();
      const poorRbHint = await hint();
      const poorRbPx = await patchMeans(page, rbPts.filter(Boolean), 2);
      await shot('roundabout-no-money');
      await setMoney(null);
      await page.mouse.move(2, 2); // the tool replans on the next tile it hovers
      await frames(page, 2);
      check('p. roundabout the city cannot pay for: err.noMoney, red on its nine tiles', poorRbHint?.textKey === 'err.noMoney' && poorRb['road-ghost-deny'] > 0 && poorRb['road-ghost-ok'] === 0 && poorRbPx.length === 9 && poorRbPx.every((c) => redness(c) > RED_MIN), `${fmtPx(poorRbPx)}; ${JSON.stringify(poorRbHint)}; ${JSON.stringify(poorRb)}`);
      await page.mouse.move(p.x, p.y);
      const rbDraws = await drawsNow();
      const hr = await hint();
      check('p. roundabout: the preview follows the cursor with its cost', hr?.ok === true && hr.textKey === 'hint.place' && hr.cost === rb.cost && rbDraws['road-ghost-ok'] > 0, `${JSON.stringify(hr)}; ${JSON.stringify(rbDraws)}`);
      await shot('roundabout');
      const nr = await roadCount();
      await page.mouse.down();
      await page.mouse.up();
      await roadsChange(nr);
      check('p. roundabout: a click places it (eight ring pieces at least)', (await roadCount()) - nr >= 8, `${nr} -> ${await roadCount()}`);
    }

    // A bulldoze rectangle over the first three tiles of the street.
    await select('bulldoze');
    const end = alongX ? [run.from[0] + 2, run.from[1]] : [run.from[0], run.from[1] + 2];
    const corner = alongX ? [run.from[0], run.from[1] - 1] : [run.from[0] - 1, run.from[1]];
    const nd = await roadCount(), hd = await hash(page);
    await dragTiles(page, corner, end, { release: false });
    const dDraws = await drawsNow();
    const hbz = await hint();
    check('p. bulldoze: the rectangle previews what goes (count in the hint)', hbz?.ok === true && hbz.textKey === 'hint.bulldoze' && hbz.params?.n === 3 && dDraws['road-ghost-remove'] > 0, `${JSON.stringify(hbz)}; ${JSON.stringify(dDraws)}`);
    // The outline alone would pass the check above: the street's own pieces must be in the remove tint too.
    const rm = await ghostShown(page, 'remove');
    const goes = [0, 1, 2].map((i) => runTile(i)).filter(([x, z]) => rm.shown.some((p) => p.id !== rm.slab && Math.floor(p.x) === x && Math.floor(p.z) === z));
    const outline = rm.shown.filter((p) => p.id === rm.slab).length;
    check('p. bulldoze: the three street pieces themselves are previewed as going, apart from the outline', goes.length === 3 && outline === 6, `${goes.length}/3 pieces; ${outline} outline tiles`);
    await shot('bulldoze');
    await page.mouse.up();
    await roadsChange(nd);
    check('p. bulldoze: release removes it (mirror and hash change)', nd - (await roadCount()) === 3 && (await hash(page)) !== hd, `${nd} -> ${await roadCount()}`);

    // Esc: the first cancels the drag, the second puts the tool away.
    await select('road.street');
    const ps = await tileOnScreen(page, ...spare.from);
    await page.mouse.move(ps.x, ps.y);
    await page.mouse.down();
    await page.keyboard.press('Escape');
    const afterOne = await page.evaluate(() => ({ active: window.__game.tools.active.value, hint: window.__game.tools.hint.value?.textKey }));
    await page.keyboard.press('Escape');
    const afterTwo = await page.evaluate(() => window.__game.tools.active.value);
    await page.mouse.up();
    check('p. Esc cancels the drag, a second Esc puts the tool away', afterOne.active === 'road.street' && afterOne.hint === 'hint.road.start' && afterTwo === null, `${JSON.stringify(afterOne)}, then ${afterTwo}`);
  } catch (e) {
    check('p. tools', false, e.message);
  }
  await problemsCheck('p. tools', o);
  await page.close();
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
    await toolChecks(browser, preview.base);
    await saveChecks(browser, preview.base);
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
