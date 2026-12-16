// Bakes every kit in assets-src/sources.json into public/assets/models/<kit>.glb
// (one vertex-coloured, single-primitive mesh per model, plus <model>@1 LODs)
// and writes public/assets/manifest.json.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bakeModel, resolveModelConfig } from './lib/bake.mjs';
import { createIO, encodeKit, readModel, verifyKit } from './lib/glbio.mjs';
import { makeLod } from './lib/lod.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const EXTRACTED = path.join(ROOT, '.cache/extracted');
const CONFIG = path.join(ROOT, 'assets-src/kit-config');
const OUT = path.join(ROOT, 'public/assets');
const MODEL_DIRS = ['Models/GLB format', 'Models/GLTF format'];
const NAME_OK = /^[A-Za-z0-9_.-]+$/;

const sha256 = (/** @type {Uint8Array | string} */ data) => createHash('sha256').update(data).digest('hex');
const r4 = (/** @type {number} */ v) => Math.round(v * 1e4) / 1e4 + 0; // + 0 turns -0 into 0

/** Reads and validates assets-src/kit-config/<kit>.json. */
function readKitConfig(kit) {
  const file = path.join(CONFIG, `${kit}.json`);
  const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
  const check = (/** @type {any} */ o, /** @type {string} */ where) => {
    if (o.scale !== undefined && !(typeof o.scale === 'number' && o.scale > 0)) throw new Error(`${where}: scale must be a positive number`);
    if (o.rotY !== undefined && typeof o.rotY !== 'number') throw new Error(`${where}: rotY must be a number (degrees)`);
    if (o.origin !== undefined && o.origin !== 'keep' && o.origin !== 'bottom-center')
      throw new Error(`${where}: origin must be 'keep' or 'bottom-center'`);
  };
  check(cfg, file);
  if (cfg.factorSpace !== undefined && cfg.factorSpace !== 'linear' && cfg.factorSpace !== 'srgb')
    throw new Error(`${file}: factorSpace must be 'linear' or 'srgb'`);
  for (const [pattern, o] of Object.entries(cfg.models ?? {})) {
    new RegExp(pattern); // throws on a bad pattern
    check(o, `${file} models["${pattern}"]`);
  }
  return cfg;
}

function modelDir(kit, source) {
  const dir = path.join(EXTRACTED, kit);
  const marker = path.join(dir, '.sha256');
  if (!fs.existsSync(marker) || fs.readFileSync(marker, 'utf8') !== source.sha256)
    throw new Error(`${kit}: extracted files are missing or stale — run npm run assets:fetch`);
  const found = MODEL_DIRS.map((d) => path.join(dir, d)).find((d) => fs.existsSync(d));
  if (!found) throw new Error(`${kit}: no ${MODEL_DIRS.join(' or ')} folder`);
  return found;
}

async function buildKit(io, kit, source) {
  const dir = modelDir(kit, source);
  const cfg = readKitConfig(kit);
  const files = fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.glb')).sort();
  if (!files.length) throw new Error(`${kit}: no .glb files in ${dir}`);
  const meshes = [], models = [];
  let tris = 0, lods = 0;
  for (const file of files) {
    const name = file.slice(0, -4);
    if (!NAME_OK.test(name)) throw new Error(`${kit}: model name ${JSON.stringify(name)} has unsupported characters`);
    let mesh, lod;
    try {
      mesh = bakeModel(await readModel(io, path.join(dir, file)), resolveModelConfig(cfg, name));
      lod = await makeLod(mesh);
    } catch (err) {
      throw new Error(`${kit}/${name}: ${/** @type {Error} */ (err).message}`);
    }
    meshes.push({ name, mesh });
    if (lod) meshes.push({ name: `${name}@1`, mesh: lod });
    const { min, max } = mesh.bbox;
    models.push({
      id: `${kit}/${name}`,
      kit,
      size: [0, 1, 2].map((k) => r4(max[k] - min[k])),
      min: min.map(r4),
      tris: mesh.tris,
      lods: lod ? 2 : 1,
    });
    tris += mesh.tris;
    if (lod) lods++;
  }
  const bytes = await encodeKit(io, meshes);
  await verifyKit(io, bytes, meshes.map((m) => m.name));
  return { bytes, models, tris, lods };
}

/** Pretty JSON with one model per line, so diffs stay readable. */
function formatManifest(manifest) {
  const kits = Object.entries(manifest.kits).map(([kit, k]) => {
    const models = k.models.map((m) => `        ${JSON.stringify(m)}`).join(',\n');
    return `    ${JSON.stringify(kit)}: {\n      "file": ${JSON.stringify(k.file)},\n      "bytes": ${k.bytes},\n      "models": [\n${models}\n      ]\n    }`;
  });
  return `{\n  "version": ${JSON.stringify(manifest.version)},\n  "kits": {\n${kits.join(',\n')}\n  }\n}\n`;
}

async function main() {
  const started = Date.now();
  const { sources } = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets-src/sources.json'), 'utf8'));
  const kits = sources.filter((/** @type {any} */ s) => s.kind === 'kit').sort((a, b) => (a.slug < b.slug ? -1 : 1));
  const io = await createIO();
  fs.mkdirSync(path.join(OUT, 'models'), { recursive: true });

  const manifest = { version: '', kits: /** @type {Record<string, any>} */ ({}) };
  const hashes = [];
  const total = { models: 0, tris: 0, bytes: 0, lods: 0 };
  for (const source of kits) {
    const kit = source.slug;
    const t0 = Date.now();
    const { bytes, models, tris, lods } = await buildKit(io, kit, source);
    fs.writeFileSync(path.join(OUT, 'models', `${kit}.glb`), bytes);
    manifest.kits[kit] = { file: `models/${kit}.glb`, bytes: bytes.byteLength, models };
    hashes.push(sha256(bytes));
    Object.assign(total, {
      models: total.models + models.length,
      tris: total.tris + tris,
      bytes: total.bytes + bytes.byteLength,
      lods: total.lods + lods,
    });
    console.log(
      `${kit.padEnd(22)} ${String(models.length).padStart(4)} models ${String(tris).padStart(8)} tris ` +
        `${String(lods).padStart(4)} LOD1 ${(bytes.byteLength / 1024).toFixed(0).padStart(7)} KiB  ${((Date.now() - t0) / 1000).toFixed(1)}s`,
    );
  }
  manifest.version = sha256(hashes.join('')).slice(0, 12);
  fs.writeFileSync(path.join(OUT, 'manifest.json'), formatManifest(manifest));

  // Remove kit files that are no longer listed.
  const keep = new Set(kits.map((/** @type {any} */ s) => `${s.slug}.glb`));
  for (const f of fs.readdirSync(path.join(OUT, 'models'))) if (f.endsWith('.glb') && !keep.has(f)) fs.rmSync(path.join(OUT, 'models', f));

  console.log(
    `${'TOTAL'.padEnd(22)} ${String(total.models).padStart(4)} models ${String(total.tris).padStart(8)} tris ` +
      `${String(total.lods).padStart(4)} LOD1 ${(total.bytes / 1024 / 1024).toFixed(1).padStart(6)} MiB  ` +
      `${((Date.now() - started) / 1000).toFixed(1)}s  manifest ${manifest.version}`,
  );
}

main().catch((err) => {
  console.error(`assets:build failed: ${err.message}`);
  process.exit(1);
});
