// UI-only state (what is open, which build category shows) and the bridge from UI actions to toasts.
// One instance per mount, shared through context; the game state itself lives behind UiGame.
import { computed, signal, type Signal } from '@preact/signals';
import { createContext } from 'preact';
import { useContext } from 'preact/hooks';
import { t, type StringKey } from '../content/i18n';
import { toast, type ToastLevel } from './kit/Toast';
import type { SpeedIndex } from '../sim/protocol';
import type { UiGame } from './model';
import { effectiveUiScale } from './view';
import type { BudgetSection } from './panels/Budget';
import type { SettingsTab } from './panels/Settings';

/** Panels docked at the left edge (one at a time). The right edge holds the inspector or the feed. */
export type DockId = 'budget' | 'goals';
export type ModalId = 'pause' | 'saves' | 'settings' | 'credits';
export type MenuScreen = 'main' | 'newgame';

export interface UiState {
  dock: Signal<DockId | null>;
  /** Open dialogs, bottom first; only the top one is shown. */
  modals: Signal<readonly ModalId[]>;
  category: Signal<string>;
  savesMode: Signal<'save' | 'load'>;
  menuScreen: Signal<MenuScreen>;
  /** Last section shown in the budget and the settings (kept between openings). */
  budgetSection: Signal<BudgetSection>;
  settingsTab: Signal<SettingsTab>;
  /** Speed to return to when unpausing. */
  resumeSpeed: Signal<SpeedIndex>;
  /** The pause menu stopped the clock (it was running when the menu opened), so leaving it resumes. */
  pausedByMenu: Signal<boolean>;
  topModal: { readonly value: ModalId | null };
  /** Window size in CSS pixels, kept current by mountUI. */
  viewport: Signal<{ w: number; h: number }>;
}

export function createUiState(): UiState {
  const modals = signal<readonly ModalId[]>([]);
  return {
    dock: signal(null),
    modals,
    category: signal('roads'),
    savesMode: signal('save'),
    menuScreen: signal('main'),
    budgetSection: signal('overview'),
    settingsTab: signal('graphics'),
    resumeSpeed: signal(1),
    pausedByMenu: signal(false),
    topModal: computed(() => modals.value[modals.value.length - 1] ?? null),
    viewport: signal({ w: typeof window === 'undefined' ? 1280 : window.innerWidth, h: typeof window === 'undefined' ? 720 : window.innerHeight }),
  };
}

export function openModal(ui: UiState, id: ModalId): void {
  if (ui.modals.value[ui.modals.value.length - 1] !== id) ui.modals.value = [...ui.modals.value.filter((m) => m !== id), id];
}

export function closeModal(ui: UiState): void {
  ui.modals.value = ui.modals.value.slice(0, -1);
}

export function toggleDock(ui: UiState, id: DockId): void {
  ui.dock.value = ui.dock.value === id ? null : id;
}

/** Pauses (remembering the speed) or resumes. */
export function togglePause(game: UiGame, ui: UiState): void {
  const speed = game.stats.value.speed as SpeedIndex;
  if (speed === 0) game.setSpeed(ui.resumeSpeed.value || 1);
  else {
    ui.resumeSpeed.value = speed;
    game.setSpeed(0);
  }
}

/** The pause menu opened: stop the clock if it runs, remembering that the menu stopped it. */
export function pauseForMenu(game: UiGame, ui: UiState): void {
  const speed = game.stats.value.speed as SpeedIndex;
  if (speed > 0) {
    ui.resumeSpeed.value = speed;
    ui.pausedByMenu.value = true;
    game.setSpeed(0);
  }
}

/** Leaving the pause menu: restart the clock only if the menu stopped it (a manual pause stays). */
export function resumeFromMenu(game: UiGame, ui: UiState): void {
  if (ui.pausedByMenu.value && game.paused.value) game.setSpeed(ui.resumeSpeed.value || 1);
  ui.pausedByMenu.value = false;
}

/** A short message about the result of something the player did. */
export function say(key: StringKey, level: ToastLevel = 'info', params?: Record<string, string | number>): void {
  toast(t(key, params), { level });
}

export interface UiContextValue { game: UiGame; ui: UiState }
export const UiContext = createContext<UiContextValue | null>(null);

export function useUi(): UiContextValue {
  const v = useContext(UiContext);
  if (!v) throw new Error('useUi outside mountUI');
  return v;
}

/** The UI size in use (the setting, shrunk to fit a small window; see effectiveUiScale). */
export function useUiScale(): number {
  const { game, ui } = useUi();
  return effectiveUiScale(game.settings.value.uiScale, ui.viewport.value.w, ui.viewport.value.h);
}

/** UiGame methods that return a promise: their callers catch rejections and pick the message. */
const ASYNC_METHODS = new Set<string>(['takeLoan', 'repayLoan', 'listSaves', 'save', 'load', 'deleteSave', 'exportSave', 'importSave', 'quickSave', 'mapPreview']);

/**
 * The game as the UI calls it: a method that throws shows an error toast instead of escaping an event
 * handler (a promise-returning one rejects instead, for its caller to report). Signals pass through.
 */
export function guardGame(game: UiGame): UiGame {
  const cache = new Map<PropertyKey, unknown>();
  return new Proxy(game, {
    get(target, prop, receiver) {
      const v: unknown = Reflect.get(target, prop, receiver);
      if (typeof v !== 'function') return v;
      if (!cache.has(prop)) {
        const fn = v as (...a: unknown[]) => unknown;
        cache.set(prop, (...args: unknown[]) => {
          try {
            return fn.apply(target, args);
          } catch (e) {
            if (ASYNC_METHODS.has(String(prop))) return Promise.reject(e);
            say('err.unexpected', 'bad');
            return undefined;
          }
        });
      }
      return cache.get(prop);
    },
  });
}
