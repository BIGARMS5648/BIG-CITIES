import { describe, expect, test } from 'vitest';
import { DeltaRecorder } from '../delta';
import { hashWorld } from '../hash';
import { Rng } from '../rng';
import { Sim } from '../sim';
import { Ctrl, Zone, roadKey } from '../types';
import { testWorld, type TestMap } from '../roads/testWorld';
import { UNDO_LIMIT, captureUndo } from './undo';

const simOn = (m: TestMap, money = 100_000) =>
  new Sim({ seed: 0, preset: 'plains', sandbox: false }, { world: m.w, tick: 0, rng: new Rng(1), speed: 1, money });
const row = (m: TestMap, z: number) => ({ t: 'road.build' as const, type: 'street' as const, from: m.idx(0, z), to: m.idx(3, z), mode: 'auto' as const });

describe('captureUndo', () => {
  test('records forward and inverse deltas and the cost', () => {
    const m = testWorld('....');
    const rec = new DeltaRecorder(m.w);
    const h0 = hashWorld(m.w);
    const e = captureUndo(rec, 30, m.idx(1, 0), () => { rec.setLayer('zone', m.idx(1, 0), Zone.ResLow); });
    expect(e.cost).toBe(30);
    expect([e.x, e.z]).toEqual([101, 100]);
    rec.apply(e.inverse);
    expect(hashWorld(m.w)).toBe(h0);
    rec.apply(e.forward);
    expect(m.w.zone[m.idx(1, 0)]).toBe(Zone.ResLow);
  });

  test('ends the capture even when the change throws', () => {
    const rec = new DeltaRecorder(testWorld('.').w);
    expect(() => captureUndo(rec, 0, 0, () => { throw new Error('boom'); })).toThrow('boom');
    expect(() => rec.beginCapture()).not.toThrow();
  });
});

describe('UndoStack through the Sim', () => {
  test(`keeps the last ${UNDO_LIMIT} entries`, () => {
    const m = testWorld(Array(UNDO_LIMIT + 1).fill('....').join('\n'), { owned: [12, 17] }); // start parcel and the one south of it
    const sim = simOn(m);
    for (let z = 0; z <= UNDO_LIMIT; z++) expect(sim.apply(row(m, z)).ok).toBe(true);
    for (let i = 0; i < UNDO_LIMIT; i++) expect(sim.apply({ t: 'undo' }).ok).toBe(true);
    expect(sim.apply({ t: 'undo' })).toEqual({ ok: false, reason: 'err.undo.empty' });
    expect(m.w.roads.size).toBe(4); // the first build is beyond the limit
    expect(sim.money).toBe(100_000 - 4 * 30);
  });

  test('a new undoable command clears the redo stack; preview changes nothing', () => {
    const m = testWorld('....\n....\n....');
    const sim = simOn(m);
    sim.apply(row(m, 0));
    sim.apply({ t: 'undo' });
    const h = sim.hash();
    expect(sim.preview({ t: 'redo' })).toEqual({ ok: true, cost: 120 });
    expect(sim.preview({ t: 'undo' })).toEqual({ ok: false, reason: 'err.undo.empty' });
    expect(sim.hash()).toBe(h);
    sim.apply(row(m, 1));
    expect(sim.apply({ t: 'redo' })).toEqual({ ok: false, reason: 'err.redo.empty' });
    // Commands that are not undoable (speed) leave both stacks alone.
    sim.apply({ t: 'speed', speed: 2 });
    expect(sim.apply({ t: 'undo' }).ok).toBe(true);
  });

  test('redo needs the money again', () => {
    const m = testWorld('....');
    const sim = simOn(m, 120);
    sim.apply(row(m, 0));
    sim.apply({ t: 'undo' });
    sim.money = 50;
    expect(sim.apply({ t: 'redo' })).toEqual({ ok: false, reason: 'err.noMoney', cost: 120 });
    expect(m.w.roads.size).toBe(0);
  });

  test('undo after the world changed underneath is refused and drops the history', () => {
    const m = testWorld('.....\n.....\n.....');
    const sim = simOn(m);
    sim.apply({ t: 'road.build', type: 'street', from: m.idx(0, 1), to: m.idx(4, 1), mode: 'auto' });
    sim.apply({ t: 'road.build', type: 'street', from: m.idx(2, 0), to: m.idx(2, 1), mode: 'auto' });
    // A change that is not an undoable command (as later systems will make) touches the junction.
    const junction = m.w.roads.get(roadKey(m.idx(2, 1), 0))!;
    sim.rec.setRoad({ ...junction, ctrl: Ctrl.Signal });
    const h = sim.hash();
    expect(sim.preview({ t: 'undo' })).toEqual({ ok: false, reason: 'err.undo.stale' });
    expect(sim.apply({ t: 'undo' })).toEqual({ ok: false, reason: 'err.undo.stale' });
    expect(sim.hash()).toBe(h);
    expect(sim.apply({ t: 'undo' })).toEqual({ ok: false, reason: 'err.undo.empty' });
  });

  test('junction control is undoable and keeps older entries usable', () => {
    const m = testWorld('.....\n.....\n.....');
    const sim = simOn(m);
    sim.apply({ t: 'road.build', type: 'street', from: m.idx(0, 1), to: m.idx(4, 1), mode: 'auto' });
    const h0 = sim.hash();
    sim.apply({ t: 'road.build', type: 'street', from: m.idx(2, 0), to: m.idx(2, 1), mode: 'auto' });
    expect(sim.apply({ t: 'road.setControl', key: roadKey(m.idx(2, 1), 0), ctrl: Ctrl.Signal })).toEqual({ ok: true, cost: 0 });
    const h2 = sim.hash();
    expect(sim.apply({ t: 'undo' })).toEqual({ ok: true, cost: 0 });
    expect(m.w.roads.get(roadKey(m.idx(2, 1), 0))!.ctrl).toBe(Ctrl.None);
    expect(sim.apply({ t: 'undo' }).ok).toBe(true);
    expect(sim.hash()).toBe(h0);
    expect(sim.apply({ t: 'redo' }).ok).toBe(true);
    expect(sim.apply({ t: 'redo' }).ok).toBe(true);
    expect(sim.hash()).toBe(h2);
  });

  test('a sandbox game pays nothing for build, undo or redo; results still carry the price', () => {
    const m = testWorld('....');
    const sim = new Sim({ seed: 0, preset: 'plains', sandbox: true }, { world: m.w, tick: 0, rng: new Rng(1), speed: 1, money: 0 });
    expect(sim.apply(row(m, 0))).toEqual({ ok: true, cost: 120 });
    expect(sim.apply({ t: 'undo' })).toEqual({ ok: true, cost: -120 });
    expect(sim.apply({ t: 'redo' })).toEqual({ ok: true, cost: 120 });
    expect(sim.money).toBe(0);
    expect(sim.takeEvents().filter((e) => e.t === 'money')).toEqual([]);
  });
});
