import { t } from '../../content/i18n';
import { Panel } from '../kit/Panel';
import { Tooltip } from '../kit/Tooltip';
import { cx } from '../kit/cx';
import type { FeedLevel } from '../model';
import { useUi } from '../state';
import { clockLabel, groupFeed } from '../view';
import { Icon } from './Icon';
import { useScrollEdges } from './scroll';
import { playUi } from '../kit/sound';

/** Rows the feed keeps on screen; older news scrolls. */
export const FEED_ROWS = 8;

const LEVEL_ICON: Record<FeedLevel, string> = {
  info: 'icons/game/information',
  good: 'icons/game/checkmark',
  warn: 'icons/game/warning',
  bad: 'icons/game/exclamation',
};

/** Notifications, newest first; repeats fold into one row with a count; rows about a place jump there. */
export function Feed() {
  const scroll = useScrollEdges();
  const { game } = useUi();
  const groups = groupFeed(game.feed.value, FEED_ROWS);
  return (
    <Panel class="hud-feed" data-widget="feed" aria-label={t('hud.feed.title')}>
      <h2 class="hud-caption">{t('hud.feed.title')}</h2>
      {groups.length === 0 ? (
        <p class="hud-feed__empty">{t('hud.feed.empty')}</p>
      ) : (
        <ol class="hud-feed__list hud-scroll" data-scroll="feed" ref={scroll} aria-live="polite">
          {groups.map(({ item, count }) => (
            <li key={item.id} class={cx('hud-feed__item', `is-${item.level}`)}>
              <span class={`hud-badge hud-badge--${item.level}`} aria-hidden="true">
                <Icon path={LEVEL_ICON[item.level]} />
              </span>
              <span class="hud-feed__text">
                <span class="hud-feed__msg">{t(item.key, item.params)}</span>
                <span class="hud-feed__meta">
                  {t('hud.feed.time', { d: String(item.day), time: clockLabel(Math.floor(item.minuteOfDay / 60), item.minuteOfDay % 60) })}
                  {count > 1 && <span class="hud-feed__count">{t('hud.feed.repeat', { n: count })}</span>}
                </span>
              </span>
              {item.at && (
                <Tooltip title={t('hud.feed.jump')}>
                  <button type="button" class="hud-feed__jump" aria-label={t('hud.feed.jump')} onClick={() => item.at && (playUi('click'), game.jumpTo(item.at.x, item.at.z))}>
                    <Icon path="icons/game/target" />
                  </button>
                </Tooltip>
              )}
            </li>
          ))}
        </ol>
      )}
    </Panel>
  );
}
