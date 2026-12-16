// File-format side of the model pipeline: zip extraction, GLB reading, kit GLB writing and checking.
import fs from 'node:fs';
import path from 'node:path';
import { unzipSync } from 'fflate';
import { Document, Logger, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTMeshoptCompression, KHRMeshQuantization } from '@gltf-transform/extensions';
import { reorder } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';

/** Refuse archives that would expand beyond this (zip bomb guard). Largest kit is ~150 MB. */
const MAX_EXTRACT_BYTES = 2 ** 30;

/** Resolves a zip entry inside destDir; throws for absolute paths, drive letters, backslashes or `..`. */
export function safeEntryPath(destDir, entryName) {
  const bad =
    !entryName ||
    entryName.includes('\\') ||
    entryName.includes('\0') ||
    entryName.startsWith('/') ||
    /^[a-zA-Z]:/.test(entryName) ||
    entryName.split('/').includes('..');
  const root = path.resolve(destDir);
  const target = path.resolve(root, entryName);
  if (bad || !target.startsWith(root + path.sep)) throw new Error(`unsafe zip entry name: ${JSON.stringify(entryName)}`);
  return target;
}

/** Extracts accepted file entries into destDir. Every entry name is checked, extracted or not. */
export function extractZip(zipBytes, destDir, keep = () => true) {
  let total = 0;
  const files = unzipSync(zipBytes, {
    filter(f) {
      if (f.name.endsWith('/')) return false;
      safeEntryPath(destDir, f.name);
      if (!keep(f.name)) return false;
      total += f.originalSize;
      if (total > MAX_EXTRACT_BYTES) throw new Error(`zip expands beyond ${MAX_EXTRACT_BYTES} bytes`);
      return true;
    },
  });
  const names = Object.keys(files).sort();
  for (const name of names) {
    const target = safeEntryPath(destDir, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, files[name]);
  }
  return names.length;
}

export async function createIO() {
  await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready]);
  return new NodeIO()
    .setLogger(new Logger(Logger.Verbosity.WARN))
    .registerExtensions(ALL_EXTENSIONS)
    .registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });
}

export async function readModel(io, file) {
  try {
    return await io.read(file);
  } catch (err) {
    throw new Error(`cannot read ${file}: ${/** @type {Error} */ (err).message}`);
  }
}

/** Linear 0..1 floats → normalized unsigned 16-bit (no visible banding in dark gradients). */
function toUnorm16(colors) {
  const out = new Uint16Array(colors.length);
  for (let i = 0; i < colors.length; i++) out[i] = Math.round(Math.min(1, Math.max(0, colors[i])) * 65535);
  return out;
}

export async function encodeKit(io, meshes) {
  const doc = new Document().setLogger(new Logger(Logger.Verbosity.WARN));
  doc.createExtension(KHRMeshQuantization).setRequired(true);
  doc
    .createExtension(EXTMeshoptCompression)
    .setRequired(true)
    .setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.FILTER });
  const buffer = doc.createBuffer();
  const scene = doc.createScene();
  doc.getRoot().setDefaultScene(scene);
  for (const { name, mesh } of meshes) {
    const vertexCount = mesh.positions.length / 3;
    const prim = doc
      .createPrimitive()
      .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(mesh.positions.slice()).setBuffer(buffer))
      .setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(mesh.normals.slice()).setBuffer(buffer))
      .setAttribute(
        'COLOR_0',
        doc.createAccessor().setType('VEC3').setArray(toUnorm16(mesh.colors)).setNormalized(true).setBuffer(buffer),
      )
      .setIndices(
        doc
          .createAccessor()
          .setType('SCALAR')
          .setArray(vertexCount <= 65535 ? new Uint16Array(mesh.indices) : new Uint32Array(mesh.indices))
          .setBuffer(buffer),
      );
    scene.addChild(doc.createNode(name).setMesh(doc.createMesh(name).addPrimitive(prim)));
  }
  await doc.transform(reorder({ encoder: MeshoptEncoder, target: 'size' }));
  return io.writeBinary(doc);
}

const IDENTITY_TRS = JSON.stringify([[0, 0, 0], [0, 0, 0, 1], [1, 1, 1]]);
const ATTRIBUTES = JSON.stringify(['COLOR_0', 'NORMAL', 'POSITION']);

export async function verifyKit(io, bytes, names) {
  const doc = await io.readBinary(bytes);
  const root = doc.getRoot();
  const problems = [];
  if (root.listTextures().length) problems.push(`${root.listTextures().length} textures`);
  if (root.listMaterials().length > 1) problems.push(`${root.listMaterials().length} materials`);
  const scene = root.getDefaultScene();
  const nodes = scene ? scene.listChildren() : [];
  const seen = new Set();
  for (const node of nodes) {
    const mesh = node.getMesh();
    const name = node.getName();
    if (!mesh || mesh.getName() !== name) problems.push(`node "${name}" does not hold a mesh of the same name`);
    if (node.listChildren().length) problems.push(`node "${name}" has children`);
    if (JSON.stringify([node.getTranslation(), node.getRotation(), node.getScale()]) !== IDENTITY_TRS)
      problems.push(`node "${name}" has a transform`);
    const prims = mesh ? mesh.listPrimitives() : [];
    if (prims.length !== 1) problems.push(`mesh "${name}" has ${prims.length} primitives`);
    else if (JSON.stringify(prims[0].listSemantics().sort()) !== ATTRIBUTES)
      problems.push(`mesh "${name}" has attributes ${prims[0].listSemantics().join(',')}`);
    seen.add(name);
  }
  if (root.listMeshes().length !== nodes.length) problems.push(`${root.listMeshes().length} meshes for ${nodes.length} root nodes`);
  for (const n of names) if (!seen.has(n)) problems.push(`mesh "${n}" missing`);
  for (const n of seen) if (!names.includes(n)) problems.push(`unexpected mesh "${n}"`);
  if (problems.length) throw new Error(`kit GLB check failed: ${problems.slice(0, 10).join('; ')}`);
}
