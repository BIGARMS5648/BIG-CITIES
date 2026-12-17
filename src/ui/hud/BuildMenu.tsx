import { t } from '../../content/i18n';
import { Tabs } from '../kit/Tabs';
import { Tooltip } from '../kit/Tooltip';
import { cx } from '../kit/cx';
import { playHover, playUi } from '../kit/sound';
import { keyLabel } from '../keys';
import type { BuildItem } from '../model';
import { useUi } from '../state';
import { costLabel, upkeepLabel } from '../view';
import { Icon } from './Icon';
import { Thumb } from './Thumb';

function ItemCard({ item, active, onPick, shortcut }: { item: BuildItem; active: boolean; onPick: () => void; shortcut?: string }) {
  const locked = item.locked;
  const name = t(item.nameKey);
  const upkeep = upkeepLabel(item);
  return (
    <Tooltip
      title={name}
      lines={[...(item.descKey ? [t(item.descKey)] : []), ...(upkeep ? [upkeep] : []), ...(locked ? [t('build.locked', { n: locked.milestone })] : [])]}
      cost={locked ? undefined : costLabel(item)}
      shortcut={shortcut}
    >
      <button
        type="button"
        class={cx('hud-item', active && 'is-active', locked && 'is-locked')}
        aria-pressed={active}
        aria-disabled={locked ? true : undefined}
        data-tool={item.id}
        onPointerEnter={(e) => {
          if (e.pointerType === 'mouse' && !locked) playHover();
        }}
        onClick={() => {
          if (locked) {
            playUi('error');
            return;
          }
          playUi('click');
          onPick();
        }}
      >
        <span class="hud-item__art" aria-hidden="true" />
        <Thumb def={item} size={56} class="hud-item__thumb" />
        {locked && <Icon path="icons/game/locked" class="hud-item__lock" />}
        <span class="hud-item__name">{name}</span>
        <span class="hud-item__cost">{locked ? t('build.lockedShort', { n: locked.milestone }) : costLabel(item, true)}</span>
      </button>
    </Tooltip>
  );
}

/** Category tabs over a strip of item cards; picking a card arms that tool, picking it again puts it away. */
export function BuildMenu() {
  const { game, ui } = useUi();
  const cats = game.categories.value;
  const current = cats.find((c) => c.id === ui.category.value) ?? cats[0];
  const active = game.activeTool.value;
  const keys = game.settings.value.keys;
  if (!current) return null;
  return (
    <Tabs
      class="hud-build"
      data-widget="build"
      aria-label={t('build.cats')}
      value={current.id}
      onChange={(id) => (ui.category.value = id)}
      tabs={cats.map((c) => ({
        id: c.id,
        label: (
          <>
            <Icon path={c.icon} />
            {t(c.nameKey)}
          </>
        ),
      }))}
    >
      <div class="hud-build__strip">
        {current.items.map((it) => (
          <ItemCard key={it.id} item={it} active={active === it.id} shortcut={it.shortcut ? keyLabel(keys[it.shortcut]) : undefined} onPick={() => game.selectTool(active === it.id ? null : it.id)} />
        ))}
      </div>
    </Tabs>
  );
}
