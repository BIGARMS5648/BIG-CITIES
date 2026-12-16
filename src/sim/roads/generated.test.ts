// Roads on generated maps. Positions come from the map itself (entry corridor, start parcel),
// never from hard-coded coordinates, so a new generator version keeps these tests meaningful.
import { describe, expect, test } from 'vitest';
import { DeltaRecorder, type WorldDelta } from '../delta';
import { hashWorld } from '../hash';
import { PRESET_IDS } from '../mapgen/presets';
import { Rng } from '../rng';
import { Sim } from '../sim';
import { World } from '../world';
import {
  DX, DZ, Dir, MAP_W, PARCEL, START_PARCEL, opposite, parcelOf, roadKey, tileIdx, tileX, tileZ, type RoadTypeId,
} from '../types';
import { captureUndo, type UndoEntry } from '../progress/undo';
import { canExit, forEachRoadAt, roadNeighbour } from './network';
import { bulldozeRect, commitRoundabout, pieceKind, pieceSpan, planRoundabout } from './pieces';
import { layEntryHighway, outsideConnection } from './entry';
import { commitRoad, planRoad, type RoadBuildSpec } from './placement';

describe('entry highway', () => {
  test.each(PRESET_IDS)('%s: one connected highway run from the map edge to inside the start parcel', (preset) => {
    const w = World.create(11, preset);
    layEntryHighway(w, new DeltaRecorder(w));
    const { idx, dir, length } = w.entry;
    let key = outsideConnection(w);
    expect(key).toBe(roadKey(idx, 2 * w.height[idx]));
    const seen = [key];
    for (let i = 1; i < length; i++) {
      key = roadNeighbour(w, key, dir);
      expect(key, `step ${i}`).not.toBe(-1);
      seen.push(key);
    }
    expect(roadNeighbour(w, key, dir)).toBe(-1);
    const pieces = seen.map((k) => w.roads.get(k)!);
    expect(pieces.every((p) => p.type === 'highway' && p.ramp !== 2 && p.exits === p.conn)).toBe(true);
    expect(w.roads.size).toBe(length);
    expect(parcelOf(pieces[length - 1].idx)).toBe(START_PARCEL);
    expect(parcelOf(pieces[length - 3].idx)).not.toBe(START_PARCEL);
    // The edge piece is a dead end pointing into the map; outside trips start there.
    expect(pieces[0].conn).toBe(1 << dir);
  });

  test('a new game lays it with no pending delta; loading does not lay it again', () => {
    const sim = new Sim({ seed: 3, preset: 'valley', sandbox: false });
    expect(sim.world.roads.size).toBe(sim.world.entry.length);
    expect(sim.takeDelta()).toBeNull();
    expect(sim.money).toBe(70_000);
    const back = Sim.load(sim.save());
    expect(back.hash()).toBe(sim.hash());
  });

  test('the player can neither bulldoze nor change it outside the start parcel, and can connect to it inside', () => {
    const sim = new Sim({ seed: 3, preset: 'plains', sandbox: false });
    const w = sim.world;
    const { idx, dir, length } = w.entry;
    const along = (i: number) => tileIdx(tileX(idx) + DX[dir] * i, tileZ(idx) + DZ[dir] * i);
    const h = sim.hash();
    const outside = along(length - 5);
    expect(sim.apply({ t: 'bulldoze', x0: tileX(outside), z0: tileZ(outside), x1: tileX(outside), z1: tileZ(outside) }).ok).toBe(false);
    const side = (dir + 1) % 4 as Dir;
    const off = (i: number, k: number) => tileIdx(tileX(along(i)) + DX[side] * k, tileZ(along(i)) + DZ[side] * k);
    expect(sim.apply({ t: 'road.build', type: 'street', from: off(length - 5, 3), to: along(length - 5), mode: 'auto' })).toMatchObject({ ok: false, reason: 'err.road.unowned' });
    expect(sim.hash()).toBe(h);
    const r = sim.apply({ t: 'road.build', type: 'street', from: off(length - 1, 1), to: along(length - 1), mode: 'auto' });
    expect(r.ok, r.reason).toBe(true);
    expect(w.roads.get(roadKey(along(length - 1), 2 * w.height[along(length - 1)]))!.conn).toBe((1 << opposite(dir)) | (1 << side));
  });
});

/** Every invariant of a consistent road network; returns the violations. */
function networkProblems(w: World): string[] {
  const problems: string[] = [];
  for (const [key, p] of w.roads) {
    if (key !== roadKey(p.idx, p.q)) problems.push(`key mismatch ${key}`);
    if ((p.exits & ~p.conn) !== 0) problems.push(`exits ⊄ conn at ${key}`);
    for (let d = 0; d < 4; d++) {
      if (!((p.conn >> d) & 1)) continue;
      const n = roadNeighbour(w, key, d as Dir);
      if (n === -1) { problems.push(`dangling conn ${d} at ${tileX(p.idx)},${tileZ(p.idx)} q${p.q}`); continue; }
      if (canExit(p, d as Dir) && !w.roads.has(n)) problems.push(`exit to nothing at ${key}`);
    }
    if (p.ramp !== 0 || pieceKind(w, p) !== 'ground') {
      const straight = p.conn === 0b0101 || p.conn === 0b1010;
      if (!straight) problems.push(`non-straight structure piece at ${tileX(p.idx)},${tileZ(p.idx)} q${p.q} conn ${p.conn}`);
    }
    const spans: [number, number][] = [];
    forEachRoadAt(w, p.idx, (o) => { spans.push(pieceSpan(o)); });
    for (let i = 0; i < spans.length; i++) for (let j = i + 1; j < spans.length; j++) {
      const [a, b] = [spans[i], spans[j]];
      if (Math.max(a[0] - b[1], b[0] - a[1]) < 2) problems.push(`clearance at ${tileX(p.idx)},${tileZ(p.idx)}`);
    }
  }
  return [...new Set(problems)];
}

test('property: 300 random valid builds and bulldozes keep the network consistent and undo restores everything', () => {
  const w = World.create(5, 'valley');
  w.owned.fill(1); // more terrain (water, hills) within reach
  const rec = new DeltaRecorder(w);
  layEntryHighway(w, rec);
  rec.take();
  const h0 = hashWorld(w);
  const rng = new Rng(77);
  const types: RoadTypeId[] = ['dirt', 'street', 'oneway', 'highway'];
  const c0 = 2 * PARCEL + PARCEL / 2;
  // Half the operations near the start parcel (dense network), half anywhere (water, hills).
  const randTile = () => (rng.next() < 0.5
    ? tileIdx(c0 - 30 + rng.int(60), c0 - 30 + rng.int(60))
    : tileIdx(10 + rng.int(MAP_W - 50), 10 + rng.int(MAP_W - 50)));
  const entries: UndoEntry[] = [];
  const counts = { build: 0, redraw: 0, bulldoze: 0, roundabout: 0 };
  let attempts = 0;
  while (entries.length < 300 && attempts < 20_000) {
    attempts++;
    const roll = rng.next();
    let entry: UndoEntry | null = null;
    if (roll < 0.75) {
      const from = randTile();
      const len = 1 + rng.int(30);
      const to = rng.next() < 0.5 ? from + Math.min(len, MAP_W - 1 - tileX(from)) : tileIdx(tileX(from), Math.min(tileZ(from) + len, MAP_W - 1));
      const via = rng.next() < 0.3 ? tileIdx(tileX(to), tileZ(from) + rng.int(10)) : undefined;
      const spec: RoadBuildSpec = {
        type: rng.pick(types), from: rng.next() < 0.5 ? from : to, to: rng.next() < 0.5 ? to : from,
        ...(via !== undefined ? { via } : {}), mode: rng.next() < 0.15 ? 'elevated' : 'auto',
      };
      const plan = planRoad(w, spec);
      if (!plan.ok || plan.pieces.length === 0) continue;
      entry = captureUndo(rec, plan.cost, plan.tiles[0].idx, () => commitRoad(w, rec, plan));
      counts.build++;
      if (rng.next() < 0.4) {
        // Re-draw the road just built, with any type, reversed when it is a straight run.
        entries.push(entry);
        const type = rng.pick(types);
        const straightRun = spec.via === undefined && (tileX(spec.from) === tileX(spec.to) || tileZ(spec.from) === tileZ(spec.to));
        const again = straightRun && rng.next() < 0.5 ? { ...spec, type, from: spec.to, to: spec.from } : { ...spec, type };
        const redraw = planRoad(w, again);
        const legit = (type === 'highway' && plan.tiles.some((t) => t.ramp === 2) && redraw.reason === 'err.road.tooSteep')
          || (type === 'dirt' && plan.tiles.some((t) => w.water[t.idx] !== 0) && redraw.reason === 'err.road.water')
          || (type === 'oneway' && plan.tiles.length === 1 && redraw.reason === 'err.road.tooShort');
        expect(redraw.ok || legit, `re-draw of ${JSON.stringify(spec)} as ${JSON.stringify(again)} refused: ${redraw.reason}`).toBe(true);
        if (!redraw.ok) continue;
        entry = captureUndo(rec, redraw.cost, redraw.tiles[0].idx, () => commitRoad(w, rec, redraw));
        counts.redraw++;
      }
    } else if (roll < 0.95) {
      const t = randTile(), x = tileX(t), z = tileZ(t);
      const removed: number[] = [];
      const e = captureUndo(rec, 0, t, () => { removed.push(...bulldozeRect(w, rec, x, z, x + rng.int(3), z + rng.int(3))); });
      if (removed.length === 0) continue;
      entry = e;
      counts.bulldoze++;
    } else {
      const plan = planRoundabout(w, randTile());
      if (!plan.ok) continue;
      entry = captureUndo(rec, plan.cost, plan.centre, () => commitRoundabout(w, rec, plan));
      counts.roundabout++;
    }
    entries.push(entry);
    const problems = networkProblems(w);
    expect(problems, `after op ${entries.length}`).toEqual([]);
  }
  expect(entries.length).toBe(300);
  expect(counts.build).toBeGreaterThan(150);
  expect(counts.bulldoze).toBeGreaterThan(20);
  expect(counts.roundabout).toBeGreaterThan(0);
  expect(counts.redraw).toBeGreaterThan(40);
  // A mix of structures was exercised.
  const seenKinds = new Set<string>();
  for (const e of entries) for (const p of (e.forward as WorldDelta).roadsSet ?? []) seenKinds.add(p.ramp ? `ramp${p.ramp}` : pieceKind(w, p));
  expect([...seenKinds].sort()).toEqual(expect.arrayContaining(['bridge', 'ground', 'ramp1']));
  for (let i = entries.length - 1; i >= 0; i--) {
    expect(rec.matches(entries[i].forward), `entry ${i} still matches`).toBe(true);
    rec.apply(entries[i].inverse);
  }
  expect(hashWorld(w)).toBe(h0);
});
