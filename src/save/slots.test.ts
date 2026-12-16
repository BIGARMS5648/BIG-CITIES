import { IDBDatabase, IDBFactory } from 'fake-indexeddb';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { Sim } from '../sim/sim';
import { SaveError } from '../sim/save/migrate';
import type { SaveData } from '../sim/save/format';
import { approxBytes, openMemoryStore, openSlotStore, type SlotStore } from './slots';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const sim = new Sim({ seed: 3, preset: 'bay', sandbox: true });
const data = (savedAt = 1, name = 'City'): SaveData => ({ ...sim.save({ name, savedAt }) });
/** A small save with big typed arrays inside, to make IndexedDB copy something real. */
const tiny = (savedAt: number, name = 'T'): SaveData =>
  ({ version: 1, meta: { name, population: 0, day: savedAt, savedAt, preset: 'plains' }, state: { blob: new Uint8Array(1000).fill(savedAt & 255), n: savedAt } });
const kindOf = async (p: Promise<unknown>) => {
  const e = await p.then(() => null, (x: unknown) => x);
  expect(e).toBeInstanceOf(SaveError);
  return (e as SaveError).kind;
};

type Maker = () => Promise<SlotStore>;
const makers: [string, Maker, boolean][] = [
  ['IndexedDB (fake)', () => openSlotStore({ factory: new IDBFactory() }), true],
  ['memory fallback', () => openMemoryStore(), false],
];

describe.each(makers)('slot store: %s', (_name, make, persistent) => {
  test('reports whether it is persistent', async () => {
    expect((await make()).persistent).toBe(persistent);
  });

  test('write → read round-trips, typed arrays included, and the stored copy is independent', async () => {
    const s = await make();
    const d = data(5);
    const info = await s.write('manual-1', d);
    expect(info).toMatchObject({ slot: 'manual-1', kind: 'manual', meta: { name: 'City', savedAt: 5 } });
    expect(info.bytes).toBeGreaterThan(100_000);
    const back = await s.read('manual-1');
    expect(back.state).toEqual(d.state);
    expect((back.state as any).world.height).toBeInstanceOf(Uint8Array);
    expect(Sim.load(back).hash()).toBe(Sim.load(d).hash());
    (back.state as any).world.height[0] = 99;
    expect((await s.read('manual-1')).state).toEqual(d.state);
  });

  test('list is newest first and carries meta and size', async () => {
    const s = await make();
    await s.write('manual-1', tiny(10, 'old'));
    await s.write('manual-2', tiny(30, 'new'));
    await s.write('auto-0', tiny(20, 'mid'));
    const l = await s.list();
    expect(l.map((i) => [i.slot, i.kind, i.meta.name])).toEqual([['manual-2', 'manual', 'new'], ['auto-0', 'auto', 'mid'], ['manual-1', 'manual', 'old']]);
    expect(l[0].bytes).toBeGreaterThanOrEqual(1000);
    expect(l[0].bytes).toBeLessThan(2000);
  });

  test('overwriting a slot replaces it', async () => {
    const s = await make();
    await s.write('manual-1', tiny(1)); await s.write('manual-1', tiny(2));
    expect((await s.list()).length).toBe(1);
    expect((await s.read('manual-1')).meta.savedAt).toBe(2);
  });

  test('a missing slot is not-found; remove deletes and is idempotent', async () => {
    const s = await make();
    expect(await kindOf(s.read('manual-9'))).toBe('not-found');
    await s.write('manual-9', tiny(1));
    await s.remove('manual-9'); await s.remove('manual-9');
    expect(await kindOf(s.read('manual-9'))).toBe('not-found');
    expect(await s.list()).toEqual([]);
  });

  test('read migrates: a future version is too-new, a non-object state is corrupt', async () => {
    const s = await make();
    await s.write('manual-1', { ...tiny(1), version: 99 });
    expect(await kindOf(s.read('manual-1'))).toBe('too-new');
    await s.write('manual-2', { ...tiny(1), state: 5 });
    expect(await kindOf(s.read('manual-2'))).toBe('corrupt');
  });

  test('write rejects unusable data and slot names with a SaveError', async () => {
    const s = await make();
    expect(await kindOf(s.write('manual-1', null as never))).toBe('corrupt');
    expect(await kindOf(s.write('manual-1', { ...tiny(1), version: 0 }))).toBe('corrupt');
    for (const bad of ['tmp:manual-1', '', 'auto-3', 'manual-', '__proto__', 'manual-1 ']) expect(await kindOf(s.write(bad, tiny(1)))).toBe('io');
    expect(await kindOf(s.read('tmp:x'))).toBe('io');
    expect(await s.list()).toEqual([]);
  });

  test('the display name is trimmed and capped; it is never a key', async () => {
    const s = await make();
    const info = await s.write('manual-1', tiny(1, `  ${'x'.repeat(60)}  `));
    expect(info.meta.name).toBe('x'.repeat(40));
    expect((await s.list())[0].slot).toBe('manual-1');
  });

  test('three autosaves fill auto-0..2; the fourth overwrites the oldest', async () => {
    const s = await make();
    const slots: string[] = [];
    for (let t = 1; t <= 3; t++) slots.push((await s.autosave(tiny(t))).slot);
    expect(slots.sort()).toEqual(['auto-0', 'auto-1', 'auto-2']);
    expect((await s.list()).length).toBe(3);
    const oldest = (await s.list()).at(-1)!;
    expect(oldest.meta.savedAt).toBe(1);
    expect((await s.autosave(tiny(4))).slot).toBe(oldest.slot);
    expect((await s.list()).map((i) => i.meta.savedAt)).toEqual([4, 3, 2]);
    expect((await s.autosave(tiny(5))).meta.savedAt).toBe(5);
    expect((await s.list()).map((i) => i.meta.savedAt)).toEqual([5, 4, 3]);
  });

  test('autosave uses the first unused auto slot and ignores manual slots', async () => {
    const s = await make();
    await s.write('manual-1', tiny(100));
    await s.write('auto-0', tiny(1));
    expect((await s.autosave(tiny(2))).slot).toBe('auto-1');
  });

  test('concurrent autosaves take distinct slots', async () => {
    const s = await make();
    const r = await Promise.all([1, 2, 3].map((t) => s.autosave(tiny(t))));
    expect(new Set(r.map((i) => i.slot)).size).toBe(3);
  });

  test('nextManualSlot is the smallest unused manual-<n>', async () => {
    const s = await make();
    expect(await s.nextManualSlot()).toBe('manual-1');
    await s.write('manual-1', tiny(1)); await s.write('manual-3', tiny(1)); await s.write('auto-0', tiny(1));
    expect(await s.nextManualSlot()).toBe('manual-2');
  });

  test('recoveryCandidates: other slots, autosaves first, newest first', async () => {
    const s = await make();
    await s.write('manual-1', tiny(50)); await s.write('manual-2', tiny(40));
    await s.write('auto-0', tiny(10)); await s.write('auto-1', tiny(20)); await s.write('auto-2', tiny(5));
    expect((await s.recoveryCandidates('auto-1')).map((i) => i.slot)).toEqual(['auto-0', 'auto-2', 'manual-1', 'manual-2']);
    expect((await s.recoveryCandidates('manual-1')).map((i) => i.slot)).toEqual(['auto-1', 'auto-0', 'auto-2', 'manual-2']);
  });

  test('persist() is requested once, after the first successful manual write', async () => {
    const persist = vi.fn().mockResolvedValue(true);
    vi.stubGlobal('navigator', { storage: { persist } });
    const s = await make();
    await s.autosave(tiny(1));
    expect(persist).not.toHaveBeenCalled();
    await s.write('manual-1', tiny(2)); await s.write('manual-2', tiny(3));
    expect(persist).toHaveBeenCalledTimes(persistent ? 1 : 0);
  });

  test('a missing navigator.storage is harmless', async () => {
    vi.stubGlobal('navigator', {});
    const s = await make();
    await expect(s.write('manual-1', tiny(1))).resolves.toBeTruthy();
  });
});

describe('IndexedDB specifics', () => {
  const open = (factory = new IDBFactory()) => openSlotStore({ factory });

  test('list() reads only the meta store', async () => {
    const s = await open();
    await s.write('manual-1', tiny(1));
    const spy = vi.spyOn(IDBDatabase.prototype, 'transaction');
    await s.list();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][0]).toEqual(['meta']);
    expect(spy.mock.calls[0][1]).toBe('readonly');
  });

  test('data persists across reopening the database', async () => {
    const factory = new IDBFactory();
    await (await open(factory)).write('manual-1', data(7));
    const again = await open(factory);
    expect((await again.list())[0].meta.savedAt).toBe(7);
    expect(Sim.load(await again.read('manual-1')).hash()).toBe(Sim.load(data(7)).hash());
  });

  test('a write that fails in the second transaction leaves the old slot readable', async () => {
    const factory = new IDBFactory();
    const s = await open(factory);
    await s.write('manual-1', tiny(1, 'old'));
    const real = IDBDatabase.prototype.transaction;
    let calls = 0;
    vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(function (this: IDBDatabase, ...args: Parameters<IDBDatabase['transaction']>) {
      const tx = real.apply(this, args);
      if (++calls === 2) tx.abort(); // the first is the tmp write, the second the move
      return tx;
    });
    expect(await kindOf(s.write('manual-1', tiny(2, 'new')))).toBe('io');
    vi.restoreAllMocks();
    const back = await s.read('manual-1');
    expect(back.meta.name).toBe('old');
    expect((back.state as any).n).toBe(1);
    expect((await s.list()).map((i) => i.meta.name)).toEqual(['old']);
    // The store is still usable afterwards, and nothing of the failed write is listed.
    await s.write('manual-1', tiny(3, 'newer'));
    expect((await s.read('manual-1')).meta.name).toBe('newer');
  });

  test('a failed first transaction leaves the old slot readable too', async () => {
    const s = await open();
    await s.write('auto-0', tiny(1, 'old'));
    const real = IDBDatabase.prototype.transaction;
    let calls = 0;
    vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(function (this: IDBDatabase, ...args: Parameters<IDBDatabase['transaction']>) {
      const tx = real.apply(this, args);
      if (++calls === 3) tx.abort(); // 1: list for slot choice, 2: tmp write, 3: the move
      return tx;
    });
    expect(await kindOf(s.autosave(tiny(2, 'new')))).toBe('io');
    vi.restoreAllMocks();
    expect((await s.read('auto-0')).meta.name).toBe('old');
  });

  test('leftover tmp:* keys are removed when the store opens, and never listed', async () => {
    const factory = new IDBFactory();
    const s = await open(factory);
    await s.write('manual-1', tiny(1));
    // Simulate a crash between the two steps: a tmp key in the data store.
    const raw = await new Promise<IDBDatabase>((res, rej) => { const r = factory.open('big-cities', 1); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    await new Promise<void>((res, rej) => {
      const tx = raw.transaction('data', 'readwrite');
      tx.objectStore('data').put(tiny(9), 'tmp:manual-1');
      tx.objectStore('data').put(tiny(9), 'tmp:auto-2');
      tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error);
    });
    expect(await (await open(factory)).list()).toHaveLength(1);
    const keys = await new Promise<IDBValidKey[]>((res) => { const r = raw.transaction('data').objectStore('data').getAllKeys(); r.onsuccess = () => res(r.result); });
    expect(keys).toEqual(['manual-1']);
    raw.close();
  });

  test('QuotaExceededError maps to quota, other failures to io', async () => {
    const s = await open();
    const spy = vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError'); });
    expect(await kindOf(s.write('manual-1', tiny(1)))).toBe('quota');
    spy.mockImplementation(() => { throw new TypeError('weird'); });
    expect(await kindOf(s.read('manual-1'))).toBe('io');
    expect(await kindOf(s.list())).toBe('io');
  });
});

describe('fallback to memory', () => {
  test('no indexedDB at all', async () => {
    vi.stubGlobal('indexedDB', undefined);
    expect((await openSlotStore()).persistent).toBe(false);
    expect((await openSlotStore({ factory: null })).persistent).toBe(false);
  });

  test('indexedDB.open throws', async () => {
    const factory = { open() { throw new DOMException('denied', 'SecurityError'); } } as unknown as IDBFactory;
    const s = await openSlotStore({ factory });
    expect(s.persistent).toBe(false);
    await s.write('manual-1', tiny(1));
    expect((await s.read('manual-1')).meta.savedAt).toBe(1);
  });

  test('the open request fails', async () => {
    const factory = { open() { const r: any = {}; queueMicrotask(() => r.onerror?.({})); return r; } } as unknown as IDBFactory;
    expect((await openSlotStore({ factory })).persistent).toBe(false);
  });

  test('the open request stays blocked: gives up after blockedMs and closes a late database', async () => {
    let req: any;
    const factory = { open() { req = {}; queueMicrotask(() => req.onblocked?.({})); return req; } } as unknown as IDBFactory;
    const t0 = Date.now();
    const s = await openSlotStore({ factory, blockedMs: 40 });
    expect(s.persistent).toBe(false);
    expect(Date.now() - t0).toBeLessThan(1000);
    const close = vi.fn();
    req.result = { close, objectStoreNames: { contains: () => true } };
    req.onsuccess?.({});
    expect(close).toHaveBeenCalled();
  });

  test('the default blocked timeout is 3 seconds', async () => {
    vi.useFakeTimers();
    try {
      const factory = { open() { return {} as IDBOpenDBRequest; } } as unknown as IDBFactory;
      const p = openSlotStore({ factory });
      await vi.advanceTimersByTimeAsync(2900);
      let done = false; void p.then(() => { done = true; });
      await vi.advanceTimersByTimeAsync(0);
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(200);
      expect((await p).persistent).toBe(false);
    } finally { vi.useRealTimers(); }
  });
});

describe('approxBytes', () => {
  test('sums typed-array bytes and the JSON length of the rest', () => {
    const state = { a: new Uint8Array(1000), b: new Int32Array(10), s: 'hello' };
    const n = approxBytes(state);
    expect(n).toBeGreaterThanOrEqual(1040);
    expect(n).toBeLessThan(1100);
  });
});
