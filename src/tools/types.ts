// The contract between the tool manager, the tools and the input that drives them.
import type { SfxId } from '../content/sfx';
import type { GhostLayer } from '../render/world/ghosts';
import type { Command, CommandResult } from '../sim/protocol';
import type { World } from '../sim/world';
import type { ToolHint } from '../ui/model';

/** The tile under the pointer: its coordinates and its ground height in road units (q = 2 × level). */
export interface TilePick { x: number; z: number; q: number }

/**
 * One pointer event, already turned into a tile. `down`/`up` are left-button presses (the right and
 * middle buttons belong to the camera). `move` is any movement (also from a camera move under a still
 * pointer); `leave`: the pointer left the view; `abort`: the press was lost (window blur, pointer
 * cancel, capture lost) and must not be committed.
 */
export interface ToolPointerEvent {
  kind: 'down' | 'move' | 'up' | 'leave' | 'abort';
  /** Null when the pointer is not over the map. */
  tile: TilePick | null;
  /** Mouse buttons held (MouseEvent.buttons; bit 0 = left). */
  buttons: number;
  shift: boolean;
}

/** A key press or release while a tool is active (KeyboardEvent.code and modifiers). */
export interface ToolKeyEvent {
  type: 'down' | 'up';
  code: string;
  shift: boolean;
  ctrl: boolean;
  alt: boolean;
  repeat: boolean;
}

/** What a tool may use: the mirror world (read-only), the simulation, money, sounds. */
export interface ToolContext {
  /** The main-thread mirror of the simulation's world. Plans are made on it; never write to it. */
  readonly world: World;
  send(cmd: Command): Promise<CommandResult>;
  /** Money the player may spend now: Infinity in a sandbox game (and while the balance is not known yet). */
  funds(): number;
  sound(id: SfxId): void;
  /** The tool's hint or preview changed: the manager republishes the hint and redraws the ghosts. */
  changed(): void;
}

export interface Tool {
  /** The catalog id that selected it (e.g. 'road.street'). */
  readonly id: string;
  /** CSS cursor over the view while the tool is active. */
  readonly cursor: string;
  /** What the tool says about the spot under the pointer, for the HUD. */
  readonly hint: ToolHint | null;
  /** Whether a drag or a started road is in progress (the first Escape cancels it). */
  readonly busy: boolean;
  onPointer(e: ToolPointerEvent): void;
  /** Returns whether the tool used the key. */
  onKey?(e: ToolKeyEvent): boolean;
  /** The world changed under the tool (a delta reached the mirror): plans are made again. */
  onWorldChange?(): void;
  /** Drops what is in progress (a drag, a started road); the tool stays selected. */
  cancel(): void;
  /** Adds the tool's preview to `g` (the manager clears before and commits after). */
  drawGhost(g: GhostLayer): void;
  /** The tool was put away: no more hints, sounds or commands from late results. */
  dispose?(): void;
}
