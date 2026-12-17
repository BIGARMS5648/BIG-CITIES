// The junction-control tool: hovering a junction previews its next control (only the furniture that
// changes: the posts that go up, and in the remove tint those that come down) and says what a click
// does; a click sends `road.setControl` with the next state of the cycle
// none → traffic lights → stop signs on the north–south road → on the east–west road → none.
import { TOOL_CURSORS, TOOL_SFX, cursorCss } from '../content/tools';
import type { StringKey } from '../content/i18n';
import type { GhostLayer } from '../render/world/ghosts';
import { controlPlacements, roadSurfaceY } from '../render/world/roadPlacements';
import { forEachRoadAt, roundaboutCentreOf } from '../sim/roads/network';
import { ringQ, sideCount } from '../sim/roads/pieces';
import { Ctrl, roadKey, tileIdx, type RoadPiece, type TileIndex } from '../sim/types';
import type { World } from '../sim/world';
import type { ToolHint } from '../ui/model';
import { refusal } from './hint';
import type { TilePick, Tool, ToolContext, ToolPointerEvent } from './types';

/** The control a click sets next. */
export const nextControl = (c: Ctrl): Ctrl => ((c + 1) % 4) as Ctrl;

const NEXT_HINT: Record<Ctrl, StringKey> = {
  [Ctrl.None]: 'hint.control.none',
  [Ctrl.Signal]: 'hint.control.signal',
  [Ctrl.StopNS]: 'hint.control.stopNS',
  [Ctrl.StopEW]: 'hint.control.stopEW',
};

export interface ControlTarget {
  key: number;
  piece: RoadPiece;
  /** Why `road.setControl` would refuse it (the command's own order of checks), or undefined. */
  reason?: string;
}

/**
 * The piece at tile `idx` a click would change: the one at the ground's q (`q`), else the lowest
 * piece there; null when the tile holds no road. Its `reason` mirrors the checks of the simulation's
 * `road.setControl` (roads/commands.ts setControlCommand; a test keeps them equal).
 */
export function controlTarget(w: World, idx: TileIndex, q: number): ControlTarget | null {
  let key = roadKey(idx, q);
  if (!w.roads.has(key)) {
    key = -1;
    forEachRoadAt(w, idx, (_p, k) => {
      if (key === -1) key = k;
    });
    if (key === -1) return null;
  }
  const piece = w.roads.get(key)!;
  let reason: string | undefined;
  const centre = roundaboutCentreOf(w, piece.idx);
  if (!w.isOwned(piece.idx)) reason = 'err.road.unowned';
  else if (centre >= 0 && piece.q === ringQ(w, centre)) reason = 'err.road.roundabout';
  else if (piece.ramp !== 0 || sideCount(piece.conn) < 3) reason = 'err.road.notJunction';
  return { key, piece, ...(reason ? { reason } : {}) };
}

export class ControlTool implements Tool {
  readonly cursor = cursorCss(TOOL_CURSORS.control);
  private hover: TilePick | null = null;
  private target: ControlTarget | null = null;
  private pressing = false;
  private refused: ToolHint | null = null;

  constructor(readonly id: string, private readonly ctx: ToolContext) {}

  /** The button is down on a tile: a right click or Escape drops the click before its release. */
  get busy(): boolean {
    return this.pressing;
  }

  get hint(): ToolHint | null {
    if (this.refused) return this.refused;
    const t = this.target;
    if (!t) return { textKey: 'hint.pickJunction', ok: true };
    if (t.reason) return refusal(t.reason);
    return { textKey: NEXT_HINT[nextControl(t.piece.ctrl)], ok: true };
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
    this.target = this.hover ? controlTarget(this.ctx.world, tileIdx(this.hover.x, this.hover.z), this.hover.q) : null;
    this.ctx.changed();
  }

  cancel(): void {
    this.pressing = false;
  }

  drawGhost(g: GhostLayer): void {
    const h = this.hover;
    if (!h) return;
    const t = this.target;
    if (!t || t.reason) {
      g.addTile(h.x, h.z, roadSurfaceY(t ? t.piece.q : h.q), t ? 'fail' : 'ok');
      return;
    }
    // Just the furniture a click changes, over the real junction: what comes down, what goes up.
    for (const p of controlPlacements(t.piece)) g.add(p, 'remove');
    for (const p of controlPlacements({ ...t.piece, ctrl: nextControl(t.piece.ctrl) })) g.add(p, 'ok');
  }

  private point(tile: TilePick | null): void {
    if (tile?.x === this.hover?.x && tile?.z === this.hover?.z) return;
    this.hover = tile;
    this.refused = null;
    this.target = tile ? controlTarget(this.ctx.world, tileIdx(tile.x, tile.z), tile.q) : null;
  }

  private click(): void {
    const t = this.target;
    if (!t || t.reason) return this.refuse(t?.reason ?? 'err.road.notFound');
    this.ctx.send({ t: 'road.setControl', key: t.key, ctrl: nextControl(t.piece.ctrl) }).then(
      (r) => (r.ok ? this.ctx.sound(TOOL_SFX.place) : this.refuse(r.reason)),
      () => this.refuse('err.unexpected'),
    );
  }

  private refuse(reason: string | undefined): void {
    this.refused = refusal(reason);
    this.ctx.sound(TOOL_SFX.denied);
    this.ctx.changed();
  }
}
