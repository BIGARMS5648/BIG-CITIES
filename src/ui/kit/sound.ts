import type { UiSfxId } from '../../content/sfx';

type SoundHook = (id: UiSfxId) => void;

let hook: SoundHook | null = null;
let lastHover = 0;
const HOVER_GAP_MS = 80;

/** Wires the kit to the audio engine; pass null to detach. The kit works silently without it. */
export function setUiSoundHook(fn: SoundHook | null): void {
  hook = fn;
}

export function playUi(id: UiSfxId): void {
  hook?.(id);
}

/** Hover sounds are debounced so sweeping the pointer across a row of buttons does not machine-gun. */
export function playHover(now: number = performance.now()): void {
  if (now - lastHover < HOVER_GAP_MS) return;
  lastHover = now;
  hook?.('hover');
}
