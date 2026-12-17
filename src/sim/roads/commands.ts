// The road commands and queries of the Sim (registered in sim.ts). Every world edit here is
// undoable (captureUndo → sim.history). Money: a sandbox game pays nothing, but results and
// plans still carry the real price.
import type { Command, CommandResult } from '../protocol';
import type { Sim } from '../sim';
import { Ctrl, MAP_H, MAP_W, tileIdx, type TileIndex } from '../types';
import { ROUNDABOUT_DEF } from '../../content/roads';
import { captureUndo } from '../progress/undo';
import { removeBuilding } from '../city/buildings';
import { roundaboutCentreOf } from './network';
import { commitRoundabout, planBulldoze, planRoundabout, removeRoads, ringQ, sideCount, type BulldozePlan } from './pieces';
import { commitRoad, planRoad, type RoadBuildSpec, type RoadPlan } from './placement';

type Cmd<K extends string> = Extract<Command, { t: K }>;

/**
 * Records an undoable change, charges `cost` (not in sandbox) and reports it. The city reacts to
 * the change inside the capture (buildings losing road access), so undo restores those too.
 */
function commitCharged(sim: Sim, cost: number, at: TileIndex, change: () => void): void {
  const entry = captureUndo(sim.rec, cost, at, () => { change(); sim.city.flush(); });
  sim.history.push(entry);
  if (!sim.sandbox && cost !== 0) {
    sim.money -= cost;
    sim.emit({ t: 'money', delta: -cost, x: entry.x, z: entry.z });
  }
  const count = (entry.forward.roadsSet?.length ?? 0) + (entry.forward.roadsDel?.length ?? 0);
  if (count) sim.emit({ t: 'road.changed', count, x: entry.x, z: entry.z });
}

const cannotPay = (sim: Sim, cost: number) => !sim.sandbox && cost > sim.money;

export function roadBuildCommand(sim: Sim, cmd: Cmd<'road.build'>, commit: boolean): CommandResult {
  const plan = planRoad(sim.world, cmd);
  if (!plan.ok) return { ok: false, reason: plan.reason };
  if (cannotPay(sim, plan.cost)) return { ok: false, reason: 'err.noMoney', cost: plan.cost };
  if (commit && plan.pieces.length) {
    commitCharged(sim, plan.cost, plan.tiles[plan.tiles.length >> 1].idx, () => commitRoad(sim.world, sim.rec, plan));
  }
  return { ok: true, cost: plan.cost };
}

/** The `roadPlan` query: the plan, rejected with err.noMoney when it cannot be paid. */
export function roadPlanQuery(sim: Sim, spec: RoadBuildSpec): RoadPlan {
  const plan = planRoad(sim.world, spec);
  return plan.ok && cannotPay(sim, plan.cost) ? { ...plan, ok: false, reason: 'err.noMoney', pieces: [] } : plan;
}

type Rect = { x0: number; z0: number; x1: number; z1: number };
const isRect = (r: Rect) => [r.x0, r.z0, r.x1, r.z1].every((v) => typeof v === 'number' && Number.isInteger(v));

/** The `bulldozePlan` query: what a bulldoze rectangle removes and what it protects (and why). */
export function bulldozePlanQuery(sim: Sim, r: Rect): BulldozePlan {
  return isRect(r) ? planBulldoze(sim.world, r.x0, r.z0, r.x1, r.z1) : { remove: [], kept: [], buildings: [], cost: 0 };
}

export function bulldozeCommand(sim: Sim, cmd: Cmd<'bulldoze'>, commit: boolean): CommandResult {
  if (!isRect(cmd)) return { ok: false, reason: 'err.badCommand' };
  const plan = planBulldoze(sim.world, cmd.x0, cmd.z0, cmd.x1, cmd.z1);
  if (!plan.remove.length && !plan.buildings.length) {
    const anchored = plan.kept.some((k) => k.reason === 'err.bulldoze.anchored');
    return { ok: false, reason: anchored ? 'err.bulldoze.anchored' : 'err.bulldoze.empty' };
  }
  if (commit) {
    const w = sim.world;
    const at = plan.remove.length ? w.roads.get(plan.remove[0])!.idx : tileIdx(w.buildings.get(plan.buildings[0])!.x, w.buildings.get(plan.buildings[0])!.z);
    commitCharged(sim, 0, at, () => {
      for (const id of plan.buildings) removeBuilding(sim, id);
      if (plan.remove.length) removeRoads(w, sim.rec, plan.remove);
    });
  }
  return { ok: true, cost: 0 };
}

/** `place` for road prefabs (the roundabout); other defs belong to later tasks. */
export function placeRoadCommand(sim: Sim, cmd: Cmd<'place'>, commit: boolean): CommandResult {
  if (cmd.def !== ROUNDABOUT_DEF) return { ok: false, reason: 'err.notImplemented' };
  const { x, z } = cmd;
  if (!Number.isInteger(x) || !Number.isInteger(z) || x < 0 || z < 0 || x >= MAP_W || z >= MAP_H) return { ok: false, reason: 'err.road.outOfMap' };
  const plan = planRoundabout(sim.world, tileIdx(x, z));
  if (!plan.ok) return { ok: false, reason: plan.reason };
  if (cannotPay(sim, plan.cost)) return { ok: false, reason: 'err.noMoney', cost: plan.cost };
  if (commit) commitCharged(sim, plan.cost, plan.centre, () => commitRoundabout(sim.world, sim.rec, plan));
  return { ok: true, cost: plan.cost };
}

/** Junction control: only on flat, owned pieces with at least three connections, not on a roundabout ring. Undoable, free. */
export function setControlCommand(sim: Sim, cmd: Cmd<'road.setControl'>, commit: boolean): CommandResult {
  const { key, ctrl } = cmd;
  if (ctrl !== Ctrl.None && ctrl !== Ctrl.Signal && ctrl !== Ctrl.StopNS && ctrl !== Ctrl.StopEW) return { ok: false, reason: 'err.badCommand' };
  const p = typeof key === 'number' ? sim.world.roads.get(key) : undefined;
  if (!p) return { ok: false, reason: 'err.road.notFound' };
  if (!sim.world.isOwned(p.idx)) return { ok: false, reason: 'err.road.unowned' };
  const centre = roundaboutCentreOf(sim.world, p.idx);
  if (centre >= 0 && p.q === ringQ(sim.world, centre)) return { ok: false, reason: 'err.road.roundabout' };
  if (p.ramp !== 0 || sideCount(p.conn) < 3) return { ok: false, reason: 'err.road.notJunction' };
  if (commit && p.ctrl !== ctrl) {
    commitCharged(sim, 0, p.idx, () => sim.rec.setRoad({ ...p, ctrl }));
  }
  return { ok: true, cost: 0 };
}
