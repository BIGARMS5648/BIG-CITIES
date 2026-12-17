// UI-only state (what is open, which build category shows) and the bridge from UI actions to toasts.
// One instance per mount, shared through context; the game state itself lives behind UiGame.
import { computed, signal, type Signal } from '@preact/signals';
import { createContext } from 'preact';
import { useContext } from 'preact/hooks';
import { t, type StringKey } from '../content/i18n';
import { toast, type ToastLevel } from './kit/Toast';
import type { SpeedIndex } from '../sim/protocol';
import type { UiGame } from './model';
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
  topModal: { readonly value: ModalId | null };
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
    topModal: computed(() => modals.value[modals.value.length - 1] ?? null),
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
