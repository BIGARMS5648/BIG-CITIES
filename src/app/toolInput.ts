// Mouse and keyboard input for the tools: canvas pointer events become ToolPointerEvents on the tile
// under the cursor (renderer.pickTile), keys go to `tools.key`. The camera keeps the right and middle
// buttons (cameraControls.ts); a tool gets the left button, and a right click that does not move
// cancels what the tool is doing.
//   left press / drag / release   down, move, up (the canvas captures the pointer while pressed)
//   right click (< slop, no move) cancel     right press during a left drag   cancel at once
//   pointercancel, lost capture, window blur during a press                   abort
// The pointer stays where it is while the camera moves: `refresh()` (once a frame) re-picks the tile
// under it and tells the tool when that changed.
import { TOOL_INPUT } from '../content/tools';
import type { TilePick, ToolKeyEvent, ToolPointerEvent } from '../tools/types';
import { isTypingTarget } from '../ui/keys';

/** What the input talks to (a ToolManager). */
export interface ToolInputTarget {
  /** The active tool's id; null = no tool (the pointer is not picked then). */
  readonly active: { readonly value: string | null };
  pointer(e: ToolPointerEvent): void;
  key(e: ToolKeyEvent): boolean;
  cancel(): boolean;
}

export interface ToolInputOptions {
  /** The tile under a client position (renderer.pickTile). */
  pick(clientX: number, clientY: number): TilePick | null;
}

export interface ToolInput {
  /** Once a frame: re-picks the tile under the resting pointer (the camera may have moved). */
  refresh(): void;
  /** Removes every listener. */
  dispose(): void;
}

const LEFT = 0, RIGHT = 2;
const LEFT_BIT = 1, RIGHT_BIT = 2;

const sameTile = (a: TilePick | null, b: TilePick | null) =>
  a === b || (a !== null && b !== null && a.x === b.x && a.z === b.z && a.q === b.q);

export function attachToolInput(canvas: HTMLCanvasElement, tools: ToolInputTarget, opts: ToolInputOptions): ToolInput {
  const win = canvas.ownerDocument.defaultView ?? window;
  /** The pointer over the canvas (null when it left), with the buttons and Shift last seen. */
  let pointer: { x: number; y: number; buttons: number; shift: boolean } | null = null;
  /** The tile the tool was last told about. */
  let told: TilePick | null = null;
  /** The pointer id of the left press the tool is getting, or null. */
  let pressing: number | null = null;
  /** A right press that may become a cancelling click (until it moves past the slop). */
  let right: { x: number; y: number; moved: boolean } | null = null;

  const deliver = (kind: 'down' | 'move' | 'up', e: PointerEvent) => {
    pointer = { x: e.clientX, y: e.clientY, buttons: e.buttons, shift: e.shiftKey };
    if (tools.active.value === null) return;
    told = opts.pick(e.clientX, e.clientY);
    tools.pointer({ kind, tile: told, buttons: e.buttons, shift: e.shiftKey });
  };
  const abort = () => {
    pressing = null;
    tools.pointer({ kind: 'abort', tile: null, buttons: 0, shift: false });
  };
  const rightPress = (e: PointerEvent) => {
    if (pressing !== null) {
      // Right button during a left drag: the drag is cancelled now, before the left release could commit it.
      tools.cancel();
      right = null;
    } else right = { x: e.clientX, y: e.clientY, moved: false };
  };
  const rightRelease = (e: PointerEvent) => {
    if (right && !right.moved && Math.hypot(e.clientX - right.x, e.clientY - right.y) <= TOOL_INPUT.clickSlopPx) tools.cancel();
    right = null;
  };

  const onDown = (e: PointerEvent) => {
    if (e.button === RIGHT) return rightPress(e);
    if (e.button !== LEFT || tools.active.value === null) return;
    e.preventDefault();
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      // The pointer is already gone: the press still counts, and its release is checked on the next move.
    }
    pressing = e.pointerId;
    deliver('down', e);
  };
  const onMove = (e: PointerEvent) => {
    // A second button pressed or released during a press arrives as a move (a chord), not as down/up.
    if (e.button === RIGHT) {
      if (e.buttons & RIGHT_BIT) rightPress(e);
      else rightRelease(e);
    } else if (e.button === LEFT && pressing !== null && !(e.buttons & LEFT_BIT)) {
      pressing = null;
      deliver('up', e);
      return;
    }
    if (right && !right.moved && Math.hypot(e.clientX - right.x, e.clientY - right.y) > TOOL_INPUT.clickSlopPx) right.moved = true;
    deliver('move', e);
  };
  const onUp = (e: PointerEvent) => {
    if (e.button === RIGHT) return rightRelease(e);
    if (e.button !== LEFT || pressing !== e.pointerId) return;
    pressing = null;
    deliver('up', e);
  };
  const onLost = (e: PointerEvent) => {
    if (pressing !== null && e.pointerId === pressing) abort();
  };
  const onLeave = () => {
    pointer = null;
    if (pressing !== null || told === null) return;
    told = null;
    tools.pointer({ kind: 'leave', tile: null, buttons: 0, shift: false });
  };
  const onBlur = () => {
    right = null;
    if (pressing !== null) abort();
  };
  const onKey = (e: KeyboardEvent) => {
    if (pointer) pointer.shift = e.shiftKey; // what the next refresh tells the tool
    if (e.defaultPrevented || isTypingTarget(e.target)) return;
    const used = tools.key({
      type: e.type === 'keyup' ? 'up' : 'down',
      code: e.code,
      shift: e.shiftKey,
      ctrl: e.ctrlKey || e.metaKey,
      alt: e.altKey,
      repeat: e.repeat,
    });
    if (used) e.preventDefault();
  };

  const listeners: Array<[EventTarget, string, (e: never) => void]> = [
    [canvas, 'pointerdown', onDown],
    [canvas, 'pointermove', onMove],
    [canvas, 'pointerup', onUp],
    [canvas, 'pointercancel', onLost],
    [canvas, 'lostpointercapture', onLost],
    [canvas, 'pointerleave', onLeave],
    [win, 'blur', onBlur],
    [win, 'keydown', onKey],
    [win, 'keyup', onKey],
  ];
  for (const [target, type, fn] of listeners) target.addEventListener(type, fn as EventListener);

  return {
    refresh() {
      if (tools.active.value === null) {
        told = null;
        return;
      }
      if (!pointer) return;
      const tile = opts.pick(pointer.x, pointer.y);
      if (sameTile(tile, told)) return;
      told = tile;
      tools.pointer({ kind: 'move', tile, buttons: pointer.buttons, shift: pointer.shift });
    },
    dispose() {
      for (const [target, type, fn] of listeners) target.removeEventListener(type, fn as EventListener);
      pointer = null;
      pressing = null;
      right = null;
    },
  };
}
