// The road tool (one per road type): drag from a start tile to an end tile, or click the start,
// move and click the end. While the road is drawn it is planned with planRoad on the main-thread
// mirror (no round trip; the simulation plans again on the command), previewed white (red when
// refused or unaffordable) and its length and cost go to the hint. The release (or the second click)
// sends `road.build`.
//
// Keys (TOOL_KEYS): `elevate` switches between ground-following and elevated roads; holding
// `fixCorner` (Shift) fixes the path's corner where the road end is when it goes down — the
// command's `via` tile — so the road can bend the other way round or bend twice.
import { TOOL_CURSORS, TOOL_KEYS, TOOL_SFX, cursorCss } from '../content/tools';
import { ghostRoadPlan, type GhostLayer } from '../render/world/ghosts';
import { roadSurfaceY } from '../render/world/roadPlacements';
import { planRoad, type RoadBuildSpec, type RoadPlan } from '../sim/roads/placement';
import { tileIdx, type RoadTypeId, type TileIndex } from '../sim/types';
import type { ToolHint } from '../ui/model';
import { refusal } from './hint';
import type { TilePick, Tool, ToolContext, ToolKeyEvent, ToolPointerEvent } from './types';

/** The hint of a road that is all there already: nothing to build (not a refusal). */
const EXISTS: ToolHint = { textKey: 'hint.road.exists', ok: true };

const isFixCorner = (code: string) => (TOOL_KEYS.fixCorner as readonly string[]).includes(code);
const sameSpec = (a: RoadBuildSpec | null, b: RoadBuildSpec) =>
  a !== null && a.type === b.type && a.from === b.from && a.to === b.to && a.via === b.via && a.mode === b.mode;

export class RoadTool implements Tool {
  readonly cursor = cursorCss(TOOL_CURSORS.road);
  /** Tile under the pointer (null: off the map or outside the view). */
  private hover: TilePick | null = null;
  /** Start of the road being drawn, and its current end. */
  private start: TilePick | null = null;
  private end: TilePick | null = null;
  /** The left button is held (a drag, or the second click of click-click). */
  private pressing = false;
  /** The end has left the start tile since the road was started. */
  private movedOff = false;
  /** The start was set by a click (click-click mode): the next release builds. */
  private anchored = false;
  /** The fixed corner (the command's `via`), while the fixCorner key is held. */
  private corner: TileIndex | undefined;
  private elevated = false;
  private spec: RoadBuildSpec | null = null;
  private plan: RoadPlan | null = null;
  /** The last refusal (of a release or of the simulation), or a release that built nothing, shown until the pointer moves on. */
  private refused: ToolHint | null = null;

  constructor(readonly id: string, readonly type: RoadTypeId, private readonly ctx: ToolContext) {}

  get busy(): boolean {
    return this.start !== null;
  }

  get hint(): ToolHint | null {
    if (this.refused) return this.refused;
    const plan = this.shownPlan();
    if (plan) {
      if (!plan.ok) return refusal(plan.reason);
      if (!plan.pieces.length) return EXISTS;
      if (plan.cost > this.ctx.funds()) return refusal('err.noMoney', plan.cost);
      return { textKey: this.elevated ? 'hint.road.elevated' : 'hint.road', params: { n: plan.tiles.length }, cost: plan.cost, ok: true };
    }
    const h = this.hover ?? this.start;
    if (h && !this.ctx.world.isOwned(tileIdx(h.x, h.z))) return refusal('err.road.unowned');
    return { textKey: this.elevated ? 'hint.road.startElevated' : 'hint.road.start', ok: true };
  }

  onPointer(e: ToolPointerEvent): void {
    switch (e.kind) {
      case 'move':
        if (this.pressing && (e.buttons & 1) === 0) {
          this.cancel(); // the release was lost (outside the window): never build on a guess
          break;
        }
        if (this.corner !== undefined && !e.shift) this.unfixCorner(); // the key release was lost
        this.pointAt(e.tile);
        break;
      case 'down':
        if (!e.tile) return;
        this.refused = null;
        if (!this.start) {
          this.start = this.end = e.tile;
          this.movedOff = false;
        }
        this.pressing = true;
        this.pointAt(e.tile);
        this.replan();
        break;
      case 'up':
        if (!this.pressing) return;
        this.pressing = false;
        if (e.tile) this.pointAt(e.tile);
        // Released without leaving the start tile: a click. The road ends at the next click.
        if (!this.anchored && !this.movedOff) {
          this.anchored = true;
          this.ctx.sound(TOOL_SFX.anchor);
        } else this.commit();
        break;
      case 'leave':
        this.hover = null;
        break;
      case 'abort':
        if (this.pressing) this.cancel();
        break;
    }
    this.ctx.changed();
  }

  onKey(e: ToolKeyEvent): boolean {
    if (e.code === TOOL_KEYS.elevate && !e.ctrl && !e.alt) {
      if (e.type !== 'down') return false;
      if (e.repeat) return true;
      this.elevated = !this.elevated;
      this.refused = null;
      this.ctx.sound(TOOL_SFX.toggle);
      this.replan();
      this.ctx.changed();
      return true;
    }
    if (isFixCorner(e.code)) {
      if (e.type === 'up') {
        if (this.corner === undefined) return false;
        this.unfixCorner();
      } else {
        if (!this.start || !this.end || this.corner !== undefined) return false;
        const end = tileIdx(this.end.x, this.end.z);
        if (end === tileIdx(this.start.x, this.start.z)) return false;
        this.corner = end;
        this.replan();
      }
      this.ctx.changed();
      return true;
    }
    return false;
  }

  onWorldChange(): void {
    if (!this.start) return;
    this.spec = null; // the same spec on a new world: plan again
    this.replan();
    this.ctx.changed();
  }

  cancel(): void {
    this.start = this.end = null;
    this.pressing = this.movedOff = this.anchored = false;
    this.corner = undefined;
    this.spec = this.plan = null;
    this.refused = null;
  }

  drawGhost(g: GhostLayer): void {
    const plan = this.shownPlan();
    if (plan) {
      // A road that will not be built (refused, or more than the city has) is all muted;
      // ghostRoadPlan marks the tiles that fail.
      ghostRoadPlan(g, this.ctx.world, plan, plan.ok && plan.cost <= this.ctx.funds() ? 'ok' : 'bad');
      return;
    }
    const h = this.hover ?? this.start;
    if (h) g.addTile(h.x, h.z, roadSurfaceY(h.q), this.ctx.world.isOwned(tileIdx(h.x, h.z)) ? 'ok' : 'fail');
  }

  /**
   * The plan to show. A road that has only just started (its one tile, the pointer still on it) is
   * not judged yet: a lone tile that touches no road is refused, but the player is about to drag on.
   */
  private shownPlan(): RoadPlan | null {
    const p = this.plan;
    return p && !p.ok && p.tiles.length === 1 && !this.movedOff ? null : p;
  }

  /** The pointer is over `tile`: the hover follows, and the end of a road being drawn. */
  private pointAt(tile: TilePick | null): void {
    if (tile?.x !== this.hover?.x || tile?.z !== this.hover?.z) this.refused = null;
    this.hover = tile;
    if (!this.start || !tile) return;
    this.end = tile;
    if (tile.x !== this.start.x || tile.z !== this.start.z) this.movedOff = true;
    this.replan();
  }

  private unfixCorner(): void {
    this.corner = undefined;
    this.replan();
  }

  /** Plans start → (corner) → end again if any of them or the mode changed. */
  private replan(): void {
    if (!this.start || !this.end) return;
    const from = tileIdx(this.start.x, this.start.z), to = tileIdx(this.end.x, this.end.z);
    const via = this.corner !== undefined && this.corner !== from && this.corner !== to ? this.corner : undefined;
    const spec: RoadBuildSpec = { type: this.type, from, to, ...(via !== undefined ? { via } : {}), mode: this.elevated ? 'elevated' : 'auto' };
    if (sameSpec(this.spec, spec)) return;
    this.spec = spec;
    this.plan = planRoad(this.ctx.world, spec);
  }

  /** Builds the planned road (or refuses it with its reason) and goes back to hovering. */
  private commit(): void {
    const { plan, spec } = this;
    this.cancel();
    if (!plan || !spec) return;
    if (!plan.ok) return this.refuse(plan.reason);
    const funds = this.ctx.funds();
    if (plan.cost > funds) return this.refuse('err.noMoney', plan.cost);
    if (!plan.pieces.length) {
      // The road is all there already: nothing to build, said softly.
      this.refused = EXISTS;
      this.ctx.sound(TOOL_SFX.nothing);
      this.ctx.changed();
      return;
    }
    this.ctx.send({ t: 'road.build', ...spec }).then(
      (r) => {
        if (!r.ok) this.refuse(r.reason, r.cost);
        else if (Number.isFinite(funds) && (r.cost ?? 0) > 0) this.ctx.sound(TOOL_SFX.spend); // a sandbox game pays nothing
      },
      () => this.refuse('err.unexpected'),
    );
  }

  private refuse(reason: string | undefined, cost?: number): void {
    this.refused = refusal(reason, cost);
    this.ctx.sound(TOOL_SFX.denied);
    this.ctx.changed();
  }
}
