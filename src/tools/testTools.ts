// Test support for the tools: a real Sim on a hand-made world (the tools' mirror is the Sim's own
// world, so a command's change is visible at once), a ToolManager with a GhostLayer of fake models,
// and pointer/key event helpers. Not used by the game.
import type { SfxId } from '../content/sfx';
import { GhostLayer } from '../render/world/ghosts';
import { fakeAssets } from '../render/world/testAssets';
import type { Command } from '../sim/protocol';
import { Rng } from '../sim/rng';
import type { TestMap } from '../sim/roads/testWorld';
import { Sim } from '../sim/sim';
import { ToolManager } from './toolManager';
import type { TilePick, ToolKeyEvent, ToolPointerEvent } from './types';

export interface ToolRig {
  sim: Sim;
  tools: ToolManager;
  ghosts: GhostLayer;
  /** Commands that reached the simulation, in order. */
  sent: Command[];
  /** Sounds played, in order. */
  sounds: SfxId[];
  /** Lets every pending command result arrive. */
  settle(): Promise<void>;
  /** A tile of the map by map-local coordinates (ground q from the world). */
  at(x: number, z: number): TilePick;
}

/**
 * `money` = the Sim's balance (Infinity = a sandbox game). `funds` replaces what the tools believe the
 * balance is (default: the Sim's own), e.g. stale stats.
 */
export function toolRig(m: TestMap, opts: { money?: number; funds?: () => number } = {}): ToolRig {
  const money = opts.money ?? 70_000;
  const sandbox = money === Infinity;
  const sim = new Sim({ seed: 1, preset: 'plains', sandbox }, { world: m.w, tick: 0, rng: new Rng(1), speed: 0, money: sandbox ? 0 : money });
  const sent: Command[] = [];
  const sounds: SfxId[] = [];
  const ghosts = new GhostLayer(fakeAssets());
  const tools = new ToolManager({
    world: m.w,
    ghosts,
    send: async (cmd: Command) => {
      sent.push(cmd);
      const result = sim.apply(cmd);
      // As in the game: the mirror's delta arrives before the result.
      if (sim.takeDelta()) tools.worldChanged();
      return result;
    },
    funds: opts.funds ?? (() => (sandbox ? Infinity : sim.money)),
    sound: (id) => sounds.push(id),
    setCursor: () => {},
  });
  const at = (x: number, z: number): TilePick => {
    const idx = m.idx(x, z);
    return { x: m.x0 + x, z: m.z0 + z, q: 2 * m.w.height[idx] };
  };
  return { sim, tools, ghosts, sent, sounds, settle: () => new Promise((r) => setTimeout(r, 0)), at };
}

export const down = (tile: TilePick | null, shift = false): ToolPointerEvent => ({ kind: 'down', tile, buttons: 1, shift });
export const drag = (tile: TilePick | null, shift = false): ToolPointerEvent => ({ kind: 'move', tile, buttons: 1, shift });
export const hover = (tile: TilePick | null, shift = false): ToolPointerEvent => ({ kind: 'move', tile, buttons: 0, shift });
export const up = (tile: TilePick | null): ToolPointerEvent => ({ kind: 'up', tile, buttons: 0, shift: false });
export const abort: ToolPointerEvent = { kind: 'abort', tile: null, buttons: 0, shift: false };
export const leave: ToolPointerEvent = { kind: 'leave', tile: null, buttons: 0, shift: false };
export const keyDown = (code: string, shift = false): ToolKeyEvent => ({ type: 'down', code, shift, ctrl: false, alt: false, repeat: false });
export const keyUp = (code: string): ToolKeyEvent => ({ type: 'up', code, shift: false, ctrl: false, alt: false, repeat: false });
