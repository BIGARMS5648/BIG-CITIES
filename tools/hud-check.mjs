// Real-browser layout and behaviour check of the HUD and every menu screen on the dev page (hud.html).
//   npm run hud:check            all screens x {ko,en} x {1280x720, 1920x1080} x UI size {0.85, 1, 1.3 on 1920 only}
//   npm run hud:check -- hud menu   only the named screens
//   npm run hud:check -- --css f.css   inject a stylesheet into every page (to prove a layout bug is caught)
// For each case (in-page checks in hud-check-page.mjs): no console error or warning, no failed or 4xx/5xx
// request; every element inside its panel/dialog/control and the viewport (or its scroll area); no
// overlapping content, controls or HUD widgets; no clipped text; every scroll area declared, never
// sideways, and faded where it cuts content; every control named, reachable by Tab, Tab in reading order
// (top to bottom, and left to right within a row)
// and kept inside an open dialog.
// Once per language and size: the keyboard shortcuts change the fake game's state, and the pause menu's
// quit question goes back to the menu on Cancel and on Esc; F5 never reloads (pause menu, text field, held).
// Also: the UI size in use matches effectiveUiScale (with the Settings note when shrunk); failing game
// calls show error toasts; unmount puts the globals back; every control makes a click sound.
// Screenshots go to .shots/hud/<screen>-<lang>-<w>-<scale>.png. Exits non-zero on any violation.
import { mkdirSync, readFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { focusInfo, layoutProblems, silentControls, tabTargets } from './hud-check-page.mjs';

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

const args = process.argv.slice(2);
const cssAt = args.indexOf('--css');
const injectCss = cssAt >= 0 ? readFileSync(args.splice(cssAt, 2)[1], 'utf8') : null;
const only = args;
const screens = only.length ? SCREENS.filter((s) => only.includes(s)) : SCREENS;
mkdirSync(OUT, { recursive: true });

const server = await createServer({ server: { port: 0, strictPort: false }, logLevel: 'error', clearScreen: false });
await server.listen();
const base = server.resolvedUrls.local[0].replace(/\/$/, '');
const browser = await chromium.launch();

const cases = [];
for (const screen of screens) for (const lang of LANGS) for (const { w, h, scales } of SIZES) for (const scale of scales) cases.push({ screen, lang, w, h, scale });
// The UI size shrinks to fit small windows (effectiveUiScale): the large setting on the smallest supported
// window, and a window under the base size. Below 640x360 the HUD may not fit, but nothing may throw.
const EXTRA = [
  { screens: ['hud', 'budget', 'settings-graphics'], w: 1280, h: 720, scale: 1.3 },
  { screens: ['hud', 'pause'], w: 960, h: 540, scale: 1 },
  { screens: ['hud', 'pause', 'settings-graphics'], w: 640, h: 360, scale: 1, throwOnly: true },
];
for (const { screens: list, w, h, scale, throwOnly } of EXTRA) for (const screen of list) if (screens.includes(screen)) for (const lang of LANGS) cases.push({ screen, lang, w, h, scale, extra: true, throwOnly });
/** The UI size in use for a window (mirror of effectiveUiScale in src/ui/view.ts). */
const effective = (scale, w, h) => Math.min(scale, Math.max(0.5, Math.min(w / 1280, h / 720)));

const failures = [];
const sweep = { tested: 0 };
const fail = (c, msg) => failures.push(`${c.screen} ${c.lang} ${c.w}x${c.h} x${c.scale}: ${msg}`);

async function tabReach(page, c) {
  const { count, unnamed, dialog } = await page.evaluate(tabTargets);
  for (const u of unnamed) fail(c, `control without an accessible name: ${u}`);
  const seen = new Set();
  // Start on the first control in document order, then Tab through; the order is checked until it wraps.
  await page.evaluate(() => document.querySelector('[data-tab-probe="0"]')?.focus());
  let prev = count ? await page.evaluate(focusInfo) : null;
  if (prev?.id !== null && prev?.id !== undefined) seen.add(prev.id);
  let ordered = true; // the order is checked until focus comes back round to a control it has seen
  for (let i = 0; i < count + 12 && seen.size < count; i++) {
    await page.keyboard.press('Tab');
    const f = await page.evaluate(focusInfo);
    if (dialog && !f.inDialog) fail(c, `Tab left the open dialog: ${f.what}`);
    if (f.id !== null && seen.has(f.id)) ordered = false;
    if (ordered && prev && f.box && f.box === prev.box && prev.top - f.cy > Math.max(prev.height, 8)) {
      fail(c, `Tab goes back up: ${f.what} after ${prev.what}`);
    }
    // Within one row (each centre inside the other's height) Tab must go left to right.
    const sameRow = (a, b) => a.cy > b.top && a.cy < b.top + b.height;
    if (ordered && prev && f.box && f.box === prev.box && sameRow(f, prev) && sameRow(prev, f) && f.left < prev.left - 1) {
      fail(c, `Tab goes right to left in a row: ${f.what} after ${prev.what}`);
    }
    if (f.id !== null) seen.add(f.id);
    prev = f;
  }
  if (seen.size < count) {
    const missed = await page.evaluate((ids) => [...document.querySelectorAll('[data-tab-probe]')].filter((el) => !ids.includes(el.getAttribute('data-tab-probe'))).map((el) => el.outerHTML.slice(0, 90)), [...seen]);
    for (const m of missed.slice(0, 5)) fail(c, `not reachable by Tab: ${m}`);
  }
}

/** The pause menu's quit question: Cancel and Esc both go back to the menu with focus on Quit. */
async function quitQuestion(page, c) {
  const state = () => page.evaluate(() => ({ open: !!document.querySelector('.bc-modal'), menu: !!document.querySelector('.bc-modal [data-quit]'), onQuit: document.activeElement?.hasAttribute('data-quit') ?? false }));
  for (const how of ['Cancel', 'Escape']) {
    await page.click('.bc-modal [data-quit]');
    await page.waitForTimeout(100);
    if ((await state()).menu) fail(c, 'the Quit button did not ask first');
    if (how === 'Cancel') await page.click('.bc-modal .hud-modal__actions button >> nth=0');
    else await page.keyboard.press('Escape');
    await page.waitForTimeout(100);
    const s = await state();
    if (!s.open || !s.menu || !s.onQuit) fail(c, `${how} on the quit question did not return to the pause menu with focus on Quit (${JSON.stringify(s)})`);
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
  // F5 must never reach the browser during play. Headless Chromium does not reload on F5, so a listener
  // added after the UI's own stands in for the browser: it reloads unless the UI cancelled the default.
  // A marker on window must survive; with a dialog open or while typing, F5 is swallowed without saving.
  await page.evaluate(() => {
    window.__marker = 'alive';
    window.addEventListener('keydown', (e) => { if (e.code === 'F5' && !e.defaultPrevented) location.reload(); });
  });
  const alive = async (what) => { if ((await page.evaluate(() => window.__marker).catch(() => null)) !== 'alive') fail(c, `F5 ${what} reached the browser (page reloaded)`); };
  await expect('Escape', (b, a) => a.modal, 'open the pause menu');
  await expect('F5', (b, a) => a.modal && a.quickSaves === b.quickSaves, 'stay swallowed without saving while the pause menu is open', 250);
  await alive('with the pause menu open');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(60);
  {
    const before = await state();
    await page.keyboard.down('F5');
    await page.keyboard.down('F5'); // auto-repeat
    await page.keyboard.down('F5');
    await page.keyboard.up('F5');
    await page.waitForTimeout(400);
    const after = await state();
    if (after.quickSaves !== before.quickSaves + 1) fail(c, `held F5 saved ${after.quickSaves - before.quickSaves} times, not once`);
    await alive('held down');
  }
  // Typing in a field must not trigger shortcuts: open the save dialog and type into the name field.
  const save = page.locator('.hud-app [data-widget=util] button').nth(3);
  if (await save.count()) {
    await save.click();
    const field = page.locator('.bc-modal input[type=text]').first();
    if (await field.count()) {
      await field.focus();
      await expect('KeyB', (b, a) => a.tool === b.tool, 'stay ignored while typing');
      await expect('F5', (b, a) => a.quickSaves === b.quickSaves, 'stay swallowed without saving in the save-name field', 250);
      await alive('in the save-name field');
      const typed = await field.inputValue();
      await page.keyboard.type('b1 ');
      if ((await field.inputValue()) !== typed + 'b1 ') fail(c, 'typing letters, digits and Space into the save-name field did not edit it');
    } else fail(c, 'save dialog has no name field');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
  } else fail(c, 'no save button in the utility row');
}

/**
 * With the fake game failing on demand: a rejected loan, a rejected quick save, a rejected save from the
 * dialog and a throwing tax change each show an error toast; the console stays clean (runCase counts it).
 */
async function failingCalls(page, c) {
  await page.goto(`${base}/hud.html?screen=budget-loans&lang=${c.lang}&scale=1&still=1&reject=loan,save,tax`);
  await page.waitForFunction(() => window.__hud?.ready);
  await page.waitForTimeout(200);
  // Error toasts are counted by their sound (at most four toasts show at once, so counting the visible
  // ones can miss a new one that pushed an old one out).
  const bad = () => page.evaluate(() => window.__hud.sounds.filter((s) => s === 'error').length);
  const expectToast = async (what, act) => {
    const before = await bad();
    await act();
    const shown = await page.waitForFunction((n) => window.__hud.sounds.filter((s) => s === 'error').length > n && !!document.querySelector('.bc-toast--bad'), before, { timeout: 3000 }).then(() => true, () => false);
    if (!shown) fail(c, `${what} failed without an error toast`);
  };
  await expectToast('taking a loan', () => page.click('.hud-loan:not(.is-locked) .bc-btn--primary >> nth=0'));
  if (!(await page.evaluate(() => [...document.querySelectorAll('.hud-loan .bc-btn--primary')].some((b) => !b.disabled)))) fail(c, 'loan buttons stayed disabled after a failed loan');
  await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  await expectToast('a quick save', () => page.keyboard.press('F5'));
  await page.click('.hud-app [data-widget=util] button >> nth=3');
  await page.waitForTimeout(200);
  await expectToast('a save from the dialog', async () => {
    await page.locator('.bc-modal input[type=text]').first().fill('Fails');
    await page.keyboard.press('Enter');
  });
  await page.goto(`${base}/hud.html?screen=budget-taxes&lang=${c.lang}&scale=1&still=1&reject=tax`);
  await page.waitForFunction(() => window.__hud?.ready);
  await page.waitForTimeout(200);
  await expectToast('a tax change', async () => {
    await page.locator('.hud-app [role=slider]').first().focus();
    await page.keyboard.press('ArrowRight');
  });
}

async function runCase(page, c) {
  const problems = [];
  const onConsole = (m) => { if (m.type() === 'error' || m.type() === 'warning') problems.push(`console ${m.type()}: ${m.text()}`); };
  const onError = (e) => problems.push(`page error: ${e.message}`);
  const onResponse = (r) => { if (r.status() >= 400) problems.push(`request ${r.status()}: ${r.url()}`); };
  const onFailed = (r) => problems.push(`request failed: ${r.url()} (${r.failure()?.errorText})`);
  page.on('console', onConsole);
  page.on('pageerror', onError);
  page.on('response', onResponse);
  page.on('requestfailed', onFailed);
  await page.setViewportSize({ width: c.w, height: c.h });
  await page.goto(`${base}/hud.html?screen=${c.screen}&lang=${c.lang}&scale=${c.scale}&still=1`);
  await page.waitForFunction(() => window.__hud?.ready);
  await page.evaluate(() => document.fonts.ready);
  if (injectCss) await page.addStyleTag({ content: injectCss });
  await page.waitForTimeout(700);
  await page.screenshot({ path: `${OUT}/${c.screen}-${c.lang}-${c.extra ? `${c.w}x${c.h}` : c.w}-${c.scale}.png` });
  const shown = await page.evaluate(() => ({ scale: Number(getComputedStyle(document.documentElement).getPropertyValue('--ui-scale')), note: !!document.querySelector('[data-clamped]') }));
  const want = effective(c.scale, c.w, c.h);
  if (Math.abs(shown.scale - want) > 1e-6) fail(c, `UI size in use is ${shown.scale}, expected ${want}`);
  if (c.screen === 'settings-graphics' && shown.note !== want < c.scale) fail(c, `the "shown at" note is ${shown.note ? 'shown' : 'missing'} with the UI size at ${want} of ${c.scale}`);
  if (!c.throwOnly) {
    for (const p of await page.evaluate(layoutProblems)) fail(c, p);
    await tabReach(page, c);
  }
  if (c.screen === 'hud' && c.scale === 1 && !c.extra) {
    await page.goto(`${base}/hud.html?screen=hud&lang=${c.lang}&scale=1&still=1`);
    await page.waitForFunction(() => window.__hud?.ready);
    await shortcuts(page, c);
  }
  if (c.screen === 'pause' && c.scale === 1 && !c.extra) {
    await page.goto(`${base}/hud.html?screen=pause&lang=${c.lang}&scale=1&still=1`);
    await page.waitForFunction(() => window.__hud?.ready);
    await page.waitForTimeout(200);
    await quitQuestion(page, c);
  }
  if (c.screen === 'budget-loans' && c.w === 1920 && c.scale === 1) await failingCalls(page, c);
  if (c.screen === 'hud' && c.w === 1920 && c.scale === 1 && c.lang === 'en') {
    await page.goto(`${base}/hud.html?screen=hud&lang=en&scale=1&still=1`);
    await page.waitForFunction(() => window.__hud?.ready);
    for (const p of await page.evaluate(() => window.__hud.unmountProbe())) fail(c, `unmount: ${p}`);
  }
  if (c.lang === 'ko' && c.w === 1920 && c.scale === 1) {
    // Every control makes a sound when clicked (a recording sound hook on the dev page).
    const done = [];
    for (let round = 0; round < 40; round++) {
      await page.goto(`${base}/hud.html?screen=${c.screen}&lang=ko&scale=1&still=1`);
      await page.waitForFunction(() => window.__hud?.ready);
      await page.waitForTimeout(200);
      let result;
      try {
        result = await page.evaluate(silentControls, done);
      } catch (e) {
        if (!/context was destroyed|navigation/i.test(e.message)) throw e;
        // The click reloaded the page: judge it by the sound count kept in sessionStorage.
        await page.waitForFunction(() => window.__hud?.ready);
        const { key, heard, now } = await page.evaluate(() => ({ ...JSON.parse(sessionStorage.getItem('hud-sweep') ?? '{}'), now: Number(sessionStorage.getItem('hud-sounds') ?? 0) }));
        result = { silent: now > heard ? [] : [key], fresh: [key] };
      }
      const { silent, fresh } = result;
      for (const s of silent) fail(c, `control makes no sound when clicked: ${s}`);
      if (!fresh.length) break;
      done.push(...fresh);
    }
    sweep.tested += done.length;
  }
  for (const p of problems) fail(c, p);
  page.off('console', onConsole);
  page.off('pageerror', onError);
  page.off('response', onResponse);
  page.off('requestfailed', onFailed);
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
console.log(`hud:check  ${cases.length} cases, ${unique.length} violations, ${sweep.tested} controls clicked for sound, screenshots in ${OUT}/`);
process.exit(unique.length ? 1 : 0);
