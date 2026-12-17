// The road commands and queries of the Sim (registered in sim.ts), and the `place` dispatcher
// (road prefabs here, utility facilities from src/sim/services/facilities.ts). Every world edit
// here is undoable (captureUndo → sim.history). Money: a sandbox game pays nothing, but results
// and plans still carry the real price.
import type { Command, CommandResult } from '../protocol';
import type { Sim } from '../sim';
import { Ctrl, MAP_H, MAP_W, tileIdx, type Dir, type TileIndex } from '../types';
import { ROUNDABOUT_DEF } from '../../content/roads';
import { FACILITY_BY_ID } from '../../content/facilities';
import { captureUndo } from '../progress/undo';
import { removeBuilding } from '../city/buildings';
import { roundaboutCentreOf } from './network';
import { commitRoundabout, planBulldoze, planRoundabout, removeRoads, ringQ, sideCount, type BulldozePlan } from './pieces';
import { commitFacility, emptyPlacePlan, facilityBuilding, planFacility, type PlacePlan } from '../services/facilities';
import { commitRoad, planRoad, type RoadBuildSpec, type RoadPlan } from './placement';

type Cmd<K extends string> = Extract<Command, { t: K }>;

/**
 * Records an undoable change, charges `cost` (not in sandbox) and reports it. The city reacts to
 * the change inside the capture (buildings losing road access), so undo restores those too.
 */
export function commitCharged(sim: Sim, cost: number, at: TileIndex, change: () => void): void {
  const entry = captureUndo(sim.rec, cost, at, () => { change(); sim.city.flush(); });
  sim.history.push(entry);
  if (!sim.sandbox && cost !== 0) {
    sim.money -= cost;
    sim.emit({ t: 'money', delta: -cost, x: entry.x, z: entry.z });
  }
  const count = (entry.forward.roadsSet?.length ?? 0) + (entry.forward.roadsDel?.length ?? 0);
  if (count) sim.emit({ t: 'road.changed', count, x: entry.x, z: entry.z });
}

export const cannotPay = (sim: Sim, cost: number) => !sim.sandbox && cost > sim.money;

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

/** What `place` and `placePlan` take. */
type PlaceSpec = { def: string; x: number; z: number; rot: Dir };

/** Whether a place spec is well-formed: a string def, integer coordinates, rot 0..3. */
const isPlaceSpec = (s: PlaceSpec) => typeof s.def === 'string' && Number.isInteger(s.x) && Number.isInteger(s.z)
  && Number.isInteger(s.rot) && s.rot >= 0 && s.rot <= 3;

/** `place`: the roundabout (a road prefab), a utility facility, or err.place.unknown. */
export function placeCommand(sim: Sim, cmd: Cmd<'place'>, commit: boolean): CommandResult {
  if (!isPlaceSpec(cmd)) return { ok: false, reason: 'err.badCommand' };
  if (cmd.def === ROUNDABOUT_DEF) return placeRoundabout(sim, cmd, commit);
  const def = FACILITY_BY_ID.get(cmd.def);
  if (!def) return { ok: false, reason: 'err.place.unknown' };
  const plan = planFacility(sim.world, def, cmd.x, cmd.z, cmd.rot);
  if (!plan.ok) return { ok: false, reason: plan.reason };
  if (cannotPay(sim, plan.cost)) return { ok: false, reason: 'err.noMoney', cost: plan.cost };
  if (commit) {
    const b = facilityBuilding(sim.city.state.nextId++, def, cmd.x, cmd.z, cmd.rot, plan);
    commitCharged(sim, plan.cost, tileIdx(b.x, b.z), () => {
      commitFacility(sim.rec, b);
      const at = { id: b.id, x: b.x, z: b.z };
      sim.emit({ t: 'building.added', ...at });
      sim.emit({ t: 'building.done', ...at });
    });
  }
  return { ok: true, cost: plan.cost };
}

/** The roundabout part of `place` (x, z = centre). */
function placeRoundabout(sim: Sim, cmd: Cmd<'place'>, commit: boolean): CommandResult {
  const { x, z } = cmd;
  if (x < 0 || z < 0 || x >= MAP_W || z >= MAP_H) return { ok: false, reason: 'err.road.outOfMap' };
  const plan = planRoundabout(sim.world, tileIdx(x, z));
  if (!plan.ok) return { ok: false, reason: plan.reason };
  if (cannotPay(sim, plan.cost)) return { ok: false, reason: 'err.noMoney', cost: plan.cost };
  if (commit) commitCharged(sim, plan.cost, plan.centre, () => commitRoundabout(sim.world, sim.rec, plan));
  return { ok: true, cost: plan.cost };
}

/**
 * The `placePlan` query (same plan functions as `place`), for one place tool over every def: a
 * facility's plan, or the roundabout's (its 3×3 tiles, all bad when refused; no output, no access).
 * Rejected with err.noMoney when it cannot be paid.
 */
export function placePlanQuery(sim: Sim, spec: PlaceSpec): PlacePlan {
  if (!isPlaceSpec(spec)) return emptyPlacePlan('err.badCommand');
  let plan: PlacePlan;
  if (spec.def === ROUNDABOUT_DEF) {
    const { x, z } = spec;
    const inMap = (i: [number, number]) => i[0] >= 0 && i[1] >= 0 && i[0] < MAP_W && i[1] < MAP_H;
    const cells = [-1, 0, 1].flatMap((dz) => [-1, 0, 1].map((dx) => [x + dx, z + dz] as [number, number]));
    const tiles = cells.filter(inMap).map(([tx, tz]) => tileIdx(tx, tz)).sort((a, b) => a - b);
    const r = inMap([x, z]) ? planRoundabout(sim.world, tileIdx(x, z)) : { ok: false, reason: 'err.road.outOfMap', cost: 0 };
    plan = { ok: r.ok, cost: r.cost, tiles, bad: r.ok ? [] : [...tiles], access: -1, output: 0 };
    if (!r.ok) plan.reason = r.reason;
  } else {
    const def = FACILITY_BY_ID.get(spec.def);
    if (!def) return emptyPlacePlan('err.place.unknown');
    plan = planFacility(sim.world, def, spec.x, spec.z, spec.rot);
  }
  return plan.ok && cannotPay(sim, plan.cost) ? { ...plan, ok: false, reason: 'err.noMoney', bad: [] } : plan;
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
