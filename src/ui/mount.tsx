// Mounts the whole UI (menus, loading, HUD, dialogs) over the game view and wires the keyboard.
import { effect } from '@preact/signals';
import { render } from 'preact';
import { locale, setLocale } from '../content/i18n';
import { ToastHost } from './kit/Toast';
import { Hud } from './hud/Hud';
import { bindingOf, decideKey, escapeTarget, isTypingTarget } from './keys';
import type { UiGame } from './model';
import { saveErrorKey } from './view';
import { CreditsModal } from './panels/Credits';
import { SaveLoadModal } from './panels/SaveLoad';
import { SettingsModal } from './panels/Settings';
import { Fatal } from './screens/Fatal';
import { Loading } from './screens/Loading';
import { MainMenu } from './screens/MainMenu';
import { NewGame } from './screens/NewGame';
import { PauseMenu } from './screens/PauseMenu';
import { closeModal, createUiState, openModal, say, togglePause, UiContext, useUi, type UiState } from './state';
import { setThumbAtlas, type ThumbAtlas } from './hud/Thumb';
import './kit/kit.css';
import './hud.css';
import './hud/hud-bars.css';
import './panels/docks.css';
import './panels/dialogs.css';
import './screens/screens.css';

function App() {
  const { game, ui } = useUi();
  const phase = game.phase.value;
  const top = phase === 'fatal' ? null : ui.topModal.value;
  const close = () => closeModal(ui);
  return (
    <div class="hud-app">
      {phase === 'menu' ? ui.menuScreen.value === 'newgame' ? <NewGame /> : <MainMenu /> : phase === 'loading' ? <Loading /> : phase === 'fatal' ? <Fatal /> : <Hud />}
      {top === 'pause' && <PauseMenu onClose={close} />}
      {top === 'saves' && <SaveLoadModal onClose={close} />}
      {top === 'settings' && <SettingsModal onClose={close} />}
      {top === 'credits' && <CreditsModal onClose={close} />}
      <div class="hud-toasts">
        <ToastHost />
      </div>
    </div>
  );
}

/** Closes the top-most open thing, or opens the pause menu when nothing is open. */
function escape(game: UiGame, ui: UiState): void {
  const target = escapeTarget({
    tooltipOpen: document.querySelector('[role=tooltip]') !== null,
    modalOpen: ui.modals.value.length > 0,
    dockOpen: ui.dock.value !== null || game.inspect.value !== null,
    toolActive: game.activeTool.value !== null,
  });
  if (target === 'tooltip') return; // the tooltip closes itself on Esc
  if (target === 'modal') {
    if (ui.topModal.value === 'pause' && game.paused.value) game.setSpeed(ui.resumeSpeed.value || 1);
    closeModal(ui);
  } else if (target === 'dock') {
    if (game.inspect.value) game.closeInspect();
    else ui.dock.value = null;
  } else if (target === 'tool') game.selectTool(null);
  else openModal(ui, 'pause');
}

function onShortcut(e: KeyboardEvent, game: UiGame, ui: UiState): void {
  if (e.defaultPrevented) return;
  const dialog = document.querySelector('.bc-modal [role=dialog]');
  const target = e.target instanceof Element ? e.target : null;
  const d = decideKey(bindingOf(e), game.settings.value.keys, {
    playing: game.phase.value === 'playing',
    typing: isTypingTarget(e.target),
    dialogOpen: ui.modals.value.length > 0,
    onDialogControl: !!(dialog && target && dialog.contains(target) && target.matches('button, a[href], [role=tab], [role=switch], [role=slider], summary')),
    repeat: e.repeat,
  });
  if (d.preventDefault) e.preventDefault();
  const action = d.run;
  if (!action) return;
  if (action === 'cancel') return escape(game, ui);
  switch (action) {
    case 'pause':
      return togglePause(game, ui);
    case 'speed1':
    case 'speed2':
    case 'speed3':
      return game.setSpeed(action === 'speed1' ? 1 : action === 'speed2' ? 2 : 3);
    case 'rotate':
      return game.rotate();
    case 'bulldoze':
      return game.selectTool(game.activeTool.value === 'bulldoze' ? null : 'bulldoze');
    case 'undo':
      return game.canUndo.value ? game.undo() : undefined;
    case 'redo':
    case 'redoAlt':
      return game.canRedo.value ? game.redo() : undefined;
    case 'quickSave':
      void game.quickSave().then(() => say('save.quick', 'good'), (err: unknown) => say(saveErrorKey(err), 'bad'));
      return;
    case 'infoViews':
      return game.toggleInfoViews?.();
  }
}

export interface MountOptions {
  setup?: (ui: UiState) => void;
  thumbs?: ThumbAtlas | null;
}

/**
 * Renders the UI for `game` into `root` and listens for shortcuts. Applies the UI-side settings
 * (language, UI size); everything else in the settings is the game's to apply.
 * Options: `setup` may adjust the fresh UI state first (the dev page opens panels with it);
 * `thumbs` is the build-menu thumbnail atlas, when the asset index declares one (none: icons).
 */
export function mountUI(root: HTMLElement, game: UiGame, opts: MountOptions = {}): () => void {
  const ui = createUiState();
  opts.setup?.(ui);
  setThumbAtlas(opts.thumbs ?? null);
  const stopSettings = effect(() => {
    const s = game.settings.value;
    if (locale.peek() !== s.locale) setLocale(s.locale);
    document.documentElement.style.setProperty('--ui-scale', String(s.uiScale));
  });
  const stopPhase = effect(() => {
    if (game.phase.value !== 'menu') ui.menuScreen.value = 'main';
  });
  const onKey = (e: KeyboardEvent) => onShortcut(e, game, ui);
  window.addEventListener('keydown', onKey);
  render(
    <UiContext.Provider value={{ game, ui }}>
      <App />
    </UiContext.Provider>,
    root,
  );
  return () => {
    window.removeEventListener('keydown', onKey);
    stopSettings();
    stopPhase();
    render(null, root);
  };
}
