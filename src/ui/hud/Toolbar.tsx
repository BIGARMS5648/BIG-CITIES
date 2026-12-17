import { formatMoney, t, type StringKey } from '../../content/i18n';
import { IconButton } from '../kit/IconButton';
import { Panel } from '../kit/Panel';
import { Tooltip } from '../kit/Tooltip';
import { cx } from '../kit/cx';
import type { ActionId } from '../../settings/settings';
import { keyCaps, keyLabel } from '../keys';
import { openModal, toggleDock, useUi } from '../state';

function Util({ icon, label, onClick, pressed, disabled, hint, shortcut }: { icon: string; label: StringKey; onClick: () => void; pressed?: boolean; disabled?: boolean; hint?: StringKey; shortcut?: string }) {
  return (
    <Tooltip title={t(label)} lines={hint ? [t(hint)] : undefined} shortcut={shortcut}>
      <IconButton size="sm" icon={icon} label={t(label)} variant={pressed ? 'primary' : 'secondary'} pressed={pressed} disabled={disabled} onClick={onClick} />
    </Tooltip>
  );
}

/** What the armed tool says about the spot under the cursor, with the key that puts the tool away. */
function ToolHintView() {
  const { game } = useUi();
  const id = game.activeTool.value;
  const hint = game.toolHint.value;
  if (!id) return null;
  const item = game.categories.value.flatMap((c) => c.items).find((i) => i.id === id);
  const cancel = keyCaps(game.settings.value.keys.cancel);
  return (
    <Panel class={cx('hud-hint', hint && !hint.ok && 'is-bad')} data-widget="hint" role="status">
      <div class="hud-hint__row">
        {item && <strong class="hud-hint__tool">{t(item.nameKey)}</strong>}
        {hint && <span class="hud-hint__text">{t(hint.textKey, hint.params)}</span>}
        {hint?.cost != null && hint.cost > 0 && <span class="hud-hint__cost">{formatMoney(hint.cost)}</span>}
        <span class="hud-hint__cancel">
          {cancel.map((c) => (
            <kbd key={c} class="hud-kbd">
              {c}
            </kbd>
          ))}
          {t('hud.hint.cancel')}
        </span>
      </div>
    </Panel>
  );
}

/** The row above the build bar: city tools at the left, the tool hint in the middle, undo/redo/rotate at the right. */
export function Toolbar() {
  const { game, ui } = useUi();
  const keys = game.settings.value.keys;
  const key = (a: ActionId) => keyLabel(keys[a]);
  const active = game.categories.value.flatMap((c) => c.items).find((i) => i.id === game.activeTool.value);
  return (
    <div class="hud-tools">
      <div class="hud-tools__group" role="toolbar" aria-label={t('hud.util.menu')} data-widget="util">
        <Util icon="icons/game/zoom" label="hud.util.info" shortcut={key('infoViews')} disabled={!game.toggleInfoViews} hint={game.toggleInfoViews ? undefined : 'hud.util.infoOff'} onClick={() => game.toggleInfoViews?.()} />
        <Util icon="icons/game-x/coin" label="hud.util.budget" pressed={ui.dock.value === 'budget'} onClick={() => toggleDock(ui, 'budget')} />
        <Util icon="icons/game/trophy" label="hud.util.goals" pressed={ui.dock.value === 'goals'} onClick={() => toggleDock(ui, 'goals')} />
        <Util icon="icons/game/save" label="hud.util.saves" shortcut={key('quickSave')} onClick={() => ((ui.savesMode.value = 'save'), openModal(ui, 'saves'))} />
        <Util icon="icons/game/menu-list" label="hud.util.menu" shortcut={key('cancel')} onClick={() => openModal(ui, 'pause')} />
      </div>
      <div class="hud-tools__hint">
        <ToolHintView />
      </div>
      <div class="hud-tools__group" role="toolbar" aria-label={t('hud.build.undo')} data-widget="edit">
        <Util icon="icons/board/arrow-counterclockwise" label="hud.build.undo" shortcut={key('undo')} disabled={!game.canUndo.value} onClick={() => game.undo()} />
        <Util icon="icons/board/arrow-clockwise" label="hud.build.redo" shortcut={key('redo')} disabled={!game.canRedo.value} onClick={() => game.redo()} />
        <Util icon="icons/board/arrow-rotate" label="hud.build.rotate" shortcut={key('rotate')} disabled={!active?.rotatable} onClick={() => game.rotate()} />
      </div>
    </div>
  );
}
