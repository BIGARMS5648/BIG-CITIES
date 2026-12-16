// Bakes one Kenney model into a single welded triangle mesh with linear vertex colours.
// Pure: takes a gltf-transform Document, returns typed arrays. No file access.
import { createHash } from 'node:crypto';
import { PNG } from 'pngjs';

/** @typedef {import('./bake.d.mts').Image} Image */
/** @typedef {import('./bake.d.mts').UvTransform} UvTransform */
/** @typedef {import('./bake.d.mts').BakedMesh} BakedMesh */

export const IDENTITY_UV = Object.freeze({ offset: [0, 0], scale: [1, 1], rotation: 0 });
export const WRAP = Object.freeze({ REPEAT: 10497, CLAMP_TO_EDGE: 33071, MIRRORED_REPEAT: 33648 });

const TRIANGLES = 4;

/** @param {number} c 0..1 sRGB */
function srgbChannel(c) {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

/** sRGB 0..255 → linear 0..1. */
export function srgbToLinear(rgb) {
  return [srgbChannel(rgb[0] / 255), srgbChannel(rgb[1] / 255), srgbChannel(rgb[2] / 255)];
}

/** Applies a glTF wrap mode to one texture coordinate, returning a value in [0, 1]. */
function wrap(t, mode) {
  if (mode === WRAP.CLAMP_TO_EDGE) return Math.min(1, Math.max(0, t));
  if (mode === WRAP.MIRRORED_REPEAT) {
    const m = t - 2 * Math.floor(t / 2); // 0..2
    return m > 1 ? 2 - m : m;
  }
  return t - Math.floor(t);
}

/** KHR_texture_transform: uv' = T · R · S · uv. */
function transformUv(uv, tr) {
  const su = uv[0] * tr.scale[0], sv = uv[1] * tr.scale[1];
  const c = Math.cos(tr.rotation), s = Math.sin(tr.rotation);
  return [c * su + s * sv + tr.offset[0], -s * su + c * sv + tr.offset[1]];
}

/** Nearest texel at the transformed, wrapped UV as linear RGB. v = 0 is the top row (glTF convention). */
export function sampleColor(img, uv, uvTransform, wrapS = WRAP.REPEAT, wrapT = WRAP.REPEAT) {
  const [tu, tv] = transformUv(uv, uvTransform);
  const x = Math.min(img.width - 1, Math.floor(wrap(tu, wrapS) * img.width));
  const y = Math.min(img.height - 1, Math.floor(wrap(tv, wrapT) * img.height));
  const o = (y * img.width + x) * 4;
  return srgbToLinear([img.data[o], img.data[o + 1], img.data[o + 2]]);
}

/** Kit defaults merged with each matching per-model override, in declaration order. */
export function resolveModelConfig(kit, modelName) {
  const out = { scale: kit.scale ?? 1, rotY: kit.rotY ?? 0, origin: kit.origin ?? 'keep', factorSpace: kit.factorSpace ?? 'linear' };
  for (const [pattern, o] of Object.entries(kit.models ?? {})) {
    if (!new RegExp(pattern).test(modelName)) continue;
    if (o.scale !== undefined) out.scale = o.scale;
    if (o.rotY !== undefined) out.rotY = o.rotY;
    if (o.origin !== undefined) out.origin = o.origin;
  }
  return out;
}

export function computeBbox(positions) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3)
    for (let k = 0; k < 3; k++) {
      const v = positions[i + k];
      if (v < min[k]) min[k] = v;
      if (v > max[k]) max[k] = v;
    }
  return { min, max };
}

/** Column-major 4×4 → inverse-transpose of its upper 3×3 (row-major 3×3) and its determinant. */
function normalMatrix(m) {
  const a = m[0], b = m[4], c = m[8], d = m[1], e = m[5], f = m[9], g = m[2], h = m[6], i = m[10];
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  // inverse = adj / det; inverse-transpose = cofactor / det.
  const cof = [A, B, C, -(b * i - c * h), a * i - c * g, -(a * h - b * g), b * f - c * e, -(a * f - c * d), a * e - b * d];
  return { n: cof.map((v) => v / det), det };
}

/** Decoded palettes by content hash: every model of a kit references the same PNG. */
const imageCache = new Map();
/** @returns {Image} */
function decodeTexture(texture) {
  const bytes = texture.getImage();
  if (!bytes) throw new Error(`texture "${texture.getURI() || texture.getName()}" has no image data`);
  if (texture.getMimeType() !== 'image/png') throw new Error(`unsupported texture type ${texture.getMimeType()} (${texture.getURI()})`);
  const key = createHash('sha1').update(bytes).digest('hex');
  let img = imageCache.get(key);
  if (!img) {
    const png = PNG.sync.read(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
    img = { width: png.width, height: png.height, data: png.data };
    imageCache.set(key, img);
  }
  return img;
}

/** Returns a per-vertex linear colour function for one primitive. */
function colorSource(prim, factorSrgb) {
  const mat = prim.getMaterial();
  const raw = mat ? mat.getBaseColorFactor() : [1, 1, 1, 1];
  const factor = factorSrgb ? raw.map(srgbChannel) : raw;
  const vcol = prim.getAttribute('COLOR_0');
  const tex = mat?.getBaseColorTexture();
  let sample = null;
  if (tex) {
    const info = mat.getBaseColorTextureInfo();
    const tr = info.getExtension('KHR_texture_transform');
    const set = tr?.getTexCoord() ?? info.getTexCoord();
    const uvs = prim.getAttribute(`TEXCOORD_${set}`);
    if (!uvs) throw new Error(`material "${mat.getName()}" samples TEXCOORD_${set}, which the primitive lacks`);
    const uvT = tr ? { offset: tr.getOffset(), scale: tr.getScale(), rotation: tr.getRotation() } : IDENTITY_UV;
    const img = decodeTexture(tex);
    const ws = info.getWrapS(), wt = info.getWrapT();
    const uv = [0, 0];
    sample = (i) => sampleColor(img, uvs.getElement(i, uv), uvT, ws, wt);
  }
  const vc = [1, 1, 1, 1];
  return (i) => {
    const t = sample ? sample(i) : [1, 1, 1];
    if (vcol) vcol.getElement(i, vc);
    return [factor[0] * t[0] * vc[0], factor[1] * t[1] * vc[1], factor[2] * t[2] * vc[2]];
  };
}

/** Appends one primitive's triangles, in world space, to the flat (unwelded) lists. */
function appendPrimitive(prim, world, factorSrgb, out) {
  if (prim.getMode() !== TRIANGLES) throw new Error(`primitive mode ${prim.getMode()} is not TRIANGLES`);
  const pos = prim.getAttribute('POSITION');
  if (!pos) throw new Error('primitive without POSITION');
  const nrm = prim.getAttribute('NORMAL');
  const idxAcc = prim.getIndices();
  const count = idxAcc ? idxAcc.getCount() : pos.getCount();
  const index = idxAcc ? (k) => idxAcc.getScalar(k) : (k) => k;
  const color = colorSource(prim, factorSrgb);
  const { n, det } = normalMatrix(world);
  const m = world;
  const p = [0, 0, 0], q = [0, 0, 0];
  const corner = [0, 1, 2];
  if (det < 0) corner.reverse(); // mirrored node: keep faces counter-clockwise
  for (let t = 0; t + 2 < count; t += 3) {
    const tri = corner.map((c) => index(t + c));
    let face = null;
    if (!nrm) {
      // No authored normals: flat face normal (only reachable for unusual sources).
      const w = tri.map((v) => {
        pos.getElement(v, p);
        return [m[0] * p[0] + m[4] * p[1] + m[8] * p[2], m[1] * p[0] + m[5] * p[1] + m[9] * p[2], m[2] * p[0] + m[6] * p[1] + m[10] * p[2]];
      });
      const e1 = w[1].map((v, k) => v - w[0][k]), e2 = w[2].map((v, k) => v - w[0][k]);
      face = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    }
    for (const v of tri) {
      pos.getElement(v, p);
      out.pos.push(
        m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
        m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
        m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14],
      );
      let nn = face;
      if (!nn) {
        nrm.getElement(v, q);
        nn = [n[0] * q[0] + n[1] * q[1] + n[2] * q[2], n[3] * q[0] + n[4] * q[1] + n[5] * q[2], n[6] * q[0] + n[7] * q[1] + n[8] * q[2]];
      }
      const len = Math.hypot(nn[0], nn[1], nn[2]) || 1;
      out.nrm.push(nn[0] / len, nn[1] / len, nn[2] / len);
      out.col.push(...color(v));
    }
  }
}

/** Scale, then rotate about +Y (degrees, as three.js rotation.y), in place. */
function applyKitTransform(pos, nrm, scale, rotY) {
  const r = (rotY * Math.PI) / 180;
  // Exact quarter turns avoid 6e-17 noise that would break welding and determinism across machines.
  const c = Math.round(Math.cos(r) * 1e12) / 1e12, s = Math.round(Math.sin(r) * 1e12) / 1e12;
  for (let i = 0; i < pos.length; i += 3) {
    const x = pos[i] * scale, z = pos[i + 2] * scale;
    pos[i] = c * x + s * z;
    pos[i + 1] *= scale;
    pos[i + 2] = -s * x + c * z;
    const nx = nrm[i], nz = nrm[i + 2];
    nrm[i] = c * nx + s * nz;
    nrm[i + 2] = -s * nx + c * nz;
  }
}

/** Merges vertices whose float32 position, normal and colour are identical. */
function weld(pos, nrm, col) {
  const n = pos.length / 3;
  const map = new Map();
  const remap = new Uint32Array(n);
  const P = [], N = [], C = [];
  for (let i = 0; i < n; i++) {
    const o = i * 3;
    const key = `${pos[o]},${pos[o + 1]},${pos[o + 2]},${nrm[o]},${nrm[o + 1]},${nrm[o + 2]},${col[o]},${col[o + 1]},${col[o + 2]}`;
    let id = map.get(key);
    if (id === undefined) {
      id = map.size;
      map.set(key, id);
      P.push(pos[o], pos[o + 1], pos[o + 2]);
      N.push(nrm[o], nrm[o + 1], nrm[o + 2]);
      C.push(col[o], col[o + 1], col[o + 2]);
    }
    remap[i] = id;
  }
  return { positions: new Float32Array(P), normals: new Float32Array(N), colors: new Float32Array(C), indices: remap };
}

/** Bakes the default scene (rest pose; animations and skins ignored) into one welded mesh. */
export function bakeModel(doc, cfg) {
  const root = doc.getRoot();
  const scene = root.getDefaultScene() ?? root.listScenes()[0];
  if (!scene) throw new Error('document has no scene');
  const flat = { pos: [], nrm: [], col: [] };
  const factorSrgb = cfg.factorSpace === 'srgb';
  scene.traverse((node) => {
    const mesh = node.getMesh();
    if (!mesh) return;
    const world = node.getWorldMatrix();
    for (const prim of mesh.listPrimitives()) appendPrimitive(prim, world, factorSrgb, flat);
  });
  if (flat.pos.length === 0) throw new Error('model has no triangles');

  // Float32 first so welding and bounds see exactly the stored values.
  const pos = new Float32Array(flat.pos), nrm = new Float32Array(flat.nrm), col = new Float32Array(flat.col);
  applyKitTransform(pos, nrm, cfg.scale, cfg.rotY);
  if ((cfg.origin ?? 'keep') === 'bottom-center') {
    const { min, max } = computeBbox(pos);
    const dx = (min[0] + max[0]) / 2, dy = min[1], dz = (min[2] + max[2]) / 2;
    for (let i = 0; i < pos.length; i += 3) {
      pos[i] -= dx;
      pos[i + 1] -= dy;
      pos[i + 2] -= dz;
    }
  }
  const welded = weld(pos, nrm, col);
  return {
    ...welded,
    primitives: 1,
    attributes: ['POSITION', 'NORMAL', 'COLOR_0'],
    bbox: computeBbox(welded.positions),
    tris: welded.indices.length / 3,
  };
}
