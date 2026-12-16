import { describe, expect, test } from 'vitest';
import { Document } from '@gltf-transform/core';
import { bakeModel } from './bake.mjs';
import { createIO, encodeKit, safeEntryPath, verifyKit } from './glbio.mjs';

function cubeDoc(): Document {
  const doc = new Document();
  const buf = doc.createBuffer();
  const mat = doc.createMaterial().setBaseColorFactor([0.2, 0.4, 0.6, 1]);
  const prim = doc
    .createPrimitive()
    .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0])).setBuffer(buf))
    .setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1])).setBuffer(buf))
    .setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint16Array([0, 1, 2, 2, 1, 3])).setBuffer(buf))
    .setMaterial(mat);
  const scene = doc.createScene();
  doc.getRoot().setDefaultScene(scene);
  scene.addChild(doc.createNode().setTranslation([0.5, 0, 0]).setMesh(doc.createMesh().addPrimitive(prim)));
  return doc;
}

describe('zip entry guard', () => {
  const dest = '/tmp/kit';
  test('accepts plain relative entries', () => {
    expect(safeEntryPath(dest, 'Models/GLB format/a.glb')).toBe('/tmp/kit/Models/GLB format/a.glb');
  });
  test.each(['../evil.glb', 'Models/../../evil.glb', '/etc/passwd', 'C:\\evil.glb', 'Models\\..\\..\\evil', ''])(
    'rejects %j',
    (name) => {
      expect(() => safeEntryPath(dest, name)).toThrow(/unsafe zip entry/);
    },
  );
});

describe('kit GLB', () => {
  test('baking and encoding twice gives identical bytes', async () => {
    const io = await createIO();
    const encode = () => encodeKit(io, [{ name: 'quad', mesh: bakeModel(cubeDoc(), { scale: 1, rotY: 0 }) }]);
    const a = await encode();
    const b = await encode();
    expect(a.byteLength).toBeGreaterThan(0);
    expect(a).toEqual(b);
  });

  test('round-trips through verifyKit with identity nodes and linear colours', async () => {
    const io = await createIO();
    const bytes = await encodeKit(io, [{ name: 'quad', mesh: bakeModel(cubeDoc(), { scale: 1, rotY: 0 }) }]);
    await verifyKit(io, bytes, ['quad']);
    await expect(verifyKit(io, bytes, ['other'])).rejects.toThrow(/other/);

    const doc = await io.readBinary(bytes);
    const node = doc.getRoot().listNodes()[0];
    expect(node.getName()).toBe('quad');
    expect(node.getTranslation()).toEqual([0, 0, 0]);
    const prim = node.getMesh()!.listPrimitives()[0];
    const color = prim.getAttribute('COLOR_0')!;
    expect(color.getNormalized()).toBe(true);
    const c = color.getElement(0, []);
    expect(c[0]).toBeCloseTo(0.2, 4);
    expect(c[2]).toBeCloseTo(0.6, 4);
    expect(prim.getAttribute('POSITION')!.getMax([])[0]).toBeCloseTo(1.5);
  });
});
