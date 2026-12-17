import { describe, expect, it } from 'vitest';
import { GhostLayer, ghostRoadPlan, type GhostTint } from '../render/world/ghosts';
import { planPlacements } from '../render/world/roadPlacements';
import { fakeAssets } from '../render/world/testAssets';
import { planRoad } from '../sim/roads/placement';
import { testWorld } from '../sim/roads/testWorld';
import { roadKey } from '../sim/types';
import { abort, down, drag, hover, keyDown, keyUp, leave, toolRig, up } from './testTools';

const flat = () => testWorld('..........\n..........\n..........\n..........');
/** Shown previews per style: none, then the given ones. */
const shows = (n: Partial<Record<GhostTint, number>>) => ({ ok: 0, bad: 0, fail: 0, deny: 0, remove: 0, under: 0, ...n });

describe('road tool: hover and drag', () => {
  it('hovering highlights the tile under the pointer and says how to start', () => {
    const m = flat();
    const r = toolRig(m);
    r.tools.select('road.street');
    expect(r.tools.hint.value).toEqual({ textKey: 'hint.road.start', ok: true });
    r.tools.pointer(hover(r.at(2, 1)));
    r.tools.update();
    expect(r.ghosts.counts()).toEqual(shows({ ok: 1 }));
    r.tools.pointer(leave);
    r.tools.update();
    expect(r.ghosts.counts().ok).toBe(0);
  });

  it('a hovered tile on land the city does not own is marked refused and says why', () => {
    const m = flat();
    const r = toolRig(m);
    r.tools.select('road.street');
    r.tools.pointer(hover(r.at(44, 0))); // x = 144: the parcel east of the start parcel
    r.tools.update();
    expect(r.ghosts.counts()).toEqual(shows({ fail: 1 }));
    expect(r.tools.hint.value).toEqual({ textKey: 'err.road.unowned', ok: false });
  });

  it('a drag previews the plan of the mirror world in white, with its length and cost', () => {
    const m = flat();
    const r = toolRig(m);
    r.tools.select('road.street');
    r.tools.pointer(down(r.at(0, 1)));
    r.tools.pointer(drag(r.at(6, 1)));
    r.tools.update();
    const plan = planRoad(m.w, { type: 'street', from: m.idx(0, 1), to: m.idx(6, 1), mode: 'auto' });
    const models = planPlacements(m.w, plan.pieces).reduce((n, p) => n + p.placements.length, 0);
    expect(r.ghosts.counts()).toEqual(shows({ ok: models }));
    expect(r.tools.hint.value).toEqual({ textKey: 'hint.road', params: { n: 7 }, cost: plan.cost, ok: true });
    expect(r.sent).toEqual([]); // nothing is built while dragging
  });

  it('release builds it: one road.build, the world gains the road, money.spend plays once', async () => {
    const m = flat();
    const r = toolRig(m);
    r.tools.select('road.street');
    r.tools.pointer(down(r.at(0, 1)));
    r.tools.pointer(drag(r.at(3, 1)));
    r.tools.pointer(drag(r.at(6, 1)));
    r.tools.pointer(up(r.at(6, 1)));
    await r.settle();
    expect(r.sent).toEqual([{ t: 'road.build', type: 'street', from: m.idx(0, 1), to: m.idx(6, 1), mode: 'auto' }]);
    expect(m.w.roads.has(roadKey(m.idx(3, 1), 0))).toBe(true);
    expect(r.sim.money).toBe(70_000 - 7 * 30);
    expect(r.sounds).toEqual(['money.spend']);
    // Back to hovering: the drawn road is not previewed any more.
    r.tools.update();
    expect(r.ghosts.counts().ok).toBe(1);
    expect(r.tools.hint.value?.textKey).toBe('hint.road.start');
  });

  it('a sandbox game builds without the money sound', async () => {
    const m = flat();
    const r = toolRig(m, { money: Infinity });
    r.tools.select('road.dirt');
    r.tools.pointer(down(r.at(0, 0)));
    r.tools.pointer(drag(r.at(4, 0)));
    r.tools.pointer(up(r.at(4, 0)));
    await r.settle();
    expect(m.w.roads.size).toBe(5);
    expect(r.sounds).toEqual([]);
  });

  it('a refused plan is muted with its failing tiles marked, says its reason and is not sent on release', () => {
    const m = testWorld('.....~~~');
    const r = toolRig(m);
    r.tools.select('road.street');
    r.tools.pointer(down(r.at(0, 0)));
    r.tools.pointer(drag(r.at(6, 0))); // ends in water
    r.tools.update();
    expect(r.tools.hint.value).toEqual({ textKey: 'err.road.water', ok: false });
    // All of it muted (it will not be built), a marker on each failing tile: as ghostRoadPlan(…, 'bad') draws it.
    const plan = planRoad(m.w, { type: 'street', from: m.idx(0, 0), to: m.idx(6, 0), mode: 'auto' });
    const want = new GhostLayer(fakeAssets());
    ghostRoadPlan(want, m.w, plan, 'bad');
    want.commit();
    expect(want.counts().fail).toBe(plan.tiles.filter((t) => !t.valid).length);
    expect(want.counts().bad).toBeGreaterThan(want.counts().fail);
    expect(r.ghosts.counts()).toEqual(want.counts());
    expect(r.ghosts.counts().ok).toBe(0);
    r.tools.pointer(up(r.at(6, 0)));
    expect(r.sent).toEqual([]);
    expect(r.sounds).toEqual(['build.denied']);
    expect(r.tools.hint.value).toEqual({ textKey: 'err.road.water', ok: false }); // stays until the pointer moves on
    r.tools.pointer(hover(r.at(1, 0)));
    expect(r.tools.hint.value?.textKey).toBe('hint.road.start');
  });

  it('a plan that costs more than the balance is muted and marked red on every tile, with err.noMoney and its cost, and is not sent', () => {
    const m = flat();
    const r = toolRig(m, { money: 100 });
    r.tools.select('road.street');
    r.tools.pointer(down(r.at(0, 0)));
    r.tools.pointer(drag(r.at(5, 0)));
    r.tools.update();
    expect(r.tools.hint.value).toEqual({ textKey: 'err.noMoney', cost: 180, ok: false });
    // Every tile could be built, so none is a failing tile; the plan as a whole is refused: red on all six.
    expect(r.ghosts.counts()).toMatchObject({ ok: 0, fail: 0, deny: 6 });
    expect(r.ghosts.counts().bad).toBeGreaterThan(0);
    r.tools.pointer(up(r.at(5, 0)));
    expect(r.sent).toEqual([]);
    expect(r.sounds).toEqual(['build.denied']);
  });

  it('a refusal from the simulation (its world moved on) shows its reason and plays build.denied', async () => {
    const m = flat();
    const r = toolRig(m, { money: 100, funds: () => 1000 }); // the last stats are older than the spending
    r.tools.select('road.street');
    r.tools.pointer(down(r.at(0, 0)));
    r.tools.pointer(drag(r.at(5, 0)));
    r.tools.pointer(up(r.at(5, 0)));
    await r.settle();
    expect(r.sent).toHaveLength(1);
    expect(r.tools.hint.value).toEqual({ textKey: 'err.noMoney', cost: 180, ok: false });
    expect(r.sounds).toEqual(['build.denied']);
  });
});

describe('road tool: click-click, cancel, modes', () => {
  it('click, move, click builds the same road as a drag', async () => {
    const m = flat();
    const r = toolRig(m);
    r.tools.select('road.street');
    r.tools.pointer(down(r.at(1, 2)));
    r.tools.pointer(up(r.at(1, 2))); // a click: the road starts here
    expect(r.sent).toEqual([]);
    r.tools.pointer(hover(r.at(1, 0)));
    r.tools.pointer(hover(r.at(7, 0)));
    r.tools.update();
    expect(r.tools.hint.value).toMatchObject({ textKey: 'hint.road', params: { n: 9 }, ok: true });
    r.tools.pointer(down(r.at(7, 0)));
    r.tools.pointer(up(r.at(7, 0)));
    await r.settle();
    expect(r.sent).toEqual([{ t: 'road.build', type: 'street', from: m.idx(1, 2), to: m.idx(7, 0), mode: 'auto' }]);
  });

  it('the first click of click-click plays ui.click; the elevate key plays ui.toggle', () => {
    const m = flat();
    const r = toolRig(m);
    r.tools.select('road.street');
    r.tools.pointer(down(r.at(1, 2)));
    expect(r.sounds).toEqual([]);
    r.tools.pointer(up(r.at(1, 2)));
    expect(r.sounds).toEqual(['ui.click']);
    r.tools.key(keyDown('KeyT'));
    expect(r.sounds).toEqual(['ui.click', 'ui.toggle']);
    r.tools.key({ ...keyDown('KeyT'), repeat: true });
    expect(r.sounds).toEqual(['ui.click', 'ui.toggle']); // a held key toggles once
  });

  it('a road that is all there already says so softly while dragging and on release, with a sound, and sends nothing', async () => {
    const m = flat();
    const r = toolRig(m);
    expect(r.sim.apply({ t: 'road.build', type: 'street', from: m.idx(0, 1), to: m.idx(6, 1), mode: 'auto' }).ok).toBe(true);
    r.tools.select('road.street');
    r.tools.pointer(down(r.at(1, 1)));
    r.tools.pointer(drag(r.at(5, 1)));
    expect(r.tools.hint.value).toEqual({ textKey: 'hint.road.exists', ok: true });
    r.tools.pointer(up(r.at(5, 1)));
    await r.settle();
    expect(r.sent).toEqual([]);
    expect(r.sounds).toEqual(['ui.tick']); // a neutral sound: nothing went wrong, there is just nothing to build
    expect(r.tools.hint.value).toEqual({ textKey: 'hint.road.exists', ok: true }); // until the pointer moves on
    r.tools.pointer(hover(r.at(2, 3)));
    expect(r.tools.hint.value?.textKey).toBe('hint.road.start');
  });

  it('Escape or a right click (tools.cancel) drops the drag: the release then builds nothing', () => {
    const m = flat();
    const r = toolRig(m);
    r.tools.select('road.street');
    r.tools.pointer(down(r.at(0, 0)));
    r.tools.pointer(drag(r.at(5, 0)));
    expect(r.tools.cancel()).toBe(true);
    r.tools.pointer(drag(r.at(6, 0)));
    r.tools.pointer(up(r.at(6, 0)));
    r.tools.update();
    expect(r.sent).toEqual([]);
    expect(r.ghosts.counts()).toEqual(shows({ ok: 1 })); // just the hover highlight
    expect(r.tools.active.value).toBe('road.street');
    // A started click-click road is cancelled the same way.
    r.tools.pointer(down(r.at(0, 0)));
    r.tools.pointer(up(r.at(0, 0)));
    expect(r.tools.key(keyDown('Escape'))).toBe(true);
    expect(r.tools.active.value).toBe('road.street');
    expect(r.tools.key(keyDown('Escape'))).toBe(true);
    expect(r.tools.active.value).toBeNull();
  });

  it('a lost press (abort, or a move without the left button) never builds', () => {
    const m = flat();
    const r = toolRig(m);
    r.tools.select('road.street');
    r.tools.pointer(down(r.at(0, 0)));
    r.tools.pointer(drag(r.at(5, 0)));
    r.tools.pointer(abort);
    r.tools.pointer(up(r.at(5, 0)));
    r.tools.pointer(down(r.at(0, 1)));
    r.tools.pointer(drag(r.at(5, 1)));
    r.tools.pointer(hover(r.at(6, 1))); // the button went up outside the window
    r.tools.pointer(up(r.at(6, 1)));
    expect(r.sent).toEqual([]);
    expect(r.tools.hint.value?.textKey).toBe('hint.road.start');
  });

  it('the elevate key switches to elevated roads (and back), in the hint and the command', async () => {
    const m = flat();
    const r = toolRig(m);
    r.tools.select('road.street');
    expect(r.tools.key(keyDown('KeyT'))).toBe(true);
    expect(r.tools.hint.value).toEqual({ textKey: 'hint.road.startElevated', ok: true });
    r.tools.pointer(down(r.at(0, 1)));
    r.tools.pointer(drag(r.at(7, 1)));
    const plan = planRoad(m.w, { type: 'street', from: m.idx(0, 1), to: m.idx(7, 1), mode: 'elevated' });
    expect(r.tools.hint.value).toEqual({ textKey: 'hint.road.elevated', params: { n: 8 }, cost: plan.cost, ok: true });
    r.tools.pointer(up(r.at(7, 1)));
    await r.settle();
    expect(r.sent[0]).toMatchObject({ t: 'road.build', mode: 'elevated' });
    r.tools.key(keyDown('KeyT'));
    expect(r.tools.hint.value?.textKey).toBe('hint.road.start');
    // With Ctrl or Alt it is somebody else's shortcut.
    expect(r.tools.key({ ...keyDown('KeyT'), ctrl: true })).toBe(false);
    expect(r.tools.key({ ...keyDown('KeyT'), alt: true })).toBe(false);
    expect(r.tools.hint.value?.textKey).toBe('hint.road.start');
  });

  it('holding Shift fixes the corner where the road end is; releasing it lets the corner go', async () => {
    const m = flat();
    const r = toolRig(m);
    r.tools.select('road.street');
    r.tools.pointer(down(r.at(0, 3)));
    r.tools.pointer(drag(r.at(1, 3)));
    r.tools.pointer(drag(r.at(1, 0)));
    // Without a corner the longer axis (z) goes first: the corner would be at (0, 0).
    expect(r.tools.key(keyDown('ShiftLeft', true))).toBe(true);
    r.tools.pointer(drag(r.at(8, 0), true));
    expect(r.tools.hint.value).toMatchObject({ textKey: 'hint.road', params: { n: 12 }, ok: true });
    r.tools.pointer(up(r.at(8, 0)));
    await r.settle();
    expect(r.sent).toEqual([{ t: 'road.build', type: 'street', from: m.idx(0, 3), to: m.idx(8, 0), via: m.idx(1, 0), mode: 'auto' }]);
    // Released: the next road has no corner fixed.
    expect(r.tools.key(keyUp('ShiftLeft'))).toBe(false);
    r.tools.pointer(down(r.at(0, 2)));
    r.tools.key(keyDown('ShiftRight', true));
    r.tools.pointer(drag(r.at(4, 2), true));
    r.tools.key(keyUp('ShiftRight'));
    r.tools.pointer(drag(r.at(6, 2)));
    r.tools.pointer(up(r.at(6, 2)));
    await r.settle();
    expect(r.sent[1]).toEqual({ t: 'road.build', type: 'street', from: m.idx(0, 2), to: m.idx(6, 2), mode: 'auto' });
  });

  it('a corner is let go when a move reports Shift up (its key release was lost)', () => {
    const m = flat();
    const r = toolRig(m);
    r.tools.select('road.street');
    r.tools.pointer(down(r.at(0, 3)));
    r.tools.pointer(drag(r.at(1, 0)));
    r.tools.key(keyDown('ShiftLeft', true));
    r.tools.pointer(drag(r.at(8, 0), false));
    r.tools.pointer(up(r.at(8, 0)));
    expect(r.sent[0]).not.toHaveProperty('via');
  });

  it('re-plans when the world changes under the drag', () => {
    const m = flat();
    const r = toolRig(m);
    r.tools.select('road.street');
    r.tools.pointer(down(r.at(0, 0)));
    r.tools.pointer(drag(r.at(5, 0)));
    expect(r.tools.hint.value?.ok).toBe(true);
    m.w.buildingAt[m.idx(3, 0)] = 7; // a building went up in the way
    r.tools.worldChanged();
    expect(r.tools.hint.value).toEqual({ textKey: 'err.road.building', ok: false });
  });
});
