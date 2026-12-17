// WebGL context loss/restore check: node tools/context-check.mjs [scene] [--quality q]
// Serves dist/ like tools/shot.mjs, opens the scene (default terrain-valley) in headless Chromium,
// loses the WebGL context through WEBGL_lose_context, checks the notice appears and frames stop,
// restores the context and waits until frames render again (window.__stats.drawCalls > 0) and the
// notice is gone. Saves .shots/context-restored.png. Exits 1 on any console error, page error or
// failed step. The preview server it started is always stopped.
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { root, startPreview } from './lib/preview.mjs';

function parseArgs(argv) {
  const opts = { scene: 'terrain-valley', quality: 'high' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--quality') opts.quality = argv[++i];
    else if (a.startsWith('--')) throw new Error(`unknown option ${a}`);
    else opts.scene = a;
  }
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const server = await startPreview();
  let browser = null;
  const problems = [];
  const log = (s) => console.log(`context-check: ${s}`);
  try {
    browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    page.on('console', (m) => {
      if (m.type() === 'error') problems.push(`console error: ${m.text()}`);
    });
    page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
    const q = new URLSearchParams({ scene: opts.scene, quality: opts.quality });
    await page.goto(`${server.base}?${q}`);
    await page.waitForFunction(() => window.__ready === true, null, { timeout: 120000, polling: 250 });
    const before = await page.evaluate(() => window.__stats);
    log(`loaded ${opts.scene} (${opts.quality}): drawCalls ${before.drawCalls}, triangles ${before.triangles}`);

    const hasExt = await page.evaluate(() => {
      const gl = document.querySelector('canvas').getContext('webgl2');
      window.__loseCtx = gl.getExtension('WEBGL_lose_context');
      return !!window.__loseCtx;
    });
    if (!hasExt) throw new Error('WEBGL_lose_context is not available');

    await page.evaluate(() => window.__loseCtx.loseContext());
    await page.waitForFunction(() => document.querySelector('.context-lost') !== null, null, { timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(300);
    const lost = await page.evaluate(() => ({
      isLost: document.querySelector('canvas').getContext('webgl2').isContextLost(),
      notice: [...document.querySelectorAll('.context-lost p')].map((p) => p.textContent).filter(Boolean),
    }));
    log(`lost: isContextLost ${lost.isLost}, notice ${JSON.stringify(lost.notice)}`);
    if (!lost.isLost) problems.push('context did not report lost');
    if (lost.notice.length === 0) problems.push('no context-lost notice shown');

    // Frames must have stopped: clear the stats and check nothing writes them while lost.
    await page.evaluate(() => (window.__stats = null));
    await page.waitForTimeout(300);
    if ((await page.evaluate(() => window.__stats)) !== null) problems.push('frames kept rendering while the context was lost');

    await page.evaluate(() => window.__loseCtx.restoreContext());
    await page.waitForFunction(() => window.__stats && window.__stats.drawCalls > 0, null, { timeout: 30000, polling: 100 });
    await page.waitForTimeout(500); // a few more frames, so late shader or upload errors show up
    const after = await page.evaluate(() => ({
      stats: window.__stats,
      isLost: document.querySelector('canvas').getContext('webgl2').isContextLost(),
      notice: [...document.querySelectorAll('.context-lost p')].map((p) => p.textContent).filter(Boolean),
    }));
    log(`restored: isContextLost ${after.isLost}, drawCalls ${after.stats.drawCalls}, triangles ${after.stats.triangles}, notice ${JSON.stringify(after.notice)}`);
    if (after.isLost) problems.push('context still lost after restore');
    if (after.notice.length) problems.push('notice still shown after restore');
    if (after.stats.drawCalls !== before.drawCalls) log(`note: drawCalls ${before.drawCalls} before, ${after.stats.drawCalls} after`);

    const out = path.join(root, '.shots', 'context-restored.png');
    fs.mkdirSync(path.dirname(out), { recursive: true });
    await page.screenshot({ path: out });
    log(`shot: ${path.relative(root, out)}`);
  } catch (e) {
    problems.push(`failed: ${e.message}`);
  } finally {
    await browser?.close();
    await server.stop();
  }
  for (const p of problems) console.error(`context-check: ${p}`);
  console.log(problems.length ? 'context-check: FAIL' : 'context-check: OK');
  process.exit(problems.length ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
