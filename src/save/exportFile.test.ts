import { gzipSync } from 'fflate';
import { describe, expect, test } from 'vitest';
import { Sim } from '../sim/sim';
import { SaveError } from '../sim/save/migrate';
import type { SaveData } from '../sim/save/format';
import { Ctrl, Dir, roadKey } from '../sim/types';
import { MAGIC, MAX_FILE_BYTES, exportFileName, exportToBlob, fflateCodec, importFromBytes, importFromFile, nativeCodec, type Codec } from './exportFile';

const enc = new TextEncoder();
const bytesOf = async (b: Blob) => new Uint8Array(await b.arrayBuffer());

function sim(seed = 3): Sim {
  const s = new Sim({ seed, preset: 'valley', sandbox: true });
  s.world.roads.set(roadKey(900, 2), { idx: 900, q: 2, type: 'street', conn: 0b1010, ramp: 0, rampDir: Dir.N, exits: 0b1010, ctrl: Ctrl.None });
  for (let i = 0; i < 50; i++) s.step();
  return s;
}
const stamped = (s: Sim): SaveData => s.save({ name: 'Test City', savedAt: 1700000000000 });

/** Builds a (gzipped) container from raw parts, for crafting hostile files. */
function container(header: string | object, payload: Uint8Array = new Uint8Array(0), opts: { magic?: string; headerLen?: number; gzip?: boolean } = {}): Uint8Array {
  const h = enc.encode(typeof header === 'string' ? header : JSON.stringify(header));
  const out = new Uint8Array(12 + h.length + payload.length);
  out.set(enc.encode(opts.magic ?? MAGIC));
  new DataView(out.buffer).setUint32(8, opts.headerLen ?? h.length, true);
  out.set(h, 12); out.set(payload, 12 + h.length);
  return opts.gzip === false ? out : gzipSync(out);
}
const goodHeader = (state: unknown) => ({ version: 1, meta: { name: 'x', population: 0, day: 0, savedAt: 0, preset: 'plains' }, state });
const rejects = async (p: Promise<unknown>, kind = 'corrupt') => {
  const e = await p.then(() => null, (x: unknown) => x);
  expect(e).toBeInstanceOf(SaveError);
  expect((e as SaveError).kind).toBe(kind);
};

const codecs: [string, Codec | undefined][] = [['native or default', undefined], ['fflate fallback', fflateCodec]];

describe.each(codecs)('export → import (%s)', (_n, codec) => {
  test('round-trips to the same hash and keeps running identically', async () => {
    const a = sim();
    const back = await importFromBytes(await bytesOf(await exportToBlob(stamped(a), codec)), codec);
    expect(back.meta).toMatchObject({ name: 'Test City', savedAt: 1700000000000, preset: 'valley' });
    const b = Sim.load(back);
    expect(b.hash()).toBe(a.hash());
    for (let i = 0; i < 60; i++) { a.step(); b.step(); }
    expect(b.hash()).toBe(a.hash());
  });

  test('a File goes through importFromFile', async () => {
    const a = sim();
    const file = new File([await exportToBlob(stamped(a), codec)], 'x.bigcity');
    expect(Sim.load(await importFromFile(file, codec)).hash()).toBe(a.hash());
  });
});

describe('container', () => {
  test('is compact: well under the raw size of the layers', async () => {
    const blob = await exportToBlob(stamped(sim()));
    expect(blob.type).toBe('application/octet-stream');
    expect(blob.size).toBeLessThan(150_000);
  });

  test('two sims that ran the same commands export byte-identical files', async () => {
    const a = await bytesOf(await exportToBlob(stamped(sim())));
    const b = await bytesOf(await exportToBlob(stamped(sim())));
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
    const c = await bytesOf(await exportToBlob(stamped(sim(4))));
    expect(Buffer.from(a).equals(Buffer.from(c))).toBe(false);
  });

  test('either codec reads what the other wrote', async () => {
    const native = nativeCodec();
    if (!native) return;
    const data = stamped(sim());
    const viaFflate = await bytesOf(await exportToBlob(data, fflateCodec));
    const viaNative = await bytesOf(await exportToBlob(data, native));
    expect(Sim.load(await importFromBytes(viaFflate, native)).hash()).toBe(Sim.load(await importFromBytes(viaNative, fflateCodec)).hash());
  });

  test('typed arrays inside the header keep their type', async () => {
    const data: SaveData = { version: 1, meta: stamped(sim()).meta, state: { f: new Float32Array([1.5, -2]), i: new Int32Array([7]), nested: [{ u: new Uint16Array([1, 2, 3]) }] } };
    const back = (await importFromBytes(await bytesOf(await exportToBlob(data)))).state as any;
    expect(back.f).toBeInstanceOf(Float32Array); expect([...back.f]).toEqual([1.5, -2]);
    expect(back.i).toBeInstanceOf(Int32Array);
    expect(back.nested[0].u).toBeInstanceOf(Uint16Array);
  });

  test('a view into a larger buffer exports only its own bytes', async () => {
    const big = new Uint8Array([9, 9, 1, 2, 3, 9]);
    const data: SaveData = { version: 1, meta: stamped(sim()).meta, state: { v: big.subarray(2, 5) } };
    const back = (await importFromBytes(await bytesOf(await exportToBlob(data)))).state as any;
    expect([...back.v]).toEqual([1, 2, 3]);
  });

  test('unserialisable state is an io error', async () => {
    await rejects(exportToBlob({ version: 1, meta: stamped(sim()).meta, state: { f() {} } }), 'io');
    await rejects(exportToBlob({ version: 1, meta: stamped(sim()).meta, state: { d: new DataView(new ArrayBuffer(2)) } }), 'io');
  });
});

describe('exportFileName', () => {
  const meta = (name: string, day = 12) => ({ name, population: 0, day, savedAt: 0, preset: 'plains' as const });
  test('sanitises the name and appends the day', () => {
    expect(exportFileName(meta('My City!'))).toBe('MyCity-day12.bigcity');
    expect(exportFileName(meta('한강/도시'))).toBe('한강도시-day12.bigcity');
    expect(exportFileName(meta('../../etc'))).toBe('etc-day12.bigcity');
    expect(exportFileName(meta('a'.repeat(100)))).toBe(`${'a'.repeat(40)}-day12.bigcity`);
    expect(exportFileName(meta('', 3))).toBe('city-day3.bigcity');
  });
});

describe('import is defensive', () => {
  test('a plain JSON file, random bytes, an empty file and a truncated gzip are corrupt', async () => {
    await rejects(importFromFile(new File([JSON.stringify(stamped(sim(1)).meta)], 'a.json')));
    await rejects(importFromFile(new File([new Uint8Array(1000).map((_, i) => (i * 7919) & 255)], 'a.bin')));
    await rejects(importFromFile(new File([], 'empty')));
    const good = await bytesOf(await exportToBlob(stamped(sim())));
    await rejects(importFromBytes(good.subarray(0, good.length >> 1)));
    await rejects(importFromBytes(good.subarray(0, 5), fflateCodec));
  });

  test('bad magic, short container, header length beyond the data', async () => {
    await rejects(importFromBytes(container(goodHeader({}), undefined, { magic: 'BIGCITY2' })));
    await rejects(importFromBytes(gzipSync(enc.encode('BIGCITY1'))));
    await rejects(importFromBytes(container(goodHeader({}), undefined, { headerLen: 1_000_000 })));
    await rejects(importFromBytes(container('{not json', undefined)));
    await rejects(importFromBytes(container('[1,2]')));
  });

  const desc = (o: object) => goodHeader({ a: { $ta: 'Uint8Array', off: 0, len: 4, ...o } });
  test.each([
    ['descriptor beyond the payload', { len: 5 }],
    ['offset beyond the payload', { off: 3 }],
    ['negative offset', { off: -1 }],
    ['fractional length', { len: 1.5 }],
    ['huge length', { len: 2 ** 40 }],
    ['non-numeric length', { len: '4' }],
    ['Infinity offset', { off: 1e999 }],
    ['unknown constructor', { $ta: 'Array' }],
    ['inherited constructor name', { $ta: 'constructor' }],
    ['Function constructor', { $ta: 'Function' }],
    ['BigInt64Array', { $ta: 'BigInt64Array' }],
    ['extra key', { evil: 1 }],
  ])('%s is corrupt', async (_n, o) => {
    const payload = new Uint8Array(4);
    // JSON cannot hold Infinity: write it as a number literal that parses to Infinity.
    const text = JSON.stringify(desc(o)).replace('"off":null', '"off":1e999');
    await rejects(importFromBytes(container(text, payload)));
  });

  test('a misaligned Float32 descriptor is still read correctly (bytes are copied)', async () => {
    const payload = new Uint8Array(9); new DataView(payload.buffer).setFloat32(1, 2.5, true);
    const out = await importFromBytes(container(goodHeader({ a: { $ta: 'Float32Array', off: 1, len: 2 } }), payload));
    expect([...(out.state as any).a]).toEqual([2.5, 0]);
  });

  test('__proto__ keys in the header neither pollute nor survive', async () => {
    const text = '{"version":1,"meta":{},"state":{"__proto__":{"polluted":true},"ok":1}}';
    await rejects(importFromBytes(container(text)));
    expect(({} as any).polluted).toBeUndefined();
    const nested = '{"version":1,"meta":{"__proto__":{"polluted":true}},"state":{}}';
    await rejects(importFromBytes(container(nested)));
    expect(({} as any).polluted).toBeUndefined();
    expect(Object.prototype).not.toHaveProperty('polluted');
  });

  test('absurdly deep nesting is corrupt, not a stack overflow', async () => {
    await rejects(importFromBytes(container(`{"version":1,"meta":{},"state":${'['.repeat(5000)}${']'.repeat(5000)}}`)));
  });

  test('a file over 64 MB is rejected before it is read', async () => {
    let read = false;
    const big = { size: MAX_FILE_BYTES + 1, arrayBuffer: () => { read = true; return Promise.resolve(new ArrayBuffer(0)); } } as unknown as File;
    await rejects(importFromFile(big));
    expect(read).toBe(false);
  });

  test('a decompression bomb is stopped', async () => {
    const bomb = gzipSync(new Uint8Array(40 * 1024 * 1024));
    expect(bomb.length).toBeLessThan(200_000);
    await rejects(importFromBytes(bomb, fflateCodec, 8 * 1024 * 1024));
    const native = nativeCodec();
    if (native) await rejects(importFromBytes(bomb, native, 8 * 1024 * 1024));
  });

  test('a valid container with a future version is too-new, with a damaged state it is corrupt', async () => {
    await rejects(importFromBytes(container({ ...goodHeader({}), version: 999 })), 'too-new');
    const data = stamped(sim());
    const bytes = await bytesOf(await exportToBlob({ ...data, state: { ...(data.state as object), tick: -5 } }));
    const back = await importFromBytes(bytes);
    expect(() => Sim.load(back)).toThrow(expect.objectContaining({ kind: 'corrupt' }));
  });
});
