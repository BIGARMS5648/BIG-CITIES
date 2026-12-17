// Keyboard shortcuts: turning key events into bindings, looking up actions, rebinding with conflict
// checks, the typing guard and the order in which Esc closes things. Pure except for keyLabel (i18n).
import { t } from '../content/i18n';
import { ACTION_IDS, CAMERA_KEYS, type ActionId } from '../settings/settings';

export interface KeyLike {
  code: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

const MODIFIER_CODES = /^(?:Control|Shift|Alt|Meta|OS)(?:Left|Right)?$|^(?:CapsLock|ContextMenu|Fn)$/;

/** The binding string of a key press (`Ctrl+Shift+KeyZ`), or null for a lone modifier. Cmd counts as Ctrl. */
export function bindingOf(e: KeyLike): string | null {
  if (!e.code || MODIFIER_CODES.test(e.code)) return null;
  return `${e.ctrlKey || e.metaKey ? 'Ctrl+' : ''}${e.shiftKey ? 'Shift+' : ''}${e.altKey ? 'Alt+' : ''}${e.code}`;
}

/** The action bound to `binding`, or null. */
export function actionFor(binding: string | null, keys: Readonly<Record<ActionId, string>>): ActionId | null {
  if (!binding) return null;
  return ACTION_IDS.find((id) => keys[id] === binding) ?? null;
}

export type Conflict = { kind: 'action'; action: ActionId } | { kind: 'camera'; camera: (typeof CAMERA_KEYS)[number]['id'] };

/** What else already uses `binding` if `action` takes it, or null when it is free. */
export function findConflict(keys: Readonly<Record<ActionId, string>>, action: ActionId, binding: string): Conflict | null {
  const cam = CAMERA_KEYS.find((c) => c.keys.includes(binding));
  if (cam) return { kind: 'camera', camera: cam.id };
  const other = ACTION_IDS.find((id) => id !== action && keys[id] === binding);
  return other ? { kind: 'action', action: other } : null;
}

/**
 * The key map after giving `binding` to `action`. When another action holds it, the two swap keys.
 * Camera keys cannot be taken: the map comes back unchanged.
 */
export function rebind(keys: Readonly<Record<ActionId, string>>, action: ActionId, binding: string): Record<ActionId, string> {
  const next = { ...keys };
  const conflict = findConflict(keys, action, binding);
  if (conflict?.kind === 'camera') return next;
  if (conflict) next[conflict.action] = keys[action];
  next[action] = binding;
  return next;
}

/** True while the player is typing (text fields, editable content): shortcuts must not fire. */
export function isTypingTarget(el: EventTarget | null): boolean {
  const node = el as (HTMLElement & { type?: string }) | null;
  if (!node || typeof node.tagName !== 'string') return false;
  const tag = node.tagName.toLowerCase();
  if (tag === 'textarea' || tag === 'select') return true;
  if (tag === 'input') return !['checkbox', 'radio', 'button', 'submit', 'range', 'file'].includes((node.type ?? 'text').toLowerCase());
  return node.isContentEditable === true;
}

export interface LayerState {
  tooltipOpen: boolean;
  modalOpen: boolean;
  dockOpen: boolean;
  toolActive: boolean;
}

export type EscTarget = 'tooltip' | 'modal' | 'dock' | 'tool' | 'pause';

/** What Esc closes, top-most first: tooltip, modal, docked panel, active tool; otherwise it opens the pause menu. */
export function escapeTarget(s: LayerState): EscTarget {
  if (s.tooltipOpen) return 'tooltip';
  if (s.modalOpen) return 'modal';
  if (s.dockOpen) return 'dock';
  if (s.toolActive) return 'tool';
  return 'pause';
}

const NAMED: Record<string, string> = {
  Escape: 'Esc',
  Enter: 'Enter',
  Tab: 'Tab',
  Backspace: 'Backspace',
  Delete: 'Del',
  Insert: 'Ins',
  Home: 'Home',
  End: 'End',
  PageUp: 'PgUp',
  PageDown: 'PgDn',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backslash: '\\',
  Backquote: '`',
};

/** One key of a binding as printed on a keycap: `KeyZ` → `Z`, `Digit1` → `1`, `Space` → the localized word. */
export function keyCapLabel(code: string): string {
  if (code === 'Space') return t('keys.space');
  if (code === 'Ctrl') return t('keys.ctrl');
  if (code === 'Shift' || code === 'Alt') return code;
  const m = /^(?:Key|Digit|Numpad)(.+)$/.exec(code);
  if (m) return m[1];
  return NAMED[code] ?? code;
}

/** A binding split into keycaps, e.g. `Ctrl+Shift+KeyZ` → ['Ctrl', 'Shift', 'Z'] (localized). */
export function keyCaps(binding: string): string[] {
  return binding.split('+').map(keyCapLabel);
}

/** A binding as one short string for tooltips: `Ctrl+Z`. */
export function keyLabel(binding: string): string {
  return keyCaps(binding).join('+');
}
