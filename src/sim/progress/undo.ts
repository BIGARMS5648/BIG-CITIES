// Undo/redo of world edits (building, bulldozing, zoning, terraforming). Not saved.
//
// Any world edit gets undo for free: wrap its writes in captureUndo(rec, cost, at, change) and
// push the entry. The entry keeps the inverse delta (previous values of everything the edit
// changed), the forward delta (for redo) and the money it cost. Undo applies the inverse through
// the recorder (so the main-thread mirror receives an ordinary delta) and refunds; redo re-applies
// and charges again (neither touches money in a sandbox game). An entry whose forward state is no longer in the world (something else
// changed those cells or pieces since) is stale: undoing it is refused and the history dropped.
// So is one whose writes would no longer fit the world (DeltaRecorder.fit: e.g. a road onto a
// building that grew after the edit); nothing outside the entry is changed to make it fit. A
// zone paint is the exception: its tiles that now hold a building are left as they are and the
// rest is undone (result `skipped`); it is stale only when no tile is left to change.
import type { DeltaRecorder, FittedStep, WorldDelta } from '../delta';
import type { Command, CommandResult, SimEvent } from '../protocol';
import type { World } from '../world';
import { tileX, tileZ, type TileIndex } from '../types';

export const UNDO_LIMIT = 50;

export interface UndoEntry {
  forward: WorldDelta;
  inverse: WorldDelta;
  /** Money the edit cost (refunded by undo, charged again by redo). */
  cost: number;
  /** Where to show money and change effects. */
  x: number;
  z: number;
}

/** What undo and redo need from the simulation. */
export interface UndoHost {
  readonly world: World;
  readonly rec: DeltaRecorder;
  readonly sandbox: boolean;
  money: number;
  emit(e: SimEvent): void;
}

/** Runs `change` (writes through `rec`) and returns the entry that undoes it. */
export function captureUndo(rec: DeltaRecorder, cost: number, at: TileIndex, change: () => void): UndoEntry {
  rec.beginCapture();
  let deltas: { forward: WorldDelta; inverse: WorldDelta };
  try {
    change();
  } finally {
    deltas = rec.endCapture();
  }
  return { ...deltas, cost, x: tileX(at), z: tileZ(at) };
}

const roadCount = (d: WorldDelta) => (d.roadsSet?.length ?? 0) + (d.roadsDel?.length ?? 0);

export class UndoStack {
  private done: UndoEntry[] = [];
  private undone: UndoEntry[] = [];

  /** Records a new edit: forgets the redo history and the oldest entry beyond UNDO_LIMIT. */
  push(e: UndoEntry): void {
    this.done.push(e);
    if (this.done.length > UNDO_LIMIT) this.done.shift();
    this.undone.length = 0;
  }

  clear(): void {
    this.done.length = 0;
    this.undone.length = 0;
  }

  /**
   * What `undo`/`redo` would do now (cost: money taken, negative for a refund; skipped: tiles of a
   * zone paint left as they are). Changes nothing.
   */
  status(kind: 'undo' | 'redo', host: UndoHost): CommandResult {
    return this.plan(kind, host).result;
  }

  private plan(kind: 'undo' | 'redo', host: UndoHost): { result: CommandResult; step?: FittedStep } {
    const e = (kind === 'undo' ? this.done : this.undone).at(-1);
    if (!e) return { result: { ok: false, reason: `err.${kind}.empty` } };
    const [write, check] = kind === 'undo' ? [e.inverse, e.forward] : [e.forward, e.inverse];
    // Stale when the world moved on from the entry, or what it writes no longer fits what grew meanwhile.
    const step = host.rec.fit(write, check);
    if (!step || !host.rec.matches(step.check)) return { result: { ok: false, reason: 'err.undo.stale' } };
    if (kind === 'redo' && !host.sandbox && e.cost > host.money) return { result: { ok: false, reason: 'err.noMoney', cost: e.cost } };
    const result: CommandResult = { ok: true, cost: kind === 'undo' && e.cost !== 0 ? -e.cost : e.cost };
    if (step.skipped) result.skipped = step.skipped;
    return { result, step };
  }

  undo(host: UndoHost): boolean {
    return this.step('undo', host);
  }

  redo(host: UndoHost): boolean {
    return this.step('redo', host);
  }

  private step(kind: 'undo' | 'redo', host: UndoHost): boolean {
    const { result: r, step } = this.plan(kind, host);
    if (!r.ok || !step) {
      if (r.reason === 'err.undo.stale') this.clear();
      return false;
    }
    const [from, to] = kind === 'undo' ? [this.done, this.undone] : [this.undone, this.done];
    const e = from.pop()!;
    to.push(e);
    const delta = step.write;
    host.rec.apply(delta);
    const money = kind === 'undo' ? e.cost : -e.cost;
    if (!host.sandbox && money !== 0) { // a sandbox game pays nothing
      host.money += money;
      host.emit({ t: 'money', delta: money, x: e.x, z: e.z });
    }
    const count = roadCount(delta);
    if (count) host.emit({ t: 'road.changed', count, x: e.x, z: e.z });
    return true;
  }
}

/** Command handlers for `undo` and `redo` (preview: `commit === false`). */
export function undoCommand(host: UndoHost & { history: UndoStack }, _cmd: Extract<Command, { t: 'undo' }>, commit: boolean): CommandResult {
  const r = host.history.status('undo', host);
  if (commit) host.history.undo(host);
  return r;
}

export function redoCommand(host: UndoHost & { history: UndoStack }, _cmd: Extract<Command, { t: 'redo' }>, commit: boolean): CommandResult {
  const r = host.history.status('redo', host);
  if (commit) host.history.redo(host);
  return r;
}
