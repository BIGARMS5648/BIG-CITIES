// Real-browser check of the save storage: writes saves into real IndexedDB in headless Chromium,
// reloads the page, reads them back and compares. Run: node tools/idb-check.mjs
// Uses the preinstalled Chromium (PLAYWRIGHT_BROWSERS_PATH); never installs a browser.
import { createServer } from 'vite';
import { chromium } from 'playwright';

const server = await createServer({ server: { port: 0, host: '127.0.0.1' }, logLevel: 'error' });
await server.listen();
const url = `http://127.0.0.1:${server.config.server.port ?? server.httpServer.address().port}/`;
const browser = await chromium.launch();
const page = await browser.newPage();
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(String(e)));
let failed = false;
try {
  await page.goto(url);
  await page.evaluate(() => indexedDB.deleteDatabase('big-cities'));
  const written = await page.evaluate(async () => {
    const { openSlotStore } = await import('/src/save/slots.ts');
    const { Sim } = await import('/src/sim/sim.ts');
    const { exportToBlob, importFromBytes } = await import('/src/save/exportFile.ts');
    const store = await openSlotStore();
    const t = () => performance.now();
    const sim = new Sim({ seed: 3, preset: 'valley', sandbox: true });
    for (let i = 0; i < 100; i++) sim.step();
    const timings = {};
    let t0 = t();
    await store.write('manual-1', sim.save({ name: 'real', savedAt: 111 }));
    timings.writeSimSaveMs = Math.round(t() - t0);
    const big = new Uint8Array(8 * 1024 * 1024);
    for (let i = 0; i < big.length; i++) big[i] = (i * 31) & 255;
    t0 = t();
    await store.write('manual-2', { version: 1, meta: { name: 'big', population: 0, day: 0, savedAt: 222, preset: 'plains' }, state: { big } });
    timings.write8MBMs = Math.round(t() - t0);
    t0 = t();
    for (let i = 1; i <= 4; i++) await store.autosave(sim.save({ name: `auto${i}`, savedAt: 1000 + i }));
    timings.fourAutosavesMs = Math.round(t() - t0);
    t0 = t(); await store.list(); timings.listMs = Math.round(t() - t0);
    // File export / import with the browser's CompressionStream.
    t0 = t();
    const bytes = new Uint8Array(await (await exportToBlob(sim.save({ name: 'x', savedAt: 1 }))).arrayBuffer());
    const back = await importFromBytes(bytes);
    timings.exportImportMs = Math.round(t() - t0);
    timings.exportBytes = bytes.length;
    return { hash: sim.hash(), importedHash: Sim.load(back).hash(), persistent: store.persistent, timings, big8: Array.from(big.subarray(0, 64)) };
  });
  console.log('before reload:', JSON.stringify({ ...written, big8: undefined }));
  await page.reload();
  const read = await page.evaluate(async () => {
    const { openSlotStore } = await import('/src/save/slots.ts');
    const { Sim } = await import('/src/sim/sim.ts');
    const store = await openSlotStore();
    const t0 = performance.now();
    const list = (await store.list()).map((i) => [i.slot, i.meta.name, i.bytes]);
    const one = await store.read('manual-1');
    const big = (await store.read('manual-2')).state.big;
    let sum = 0; for (let i = 0; i < big.length; i++) sum = (sum + big[i] * (i % 251)) >>> 0;
    return { persistent: store.persistent, list, hash: Sim.load(one).hash(), bigLength: big.length, bigIsU8: big instanceof Uint8Array, first: Array.from(big.subarray(0, 64)), sum, readMs: Math.round(performance.now() - t0) };
  });
  console.log('after reload:', JSON.stringify({ ...read, first: undefined }));
  const ok = read.persistent && read.hash === written.hash && written.importedHash === written.hash && read.bigLength === 8 * 1024 * 1024
    && read.bigIsU8 && JSON.stringify(read.first) === JSON.stringify(written.big8) && read.list.length === 5 && errors.length === 0;
  console.log(ok ? 'OK' : 'FAILED', 'console errors:', errors.length, errors.slice(0, 3));
  failed = !ok;
} finally {
  await browser.close();
  await server.close();
}
process.exit(failed ? 1 : 0);
