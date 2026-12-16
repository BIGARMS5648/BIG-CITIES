import { describe, expect, test } from 'vitest';
import { Document, TextureInfo, type Material } from '@gltf-transform/core';
import { KHRTextureTransform } from '@gltf-transform/extensions';
import { PNG } from 'pngjs';
import {
  IDENTITY_UV,
  WRAP,
  bakeModel,
  resolveModelConfig,
  sampleColor,
  srgbToLinear,
  type BakedMesh,
  type Image,
  type UvTransform,
} from './bake.mjs';

const RED = [255, 0, 0, 255], GREEN = [0, 255, 0, 255], BLUE = [0, 0, 255, 255], WHITE = [255, 255, 255, 255];

/** 2×2 image: red, green (top row) / blue, white (bottom row). */
function solidQuadrantsPng(): Image {
  return { width: 2, height: 2, data: new Uint8Array([...RED, ...GREEN, ...BLUE, ...WHITE]) };
}

function addTriangle(
  doc: Document,
  positions: number[],
  material: Material,
  extra: { normals?: number[]; uvs?: number[] } = {},
) {
  const buf = doc.getRoot().listBuffers()[0] ?? doc.createBuffer();
  const prim = doc
    .createPrimitive()
    .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array(positions)).setBuffer(buf))
    .setAttribute(
      'NORMAL',
      doc.createAccessor().setType('VEC3').setArray(new Float32Array(extra.normals ?? [0, 0, 1, 0, 0, 1, 0, 0, 1])).setBuffer(buf),
    )
    .setMaterial(material);
  if (extra.uvs) prim.setAttribute('TEXCOORD_0', doc.createAccessor().setType('VEC2').setArray(new Float32Array(extra.uvs)).setBuffer(buf));
  return prim;
}

function sceneWith(doc: Document) {
  const scene = doc.createScene();
  doc.getRoot().setDefaultScene(scene);
  return scene;
}

/** Two nodes: a triangle at the origin and one translated +1 on X, whose far vertex sits at x = 2. */
function twoNodeDoc(): Document {
  const doc = new Document();
  const mat = doc.createMaterial().setBaseColorFactor([1, 1, 1, 1]);
  const scene = sceneWith(doc);
  scene.addChild(doc.createNode('a').setMesh(doc.createMesh().addPrimitive(addTriangle(doc, [0, 0, 0, 1, 0, 0, 0, 1, 0], mat))));
  scene.addChild(
    doc.createNode('b').setTranslation([1, 0, 0]).setMesh(doc.createMesh().addPrimitive(addTriangle(doc, [0, 0, 0, 1, 0, 0, 0, 1, 0], mat))),
  );
  return doc;
}

/** One triangle textured with solidQuadrantsPng; all three vertices share `uv`. */
function texturedDoc(uv: [number, number], opts: { transform?: UvTransform } = {}): Document {
  const doc = new Document();
  const img = solidQuadrantsPng();
  const tex = doc.createTexture().setMimeType('image/png').setImage(PNG.sync.write(img));
  const mat = doc.createMaterial().setBaseColorTexture(tex);
  const info = mat.getBaseColorTextureInfo()!;
  info.setWrapS(TextureInfo.WrapMode.REPEAT).setWrapT(TextureInfo.WrapMode.REPEAT);
  if (opts.transform) {
    const ext = doc.createExtension(KHRTextureTransform);
    info.setExtension(
      'KHR_texture_transform',
      ext.createTransform().setOffset(opts.transform.offset).setScale(opts.transform.scale).setRotation(opts.transform.rotation),
    );
  }
  sceneWith(doc).addChild(
    doc.createNode().setMesh(doc.createMesh().addPrimitive(addTriangle(doc, [0, 0, 0, 1, 0, 0, 0, 1, 0], mat, { uvs: [...uv, ...uv, ...uv] }))),
  );
  return doc;
}

function colorAt(out: BakedMesh, i: number): number[] {
  return Array.from(out.colors.slice(i * 3, i * 3 + 3));
}

describe('colour sampling', () => {
  test('sampleColor reads the texel at a transformed UV and returns linear RGB', () => {
    const png = solidQuadrantsPng(); // 2x2: 빨강, 초록 / 파랑, 흰색
    expect(sampleColor(png, [0.25, 0.25], IDENTITY_UV)).toEqual(srgbToLinear([255, 0, 0]));
    expect(sampleColor(png, [0.75, 0.75], IDENTITY_UV)).toEqual(srgbToLinear([255, 255, 255]));
  });

  test('srgbToLinear follows the sRGB transfer curve', () => {
    const [mid] = srgbToLinear([128, 0, 0]);
    expect(mid).toBeCloseTo(0.21586, 5);
    expect(srgbToLinear([0, 255, 10])).toEqual([0, 1, expect.closeTo(0.003035, 5)]);
  });

  test('KHR_texture_transform offset/scale is applied before sampling', () => {
    // (0.25, 0.25) → scale 0.5 on u → 0.125, offset +0.5 → 0.625: top-right texel (green), not red.
    const transform: UvTransform = { offset: [0.5, 0], scale: [0.5, 1], rotation: 0 };
    expect(sampleColor(solidQuadrantsPng(), [0.25, 0.25], transform)).toEqual(srgbToLinear([0, 255, 0]));
    const out = bakeModel(texturedDoc([0.25, 0.25], { transform }), { scale: 1, rotY: 0 });
    expect(colorAt(out, 0)).toEqual(srgbToLinear([0, 255, 0]));
  });

  test('wrap REPEAT folds UVs outside 0..1 back into the texture; CLAMP_TO_EDGE clamps', () => {
    const png = solidQuadrantsPng();
    expect(sampleColor(png, [1.25, 0.25], IDENTITY_UV)).toEqual(srgbToLinear([255, 0, 0]));
    expect(sampleColor(png, [-0.25, -0.25], IDENTITY_UV)).toEqual(srgbToLinear([255, 255, 255]));
    expect(sampleColor(png, [1.25, 0.25], IDENTITY_UV, WRAP.CLAMP_TO_EDGE, WRAP.CLAMP_TO_EDGE)).toEqual(srgbToLinear([0, 255, 0]));
    const out = bakeModel(texturedDoc([1.25, 1.75]), { scale: 1, rotY: 0 });
    expect(colorAt(out, 0)).toEqual(srgbToLinear([0, 0, 255]));
  });

  test('flat-colour materials (baseColorFactor only) become per-vertex colours of one primitive', () => {
    const doc = new Document();
    const red = doc.createMaterial().setBaseColorFactor([1, 0, 0, 1]);
    const green = doc.createMaterial().setBaseColorFactor([0, 0.5, 0, 1]);
    const mesh = doc
      .createMesh()
      .addPrimitive(addTriangle(doc, [0, 0, 0, 1, 0, 0, 0, 1, 0], red))
      .addPrimitive(addTriangle(doc, [0, 0, 1, 1, 0, 1, 0, 1, 1], green));
    sceneWith(doc).addChild(doc.createNode().setMesh(mesh));
    const out = bakeModel(doc, { scale: 1, rotY: 0 });
    expect(out.primitives).toBe(1);
    expect(out.tris).toBe(2);
    const zOf = (i: number) => out.positions[i * 3 + 2];
    for (let i = 0; i < out.positions.length / 3; i++) {
      // Factors are already linear: copied as they are.
      expect(colorAt(out, i)).toEqual(zOf(i) === 0 ? [1, 0, 0] : [0, 0.5, 0]);
    }
  });
  test("factorSpace 'srgb' decodes colour factors authored as sRGB (legacy Kenney kits)", () => {
    const doc = new Document();
    const mat = doc.createMaterial().setBaseColorFactor([226 / 255, 131 / 255, 1, 1]);
    sceneWith(doc).addChild(doc.createNode().setMesh(doc.createMesh().addPrimitive(addTriangle(doc, [0, 0, 0, 1, 0, 0, 0, 1, 0], mat))));
    const linear = bakeModel(doc, { scale: 1, rotY: 0 });
    expect(colorAt(linear, 0)[0]).toBeCloseTo(226 / 255, 6);
    const out = bakeModel(doc, { scale: 1, rotY: 0, factorSpace: 'srgb' });
    const want = srgbToLinear([226, 131, 255]);
    colorAt(out, 0).forEach((v, k) => expect(v).toBeCloseTo(want[k], 6));
  });
});

describe('geometry', () => {
  test('bakeModel merges primitives, applies node transform and kit scale', () => {
    const out = bakeModel(twoNodeDoc(), { scale: 0.5, rotY: 0 });
    expect(out.primitives).toBe(1);
    expect(out.bbox.max[0]).toBeCloseTo(1.0); // 원본 x=2.0 정점이 0.5배
    expect(out.attributes).toEqual(['POSITION', 'NORMAL', 'COLOR_0']);
  });

  test('identical vertices are welded, distinct normals are kept apart', () => {
    const doc = new Document();
    const mat = doc.createMaterial();
    const mesh = doc
      .createMesh()
      .addPrimitive(addTriangle(doc, [0, 0, 0, 1, 0, 0, 0, 1, 0], mat))
      .addPrimitive(addTriangle(doc, [1, 0, 0, 1, 1, 0, 0, 1, 0], mat))
      .addPrimitive(addTriangle(doc, [1, 0, 0, 1, 1, 0, 0, 1, 0], mat, { normals: [0, 0, -1, 0, 0, -1, 0, 0, -1] }));
    sceneWith(doc).addChild(doc.createNode().setMesh(mesh));
    const out = bakeModel(doc, { scale: 1, rotY: 0 });
    expect(out.tris).toBe(3);
    expect(out.positions.length / 3).toBe(4 + 3);
  });

  test('rotY turns positions and normals like three.js rotation.y (degrees)', () => {
    const doc = new Document();
    const mat = doc.createMaterial();
    sceneWith(doc).addChild(
      doc.createNode().setMesh(
        doc.createMesh().addPrimitive(addTriangle(doc, [2, 0, 0, 2, 1, 0, 2, 0, 0.5], mat, { normals: [1, 0, 0, 1, 0, 0, 1, 0, 0] })),
      ),
    );
    const out = bakeModel(doc, { scale: 1, rotY: 90 });
    // +X turns to −Z.
    expect(out.bbox.min[2]).toBeCloseTo(-2);
    expect(out.bbox.max[2]).toBeCloseTo(-2);
    expect(out.bbox.min[0]).toBeCloseTo(0);
    expect(out.bbox.max[0]).toBeCloseTo(0.5);
    expect(out.normals[0]).toBeCloseTo(0);
    expect(out.normals[2]).toBeCloseTo(-1);
  });

  test("origin 'bottom-center' centres the bbox on X/Z and puts min y at 0", () => {
    const doc = new Document();
    const mat = doc.createMaterial();
    sceneWith(doc).addChild(doc.createNode().setMesh(doc.createMesh().addPrimitive(addTriangle(doc, [2, 1, 5, 4, 1, 5, 2, 3, 6], mat))));
    const kept = bakeModel(doc, { scale: 1, rotY: 0, origin: 'keep' });
    expect(kept.bbox.min).toEqual([2, 1, 5]);
    const out = bakeModel(doc, { scale: 2, rotY: 0, origin: 'bottom-center' });
    expect(out.bbox.min).toEqual([-2, 0, -1]);
    expect(out.bbox.max).toEqual([2, 4, 1]);
  });

  test('a mirroring node transform flips the winding so faces still point along their normals', () => {
    const doc = new Document();
    const mat = doc.createMaterial();
    sceneWith(doc).addChild(
      doc.createNode().setScale([-1, 1, 1]).setMesh(doc.createMesh().addPrimitive(addTriangle(doc, [0, 0, 0, 1, 0, 0, 0, 1, 0], mat))),
    );
    const out = bakeModel(doc, { scale: 1, rotY: 0 });
    const p = (i: number) => [0, 1, 2].map((k) => out.positions[out.indices[i] * 3 + k]);
    const [a, b, c] = [p(0), p(1), p(2)];
    const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const faceZ = e1[0] * e2[1] - e1[1] * e2[0];
    expect(Math.sign(faceZ)).toBe(Math.sign(out.normals[out.indices[0] * 3 + 2]));
  });
});

describe('kit config', () => {
  test('per-model regex overrides replace kit values, later matches win', () => {
    const kit = {
      scale: 0.5,
      rotY: 0,
      factorSpace: 'srgb' as const,
      models: { '^sedan': { rotY: 90, scale: 2 }, 'sports$': { scale: 3, origin: 'bottom-center' as const } },
    };
    expect(resolveModelConfig(kit, 'truck')).toEqual({ scale: 0.5, rotY: 0, origin: 'keep', factorSpace: 'srgb' });
    expect(resolveModelConfig(kit, 'sedan')).toEqual({ scale: 2, rotY: 90, origin: 'keep', factorSpace: 'srgb' });
    expect(resolveModelConfig(kit, 'sedan-sports')).toEqual({ scale: 3, rotY: 90, origin: 'bottom-center', factorSpace: 'srgb' });
  });
});
