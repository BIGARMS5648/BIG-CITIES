// The roundabout tool: the 3×3 roundabout follows the pointer (its centre on the hovered tile),
// planned with planRoundabout on the mirror world — in the ok preview when it fits and is affordable,
// muted with its nine tiles marked refused when the city cannot pay for it, and just the nine marked
// tiles (opaque) when it does not fit.
// A click sends `place` with ROUNDABOUT_DEF.
import { ROUNDABOUT_DEF } from '../content/roads';
import { TOOL_CURSORS, TOOL_SFX, cursorCss } from '../content/tools';
import { markY, type GhostLayer } from '../render/world/ghosts';
import { planPlacements } from '../render/world/roadPlacements';
import { planRoundabout, type RoundaboutPlan } from '../sim/roads/pieces';
import { Dir, MAP_H, MAP_W, tileIdx } from '../sim/types';
import type { ToolHint } from '../ui/model';
import { refusal } from './hint';
import type { TilePick, Tool, ToolContext, ToolPointerEvent } from './types';

export class RoundaboutTool implements Tool {
  readonly cursor = cursorCss(TOOL_CURSORS.roundabout);
  private hover: TilePick | null = null;
  private plan: RoundaboutPlan | null = null;
  private pressing = false;
  private refused: ToolHint | null = null;

  constructor(readonly id: string, private readonly ctx: ToolContext) {}

  /** The button is down on a tile: a right click or Escape drops the click before its release. */
  get busy(): boolean {
    return this.pressing;
  }

  get hint(): ToolHint | null {
    if (this.refused) return this.refused;
    const plan = this.plan;
    if (!plan) return { textKey: 'hint.roundabout', ok: true };
    if (!plan.ok) return refusal(plan.reason);
    if (plan.cost > this.ctx.funds()) return refusal('err.noMoney', plan.cost);
    return { textKey: 'hint.place', cost: plan.cost, ok: true };
  }

  onPointer(e: ToolPointerEvent): void {
    switch (e.kind) {
      case 'move':
      case 'leave':
        this.point(e.kind === 'leave' ? null : e.tile);
        break;
      case 'down':
        this.point(e.tile);
        this.pressing = e.tile !== null;
        break;
      case 'up':
        if (this.pressing) this.click();
        this.pressing = false;
        break;
      case 'abort':
        this.pressing = false;
        break;
    }
    this.ctx.changed();
  }

  onWorldChange(): void {
    this.plan = this.hover ? planRoundabout(this.ctx.world, tileIdx(this.hover.x, this.hover.z)) : null;
    this.ctx.changed();
  }

  cancel(): void {
    this.pressing = false;
  }

  drawGhost(g: GhostLayer): void {
    const { hover: h, plan } = this;
    if (!h || !plan) return;
    const w = this.ctx.world;
    const dear = plan.ok && plan.cost > this.ctx.funds();
    if (plan.ok)
      for (const { placements } of planPlacements(w, plan.pieces, { roundaboutCentre: plan.centre }))
        for (const p of placements) g.add(p, dear ? 'bad' : 'ok');
    if (plan.ok && !dear) return;
    // Refused, or too dear: the 3×3 it would take, marked on each tile at its ground (a ring that fits
    // lies on it) or over a road above: 'fail' where it does not fit, the lighter 'deny' over the muted
    // ring when the city cannot pay for it.
    for (let dz = -1; dz <= 1; dz++)
      for (let dx = -1; dx <= 1; dx++) {
        const x = h.x + dx, z = h.z + dz;
        if (x < 0 || z < 0 || x >= MAP_W || z >= MAP_H) continue;
        const idx = tileIdx(x, z);
        g.addTile(x, z, markY(w, idx, 2 * w.height[idx]), plan.ok ? 'deny' : 'fail');
      }
  }

  private point(tile: TilePick | null): void {
    if (tile?.x === this.hover?.x && tile?.z === this.hover?.z) return;
    this.hover = tile;
    this.refused = null;
    this.plan = tile ? planRoundabout(this.ctx.world, tileIdx(tile.x, tile.z)) : null;
  }

  private click(): void {
    const plan = this.plan;
    if (!plan || !this.hover) return;
    if (!plan.ok) return this.refuse(plan.reason);
    const funds = this.ctx.funds();
    if (plan.cost > funds) return this.refuse('err.noMoney', plan.cost);
    this.ctx.send({ t: 'place', def: ROUNDABOUT_DEF, x: this.hover.x, z: this.hover.z, rot: Dir.N }).then(
      (r) => {
        if (!r.ok) return this.refuse(r.reason, r.cost);
        if (Number.isFinite(funds) && (r.cost ?? 0) > 0) this.ctx.sound(TOOL_SFX.spend);
        this.ctx.sound(TOOL_SFX.place);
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
