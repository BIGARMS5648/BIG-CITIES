// Downloads the asset packs listed in assets-src/sources.json into .cache/raw/<slug>.zip,
// checks their sha256, and extracts models/textures/licence into .cache/extracted/<slug>/.
//
//   node tools/assets/fetch.mjs [--update] [slug ...]
//
// --update  accept a changed download and record its new sha256 (and version) in sources.json.
// A source without a recorded sha256 is recorded on first fetch.
//
// Sources of kind "music" and "ambience" come from opengameart.org: each file listed in `files` is downloaded
// (plain GET, generic browser User-Agent, at most one request per second, refused over 40 MB) to
// .cache/dl/<slug>/<file>, nothing in there is executed, and its sha256 is checked or recorded.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractZip } from './lib/glbio.mjs';
import { checkOgaSource, isOgaSource, localFileName, OGA_MAX_BYTES } from './lib/oga.mjs';

// Node's fetch only honours HTTPS_PROXY when NODE_USE_ENV_PROXY is set at start-up.
if ((process.env.HTTPS_PROXY || process.env.https_proxy) && !process.env.NODE_USE_ENV_PROXY) {
  const args = ['--disable-warning=UNDICI-EHPA', ...process.execArgv, ...process.argv.slice(1)];
  const r = spawnSync(process.execPath, args, {
    stdio: 'inherit',
    env: { ...process.env, NODE_USE_ENV_PROXY: '1' },
  });
  process.exit(r.status ?? 1);
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SOURCES = path.join(ROOT, 'assets-src/sources.json');
const RAW = path.join(ROOT, '.cache/raw');
const EXTRACTED = path.join(ROOT, '.cache/extracted');
const DL = path.join(ROOT, '.cache/dl');
const USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
/** Which archive entries to extract: model kits keep GLB/PNG models, support packs keep 2D art, fonts and audio. */
const KEEP = {
  kit: (/** @type {string} */ name) => name === 'License.txt' || /^Models\/(GLB|GLTF) format\/.*\.(glb|png)$/i.test(name),
  support: (/** @type {string} */ name) => /^license\.txt$/i.test(name) || /\.(png|ttf|ogg)$/i.test(name),
};

const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));
const sha256 = (/** @type {Uint8Array} */ bytes) => createHash('sha256').update(bytes).digest('hex');

/** GET with browser headers, three attempts with growing back-off. */
async function get(url, referer) {
  let lastErr;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, { headers: referer ? { 'User-Agent': USER_AGENT, Referer: referer } : { 'User-Agent': USER_AGENT } });
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${new URL(url).origin}${new URL(url).pathname}`);
      return res;
    } catch (err) {
      lastErr = err;
      if (attempt < 3) await sleep(1000 * 2 ** attempt);
    }
  }
  throw lastErr;
}

/** kenney.nl flow: /download-link/<hex("assets/<slug>")> answers JSON with a signed zip URL. */
async function download(source) {
  const page = source.page;
  const hex = Buffer.from(`assets/${source.slug}`, 'ascii').toString('hex');
  const link = await (await get(`https://kenney.nl/download-link/${hex}`, page)).json();
  if (typeof link?.url !== 'string') throw new Error(`${source.slug}: download-link answer has no url`);
  await sleep(1000);
  return new Uint8Array(await (await get(link.url, page)).arrayBuffer());
}

let lastOgaRequest = 0;

/** One opengameart.org file: at most one request per second, nothing but the User-Agent sent, size capped. */
async function downloadOga(url) {
  const wait = lastOgaRequest + 1100 - Date.now();
  if (wait > 0) await sleep(wait);
  lastOgaRequest = Date.now();
  const res = await get(url);
  const declared = Number(res.headers.get('content-length') ?? 0);
  if (declared > OGA_MAX_BYTES) throw new Error(`${url}: ${declared} bytes is over the ${OGA_MAX_BYTES} byte limit`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.length > OGA_MAX_BYTES) throw new Error(`${url}: ${bytes.length} bytes is over the ${OGA_MAX_BYTES} byte limit`);
  return bytes;
}

/** Downloads (or re-checks) every file of one opengameart.org source. Returns true when sources.json must be rewritten. */
async function fetchOga(source, update) {
  checkOgaSource(source);
  const dir = path.join(DL, source.slug);
  fs.mkdirSync(dir, { recursive: true });
  let changed = false;
  for (const f of source.files) {
    const dest = path.join(dir, localFileName(f.url));
    let bytes = fs.existsSync(dest) ? new Uint8Array(fs.readFileSync(dest)) : null;
    let hash = bytes && sha256(bytes);
    let state = 'cached';
    if (!bytes || (f.sha256 && hash !== f.sha256)) {
      bytes = await downloadOga(f.url);
      hash = sha256(bytes);
      state = 'downloaded';
      if (f.sha256 && hash !== f.sha256 && !update) {
        throw new Error(`${source.slug}: sha256 mismatch for ${path.basename(dest)}\n  expected ${f.sha256}\n  got      ${hash}\nThe file changed upstream. Check it, then run: npm run assets:fetch -- --update ${source.slug}`);
      }
      fs.writeFileSync(`${dest}.part`, bytes);
      fs.renameSync(`${dest}.part`, dest);
    }
    if (f.sha256 !== hash) {
      f.sha256 = hash;
      changed = true;
      state += ', sha256 recorded';
    }
    console.log(`${source.slug.padEnd(22)} ${path.basename(dest).padEnd(28)} ${state}  ${hash.slice(0, 12)}`);
  }
  return changed;
}

/** "City Kit Roads (2.2)" on the licence's title line → "2.2". */
function readLicence(dir) {
  const file = fs.readdirSync(dir).find((n) => /^license\.txt$/i.test(n));
  if (!file) throw new Error(`${dir}: no licence file`);
  const text = fs.readFileSync(path.join(dir, file), 'latin1');
  if (!/Creative Commons Zero|CC0/.test(text)) throw new Error(`${dir}: licence file is not CC0`);
  return text.match(/^\s*[^\n(]+\((\d+(?:\.\d+)*)\)\s*$/m)?.[1];
}

async function main() {
  const args = process.argv.slice(2);
  const update = args.includes('--update');
  const only = args.filter((a) => !a.startsWith('--'));
  const doc = JSON.parse(fs.readFileSync(SOURCES, 'utf8'));
  const unknown = only.filter((s) => !doc.sources.some((/** @type {any} */ x) => x.slug === s));
  if (unknown.length) throw new Error(`unknown slug(s): ${unknown.join(', ')}`);
  fs.mkdirSync(RAW, { recursive: true });
  let changed = false, downloaded = 0;

  for (const source of doc.sources) {
    if (only.length && !only.includes(source.slug)) continue;
    if (isOgaSource(source)) {
      if (await fetchOga(source, update)) changed = true;
      continue;
    }
    const zipPath = path.join(RAW, `${source.slug}.zip`);
    let bytes = fs.existsSync(zipPath) ? new Uint8Array(fs.readFileSync(zipPath)) : null;
    let hash = bytes && sha256(bytes);
    let state = 'cached';
    if (!bytes || (source.sha256 && hash !== source.sha256)) {
      if (downloaded++) await sleep(1000);
      bytes = await download(source);
      hash = sha256(bytes);
      state = 'downloaded';
      if (source.sha256 && hash !== source.sha256 && !update) {
        throw new Error(
          `${source.slug}: sha256 mismatch\n  expected ${source.sha256}\n  got      ${hash}\n` +
            `The pack changed upstream. Check it, then run: npm run assets:fetch -- --update ${source.slug}`,
        );
      }
      fs.writeFileSync(`${zipPath}.part`, bytes);
      fs.renameSync(`${zipPath}.part`, zipPath);
    }
    if (source.sha256 !== hash) {
      source.sha256 = hash;
      changed = true;
      state += ', sha256 recorded';
    }

    const dir = path.join(EXTRACTED, source.slug);
    const marker = path.join(dir, '.sha256');
    if (!fs.existsSync(marker) || fs.readFileSync(marker, 'utf8') !== hash) {
      fs.rmSync(dir, { recursive: true, force: true });
      const n = extractZip(bytes, dir, KEEP[source.kind] ?? KEEP.kit);
      fs.writeFileSync(marker, hash);
      state += `, extracted ${n} files`;
    }
    const version = readLicence(dir);
    if (version && source.version !== version) {
      source.version = version;
      changed = true;
    }
    console.log(`${source.slug.padEnd(22)} ${state}  ${hash.slice(0, 12)}`);
  }

  if (changed) {
    fs.writeFileSync(SOURCES, `${JSON.stringify(doc, null, 2)}\n`);
    console.log('sources.json updated');
  }
}

main().catch((err) => {
  console.error(`assets:fetch failed: ${err.message}`);
  process.exit(1);
});
