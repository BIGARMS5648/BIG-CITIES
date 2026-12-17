// Real-browser layout and behaviour check of the HUD and every menu screen on the dev page (hud.html).
//   npm run hud:check            all screens x {ko,en} x {1280x720, 1920x1080} x UI size {0.85, 1, 1.3 on 1920 only}
//   npm run hud:check -- hud menu   only the named screens
// For each case: no console error or warning, nothing outside the viewport, no overlapping HUD widgets,
// no clipped text outside a declared scroll area, every control reachable by Tab and named.
// Once per language and size: the keyboard shortcuts change the fake game's state.
// Screenshots go to .shots/hud/<screen>-<lang>-<w>-<scale>.png. Exits non-zero on any violation.
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const SCREENS = [
  'menu', 'newgame', 'load', 'loading', 'hud', 'tool', 'broke', 'stress', 'inspect', 'inspect-vehicle',
  'inspect-road', 'budget', 'budget-taxes', 'budget-services', 'budget-loans', 'budget-red', 'goals', 'saves',
  'pause', 'settings-graphics', 'settings-sound', 'settings-game', 'settings-controls', 'credits', 'celebrate', 'fatal',
];
const SIZES = [
  { w: 1280, h: 720, scales: [0.85, 1] },
  { w: 1920, h: 1080, scales: [0.85, 1, 1.3] },
];
const LANGS = ['ko', 'en'];
const OUT = '.shots/hud';
const PARALLEL = 4;

const only = process.argv.slice(2);
const screens = only.length ? SCREENS.filter((s) => only.includes(s)) : SCREENS;
mkdirSync(OUT, { recursive: true });

const server = await createServer({ server: { port: 0, strictPort: false }, logLevel: 'error', clearScreen: false });
await server.listen();
const base = server.resolvedUrls.local[0].replace(/\/$/, '');
const browser = await chromium.launch();

const cases = [];
for (const screen of screens) for (const lang of LANGS) for (const { w, h, scales } of SIZES) for (const scale of scales) cases.push({ screen, lang, w, h, scale });

const failures = [];
const fail = (c, msg) => failures.push(`${c.screen} ${c.lang} ${c.w} x${c.scale}: ${msg}`);

/** Runs in the page: layout violations as strings. */
function layoutProblems() {
  const out = [];
  const vw = innerWidth;
  const vh = innerHeight;
  const roots = [...document.querySelectorAll('.hud-app, .bc-modal')];
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.01;
  };
  const inScroll = (el) => !!el.parentElement?.closest('[data-scroll]');
  const label = (el) => {
    const w = el.closest('[data-widget]')?.getAttribute('data-widget');
    const txt = (el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 30);
    return `${w ? `[${w}] ` : ''}<${el.tagName.toLowerCase()}${el.className && typeof el.className === 'string' ? ` .${el.className.split(' ')[0]}` : ''}> "${txt}"`;
  };
  const all = roots.flatMap((r) => [...r.querySelectorAll('*')]).filter((el) => !(el instanceof SVGElement && el.tagName !== 'svg'));

  // Nothing outside the viewport.
  for (const el of all) {
    if (inScroll(el) || !visible(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.left < -1 || r.top < -1 || r.right > vw + 1 || r.bottom > vh + 1) {
      out.push(`outside viewport: ${label(el)} at ${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)}`);
    }
  }

  // No overlapping HUD widgets (modals sit above the HUD on purpose and are not widgets).
  const widgets = [...document.querySelectorAll('.hud-app [data-widget]')].filter(visible);
  for (let i = 0; i < widgets.length; i++) {
    for (let j = i + 1; j < widgets.length; j++) {
      const a = widgets[i];
      const b = widgets[j];
      if (a.contains(b) || b.contains(a)) continue;
      const p = a.getBoundingClientRect();
      const q = b.getBoundingClientRect();
      const ix = Math.min(p.right, q.right) - Math.max(p.left, q.left);
      const iy = Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top);
      if (ix > 1 && iy > 1) out.push(`overlap: [${a.dataset.widget}] and [${b.dataset.widget}] by ${Math.round(ix)}x${Math.round(iy)}`);
    }
  }

  // No clipped text unless inside a declared scroll area or a declared ellipsis with a title.
  for (const el of all) {
    if (!visible(el) || el.closest('[data-scroll]') === el) continue;
    if (inScroll(el)) continue;
    const s = getComputedStyle(el);
    const clips = s.overflowX !== 'visible' || s.overflowY !== 'visible';
    if (!clips) continue;
    const overX = el.scrollWidth > el.clientWidth + 1;
    const overY = el.scrollHeight > el.clientHeight + 1;
    if (!overX && !overY) continue;
    if (el.dataset.clip === 'ellipsis' && el.title) continue;
    if (!(el.textContent ?? '').trim()) continue;
    out.push(`clipped: ${label(el)} ${el.scrollWidth}x${el.scrollHeight} in ${el.clientWidth}x${el.clientHeight}`);
  }
  // Text that spills out of a clipping ancestor's box (e.g. a label wider than its button).
  for (const el of all) {
    if (inScroll(el) || !visible(el) || el.children.length || !(el.textContent ?? '').trim()) continue;
    const range = document.createRange();
    range.selectNodeContents(el);
    const t = range.getBoundingClientRect();
    const box = el.closest('button, [role=tab], .bc-panel, .hud-item');
    if (!box || box === el) continue;
    const b = box.getBoundingClientRect();
    if (t.left < b.left - 1 || t.right > b.right + 1 || t.top < b.top - 1 || t.bottom > b.bottom + 1) {
      if (el.closest('[data-clip=ellipsis][title]')) continue;
      out.push(`text spills: ${label(el)} (${Math.round(t.width)}x${Math.round(t.height)}) out of ${label(box)}`);
    }
  }
  return out;
}

/** Runs in the page: the controls Tab must reach (inside the top modal when one is open) with their names. */
function tabTargets() {
  const dialogs = [...document.querySelectorAll('.bc-modal [role=dialog]')];
  const scope = dialogs.at(-1) ?? document.querySelector('.hud-app');
  const sel = 'a[href],button:not([disabled]),input:not([disabled]):not([type=hidden]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
  const els = [...scope.querySelectorAll(sel)].filter((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden' && el.tabIndex >= 0;
  });
  const named = (el) => {
    if ((el.getAttribute('aria-label') ?? '').trim()) return true;
    const by = el.getAttribute('aria-labelledby');
    if (by && by.split(' ').some((id) => document.getElementById(id)?.textContent?.trim())) return true;
    if (el.labels?.length && [...el.labels].some((l) => l.textContent.trim())) return true;
    if ((el.textContent ?? '').trim() || (el.title ?? '').trim()) return true;
    return false;
  };
  els.forEach((el, i) => el.setAttribute('data-tab-probe', String(i)));
  return { count: els.length, unnamed: els.filter((el) => !named(el)).map((el) => el.outerHTML.slice(0, 90)) };
}

async function tabReach(page, c) {
  const { count, unnamed } = await page.evaluate(tabTargets);
  for (const u of unnamed) fail(c, `control without an accessible name: ${u}`);
  const seen = new Set();
  await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  for (let i = 0; i < count + 12 && seen.size < count; i++) {
    await page.keyboard.press('Tab');
    const id = await page.evaluate(() => document.activeElement?.closest('[data-tab-probe]')?.getAttribute('data-tab-probe') ?? null);
    if (id !== null) seen.add(id);
  }
  if (seen.size < count) {
    const missed = await page.evaluate((ids) => [...document.querySelectorAll('[data-tab-probe]')].filter((el) => !ids.includes(el.getAttribute('data-tab-probe'))).map((el) => el.outerHTML.slice(0, 90)), [...seen]);
    for (const m of missed.slice(0, 5)) fail(c, `not reachable by Tab: ${m}`);
  }
}

async function shortcuts(page, c) {
  const state = () => page.evaluate(() => {
    const { game, log } = window.__hud;
    return { speed: game.stats.value.speed, tool: game.activeTool.value, ...log, modal: !!document.querySelector('.bc-modal') };
  });
  await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  const expect = async (key, test, what, wait = 60) => {
    const before = await state();
    await page.keyboard.press(key);
    await page.waitForTimeout(wait);
    const after = await state();
    if (!test(before, after)) fail(c, `shortcut ${key} did not ${what} (${JSON.stringify(before)} -> ${JSON.stringify(after)})`);
  };
  await expect('Digit3', (b, a) => a.speed === 3, 'set speed 3');
  await expect('Space', (b, a) => a.speed === 0, 'pause');
  await expect('Space', (b, a) => a.speed === 3, 'resume the last speed');
  await expect('Digit1', (b, a) => a.speed === 1, 'set speed 1');
  await expect('KeyB', (b, a) => a.tool === 'bulldoze', 'pick the bulldozer');
  await expect('KeyR', (b, a) => a.rotate === b.rotate + 1, 'rotate');
  await expect('Escape', (b, a) => a.tool === null, 'drop the tool');
  await expect('Control+KeyZ', (b, a) => a.undo === b.undo + 1, 'undo');
  await expect('Control+KeyY', (b, a) => a.redo === b.redo + 1, 'redo');
  await expect('Control+KeyZ', (b, a) => a.undo === b.undo + 1, 'undo');
  await expect('Control+Shift+KeyZ', (b, a) => a.redo === b.redo + 1, 'redo');
  await expect('KeyI', (b, a) => a.infoViews === b.infoViews + 1, 'toggle info views');
  await expect('F5', (b, a) => a.quickSaves === b.quickSaves + 1, 'quick save', 250);
  await expect('Escape', (b, a) => a.modal && a.speed === 0, 'open the pause menu');
  await expect('Digit2', (b, a) => a.speed === 0, 'stay ignored while a modal is open');
  await expect('Escape', (b, a) => !a.modal && a.speed === 1, 'close the pause menu and resume');
  // Typing in a field must not trigger shortcuts: open the save dialog and type into the name field.
  const save = page.locator('.hud-app [data-widget=util] button').nth(3);
  if (await save.count()) {
    await save.click();
    const field = page.locator('.bc-modal input[type=text]').first();
    if (await field.count()) {
      await field.focus();
      await expect('KeyB', (b, a) => a.tool === b.tool, 'stay ignored while typing');
    } else fail(c, 'save dialog has no name field');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
  } else fail(c, 'no save button in the utility row');
}

async function runCase(page, c) {
  const problems = [];
  const onConsole = (m) => { if (m.type() === 'error' || m.type() === 'warning') problems.push(`console ${m.type()}: ${m.text()}`); };
  const onError = (e) => problems.push(`page error: ${e.message}`);
  page.on('console', onConsole);
  page.on('pageerror', onError);
  await page.setViewportSize({ width: c.w, height: c.h });
  await page.goto(`${base}/hud.html?screen=${c.screen}&lang=${c.lang}&scale=${c.scale}&still=1`);
  await page.waitForFunction(() => window.__hud?.ready);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(700);
  await page.screenshot({ path: `${OUT}/${c.screen}-${c.lang}-${c.w}-${c.scale}.png` });
  for (const p of await page.evaluate(layoutProblems)) fail(c, p);
  await tabReach(page, c);
  if (c.screen === 'hud' && c.scale === 1) {
    await page.goto(`${base}/hud.html?screen=hud&lang=${c.lang}&scale=1&still=1`);
    await page.waitForFunction(() => window.__hud?.ready);
    await shortcuts(page, c);
  }
  for (const p of problems) fail(c, p);
  page.off('console', onConsole);
  page.off('pageerror', onError);
}

try {
  const queue = [...cases];
  await Promise.all(Array.from({ length: PARALLEL }, async () => {
    const ctx = await browser.newContext({ reducedMotion: 'reduce' });
    const page = await ctx.newPage();
    for (let c = queue.shift(); c; c = queue.shift()) {
      try { await runCase(page, c); } catch (e) { fail(c, `check crashed: ${e.message.split('\n')[0]}`); }
    }
    await ctx.close();
  }));
} finally {
  await browser.close();
  await server.close();
}

const unique = [...new Set(failures)].sort();
for (const f of unique) console.log(`FAIL  ${f}`);
console.log(`hud:check  ${cases.length} cases, ${unique.length} violations, screenshots in ${OUT}/`);
process.exit(unique.length ? 1 : 0);
