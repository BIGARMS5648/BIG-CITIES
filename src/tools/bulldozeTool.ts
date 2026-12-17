// The bulldoze tool: click a tile or drag a rectangle. The preview is planBulldoze on the mirror
// world (the same plan the command runs): what goes is shown in the remove tint (road pieces as
// their own models, building lots as tiles), what must stay marked refused with its reason in the hint.
// The rectangle itself is outlined. The release sends `bulldoze`.
import { TOOL_CURSORS, TOOL_SFX, cursorCss } from '../content/tools';
import { ghostBulldoze, type GhostLayer } from '../render/world/ghosts';
import { roadSurfaceY } from '../render/world/roadPlacements';
import { planBulldoze, type BulldozePlan } from '../sim/roads/pieces';
import { tileIdx } from '../sim/types';
import type { ToolHint } from '../ui/model';
import { refusal } from './hint';
import type { TilePick, Tool, ToolContext, ToolPointerEvent } from './types';

interface Rect { x0: number; z0: number; x1: number; z1: number }

/** Why a plan removes nothing: a protected road end, an unowned road, or nothing there. */
function emptyReason(plan: BulldozePlan): string {
  if (plan.kept.some((k) => k.reason === 'err.bulldoze.anchored')) return 'err.bulldoze.anchored';
  return plan.kept[0]?.reason ?? 'err.bulldoze.empty';
}

const count = (plan: BulldozePlan) => plan.remove.length + plan.buildings.length;

export class BulldozeTool implements Tool {
  readonly cursor = cursorCss(TOOL_CURSORS.bulldoze);
  private hover: TilePick | null = null;
  /** First corner of the rectangle while the button is held. */
  private start: TilePick | null = null;
  private rect: Rect | null = null;
  private plan: BulldozePlan | null = null;
  private refused: ToolHint | null = null;

  constructor(readonly id: string, private readonly ctx: ToolContext) {}

  get busy(): boolean {
    return this.start !== null;
  }

  get hint(): ToolHint | null {
    if (this.refused) return this.refused;
    const plan = this.plan;
    if (!plan || (!count(plan) && !plan.kept.length && !this.start)) return { textKey: 'hint.bulldoze.pick', ok: true };
    if (!count(plan)) return refusal(emptyReason(plan));
    if (plan.kept.length) return { textKey: 'hint.bulldoze.partial', params: { n: count(plan), k: plan.kept.length }, ok: true };
    return { textKey: 'hint.bulldoze', params: { n: count(plan) }, ok: true };
  }

  onPointer(e: ToolPointerEvent): void {
    switch (e.kind) {
      case 'move':
        if (this.start && (e.buttons & 1) === 0) {
          this.cancel(); // the release was lost: never bulldoze on a guess
          break;
        }
        this.point(e.tile);
        break;
      case 'down':
        if (!e.tile) return;
        this.start = e.tile;
        this.refused = null;
        this.point(e.tile);
        break;
      case 'up':
        if (!this.start) return;
        if (e.tile) this.point(e.tile);
        this.commit();
        break;
      case 'leave':
        this.hover = null;
        if (!this.start) this.rect = this.plan = null;
        break;
      case 'abort':
        if (this.start) this.cancel();
        break;
    }
    this.ctx.changed();
  }

  onWorldChange(): void {
    this.replan(true);
    this.ctx.changed();
  }

  cancel(): void {
    this.start = null;
    this.refused = null;
    this.replan(true);
  }

  drawGhost(g: GhostLayer): void {
    const { rect, plan } = this;
    if (!rect || !plan) return;
    const w = this.ctx.world;
    const ground = (x: number, z: number) => roadSurfaceY(2 * w.height[tileIdx(x, z)]);
    // The rectangle's outline (a single tile when it is one), then the lots and pieces that go.
    for (let x = rect.x0; x <= rect.x1; x++)
      for (let z = rect.z0; z <= rect.z1; z++) {
        if (x !== rect.x0 && x !== rect.x1 && z !== rect.z0 && z !== rect.z1) continue;
        g.addTile(x, z, ground(x, z), count(plan) ? 'remove' : 'fail');
      }
    for (const id of plan.buildings) {
      const b = w.buildings.get(id);
      if (!b) continue;
      for (let z = b.z; z < b.z + b.d; z++) for (let x = b.x; x < b.x + b.w; x++) g.addTile(x, z, ground(x, z), 'remove');
    }
    ghostBulldoze(g, w, plan);
  }

  /** The pointer is over `tile`: the rectangle is start → tile while pressing, else the tile itself. */
  private point(tile: TilePick | null): void {
    if (tile?.x !== this.hover?.x || tile?.z !== this.hover?.z) this.refused = null;
    this.hover = tile ?? (this.start ? this.hover : null);
    this.replan(false);
  }

  private replan(force: boolean): void {
    const a = this.start ?? this.hover, b = this.hover ?? this.start;
    if (!a || !b) {
      this.rect = this.plan = null;
      return;
    }
    const r: Rect = { x0: Math.min(a.x, b.x), z0: Math.min(a.z, b.z), x1: Math.max(a.x, b.x), z1: Math.max(a.z, b.z) };
    const o = this.rect;
    if (!force && o && o.x0 === r.x0 && o.z0 === r.z0 && o.x1 === r.x1 && o.z1 === r.z1) return;
    this.rect = r;
    this.plan = planBulldoze(this.ctx.world, r.x0, r.z0, r.x1, r.z1);
  }

  private commit(): void {
    const { rect, plan } = this;
    this.start = null;
    this.replan(true); // back to the tile under the pointer
    if (!rect || !plan) return;
    if (!count(plan)) return this.refuse(emptyReason(plan));
    this.ctx.send({ t: 'bulldoze', ...rect }).then(
      (r) => (r.ok ? this.ctx.sound(TOOL_SFX.bulldoze) : this.refuse(r.reason)),
      () => this.refuse('err.unexpected'),
    );
  }

  private refuse(reason: string | undefined): void {
    this.refused = refusal(reason);
    this.ctx.sound(TOOL_SFX.denied);
    this.ctx.changed();
  }
}
