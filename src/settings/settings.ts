// Player settings: one localStorage key, every field validated on load. The UI edits them through
// UiGame.updateSettings; the game applies them (audio buses, renderer quality, autosave timer).
import type { Bus } from '../audio/mixer';
import type { Locale } from '../content/i18n';

export type Quality = 'auto' | 'low' | 'medium' | 'high' | 'ultra';
export const QUALITIES: readonly Quality[] = ['auto', 'low', 'medium', 'high', 'ultra'];

export const BUSES: readonly Bus[] = ['master', 'music', 'ambience', 'sfx', 'ui'];

/** Rebindable actions (keyboard shortcuts). Camera keys are fixed and listed in CAMERA_KEYS. */
export type ActionId = 'pause' | 'speed1' | 'speed2' | 'speed3' | 'rotate' | 'bulldoze' | 'cancel' | 'undo' | 'redo' | 'redoAlt' | 'quickSave' | 'infoViews';
export const ACTION_IDS: readonly ActionId[] = ['pause', 'speed1', 'speed2', 'speed3', 'rotate', 'bulldoze', 'cancel', 'undo', 'redo', 'redoAlt', 'quickSave', 'infoViews'];

/**
 * A binding is a physical key (`KeyboardEvent.code`, so it works the same with a Korean IME or another
 * layout), optionally prefixed with modifiers in the fixed order `Ctrl+Shift+Alt+`.
 */
export const DEFAULT_KEYS: Readonly<Record<ActionId, string>> = Object.freeze({
  pause: 'Space',
  speed1: 'Digit1',
  speed2: 'Digit2',
  speed3: 'Digit3',
  rotate: 'KeyR',
  bulldoze: 'KeyB',
  cancel: 'Escape',
  undo: 'Ctrl+KeyZ',
  redo: 'Ctrl+KeyY',
  redoAlt: 'Ctrl+Shift+KeyZ',
  quickSave: 'F5',
  infoViews: 'KeyI',
});

/** Camera keys (read-only, owned by the camera): shown in the controls tab and reserved against rebinding. */
export const CAMERA_KEYS: readonly { id: 'pan' | 'turn' | 'zoom'; keys: readonly string[] }[] = [
  { id: 'pan', keys: ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowLeft', 'ArrowDown', 'ArrowRight'] },
  { id: 'turn', keys: ['KeyQ', 'KeyE'] },
  { id: 'zoom', keys: ['Equal', 'Minus'] },
];

export type RenderScale = 1 | 0.75 | 0.5;
export const RENDER_SCALES: readonly RenderScale[] = [1, 0.75, 0.5];
export const AUTOSAVE_CHOICES: readonly number[] = [0, 5, 10, 15, 30];
export const UI_SCALE_MIN = 0.85;
export const UI_SCALE_MAX = 1.3;

export interface Settings {
  locale: Locale;
  quality: Quality;
  /** Share of the screen resolution the 3D view renders at (the UI stays sharp). Older saves default to 1. */
  renderScale: RenderScale;
  /** 0.85 .. 1.3 */
  uiScale: number;
  /** Slider positions 0..1 per bus. */
  volumes: Record<Bus, number>;
  edgeScroll: boolean;
  /** Minutes between autosaves; 0 turns autosave off. One of AUTOSAVE_CHOICES. */
  autosaveMin: number;
  /** Colour-blind friendly palette for the info views. */
  palette: 'default' | 'cb';
  keys: Record<ActionId, string>;
}

export const DEFAULT_SETTINGS: Readonly<Settings> = Object.freeze({
  locale: 'ko',
  quality: 'auto',
  renderScale: 1,
  uiScale: 1,
  volumes: Object.freeze({ master: 0.8, music: 0.6, ambience: 0.6, sfx: 0.8, ui: 0.7 }),
  edgeScroll: false,
  autosaveMin: 10,
  palette: 'default',
  keys: Object.freeze({ ...DEFAULT_KEYS }),
}) as Readonly<Settings>;

export const SETTINGS_KEY = 'bigcities.settings';

const BINDING = /^(?:Ctrl\+)?(?:Shift\+)?(?:Alt\+)?(?:Key[A-Z]|Digit[0-9]|F(?:[1-9]|1[0-2])|Space|Escape|Enter|Tab|Backspace|Delete|Insert|Home|End|PageUp|PageDown|Arrow(?:Up|Down|Left|Right)|Minus|Equal|BracketLeft|BracketRight|Semicolon|Quote|Comma|Period|Slash|Backslash|Backquote|Numpad[0-9])$/;

/** Keys no action may take: Tab and Enter move and activate focus (any modifiers). */
export const RESERVED_CODES: readonly string[] = ['Tab', 'Enter'];

/** True when `binding` is a camera key or uses a reserved code (Tab, Enter): no action may take it. */
export function isReservedBinding(binding: string): boolean {
  const code = binding.split('+').at(-1) ?? '';
  return RESERVED_CODES.includes(code) || CAMERA_KEYS.some((c) => c.keys.includes(binding));
}

/** True for a string this module accepts as a key binding. */
export function isBinding(v: unknown): v is string {
  return typeof v === 'string' && BINDING.test(v);
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const unit = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1 ? v : d);

/** Rebuilds settings from untrusted data: known fields only, each one checked; anything wrong falls back to that field's default. */
export function sanitizeSettings(raw: unknown): Settings {
  const d = DEFAULT_SETTINGS;
  const r = isObject(raw) ? raw : {};
  const vol = isObject(r.volumes) ? r.volumes : {};
  const keysIn = isObject(r.keys) ? r.keys : {};
  const keys = { ...DEFAULT_KEYS };
  for (const id of ACTION_IDS) if (isBinding(keysIn[id])) keys[id] = keysIn[id] as string;
  // Two actions on one key, or an action on a reserved key: the affected actions go back to their
  // defaults. Repeated until no clash is left (a reset can clash again); as a last resort all keys reset.
  for (let round = 0; ; round++) {
    const clashing = ACTION_IDS.filter((id) => isReservedBinding(keys[id]) || ACTION_IDS.some((o) => o !== id && keys[o] === keys[id]));
    if (clashing.length === 0) break;
    if (round > ACTION_IDS.length) {
      Object.assign(keys, DEFAULT_KEYS);
      break;
    }
    for (const id of clashing) keys[id] = DEFAULT_KEYS[id];
  }
  return {
    locale: r.locale === 'ko' || r.locale === 'en' ? r.locale : d.locale,
    quality: QUALITIES.includes(r.quality as Quality) ? (r.quality as Quality) : d.quality,
    renderScale: RENDER_SCALES.includes(r.renderScale as RenderScale) ? (r.renderScale as RenderScale) : d.renderScale,
    uiScale: typeof r.uiScale === 'number' && r.uiScale >= UI_SCALE_MIN && r.uiScale <= UI_SCALE_MAX ? r.uiScale : d.uiScale,
    volumes: Object.fromEntries(BUSES.map((b) => [b, unit(vol[b], d.volumes[b])])) as Record<Bus, number>,
    edgeScroll: typeof r.edgeScroll === 'boolean' ? r.edgeScroll : d.edgeScroll,
    autosaveMin: AUTOSAVE_CHOICES.includes(r.autosaveMin as number) ? (r.autosaveMin as number) : d.autosaveMin,
    palette: r.palette === 'default' || r.palette === 'cb' ? r.palette : d.palette,
    keys,
  };
}

type Store = Pick<Storage, 'getItem' | 'setItem'>;

/** The browser's storage, or undefined where it is missing or blocked. Exported for tests. */
export function defaultStore(): Store | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined; // storage blocked (private mode, sandboxed frame)
  }
}

/** Reads the stored settings; broken JSON or no storage gives the defaults. */
export function loadSettings(store: Store | undefined = defaultStore()): Settings {
  let raw: unknown;
  try {
    const text = store?.getItem(SETTINGS_KEY);
    raw = text ? JSON.parse(text) : undefined;
  } catch {
    raw = undefined;
  }
  return sanitizeSettings(raw);
}

/** Stores the settings; a blocked or full storage keeps them for this session only. */
export function saveSettings(s: Settings, store: Store | undefined = defaultStore()): void {
  try {
    store?.setItem(SETTINGS_KEY, JSON.stringify(sanitizeSettings(s)));
  } catch {
    // quota or blocked storage: nothing to do, the in-memory settings stay in effect
  }
}
