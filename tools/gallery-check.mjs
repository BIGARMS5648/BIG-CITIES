// Real-browser behaviour check of the UI kit against the gallery route (/?gallery) of the dev server.
//   npx vite --port 5189 --strictPort &   then   node tools/gallery-check.mjs [http://localhost:5189]
import { chromium } from 'playwright';

const BASE = process.argv[2] ?? 'http://localhost:5189';
const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  console.log(`${ok ? 'observed    ' : 'NOT OBSERVED'}  ${name}${detail ? ` (${detail})` : ''}`);
};

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
const problems = [];
page.on('console', (m) => {
  if (m.type() === 'error' || m.type() === 'warning') problems.push(`${m.type()}: ${m.text()}`);
});
page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
await page.goto(`${BASE}/?gallery&lang=en`);
await page.evaluate(() => document.fonts.ready);
const tip = page.locator('[role=tooltip]');

// ---- Tooltip (the gallery has an always-open demo plus one live tooltip button)
const live = page.getByTestId('live-tip');
const shown = async () => (await live.getAttribute('aria-describedby')) !== null;
await live.scrollIntoViewIfNeeded();
await live.hover();
await page.mouse.down();
await page.mouse.up();
await page.waitForTimeout(300);
check('no tooltip within 300 ms of a mouse click on a button', !(await shown()));
await page.mouse.move(5, 5);
await live.hover();
await page.waitForTimeout(150);
const early = await shown();
await page.waitForTimeout(400);
check('tooltip appears after ~350 ms of hover (not before)', !early && (await shown()), `at 150 ms: ${early}`);
const describedBy = await live.getAttribute('aria-describedby');
check('tooltip id is set as aria-describedby on the button itself', !!describedBy && (await page.locator(`#${describedBy}`).getAttribute('role')) === 'tooltip');
await page.mouse.move(5, 5);
await page.waitForTimeout(100);
await live.evaluate((el) => el.blur());
const before = page.getByRole('button', { name: 'Show a toast' });
await before.focus();
await page.keyboard.press('Tab');
await page.waitForTimeout(100);
check('tooltip appears at once on Tab-key focus', (await live.evaluate((el) => el === document.activeElement)) && (await shown()));

// ---- Slider
const slider = page.getByRole('slider').first();
const val = async () => Number(await slider.getAttribute('aria-valuenow'));
await slider.focus();
await slider.press('Home');
const v0 = await val();
await slider.press('ArrowRight');
const v1 = await val();
await slider.press('Shift+ArrowRight');
const v2 = await val();
await slider.press('ArrowLeft');
const v3 = await val();
await slider.press('End');
const v4 = await val();
await slider.press('PageDown');
const v5 = await val();
await slider.press('PageUp');
const v6 = await val();
check('slider Home / ArrowRight / Shift+ArrowRight / ArrowLeft', v0 === 0 && v1 === 1 && v2 === 11 && v3 === 10, `${v0},${v1},${v2},${v3}`);
check('slider End / PageDown / PageUp', v4 === 100 && v5 === 90 && v6 === 100, `${v4},${v5},${v6}`);

// ---- Toggle
const toggle = page.getByRole('switch', { name: 'Show grid' });
await toggle.focus();
const t0 = await toggle.isChecked();
await toggle.press('Enter');
const t1 = await toggle.isChecked();
await toggle.press('Space');
const t2 = await toggle.isChecked();
check('toggle flips on Enter and on Space', t0 !== t1 && t1 !== t2, `${t0},${t1},${t2}`);

// ---- Toasts
const show = page.getByRole('button', { name: 'Show a toast' });
for (let i = 0; i < 5; i++) await show.click();
const region = page.getByRole('region', { name: 'Notifications' });
const visible = await region.locator('.bc-toast').count();
check('a fifth toast is queued while four show', visible === 4, `visible: ${visible}`);
const first = region.locator('.bc-toast').first();
await first.hover();
await page.waitForTimeout(5600);
check('hovering a toast pauses its dismissal past 5 s', (await first.count()) === 1);
await page.mouse.move(5, 5);
await page.waitForTimeout(6500);
check('toasts dismiss after the pointer leaves (queued one shown, then all gone)', (await region.locator('.bc-toast').count()) <= 1, `left: ${await region.locator('.bc-toast').count()}`);

console.log(problems.length ? `console problems:\n${problems.join('\n')}` : 'console: 0 errors, 0 warnings');
check('console clean', problems.length === 0);
await browser.close();
process.exit(results.every(Boolean) ? 0 : 1);
