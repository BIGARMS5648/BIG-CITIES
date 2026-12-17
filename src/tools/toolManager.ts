// The active build tool: selects tools by their catalog id, routes pointer and key input to it,
// publishes its hint for the HUD and draws its preview into the GhostLayer (at most once a frame).
//
// Escape (TOOL_KEYS.cancel, fresh presses only, not a held key's repeats): the first press cancels
// what the tool is doing (a drag, a started road), the next one puts the tool away. A right click
// cancels only (see input.ts). Both play TOOL_SFX.close when they do something.
import { signal, type ReadonlySignal } from '@preact/signals';
import type { SfxId } from '../content/sfx';
import { BULLDOZE_TOOL_ID, CONTROL_TOOL_ID, ROAD_TOOL_TYPES, ROUNDABOUT_TOOL_ID, TOOL_KEYS, TOOL_SFX } from '../content/tools';
import type { GhostLayer } from '../render/world/ghosts';
import type { Command, CommandResult } from '../sim/protocol';
import type { World } from '../sim/world';
import type { ToolHint } from '../ui/model';
import { BulldozeTool } from './bulldozeTool';
import { ControlTool } from './controlTool';
import { sameHint } from './hint';
import { RoadTool } from './roadTool';
import { RoundaboutTool } from './roundaboutTool';
import type { Tool, ToolContext, ToolKeyEvent, ToolPointerEvent } from './types';

export type ToolFactory = (ctx: ToolContext) => Tool;

/** The tools of the build menu by catalog id. */
export function defaultTools(): Record<string, ToolFactory> {
  const out: Record<string, ToolFactory> = {};
  for (const [id, type] of Object.entries(ROAD_TOOL_TYPES)) out[id] = (ctx) => new RoadTool(id, type, ctx);
  out[ROUNDABOUT_TOOL_ID] = (ctx) => new RoundaboutTool(ROUNDABOUT_TOOL_ID, ctx);
  out[CONTROL_TOOL_ID] = (ctx) => new ControlTool(CONTROL_TOOL_ID, ctx);
  out[BULLDOZE_TOOL_ID] = (ctx) => new BulldozeTool(BULLDOZE_TOOL_ID, ctx);
  return out;
}

export interface ToolManagerOptions {
  /** The mirror world (read-only). */
  world: World;
  ghosts: GhostLayer;
  send(cmd: Command): Promise<CommandResult>;
  /** Money the player may spend: Infinity in a sandbox game. */
  funds(): number;
  sound(id: SfxId): void;
  /** Sets the view's CSS cursor ('' = the default). */
  setCursor(css: string): void;
  /** Tools by id (default: defaultTools()). */
  tools?: Record<string, ToolFactory>;
}

export class ToolManager {
  private readonly activeId = signal<string | null>(null);
  private readonly hintValue = signal<ToolHint | null>(null);
  private readonly factories: Record<string, ToolFactory>;
  private tool: Tool | null = null;
  private dirty = false;
  private disposed = false;

  constructor(private readonly opts: ToolManagerOptions) {
    this.factories = opts.tools ?? defaultTools();
  }

  /** Id of the active tool, or null. */
  get active(): ReadonlySignal<string | null> {
    return this.activeId;
  }

  /** What the active tool says about the spot under the pointer (null without a tool). */
  get hint(): ReadonlySignal<ToolHint | null> {
    return this.hintValue;
  }

  /** Tool ids select() accepts. */
  ids(): string[] {
    return Object.keys(this.factories);
  }

  has(id: string): boolean {
    return Object.hasOwn(this.factories, id);
  }

  /** Selects the tool of a build-menu id (null: no tool). Throws on an id no tool answers to. Selecting the active id again keeps it. */
  select(id: string | null): void {
    if (id === null) return this.set(null);
    if (!this.has(id)) throw new Error(`ToolManager: unknown tool "${id}" (known: ${this.ids().join(', ')})`);
    if (this.tool?.id === id) return;
    let tool: Tool | null = null;
    const ctx: ToolContext = {
      world: this.opts.world,
      send: (cmd) => this.opts.send(cmd),
      funds: () => this.opts.funds(),
      sound: (s) => this.opts.sound(s),
      // A tool that was put away (a late command result) no longer speaks for the view.
      changed: () => {
        if (tool !== null && this.tool === tool) this.changed();
      },
    };
    tool = this.factories[id](ctx);
    this.set(tool);
  }

  /** Makes `tool` the active tool (null: none); the previous one is cancelled and put away. */
  set(tool: Tool | null): void {
    if (this.disposed && tool) throw new Error('ToolManager: disposed');
    const old = this.tool;
    if (old === tool) return;
    this.tool = tool;
    if (old) {
      old.cancel();
      old.dispose?.();
    }
    this.activeId.value = tool?.id ?? null;
    this.opts.setCursor(tool?.cursor ?? '');
    this.changed();
  }

  pointer(e: ToolPointerEvent): void {
    this.tool?.onPointer(e);
  }

  /** A key press or release; returns whether the tools used it (the caller then prevents its default). */
  key(e: ToolKeyEvent): boolean {
    if (!this.tool) return false;
    if (e.code === TOOL_KEYS.cancel) return e.type === 'down' && !e.repeat ? this.back() : false;
    return this.tool.onKey?.(e) ?? false;
  }

  /** Cancels what the active tool is doing (a right click); returns whether there was anything. */
  cancel(): boolean {
    if (!this.tool?.busy) return false;
    this.tool.cancel();
    this.opts.sound(TOOL_SFX.close);
    this.changed();
    return true;
  }

  /** Escape: cancels what the tool is doing, or else puts the tool away. False when there is no tool. */
  back(): boolean {
    if (!this.tool) return false;
    if (!this.cancel()) {
      this.set(null);
      this.opts.sound(TOOL_SFX.close);
    }
    return true;
  }

  /** The mirror world changed (call after each delta). */
  worldChanged(): void {
    this.tool?.onWorldChange?.();
  }

  /** Per frame: redraws the preview if the tool changed it since the last frame. */
  update(): void {
    if (!this.dirty || this.disposed) return;
    this.dirty = false;
    const g = this.opts.ghosts;
    g.clear();
    this.tool?.drawGhost(g);
    g.commit();
  }

  dispose(): void {
    if (this.disposed) return;
    this.set(null);
    this.update();
    this.disposed = true;
  }

  private changed(): void {
    const hint = this.tool?.hint ?? null;
    if (!sameHint(this.hintValue.peek(), hint)) this.hintValue.value = hint;
    this.dirty = true;
  }
}
