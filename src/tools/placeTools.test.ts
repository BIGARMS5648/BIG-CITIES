// The junction-control, roundabout and bulldoze tools, each against a real Sim on a hand-made world.
import { describe, expect, it } from 'vitest';
import { ROUNDABOUT_DEF } from '../content/roads';
import { controlPlacements, planPlacements, roadPlacements, type RoadPlacement } from '../render/world/roadPlacements';
import type { GhostTint } from '../render/world/ghosts';
import { RESERVED_ROUNDABOUT } from '../sim/roads/network';
import { planRoundabout } from '../sim/roads/pieces';
import { testWorld, type TestMap } from '../sim/roads/testWorld';
import { Ctrl, Dir, roadKey, type RoadPiece } from '../sim/types';
import { controlTarget } from './controlTool';
import { down, drag, hover, leave, toolRig, up, type ToolRig } from './testTools';

const flat = () => testWorld('.........\n.........\n.........\n.........\n.........');
/** Shown previews per style: none, then the given ones. */
const shows = (n: Partial<Record<GhostTint, number>>) => ({ ok: 0, bad: 0, fail: 0, deny: 0, remove: 0, under: 0, ...n });
const placements = (m: TestMap, pieces: RoadPiece[], centre?: number) =>
  planPlacements(m.w, pieces, centre === undefined ? {} : { roundaboutCentre: centre }).reduce((n, p) => n + p.placements.length, 0);
const click = (r: ToolRig, x: number, z: number) => {
  r.tools.pointer(down(r.at(x, z)));
  r.tools.pointer(up(r.at(x, z)));
};
const street = (r: ToolRig, m: TestMap, a: [number, number], b: [number, number]) =>
  expect(r.sim.apply({ t: 'road.build', type: 'street', from: m.idx(...a), to: m.idx(...b), mode: 'auto' }).ok).toBe(true);

describe('junction-control tool', () => {
  const crossing = () => {
    const m = flat();
    const r = toolRig(m);
    street(r, m, [0, 2], [6, 2]);
    street(r, m, [3, 0], [3, 4]);
    return { m, r, key: roadKey(m.idx(3, 2), 0) };
  };

  it('hovering a junction previews only the furniture that changes: what goes up, what comes down', async () => {
    const { m, r, key } = crossing();
    r.tools.select('road.control');
    expect(r.tools.hint.value).toEqual({ textKey: 'hint.pickJunction', ok: true });
    r.tools.pointer(hover(r.at(3, 2)));
    r.tools.update();
    expect(r.tools.hint.value).toEqual({ textKey: 'hint.control.signal', ok: true });
    const piece = m.w.roads.get(key)!;
    const lights = controlPlacements({ ...piece, ctrl: Ctrl.Signal });
    expect(lights).toHaveLength(4); // a post on each of the four arms
    expect(r.ghosts.shown('ok')).toEqual(lights); // no road model, no slab: just the lights to come
    expect(r.ghosts.counts()).toEqual(shows({ ok: 4 }));
    // On lights, the next state is stop signs on the north–south road: those come, the lights go.
    click(r, 3, 2);
    await r.settle();
    r.tools.update();
    expect(r.ghosts.shown('ok')).toEqual(controlPlacements({ ...piece, ctrl: Ctrl.StopNS }));
    expect(r.ghosts.shown('remove')).toEqual(lights);
    expect(controlPlacements({ ...piece, ctrl: Ctrl.StopNS })).toHaveLength(2);
    // On stop signs east–west, the next state takes everything down.
    click(r, 3, 2);
    click(r, 3, 2);
    await r.settle();
    r.tools.update();
    expect(r.ghosts.counts()).toEqual(shows({ remove: 2 }));
    expect(controlPlacements(piece)).toEqual([]);
  });

  it('clicks cycle none → lights → stop N–S → stop E–W → none', async () => {
    const { m, r, key } = crossing();
    r.tools.select('road.control');
    r.tools.pointer(hover(r.at(3, 2)));
    const seen: Ctrl[] = [];
    const hints: (string | undefined)[] = [];
    for (let i = 0; i < 4; i++) {
      click(r, 3, 2);
      await r.settle();
      seen.push(m.w.roads.get(key)!.ctrl);
      hints.push(r.tools.hint.value?.textKey);
    }
    expect(seen).toEqual([Ctrl.Signal, Ctrl.StopNS, Ctrl.StopEW, Ctrl.None]);
    expect(hints).toEqual(['hint.control.stopNS', 'hint.control.stopEW', 'hint.control.none', 'hint.control.signal']);
    expect(r.sounds).toEqual(['build.place', 'build.place', 'build.place', 'build.place']);
  });

  it('a right click (tools.cancel) while the button is down drops the click', async () => {
    const { m, r, key } = crossing();
    r.tools.select('road.control');
    r.tools.pointer(hover(r.at(3, 2)));
    r.tools.pointer(down(r.at(3, 2)));
    expect(r.tools.cancel()).toBe(true);
    r.tools.pointer(up(r.at(3, 2)));
    await r.settle();
    expect(r.sent).toEqual([]);
    expect(m.w.roads.get(key)!.ctrl).toBe(Ctrl.None);
    expect(r.tools.cancel()).toBe(false); // nothing held any more
  });

  it('a road that is not a junction is marked refused with the reason; clicking it is refused without a command', () => {
    const { r } = crossing();
    r.tools.select('road.control');
    r.tools.pointer(hover(r.at(1, 2)));
    r.tools.update();
    expect(r.tools.hint.value).toEqual({ textKey: 'err.road.notJunction', ok: false });
    expect(r.ghosts.counts()).toEqual(shows({ fail: 1 }));
    click(r, 1, 2);
    click(r, 8, 4); // bare ground
    expect(r.sent).toEqual([]);
    expect(r.sounds).toEqual(['build.denied', 'build.denied']);
    expect(r.tools.hint.value).toEqual({ textKey: 'err.road.notFound', ok: false });
    r.tools.pointer(leave);
    r.tools.update();
    expect(r.ghosts.counts()).toEqual(shows({}));
  });

  it("controlTarget refuses exactly what the simulation's road.setControl refuses, for every piece", () => {
    const m = testWorld('.........11\n.........11\n.........11\n.........11\n.........11\n.........11', { owned: [12] });
    const r = toolRig(m);
    street(r, m, [0, 1], [10, 1]); // ramps up the step at x = 9
    street(r, m, [2, 0], [2, 5]);
    street(r, m, [0, 4], [4, 4]); // ends at the roundabout's west edge middle: an arm
    expect(r.sim.apply({ t: 'place', def: ROUNDABOUT_DEF, x: m.x0 + 6, z: m.z0 + 4, rot: Dir.N }).ok).toBe(true);
    // A road on a parcel the city does not own any more.
    const far = testWorld('.....', { x0: 150, z0: 100 });
    for (const [k, p] of far.w.roads) m.w.roads.set(k, p);
    m.w.roads.set(roadKey(far.idx(1, 0), 0), { idx: far.idx(1, 0), q: 0, type: 'street', conn: 0b1110, exits: 0b1110, ramp: 0, rampDir: Dir.N, ctrl: Ctrl.None });
    let junctions = 0;
    for (const [key, p] of m.w.roads) {
      const t = controlTarget(m.w, p.idx, p.q)!;
      expect(t.key).toBe(key);
      const sim = r.sim.preview({ t: 'road.setControl', key, ctrl: Ctrl.Signal });
      expect(t.reason, `piece at ${p.idx} q ${p.q}`).toBe(sim.ok ? undefined : sim.reason);
      if (sim.ok) junctions++;
    }
    expect(junctions).toBe(2);
    expect(new Set([...m.w.roads.values()].map((p) => controlTarget(m.w, p.idx, p.q)!.reason))).toEqual(
      new Set([undefined, 'err.road.notJunction', 'err.road.roundabout', 'err.road.unowned']),
    );
  });
});

describe('roundabout tool', () => {
  it('previews the 3×3 roundabout at the hovered centre with its cost; a click places it', async () => {
    const m = flat();
    const r = toolRig(m);
    street(r, m, [0, 2], [2, 2]); // ends next to the west edge middle: it becomes an arm
    r.tools.select('road.roundabout');
    expect(r.tools.hint.value).toEqual({ textKey: 'hint.roundabout', ok: true });
    r.tools.pointer(hover(r.at(4, 2)));
    r.tools.update();
    const plan = planRoundabout(m.w, m.idx(4, 2));
    expect(plan.ok).toBe(true);
    expect(plan.pieces).toHaveLength(9); // eight ring pieces and the arm
    expect(r.tools.hint.value).toEqual({ textKey: 'hint.place', cost: plan.cost, ok: true });
    expect(r.ghosts.counts()).toEqual(shows({ ok: placements(m, plan.pieces, plan.centre) }));
    click(r, 4, 2);
    await r.settle();
    expect(r.sent).toEqual([{ t: 'place', def: ROUNDABOUT_DEF, x: m.x0 + 4, z: m.z0 + 2, rot: Dir.N }]);
    expect(m.w.reserved[m.idx(4, 2)]).toBe(RESERVED_ROUNDABOUT);
    expect(r.sounds).toEqual(['money.spend', 'build.place']);
    // The centre is taken now: the same spot is refused.
    expect(r.tools.hint.value?.ok).toBe(false);
  });

  it('a right click (tools.cancel) while the button is down drops the click', async () => {
    const m = flat();
    const r = toolRig(m);
    r.tools.select('road.roundabout');
    r.tools.pointer(hover(r.at(4, 2)));
    expect(r.tools.cancel()).toBe(false); // only hovering: nothing to cancel
    r.tools.pointer(down(r.at(4, 2)));
    expect(r.tools.cancel()).toBe(true);
    r.tools.pointer(up(r.at(4, 2)));
    await r.settle();
    expect(r.sent).toEqual([]);
    expect(r.tools.active.value).toBe('road.roundabout');
  });

  it('a spot that does not fit is nine marked tiles with the reason; a click is refused without a command', () => {
    const m = testWorld('....\n.~..\n....');
    const r = toolRig(m);
    r.tools.select('road.roundabout');
    r.tools.pointer(hover(r.at(2, 1)));
    r.tools.update();
    expect(r.tools.hint.value).toEqual({ textKey: 'err.road.water', ok: false });
    expect(r.ghosts.counts()).toEqual(shows({ fail: 9 }));
    click(r, 2, 1);
    expect(r.sent).toEqual([]);
    expect(r.sounds).toEqual(['build.denied']);
  });

  it('a roundabout the city cannot pay for is muted and marked red on its nine tiles, with err.noMoney and its cost', () => {
    const m = flat();
    const r = toolRig(m, { money: 50 });
    r.tools.select('road.roundabout');
    r.tools.pointer(hover(r.at(4, 2)));
    r.tools.update();
    const plan = planRoundabout(m.w, m.idx(4, 2));
    expect(r.tools.hint.value).toEqual({ textKey: 'err.noMoney', cost: plan.cost, ok: false });
    expect(r.ghosts.counts()).toEqual(shows({ bad: placements(m, plan.pieces, plan.centre), deny: 9 }));
    expect(r.ghosts.shown('deny').map((p) => [p.x - 0.5 - m.x0, p.z - 0.5 - m.z0])).toEqual([
      [3, 1], [4, 1], [5, 1], [3, 2], [4, 2], [5, 2], [3, 3], [4, 3], [5, 3],
    ]);
  });
});

describe('bulldoze tool', () => {
  const withStreet = () => {
    const m = flat();
    const r = toolRig(m);
    street(r, m, [0, 1], [6, 1]);
    return { m, r };
  };

  it('hovering shows what a click would remove; empty ground just says how to pick', () => {
    const { r } = withStreet();
    r.tools.select('bulldoze');
    expect(r.tools.hint.value).toEqual({ textKey: 'hint.bulldoze.pick', ok: true });
    r.tools.pointer(hover(r.at(3, 1)));
    r.tools.update();
    expect(r.tools.hint.value).toEqual({ textKey: 'hint.bulldoze', params: { n: 1 }, ok: true });
    expect(r.ghosts.counts()).toEqual(shows({ remove: 2 })); // the outline tile and the piece
    r.tools.pointer(hover(r.at(3, 3)));
    expect(r.tools.hint.value).toEqual({ textKey: 'hint.bulldoze.pick', ok: true });
  });

  it('a dragged rectangle outlines its edge and removes what is inside on release', async () => {
    const { m, r } = withStreet();
    r.tools.select('bulldoze');
    r.tools.pointer(down(r.at(1, 0)));
    r.tools.pointer(drag(r.at(4, 3)));
    r.tools.update();
    expect(r.tools.hint.value).toEqual({ textKey: 'hint.bulldoze', params: { n: 4 }, ok: true });
    const models: RoadPlacement[] = [];
    for (let x = 1; x <= 4; x++) roadPlacements(m.w, roadKey(m.idx(x, 1), 0), models);
    expect(r.ghosts.counts().remove).toBe(12 + models.length); // a 4×4 outline and the four street pieces
    r.tools.pointer(up(r.at(4, 3)));
    await r.settle();
    expect(r.sent).toEqual([{ t: 'bulldoze', x0: m.x0 + 1, z0: m.z0, x1: m.x0 + 4, z1: m.z0 + 3 }]);
    expect([...m.w.roads.values()].map((p) => p.idx - m.idx(0, 1)).sort((a, b) => a - b)).toEqual([0, 5, 6]);
    expect(r.sounds).toEqual(['build.bulldoze']);
  });

  it('clicking empty ground or a protected road end is refused with the reason, without a command', () => {
    const m = testWorld('00000111\n00000000');
    const r = toolRig(m);
    street(r, m, [0, 0], [7, 0]); // a ramp pair climbs onto the step
    r.tools.select('bulldoze');
    r.tools.pointer(hover(r.at(5, 0)));
    expect(r.tools.hint.value).toEqual({ textKey: 'err.bulldoze.anchored', ok: false });
    r.tools.update();
    expect(r.ghosts.counts()).toMatchObject({ bad: 0, remove: 0 }); // the outline tile and the kept piece are marked
    expect(r.ghosts.counts().fail).toBeGreaterThan(1);
    click(r, 5, 0);
    click(r, 2, 1);
    expect(r.sent).toEqual([]);
    expect(r.sounds).toEqual(['build.denied', 'build.denied']);
    expect(r.tools.hint.value).toEqual({ textKey: 'err.bulldoze.empty', ok: false });
    // A rectangle with a protected end in it says what stays.
    r.tools.pointer(down(r.at(5, 0)));
    r.tools.pointer(drag(r.at(6, 0)));
    expect(r.tools.hint.value).toEqual({ textKey: 'hint.bulldoze.partial', params: { n: 1, k: 1 }, ok: true });
  });

  it('a protected road end outranks an unowned road in the reason of a refused rectangle', () => {
    const m = testWorld('11100000', { x0: 96 });
    const r = toolRig(m);
    street(r, m, [7, 0], [2, 0]); // climbs west onto the step: (2, 0) holds up the ramps
    const k = roadKey(m.idx(-1, 0), 0); // x = 95: the parcel west of the start parcel
    m.w.roads.set(k, { idx: m.idx(-1, 0), q: 0, type: 'street', conn: 0, exits: 0, ramp: 0, rampDir: Dir.N, ctrl: Ctrl.None });
    r.tools.select('bulldoze');
    r.tools.pointer(down(r.at(-1, 0)));
    r.tools.pointer(drag(r.at(2, 0)));
    expect(r.tools.hint.value).toEqual({ textKey: 'err.bulldoze.anchored', ok: false });
    r.tools.pointer(up(r.at(2, 0)));
    expect(r.sent).toEqual([]);
  });

  it('a cancelled or lost drag bulldozes nothing', () => {
    const { r } = withStreet();
    r.tools.select('bulldoze');
    r.tools.pointer(down(r.at(0, 0)));
    r.tools.pointer(drag(r.at(6, 2)));
    expect(r.tools.cancel()).toBe(true);
    r.tools.pointer(up(r.at(6, 2)));
    r.tools.pointer(down(r.at(0, 0)));
    r.tools.pointer(drag(r.at(6, 2)));
    r.tools.pointer(hover(r.at(6, 3))); // the button went up outside the window
    r.tools.pointer(up(r.at(6, 3)));
    expect(r.sent).toEqual([]);
  });
});
